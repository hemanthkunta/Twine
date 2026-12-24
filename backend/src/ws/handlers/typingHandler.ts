import { WebSocket } from 'ws';
import { gatewayStore } from '../../db/gatewayStore.js';
import { ChatService } from '../../services/chat.service.js';
import { PresenceService } from '../../services/presence.service.js';
import { ConnectedClient } from '../../services/presence.service.js';
import { WSUserTypingPayload } from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

export async function handleTyping(
    socket: WebSocket,
    payload: WSUserTypingPayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): Promise<{ clientSession: { userId: string; deviceId?: string } | null; registeredClient: ConnectedClient | null }> {
    const sendFrame = (type: string, payload: unknown) => {
        safeSend(socket, createFrame(type, payload, correlationId));
    };

    const sendError = (code: string, message: string) => {
        sendFrame('error', { code, message });
    };

    const typingPayload = payload;

    if (!typingPayload.chat_id) {
        sendError('INVALID_PAYLOAD', 'chat_id is required');
        return { clientSession, registeredClient };
    }

    if (!clientSession || !(gatewayStore
        ? await gatewayStore.isMember(typingPayload.chat_id, clientSession.userId)
        : ChatService.isChatMember(typingPayload.chat_id, clientSession.userId))) {
        sendError('FORBIDDEN', 'You are not a member of this chat');
        return { clientSession, registeredClient };
    }

    const memberIds = gatewayStore ? await gatewayStore.memberIds(typingPayload.chat_id) : ChatService.getChatMemberIds(typingPayload.chat_id);

    await PresenceService.broadcastTyping(
        typingPayload.chat_id,
        clientSession?.userId ?? '',
        memberIds,
        Boolean(typingPayload.is_typing)
    );

    return { clientSession, registeredClient };
}