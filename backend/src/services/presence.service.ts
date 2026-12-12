import type { ChatRelay } from './chatRelay.js';
import { WebSocket } from 'ws';
import { AuthService } from './auth.service.js';
import { BaseService } from './base.service.js';
import { KeyDirectoryService } from './keyDirectory.service.js';
import { getLogger } from './logger.service.js';
import { WSFrame, WSPresenceUpdatePayload, WSUserTypingPayload } from '../types/protocol.js';
import { DashboardEventService } from './dashboardEventService.js';

export interface ConnectedClient {
    userId: string;
    socket: WebSocket;
    deviceId?: string;
    /**
     * The numeric E2EE device id of this installation.
     *
     * The WebSocket handshake carries two identifiers: a free-form string that
     * identifies the transport-level connection, and the numeric id the
     * pre-key bundle is published under. The numeric one is what the key
     * directory knows about, so it is what "is this device revoked?" and
     * "which devices are live?" have to consult.
     */
    e2eeDeviceId?: number;
    connectedAt: number;
}

const logger = getLogger();

export class PresenceService extends BaseService {
    // Map of userId -> Set of active WebSocket client connections (multi-device support)
    private static connections = new Map<string, Set<ConnectedClient>>();
    private static lastEmittedOnlineCount = 0;
    private static readonly ONLINE_COUNT_CHANGE_THRESHOLD = 5;

    static registerConnection(
        userId: string,
        socket: WebSocket,
        deviceId?: string,
        e2eeDeviceId?: number
    ): ConnectedClient {
        let userClients = this.connections.get(userId);
        if (!userClients) {
            userClients = new Set();
            this.connections.set(userId, userClients);
        }

        // Clean out any dead/closing sockets for this user
        for (const existing of Array.from(userClients)) {
            if (existing.socket.readyState !== WebSocket.OPEN) {
                userClients.delete(existing);
            }
        }

        const isFirstConnection = userClients.size === 0;

        const client: ConnectedClient = {
            userId,
            socket,
            deviceId,
            e2eeDeviceId,
            connectedAt: Date.now(),
        };

        userClients.add(client);
        AuthService.updateLastSeen(userId);

        // Keep the device directory's liveness marker fresh: a connected
        // device must never be the one evicted when the account exceeds its
        // device limit, and "last seen" is what decides that.
        if (typeof e2eeDeviceId === 'number' && Number.isInteger(e2eeDeviceId)) {
            KeyDirectoryService.updateDeviceLastSeen(userId, e2eeDeviceId);
        }

        logger.info(
            `[PresenceService] REGISTERED user=${userId} device=${deviceId || 'unknown'} ` +
                `connections=${userClients.size} socketState=${socket.readyState}`
        );

        if (isFirstConnection) {
            this.broadcastPresence(userId, true);
            DashboardEventService.emitUserConnectionEvent(userId, true);
        }
        this.checkAndEmitOnlineUserCountChange();

        return client;
    }

    /**
     * Check if a specific device of a user is revoked.
     * Used to prevent message delivery to revoked devices.
     *
     * A device that was never registered in the key directory is NOT revoked —
     * it is simply unknown, and unknown devices must still receive messages.
     * Only a device that exists and has is_revoked = 1 is skipped.
     */
    static isDeviceRevoked(userId: string, deviceId?: string | number): boolean {
        if (deviceId === undefined || deviceId === null) return false;
        const numericDeviceId = typeof deviceId === 'number' ? deviceId : parseInt(deviceId, 10);
        if (!Number.isInteger(numericDeviceId)) return false;
        const device = KeyDirectoryService.getDevice(userId, numericDeviceId);
        return device?.isRevoked ?? false;
    }

    /**
     * The numeric E2EE device ids of a user's live connections.
     *
     * Used by device eviction so a device that is currently connected is never
     * revoked — otherwise a second login could cut the first one off from the
     * conversation it is in the middle of.
     */
    static getConnectedE2eeDeviceIds(userId: string): Set<number> {
        const ids = new Set<number>();
        const clients = this.connections.get(userId);
        if (!clients) return ids;
        for (const client of clients) {
            if (client.socket.readyState !== WebSocket.OPEN) continue;
            if (typeof client.e2eeDeviceId === 'number' && Number.isInteger(client.e2eeDeviceId)) {
                ids.add(client.e2eeDeviceId);
            }
        }
        return ids;
    }

    static removeConnection(client: ConnectedClient) {
        const userClients = this.connections.get(client.userId);
        if (!userClients) return;

        userClients.delete(client);

        logger.info(
            `[PresenceService] REMOVED user=${client.userId} ` +
                `device=${client.deviceId || 'unknown'} ` +
                `remaining=${userClients.size} socketState=${client.socket.readyState}`
        );

        if (userClients.size === 0) {
            this.connections.delete(client.userId);
            AuthService.updateLastSeen(client.userId);
            this.broadcastPresence(client.userId, false);
            DashboardEventService.emitUserConnectionEvent(client.userId, false);
        }
        this.checkAndEmitOnlineUserCountChange();
    }

    static isUserOnline(userId: string): boolean {
        return this.isLocal(userId) || !!this.relay?.peers.online(userId);
    }

    static isLocal(userId: string): boolean {
        const clients = this.connections.get(userId);
        if (!clients) return false;
        for (const c of Array.from(clients)) {
            if (c.socket.readyState !== WebSocket.OPEN) {
                clients.delete(c);
            }
        }
        return clients.size > 0;
    }

    static getOnlineUserIds(): string[] {
        return [...new Set([...this.localUsers(), ...(this.relay?.peers.users() ?? [])])];
    }

    static localUsers(): string[] {
        return Array.from(this.connections.keys()).filter(id => this.isLocal(id));
    }

    private static checkAndEmitOnlineUserCountChange(): void {
        const currentOnlineCount = this.getOnlineUserIds().length;
        if (Math.abs(currentOnlineCount - this.lastEmittedOnlineCount) >= this.ONLINE_COUNT_CHANGE_THRESHOLD) {
            this.lastEmittedOnlineCount = currentOnlineCount;
            DashboardEventService.broadcastDashboardEvent('dashboard:online_user_count_change', { count: currentOnlineCount });
        }
    }

    static signal(userId: string, frame: WSFrame, onMiss?: () => void) {
        const local = this.connections.has(userId) && this.sendToUser(userId, frame);
        if (this.relay) this.relay.signal(userId, frame, local ? undefined : onMiss);
        else if (!local) onMiss?.();
    }

    static sendToUser(userId: string, frame: WSFrame) {
        const clients = this.connections.get(userId);
        if (!clients || clients.size === 0) {
            console.warn(
                `[PresenceService] sendToUser: No active client connections for user ${userId}`
            );
            return 0;
        }

        const data = JSON.stringify(frame);
        let sentCount = 0;
        for (const client of Array.from(clients)) {
            // A revoked installation must not receive direct delivery either.
            // `broadcastToUsers` already enforced this; `sendToUser` is used by
            // targeted routes such as WebRTC signalling and had no such check.
            if (client.e2eeDeviceId !== undefined && this.isDeviceRevoked(userId, client.e2eeDeviceId)) {
                continue;
            }

            if (client.socket.readyState === WebSocket.OPEN) {
                try {
                    client.socket.send(data);
                    sentCount++;
                } catch (err) {
                    // Socket closed between readyState check and send
                    console.warn(
                        `[PresenceService] sendToUser: Failed to send to user ${userId} (socket closed):`,
                        err instanceof Error ? err.message : String(err)
                    );
                    clients.delete(client);
                }
            } else {
                clients.delete(client);
            }
        }
        if (clients.size === 0) {
            this.connections.delete(userId);
        }
        console.log(
            `[PresenceService] sendToUser: Sent frame "${frame.type}" to ${sentCount} active sockets of user ${userId}`
        );
        return sentCount;
    }

    static relay?: ChatRelay;

    static broadcastToUsers(userIds: string[], frame: WSFrame, exclude?: string | WebSocket) {
        const delivered = this.deliverLocal(userIds, frame, exclude);
        // A socket exclusion only applies on the originating process. Other
        // installations of that user must still receive the event.
        this.relay?.publish(typeof exclude === 'string' ? userIds.filter(id => id !== exclude) : userIds, frame);
        return delivered;
    }

    static deliverLocal(userIds: string[], frame: WSFrame, exclude?: string | WebSocket) {
        const delivered = new Set<string>();
        const data = JSON.stringify(frame);

        for (const userId of userIds) {
            const clients = this.connections.get(userId);
            if (!clients) continue;

            for (const client of clients) {
                // Exclude a specific WebSocket connection
                if (exclude instanceof WebSocket && client.socket === exclude) {
                    continue;
                }

                // Exclude every connection belonging to a specific user
                if (typeof exclude === 'string' && client.userId === exclude) {
                    continue;
                }

                // Skip revoked devices. The numeric E2EE device id is the one
                // the key directory knows; the transport-level id is a
                // free-form string and cannot be looked up there.
                if (client.e2eeDeviceId !== undefined && this.isDeviceRevoked(userId, client.e2eeDeviceId)) {
                    continue;
                }

                if (client.socket.readyState === WebSocket.OPEN) {
                    try {
                        client.socket.send(data);
                        delivered.add(userId);
                    } catch (err) {
                        // Socket closed between readyState check and send
                        console.warn(
                            `[PresenceService] broadcastToUsers: Failed to send to user ${userId} (socket closed):`,
                            err instanceof Error ? err.message : String(err)
                        );
                        clients.delete(client);
                    }
                }
            }
            if (clients.size === 0) {
                this.connections.delete(userId);
            }
        }
        return delivered;
    }

    static broadcastToAll(frame: WSFrame, excludeUserId?: string) {
        const data = JSON.stringify(frame);
        for (const [userId, clients] of this.connections.entries()) {
            if (excludeUserId && userId === excludeUserId) continue;
            for (const client of clients) {
                if (client.e2eeDeviceId !== undefined && this.isDeviceRevoked(userId, client.e2eeDeviceId)) {
                    continue;
                }
                if (client.socket.readyState === WebSocket.OPEN) {
                    try {
                        client.socket.send(data);
                    } catch (err) {
                        console.warn(
                            `[PresenceService] broadcastToAll: Failed to send to user ${userId} (socket closed):`,
                            err instanceof Error ? err.message : String(err)
                        );
                        clients.delete(client);
                    }
                }
            }
            if (clients.size === 0) {
                this.connections.delete(userId);
            }
        }
    }

    static broadcastPresence(userId: string, isOnline: boolean) {
        this.relay?.presence(userId, isOnline);
        if (!this.relay?.peers.online(userId)) this.notifyPresence(userId, isOnline);
    }

    static notifyPresence(userId: string, isOnline: boolean) {
        const payload: WSPresenceUpdatePayload = {
            user_id: userId,
            is_online: isOnline,
            last_seen_at: new Date().toISOString(),
        };

        const frame: WSFrame<WSPresenceUpdatePayload> = {
            type: 'presence:update',
            payload,
            timestamp: Date.now(),
        };

        this.broadcastToAll(frame);
    }

    /**
     * Clean up all dead connections across all users.
     * Call periodically to prevent memory leaks from abandoned sockets.
     * Broadcasts offline status for users who lost their last connection.
     */
    static cleanupDeadConnections(): number {
        let cleaned = 0;
        const usersWentOffline: string[] = [];
        
        for (const [userId, clients] of this.connections.entries()) {
            const hadConnections = clients.size > 0;
            for (const client of Array.from(clients)) {
                if (client.socket.readyState !== WebSocket.OPEN) {
                    clients.delete(client);
                    cleaned++;
                }
            }
            if (clients.size === 0) {
                this.connections.delete(userId);
                if (hadConnections) {
                    usersWentOffline.push(userId);
                }
            }
        }
        
        // Broadcast offline status for users who lost their last connection
        for (const userId of usersWentOffline) {
            this.broadcastPresence(userId, false);
            console.log(`[PresenceService] cleanupDeadConnections: user ${userId} went offline (last connection cleaned)`);
        }
        
        if (cleaned > 0) {
            console.log(`[PresenceService] cleanupDeadConnections: removed ${cleaned} dead connections`);
        }
        return cleaned;
    }

    static broadcastTyping(
        chatId: string,
        senderId: string,
        memberIds: string[],
        isTyping: boolean
    ) {
        const sender = AuthService.getUserById(senderId);
        if (!sender) return;

        const payload: WSUserTypingPayload = {
            chat_id: chatId,
            user_id: senderId,
            username: sender.username,
            display_name: sender.display_name,
            is_typing: isTyping,
        };

        const frame: WSFrame<WSUserTypingPayload> = {
            type: 'chat:user_typing',
            payload,
            timestamp: Date.now(),
        };

        this.broadcastToUsers(memberIds, frame, senderId);
    }
}
