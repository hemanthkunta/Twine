import { validEnvelope } from '../../services/releasePolicy.js';
import { gatewayStore } from '../../db/gatewayStore.js';
import { WebSocket } from 'ws';
import { ChatService } from '../../services/chat.service.js';
import { MessageService } from '../../services/message.service.js';
import { PresenceService } from '../../services/presence.service.js';
import { ConnectedClient } from '../../services/presence.service.js';
import { WSEditMessagePayload } from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

export async function handleEditMessage(
    socket: WebSocket,
    payload: WSEditMessagePayload,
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

    const editPayload = payload;

    if (!editPayload.message_id) {
        sendError('INVALID_PAYLOAD', 'message_id is required');
        return { clientSession, registeredClient };
    }

    const next = editPayload.ciphertext_payload;
    const previous = editPayload.previous_ciphertext_payload;
    if (next !== undefined || previous !== undefined
        ? typeof next !== 'string' || !next.trim() || typeof previous !== 'string' ||
          !previous.trim() || next === previous || editPayload.content_text !== undefined
        : typeof editPayload.content_text !== 'string' || !editPayload.content_text.trim()) {
        sendError('INVALID_PAYLOAD', 'Provide text or a fresh encrypted edit');
        return { clientSession, registeredClient };
    }

    const message = await MessageService.getMessageById(editPayload.message_id);

    if (!message) {
        sendError('MESSAGE_NOT_FOUND', 'Message not found');
        return { clientSession, registeredClient };
    }

    if (!clientSession || (gatewayStore ? !await gatewayStore.isMember(message.chat_id,clientSession.userId)
        : !ChatService.isChatMember(message.chat_id, clientSession.userId))) {
        sendError('FORBIDDEN', 'You are not a member of this chat');
        return { clientSession, registeredClient };
    }

    if (message.sender_id !== clientSession.userId) {
        sendError('FORBIDDEN', 'Not authorized to edit this message');
        return { clientSession, registeredClient };
    }

    if ((message.ciphertext_payload || undefined) !== previous ||
        (next && editPayload.chat_id !== message.chat_id)) {
        sendError('EDIT_FAILED', 'Message changed. Reload before editing again.');
        return { clientSession, registeredClient };
    }
    if (await ChatService.isChatE2EE(message.chat_id) &&
        !validEnvelope(next,clientSession.userId,await ChatService.isGroupRoom(message.chat_id))) {
        sendError('EDIT_FAILED','Encrypted text required');
        return {clientSession,registeredClient};
    }
    const updated = next && previous
        ? await MessageService.editSealedMessage(message.id,clientSession.userId,previous,next)
        : await MessageService.editMessage(
        editPayload.message_id,
        clientSession.userId,
        editPayload.content_text!
    );

    if (updated) {
        const memberIds = gatewayStore ? (await gatewayStore.members(message.chat_id)).map(m=>m.user_id)
            : ChatService.getChatMemberIds(message.chat_id);

        const frame = {
            type: 'chat:message_edited',
            payload: {
                message: updated,
                chat_id: message.chat_id,
            },
            timestamp: Date.now(),
        };

        PresenceService.broadcastToUsers(memberIds, frame);
    } else {
        sendError('EDIT_FAILED', 'Message could not be edited');
    }

    return { clientSession, registeredClient };
}
