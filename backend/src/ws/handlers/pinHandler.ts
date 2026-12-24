import { WebSocket } from 'ws';
import { gatewayStore } from '../../db/gatewayStore.js';
import { ChatService } from '../../services/chat.service.js';
import { GroupService } from '../../services/group.service.js';
import { MessageService } from '../../services/message.service.js';
import { PresenceService } from '../../services/presence.service.js';
import { ConnectedClient } from '../../services/presence.service.js';
import { WSPinMessagePayload } from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

export async function handlePinMessage(
    socket: WebSocket,
    payload: WSPinMessagePayload,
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

    const sendError = (code: string, message: string) => {
        sendFrame('error', { code, message });
    };

    const pinPayload = payload;

    if (!clientSession) {
        sendError('UNAUTHENTICATED', 'Must complete auth:handshake first');
        return { clientSession, registeredClient };
    }

    if (!pinPayload.chat_id || typeof pinPayload.is_pinned !== 'boolean' ||
        (pinPayload.is_pinned && !pinPayload.message_id)) {
        sendError('INVALID_PAYLOAD', 'Invalid pin request');
        return { clientSession, registeredClient };
    }
    if (!await GroupService.changePin(pinPayload.chat_id, clientSession.userId,
        pinPayload.is_pinned ? pinPayload.message_id : null)) {
        sendError('FORBIDDEN', 'Chat or message unavailable');
        return { clientSession, registeredClient };
    }
    const memberIds = gatewayStore ? await gatewayStore.memberIds(pinPayload.chat_id)
        : ChatService.getChatMemberIds(pinPayload.chat_id);
    // Must be awaited: getMessageById is async, and an un-awaited promise
    // serialises to {} in the broadcast frame below.
    const pinnedMsg = pinPayload.is_pinned
        ? await MessageService.getMessageById(pinPayload.message_id)
        : null;

    const frame = {
        type: 'chat:message_pinned',
        payload: { chat_id: pinPayload.chat_id, pinned_message: pinnedMsg },
        timestamp: Date.now(),
    };

    PresenceService.broadcastToUsers(memberIds, frame);

    return { clientSession, registeredClient };
}