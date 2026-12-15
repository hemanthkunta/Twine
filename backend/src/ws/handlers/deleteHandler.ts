import { WebSocket } from 'ws';
import { gatewayStore } from '../../db/gatewayStore.js';
import { ChatService } from '../../services/chat.service.js';
import { MessageService } from '../../services/message.service.js';
import { GroupService } from '../../services/group.service.js';
import { PresenceService } from '../../services/presence.service.js';
import { ConnectedClient } from '../../services/presence.service.js';
import { ChatAdminService } from '../../services/chatAdmin.service.js';
import { WSDeleteMessagePayload } from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

export async function handleDeleteMessage(
    socket: WebSocket,
    payload: WSDeleteMessagePayload,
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

    const delPayload = payload;

    if (!delPayload.message_id) {
        sendError('INVALID_PAYLOAD', 'message_id is required');
        return { clientSession, registeredClient };
    }

    const message = await MessageService.getMessageById(delPayload.message_id);

    if (!message) {
        sendError('MESSAGE_NOT_FOUND', 'Message not found');
        return { clientSession, registeredClient };
    }

    if (!clientSession || (gatewayStore ? !await gatewayStore.isMember(message.chat_id,clientSession.userId)
        : !ChatService.isChatMember(message.chat_id, clientSession.userId))) {
        sendError('FORBIDDEN', 'You are not a member of this chat');
        return { clientSession, registeredClient };
    }

    // Membership is not ownership: a chat member may not delete another user's
    // message. Without this check `MessageService.deleteMessage` throws instead,
    // and the throw escapes the handler, so the client gets no error frame at all
    // (the row is still safe — its UPDATE is additionally guarded by
    // `AND sender_id = ?` — but the caller is left with a silent failure).
    //
    // The one exception is **moderation**: the owner or an admin of a group or
    // a channel may remove anybody's message. That is a different privilege
    // from "being a member", so it is checked against the chat's roles — and
    // only in a chat that has roles at all. A direct chat has none, so the
    // sender's rule stands there.
    let deletedAsModerator = false;
    if (message.sender_id !== clientSession.userId) {
        const membership = gatewayStore ? (await gatewayStore.query(
            'SELECT role FROM chat_members WHERE chat_id=$1 AND user_id=$2',
            [message.chat_id,clientSession.userId])).rows[0] : ChatAdminService.getMembership(
            message.chat_id,
            clientSession.userId
        );
        const role = membership?.role;
        const canModerate = role === 'OWNER' || role === 'ADMIN';

        if (!canModerate) {
            sendError('FORBIDDEN', 'Not authorized to delete this message');
            return { clientSession, registeredClient };
        }
        deletedAsModerator = true;
    }

    const { success, chatId } = gatewayStore
        ? await gatewayStore.deleteMessage(delPayload.message_id, clientSession.userId, deletedAsModerator)
        : deletedAsModerator
        ? MessageService.deleteMessageAsModerator(delPayload.message_id, clientSession.userId)
        : MessageService.deleteMessage(delPayload.message_id, clientSession.userId);

    if (success && chatId) {
        const memberIds = gatewayStore ? (await gatewayStore.members(chatId)).map(m=>m.user_id)
            : ChatService.getChatMemberIds(chatId);

        const frame = {
            type: 'chat:message_deleted',
            payload: {
                message_id: delPayload.message_id,
                chat_id: chatId,
            },
            timestamp: Date.now(),
        };

        PresenceService.broadcastToUsers(memberIds, frame);
    } else {
        sendError('DELETE_FAILED', 'Message could not be deleted');
    }

    return { clientSession, registeredClient };
}
