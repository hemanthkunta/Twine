import { WebSocket } from 'ws';
import type { UserSummary } from '../types/protocol.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { clusterBroker } from './cluster.service.js';
import { AuthService } from './auth.service.js';
import { BaseService } from './base.service.js';
import { KeyDirectoryService } from './keyDirectory.service.js';
import { getLogger } from './logger.service.js';
import { WSFrame, WSPresenceUpdatePayload, WSUserTypingPayload } from '../types/protocol.js';
import { DashboardEventService } from './dashboardEventService.js';

export interface ConnectedClient {
    needsWebEditNotice?: boolean;
    replayAcks?: boolean;
    recentLegacyReplays?: Set<string>;
    userId: string;
    sessionId?: string;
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
        e2eeDeviceId?: number,
        sessionId?: string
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
            sessionId,
            socket,
            deviceId,
            e2eeDeviceId,
            connectedAt: Date.now(),
        };

        userClients.add(client);
        if (!isFirstConnection) this.recordPresence(userId);

        // Keep the device directory's liveness marker fresh: a connected
        // device must never be the one evicted when the account exceeds its
        // device limit, and "last seen" is what decides that.
        if (typeof e2eeDeviceId === 'number' && Number.isInteger(e2eeDeviceId)) {
            if (gatewayStore) void gatewayStore.query(
                'UPDATE devices SET last_seen_at=$3 WHERE user_id=$1 AND device_id=$2 AND is_revoked=0',
                [userId,e2eeDeviceId,new Date().toISOString()]).catch(console.error);
            else KeyDirectoryService.updateDeviceLastSeen(userId, e2eeDeviceId);
        }

        logger.info(
            `[PresenceService] REGISTERED user=${userId} device=${deviceId || 'unknown'} ` +
                `connections=${userClients.size} socketState=${socket.readyState}`
        );

        if (isFirstConnection) {
            this.recordPresence(userId, true);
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

    static async connectedDevicesAcrossGateways(userId: string) {
        const ids = this.getConnectedE2eeDeviceIds(userId);
        for (const id of await clusterBroker.connectedDevices(userId)) ids.add(id);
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
            this.recordPresence(client.userId, false);
            DashboardEventService.emitUserConnectionEvent(client.userId, false);
        } else if (clusterBroker.connectedForPresence) {
            this.recordPresence(client.userId, true);
        }
        this.checkAndEmitOnlineUserCountChange();
    }

    static closeSession(userId: string, sessionId: string): void {
        for (const client of this.connections.get(userId) ?? []) {
            if (client.sessionId === sessionId && client.socket.readyState === WebSocket.OPEN) {
                client.socket.close(4001, 'Session revoked');
            }
        }
    }

    static requiresReplayAck(userId:string):boolean {
        const clients=[...(this.connections.get(userId) ?? [])].filter(c=>c.socket.readyState===WebSocket.OPEN);
        return clients.length>0 && clients.every(c=>c.replayAcks);
    }

    static isUserOnline(userId: string): boolean {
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
        return Array.from(this.connections.keys()).filter((userId) => this.isUserOnline(userId));
    }

    private static checkAndEmitOnlineUserCountChange(): void {
        const currentOnlineCount = this.getOnlineUserIds().length;
        if (Math.abs(currentOnlineCount - this.lastEmittedOnlineCount) >= this.ONLINE_COUNT_CHANGE_THRESHOLD) {
            this.lastEmittedOnlineCount = currentOnlineCount;
            DashboardEventService.broadcastDashboardEvent('dashboard:online_user_count_change', { count: currentOnlineCount });
        }
    }

    static sendToUser(userId: string, frame: WSFrame) {
        clusterBroker.publish('delivery', 'frame', { userIds: [userId], frame });
        const clients = this.connections.get(userId);
        if (!clients || clients.size === 0) {
            console.warn(
                `[PresenceService] sendToUser: No active client connections for user ${userId}`
            );
            return;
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
    }

    static broadcastToUsers(userIds: string[], frame: WSFrame, exclude?: string | WebSocket) {
        const targets = typeof exclude === 'string' ? userIds.filter(id => id !== exclude) : userIds;
        clusterBroker.publish('delivery', 'frame', { userIds: targets, frame });
        this.deliverLocal(userIds, frame, exclude);
    }

    private static closeDevice(user:string,device:number) {
        for (const client of this.connections.get(user) ?? []) {
            if (client.e2eeDeviceId===device && client.socket.readyState===WebSocket.OPEN)
                client.socket.close(4003,'Device revoked');
        }
    }

    static notifyDeviceRevoked(user:string,device:number) {
        this.closeDevice(user,device);
        clusterBroker.publish('delivery','device-revoked',{user,device});
    }

    // Pub/Sub does not replay events missed by a disconnected subscriber.
    // Consult the shared database independently of Redis and its heartbeat.
    private static async reconcileRevocations() {
        const users = [...this.connections.keys()].filter(user=>this.getConnectedE2eeDeviceIds(user).size>0);
        const sql = 'SELECT user_id,device_id FROM devices WHERE is_revoked=1 AND user_id IN ({{IN}})';
        type Revoked = {user_id:string;device_id:number};
        for (let i=0;i<users.length;i+=400) {
            const batch = users.slice(i,i+400);
            const revoked = gatewayStore ? await gatewayStore.queryIn<Revoked>(sql,batch)
                : BaseService.queryIn<Revoked>(sql,batch);
            for (const row of revoked) this.closeDevice(row.user_id,row.device_id);
        }
    }

    static listenForRemoteFrames() {
        let reconciling = false;
        const timer = setInterval(async ()=>{
            if (reconciling) return;
            reconciling = true;
            try { await this.reconcileRevocations(); }
            catch (error) { console.error('[PresenceService] Device reconciliation failed',error); }
            finally { reconciling = false; }
        },5000);
        timer.unref();
        const stopRevocations = clusterBroker.subscribe<{user:string;device:number}>('delivery',event=>{
            if (event.senderNodeId!==clusterBroker.getNodeId() && event.type==='device-revoked')
                this.closeDevice(event.payload.user,event.payload.device);
        });
        const stopFrames = clusterBroker.subscribe<{ userIds: string[], frame: WSFrame }>('delivery', event => {
            if (event.senderNodeId === clusterBroker.getNodeId() || event.type !== 'frame') return;
            const { userIds, frame } = event.payload;
            if (Array.isArray(userIds) && typeof frame?.type === 'string') this.deliverLocal(userIds, frame);
        });
        return () => { clearInterval(timer); stopRevocations(); stopFrames(); };
    }

    static deliverLocal(userIds: string[], frame: WSFrame, exclude?: string | WebSocket) {
        let sent = 0;
        const data = JSON.stringify(frame);
        // A remote gateway negotiated with its own sockets. Keep its replay
        // identifier out of copies sent to local clients without that capability.
        const replay = (frame.type==='chat:new_message' || frame.type==='chat:receipt_update')
            && typeof frame.payload?.replay_id==='string';
        let legacyData:string|undefined;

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
                        if (client.needsWebEditNotice && frame.type === 'chat:message_edited'
                            && frame.payload?.message?.ciphertext_payload) {
                            // Pre-upgrade web tabs render the edit event verbatim. Preserve
                            // the envelope for recovery, without altering storage or peers.
                            legacyData ??= JSON.stringify({...frame, payload: {...frame.payload,
                                message: {...frame.payload.message,
                                    content_text: '[Encrypted edit — refresh Twine to read the update]'}}});
                            client.socket.send(legacyData);
                        } else if (replay && !client.replayAcks) {
                            // A retry for an opted-in socket on another gateway
                            // must not repeat alerts on this legacy connection.
                            // A new connection always gets its own delivery chance.
                            const seen=client.recentLegacyReplays ??= new Set<string>();
                            const key=frame.type+'|'+frame.payload.replay_id;
                            if (seen.has(key)) continue;
                            legacyData ??= JSON.stringify({...frame,payload:{...frame.payload,replay_id:undefined}});
                            client.socket.send(legacyData);
                            seen.add(key);
                            if (seen.size>128) seen.delete(seen.values().next().value!);
                        } else client.socket.send(data);
                        sent++;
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
        return sent;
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

    private static pendingPresence = new Map<string, Promise<void>>();

    private static recordPresence(userId: string, online?: boolean) {
        if (clusterBroker.connectedForPresence) {
            void this.updateClusterPresence(userId,online===false?'leave':'join');
            return;
        }
        const store = gatewayStore;
        if (!store) {
            AuthService.updateLastSeen(userId);
            if (online !== undefined) void this.broadcastPresence(userId, online).catch(console.error);
            return;
        }
        // Serialize rapid disconnect/reconnect events for each account.
        const seen = new Date().toISOString();
        const task = (this.pendingPresence.get(userId) ?? Promise.resolve()).then(async () => {
            await store.query('UPDATE users SET last_seen_at=$1 WHERE id=$2',[seen,userId]);
            if (online !== undefined) await this.broadcastPresence(userId,online,seen);
        }).catch(error => console.error('[PresenceService] Presence update failed',error));
        this.pendingPresence.set(userId, task);
        void task.then(() => {
            if (this.pendingPresence.get(userId) === task) this.pendingPresence.delete(userId);
        });
    }

    private static async updateClusterPresence(user:string, action:'join'|'leave'|'sweep') {
        try {
            const devices = action==='join' ? [...this.getConnectedE2eeDeviceIds(user)] : [];
            const transition = await clusterBroker.presenceTransition(user,action,45000,devices);
            if (transition === undefined) return;
            if (gatewayStore) await gatewayStore.query('UPDATE users SET last_seen_at=$1 WHERE id=$2',
                [new Date().toISOString(),user]);
            else AuthService.updateLastSeen(user);
            await this.broadcastPresence(user,transition);
        } catch (error) { console.error('[PresenceService] Cluster presence unavailable',error); }
    }

    static startClusterPresence() {
        let busy = false;
        const refresh = async () => {
            if (busy) return;
            busy = true;
            try {
                await Promise.all(this.getOnlineUserIds().map(id=>this.updateClusterPresence(id,'join')));
                const expired = await clusterBroker.expiredPresence();
                await Promise.all(expired.map(id=>this.updateClusterPresence(id,'sweep')));
            } catch (error) { console.error('[PresenceService] Cluster refresh failed',error); }
            finally { busy=false; }
        };
        // A restarted Redis has no leases. Republish live devices immediately.
        const unsubscribe=clusterBroker.onPublisherRestored(refresh);
        const timer = setInterval(refresh,15000);
        timer.unref();
        return ()=>{ clearInterval(timer); unsubscribe(); };
    }

    static async applyPeerPresence(viewer:string, summaries:(UserSummary|undefined)[]) {
        const peers = summaries.filter((p):p is UserSummary=>!!p);
        const ids = [...new Set(peers.filter(p=>!p.is_bot).map(p=>p.id))];
        for (const peer of peers) peer.is_online=Boolean(peer.is_bot);
        if (!ids.length) return;
        const sql = `SELECT DISTINCT me.user_id AS id FROM chat_members me
            JOIN chat_members peer ON peer.chat_id=me.chat_id AND peer.user_id<>me.user_id
            WHERE peer.user_id=? AND me.user_id IN (${ids.map(()=>'?').join(',')})
            AND NOT EXISTS (SELECT 1 FROM user_privacy WHERE user_id=me.user_id AND show_last_seen=0)
            AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE
                (b.user_id=me.user_id AND b.blocked_user_id=peer.user_id) OR
                (b.user_id=peer.user_id AND b.blocked_user_id=me.user_id))`;
        let index=0;
        const args=[viewer,...ids];
        const rows:{id:string}[]=gatewayStore
            ? (await gatewayStore.query(sql.replaceAll('?',()=>'$'+ ++index),args)).rows
            : BaseService.query(sql,args);
        const visible=new Set(rows.map(row=>row.id));
        const remote=await clusterBroker.onlineAmong([...visible]).catch(()=>new Set<string>());
        for (const peer of peers) {
            if (peer.is_bot) continue;
            if (!visible.has(peer.id)) delete peer.last_seen_at;
            else peer.is_online=this.isUserOnline(peer.id)||remote.has(peer.id);
        }
    }

    static async broadcastPresence(userId: string, isOnline: boolean, seen = new Date().toISOString()) {
        const sql = `SELECT DISTINCT peer.user_id FROM chat_members me
            JOIN chat_members peer ON peer.chat_id=me.chat_id AND peer.user_id<>me.user_id
            WHERE me.user_id=? AND NOT EXISTS (
                SELECT 1 FROM user_privacy WHERE user_id=me.user_id AND show_last_seen=0
            ) AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE
                (b.user_id=me.user_id AND b.blocked_user_id=peer.user_id) OR
                (b.user_id=peer.user_id AND b.blocked_user_id=me.user_id))`;
        const peers: {user_id:string}[] = gatewayStore
            ? (await gatewayStore.query(sql.replace('?','$1'),[userId])).rows
            : BaseService.query(sql,[userId]);
        if (!peers.length) return;
        const payload: WSPresenceUpdatePayload = {
            user_id: userId,
            is_online: isOnline,
            last_seen_at: seen,
        };

        const frame: WSFrame<WSPresenceUpdatePayload> = {
            type: 'presence:update',
            payload,
            timestamp: Date.now(),
        };

        this.broadcastToUsers(peers.map(peer => peer.user_id),frame);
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
            this.recordPresence(userId, false);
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
