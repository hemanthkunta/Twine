import { gatewayStore } from '../../db/gatewayStore.js';
import { WebSocket } from 'ws';
import { MessageService } from '../../services/message.service.js';
import { ChatService } from '../../services/chat.service.js';
import { PresenceService } from '../../services/presence.service.js';
import { ConnectedClient } from '../../services/presence.service.js';
import { WSReactPayload } from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

export async function handleReaction(
    socket: WebSocket,
    payload: WSReactPayload,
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

    const reactPayload = payload;

    if (!clientSession) {
        sendError('UNAUTHENTICATED', 'Must complete auth:handshake first');
        return { clientSession, registeredClient };
    }

    const { chatId, reactions } = await MessageService.toggleReaction(
        reactPayload.message_id,
        clientSession.userId,
        reactPayload.emoji
    );

    const memberIds = gatewayStore ? await gatewayStore.memberIds(chatId) : ChatService.getChatMemberIds(chatId);
    const frame = {
        type: 'chat:reaction_updated',
        payload: {
            message_id: reactPayload.message_id,
            chat_id: chatId,
            reactions,
        },
        timestamp: Date.now(),
    };

    PresenceService.broadcastToUsers(memberIds, frame);

    return { clientSession, registeredClient };
}