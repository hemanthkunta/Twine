import { WebSocket } from 'ws';
import { gatewayStore } from '../../db/gatewayStore.js';
import { MessageService } from '../../services/message.service.js';
import { ChatService } from '../../services/chat.service.js';
import { PresenceService } from '../../services/presence.service.js';
import { ConnectedClient } from '../../services/presence.service.js';
import { WSReadReceiptPayload } from '../../types/protocol.js';
import { safeSend, createFrame } from './frameUtils.js';

export async function handleReadReceipt(
    socket: WebSocket,
    payload: WSReadReceiptPayload,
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

    const receiptPayload = payload;

    if (!receiptPayload.chat_id || !receiptPayload.message_id) {
        sendError('INVALID_PAYLOAD', 'chat_id and message_id are required');
        return { clientSession, registeredClient };
    }

    if (
        !clientSession ||
        (gatewayStore ? !await gatewayStore.isMember(receiptPayload.chat_id, clientSession.userId)
            : !ChatService.isChatMember(receiptPayload.chat_id, clientSession.userId))
    ) {
        sendError('FORBIDDEN', 'You are not a member of this chat');
        return { clientSession, registeredClient };
    }

    const message = gatewayStore ? (await gatewayStore.query(
        'SELECT chat_id FROM messages WHERE id=$1 AND chat_id=$2 AND is_deleted=0',
        [receiptPayload.message_id,receiptPayload.chat_id])).rows[0]
        : await MessageService.getMessageById(receiptPayload.message_id);

    if (!message || message.chat_id !== receiptPayload.chat_id) {
        sendError('INVALID_MESSAGE', 'Message does not belong to this chat');
        return { clientSession, registeredClient };
    }

    const { updated, chat_id } = gatewayStore ? {
        updated: (await gatewayStore.markRead(receiptPayload.chat_id,clientSession.userId,receiptPayload.message_id)).length > 0,
        chat_id: receiptPayload.chat_id,
    } : MessageService.updateReceipt(
        receiptPayload.message_id,
        clientSession?.userId ?? '',
        'READ'
    );
    if (updated && chat_id) {
        const memberIds = gatewayStore ? await gatewayStore.memberIds(chat_id) : ChatService.getChatMemberIds(chat_id);
        const updateFrame = createFrame('chat:receipt_update', {
            chat_id,
            message_id: receiptPayload.message_id,
            user_id: clientSession?.userId ?? '',
            status: 'READ',
            timestamp: new Date().toISOString(),
        });
        safeSend(socket, updateFrame);
        PresenceService.broadcastToUsers(memberIds, updateFrame, socket);
    }
    return { clientSession, registeredClient };
}
