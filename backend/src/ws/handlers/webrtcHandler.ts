import { WebSocket } from 'ws';
import { db } from '../../db/index.js';
import { AuthService } from '../../services/auth.service.js';
import { PresenceService } from '../../services/presence.service.js';
import { ConnectedClient } from '../../services/presence.service.js';
import { BlockService } from '../../services/block.service.js';
import {
    WSWebRtcCallUserPayload,
    WSWebRtcAnswerPayload,
    WSWebRtcIceCandidatePayload,
    WSWebRtcHangupPayload,
    WSWebRtcRenegotiatePayload,
} from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

import { gatewayStore } from '../../db/gatewayStore.js';

export async function handleWebRtcCallUser(
    socket: WebSocket,
    payload: WSWebRtcCallUserPayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): Promise<{
    clientSession: { userId: string; deviceId?: string } | null;
    registeredClient: ConnectedClient | null;
}> {
    const sendFrame = (type: string, payload: unknown) => {
        safeSend(socket, createFrame(type, payload, correlationId));
    };

    if (!clientSession) {
        // This should not happen if dispatcher checks authentication, but just in case
        const sendError = (code: string, message: string) => {
            sendFrame('error', { code, message });
        };
        sendError('UNAUTHENTICATED', 'Must complete auth:handshake first');
        return { clientSession, registeredClient };
    }

    const caller = gatewayStore ? (await gatewayStore.query(
        'SELECT id,username,display_name,avatar_url FROM visible_profiles WHERE id=$1',
        [clientSession.userId])).rows[0] : AuthService.getUserById(clientSession.userId);
    if (!caller) return { clientSession, registeredClient };

    const blocked = gatewayStore
        ? (await gatewayStore.blockedIds(clientSession.userId,true)).includes(payload.target_user_id) ||
          (await gatewayStore.query('SELECT 1 FROM user_privacy WHERE user_id=$1 AND allow_calls=0',
              [payload.target_user_id])).rowCount
        : BlockService.isBlocked(clientSession.userId, payload.target_user_id) ||
          db.prepare('SELECT 1 FROM user_privacy WHERE user_id=? AND allow_calls=0').get(payload.target_user_id);
    if (blocked) {
        sendFrame('webrtc:call_ended', {
            call_id: payload.call_id,
            user_id: payload.target_user_id,
            reason: 'blocked',
        });
        return { clientSession, registeredClient };
    }

    const targetOnline = PresenceService.isUserOnline(payload.target_user_id);

    if (!targetOnline) {
        sendFrame('webrtc:call_ended', {
            call_id: payload.call_id,
            user_id: payload.target_user_id,
            reason: 'offline',
        });
        return { clientSession, registeredClient };
    }

    const activeCallsKey = `${payload.call_id}`;
    activeCalls.set(activeCallsKey, {
        callerId: clientSession.userId,
        calleeId: payload.target_user_id,
        createdAt: Date.now(),
    });
    pruneActiveCalls();

    PresenceService.sendToUser(payload.target_user_id, {
        type: 'webrtc:incoming_call',
        payload: {
            call_id: payload.call_id,
            caller_id: clientSession.userId,
            call_type: payload.call_type,
            caller: {
                id: caller.id,
                username: caller.username,
                display_name: caller.display_name,
                avatar_url: !gatewayStore && db.prepare('SELECT 1 FROM user_privacy WHERE user_id=? AND show_photo=0')
                    .get(caller.id) ? undefined : caller.avatar_url,
            },
            offer: payload.offer,
        },
        timestamp: Date.now(),
    });
    return { clientSession, registeredClient };
}

interface ActiveCallRecord {
    callerId: string;
    calleeId: string;
    createdAt: number;
}

const activeCalls = new Map<string, ActiveCallRecord>();
const ACTIVE_CALL_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

function pruneActiveCalls(): void {
    if (activeCalls.size < 10_000) return;
    const now = Date.now();
    for (const [id, call] of activeCalls.entries()) {
        if (now - call.createdAt > ACTIVE_CALL_TTL_MS) {
            activeCalls.delete(id);
        }
    }
}

function isCallParticipant(callId: string, senderId: string, targetId: string): boolean {
    const call = activeCalls.get(callId);
    if (!call) {
        // In multi-worker deployments where call setup hit another worker, still
        // refuse signaling between blocked users.
        return !gatewayStore ? !BlockService.isBlocked(senderId, targetId) : true;
    }
    if (Date.now() - call.createdAt > ACTIVE_CALL_TTL_MS) {
        activeCalls.delete(callId);
        return false;
    }
    return (
        (call.callerId === senderId && call.calleeId === targetId) ||
        (call.calleeId === senderId && call.callerId === targetId)
    );
}

export function handleWebRtcAnswer(
    socket: WebSocket,
    payload: WSWebRtcAnswerPayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): {
    clientSession: { userId: string; deviceId?: string } | null;
    registeredClient: ConnectedClient | null;
} {
    const sendFrame = (type: string, payload: unknown) => {
        if (socket.readyState === WebSocket.OPEN) {
            const frame = {
                type,
                payload,
                correlation_id: correlationId,
                timestamp: Date.now(),
            };
            socket.send(JSON.stringify(frame));
        }
    };

    if (!clientSession) {
        const sendError = (code: string, message: string) => {
            sendFrame('error', { code, message });
        };
        sendError('UNAUTHENTICATED', 'Must complete auth:handshake first');
        return { clientSession, registeredClient };
    }

    if (!isCallParticipant(payload.call_id, clientSession.userId, payload.target_user_id)) {
        sendFrame('error', { code: 'FORBIDDEN', message: 'Not authorized for this call' });
        return { clientSession, registeredClient };
    }

    PresenceService.sendToUser(payload.target_user_id, {
        type: 'webrtc:call_accepted',
        payload: {
            call_id: payload.call_id,
            responder_id: clientSession.userId,
            answer: payload.answer,
        },
        timestamp: Date.now(),
    });
    return { clientSession, registeredClient };
}

export function handleWebRtcIceCandidate(
    socket: WebSocket,
    payload: WSWebRtcIceCandidatePayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): {
    clientSession: { userId: string; deviceId?: string } | null;
    registeredClient: ConnectedClient | null;
} {
    const sendFrame = (type: string, payload: unknown, correlationId?: string) => {
        if (socket.readyState === WebSocket.OPEN) {
            socket.send(
                JSON.stringify({
                    type,
                    payload,
                    correlation_id: correlationId,
                    timestamp: Date.now(),
                })
            );
        }
    };

    if (!clientSession) {
        const sendError = (code: string, message: string) => {
            sendFrame('error', { code, message });
        };
        sendError('UNAUTHENTICATED', 'Must complete auth:handshake first');
        return { clientSession, registeredClient };
    }

    const icePayload = payload;
    if (!isCallParticipant(icePayload.call_id, clientSession.userId, icePayload.target_user_id)) {
        sendFrame('error', { code: 'FORBIDDEN', message: 'Not authorized for this call' });
        return { clientSession, registeredClient };
    }

    PresenceService.sendToUser(icePayload.target_user_id, {
        type: 'webrtc:ice_candidate',
        payload: {
            call_id: icePayload.call_id,
            sender_id: clientSession.userId,
            candidate: icePayload.candidate,
        },
        timestamp: Date.now(),
    });
    return { clientSession, registeredClient };
}

export function handleWebRtcHangup(
    socket: WebSocket,
    payload: WSWebRtcHangupPayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): {
    clientSession: { userId: string; deviceId?: string } | null;
    registeredClient: ConnectedClient | null;
} {
    const sendFrame = (type: string, payload: unknown, correlationId?: string) => {
        if (socket.readyState === WebSocket.OPEN) {
            socket.send(
                JSON.stringify({
                    type,
                    payload,
                    correlation_id: correlationId,
                    timestamp: Date.now(),
                })
            );
        }
    };

    if (!clientSession) {
        const sendError = (code: string, message: string) => {
            sendFrame('error', { code, message });
        };
        sendError('UNAUTHENTICATED', 'Must complete auth:handshake first');
        return { clientSession, registeredClient };
    }

    const hangupPayload = payload;
    if (!isCallParticipant(hangupPayload.call_id, clientSession.userId, hangupPayload.target_user_id)) {
        sendFrame('error', { code: 'FORBIDDEN', message: 'Not authorized for this call' });
        return { clientSession, registeredClient };
    }
    activeCalls.delete(hangupPayload.call_id);

    PresenceService.sendToUser(hangupPayload.target_user_id, {
        type: 'webrtc:call_ended',
        payload: {
            call_id: hangupPayload.call_id,
            user_id: clientSession.userId,
            reason: hangupPayload.reason,
        },
        timestamp: Date.now(),
    });
    return { clientSession, registeredClient };
}

export function handleWebRtcRenegotiate(
    socket: WebSocket,
    payload: WSWebRtcRenegotiatePayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): {
    clientSession: { userId: string; deviceId?: string } | null;
    registeredClient: ConnectedClient | null;
} {
    const sendFrame = (type: string, payload: unknown, correlationId?: string) => {
        if (socket.readyState === WebSocket.OPEN) {
            socket.send(
                JSON.stringify({
                    type,
                    payload,
                    correlation_id: correlationId,
                    timestamp: Date.now(),
                })
            );
        }
    };

    if (!clientSession) {
        const sendError = (code: string, message: string) => {
            sendFrame('error', { code, message });
        };
        sendError('UNAUTHENTICATED', 'Must complete auth:handshake first');
        return { clientSession, registeredClient };
    }

    const renPayload = payload;
    if (!isCallParticipant(renPayload.call_id, clientSession.userId, renPayload.target_user_id)) {
        sendFrame('error', { code: 'FORBIDDEN', message: 'Not authorized for this call' });
        return { clientSession, registeredClient };
    }

    PresenceService.sendToUser(renPayload.target_user_id, {
        type: 'webrtc:renegotiate',
        payload: {
            call_id: renPayload.call_id,
            sender_id: clientSession.userId,
            offer: renPayload.offer,
            answer: renPayload.answer,
            is_screen_sharing: renPayload.is_screen_sharing,
            is_video_active: renPayload.is_video_active,
        },
        timestamp: Date.now(),
    });
    return { clientSession, registeredClient };
}
