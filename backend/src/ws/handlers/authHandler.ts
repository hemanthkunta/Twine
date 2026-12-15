import { WebSocket } from 'ws';
import { gatewayStore } from '../../db/gatewayStore.js';
import { requestReplay, supportsReplayAcks } from '../replay.js';
import { AuthService } from '../../services/auth.service.js';
import { KeyDirectoryService } from '../../services/keyDirectory.service.js';
import { PresenceService, ConnectedClient } from '../../services/presence.service.js';
import { WSAuthHandshakePayload, WSAuthAckPayload } from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

export async function handleAuthHandshake(
    socket: WebSocket,
    payload: WSAuthHandshakePayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): Promise<{
    clientSession: { userId: string; deviceId?: string } | null;
    registeredClient: ConnectedClient | null;
}> {
    const sendFrame = (type: string, payload: unknown) => {
        const frame = createFrame(type, payload, correlationId);
        safeSend(socket, frame);
    };

    const sendError = (code: string, message: string) => {
        sendFrame('error', { code, message });
    };

    const decoded = AuthService.verifyToken(payload.token);

    if (!decoded) {
        sendError('UNAUTHORIZED', 'Invalid or expired auth token');
        socket.close(4001, 'Unauthorized');
        return { clientSession: null, registeredClient: null };
    }

    // Enforce session validity (revocation check)
    if (
        !decoded.session_id ||
        !(gatewayStore ? await gatewayStore.validateSession(decoded.session_id, decoded.id)
            : AuthService.isSessionValid(decoded.session_id, decoded.id))
    ) {
        sendError('UNAUTHORIZED', 'Session revoked or invalid');
        socket.close(4001, 'Session revoked');
        return { clientSession: null, registeredClient: null };
    }

    if (socket.readyState !== WebSocket.OPEN) return {clientSession:null,registeredClient:null};
    const user = await AuthService.profile(decoded.id);
    if (!user) {
        sendError('USER_NOT_FOUND', 'User record not found');
        socket.close(4001, 'User not found');
        return { clientSession: null, registeredClient: null };
    }

    const e2eeDeviceId = payload.e2ee_device_id;
    if (e2eeDeviceId !== undefined) {
        if (!Number.isSafeInteger(e2eeDeviceId) || e2eeDeviceId <= 0) {
            sendError('INVALID_DEVICE_ID', 'Invalid E2EE device id');
            socket.close(4002, 'Invalid device id');
            return { clientSession: null, registeredClient: null };
        }

        const device = gatewayStore ? (await gatewayStore.query(
            'SELECT is_revoked=1 AS "isRevoked" FROM devices WHERE user_id=$1 AND device_id=$2',
            [user.id,e2eeDeviceId])).rows[0] : KeyDirectoryService.getDevice(user.id, e2eeDeviceId);
        if (device?.isRevoked) {
            sendError('DEVICE_REVOKED', 'This device has been revoked');
            socket.close(4003, 'Device revoked');
            return { clientSession: null, registeredClient: null };
        }
    }

    const newClientSession = { userId: user.id, deviceId: payload.device_id };
    const newRegisteredClient = PresenceService.registerConnection(
        user.id,
        socket,
        payload.device_id,
        e2eeDeviceId,
        decoded.session_id
    );

    newRegisteredClient.replayAcks=payload.replay_acks===true && supportsReplayAcks();
    newRegisteredClient.needsWebEditNotice = payload.device_type === 'web' && payload.encrypted_edits !== true;
    const ackPayload: WSAuthAckPayload = {
        send_status: true,
        ...(newRegisteredClient.replayAcks ? {replay_acks:true} : {}),
        user: { ...user, is_online: true },
        session_id: decoded.session_id,
        active_users_count: PresenceService.getOnlineUserIds().length,
    };

    sendFrame('auth:ack', ackPayload);
    requestReplay(user.id);

    return {
        clientSession: newClientSession,
        registeredClient: newRegisteredClient,
    };
}
