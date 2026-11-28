import { WebSocket } from 'ws';
import { AuthService } from '../../services/auth.service.js';
import { KeyDirectoryService } from '../../services/keyDirectory.service.js';
import { PresenceService, ConnectedClient } from '../../services/presence.service.js';
import { WSAuthHandshakePayload, WSAuthAckPayload } from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

export function handleAuthHandshake(
    socket: WebSocket,
    payload: WSAuthHandshakePayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): {
    clientSession: { userId: string; deviceId?: string } | null;
    registeredClient: ConnectedClient | null;
} {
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
        !AuthService.isSessionValid(decoded.session_id, decoded.id)
    ) {
        sendError('UNAUTHORIZED', 'Session revoked or invalid');
        socket.close(4001, 'Session revoked');
        return { clientSession: null, registeredClient: null };
    }

    const user = AuthService.getUserById(decoded.id);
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

        const device = KeyDirectoryService.getDevice(user.id, e2eeDeviceId);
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
        e2eeDeviceId
    );

    const ackPayload: WSAuthAckPayload = {
        user: { ...user, is_online: true },
        session_id: decoded.session_id,
        active_users_count: PresenceService.getOnlineUserIds().length,
    };

    sendFrame('auth:ack', ackPayload);

    return {
        clientSession: newClientSession,
        registeredClient: newRegisteredClient,
    };
}
