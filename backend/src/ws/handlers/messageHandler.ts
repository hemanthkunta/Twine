import { WebSocket } from 'ws';
import { gatewayStore } from '../../db/gatewayStore.js';
import { submissionId } from '../../db/messageWrites.js';
import { db } from '../../db/index.js';
import { safeSend, createFrame } from './frameUtils.js';
import { notifyRemoteReplay, replayEnabled, requestReplay } from '../replay.js';
import { ChatService } from '../../services/chat.service.js';
import { MessageService } from '../../services/message.service.js';
import { PresenceService, ConnectedClient } from '../../services/presence.service.js';
import { BlockService } from '../../services/block.service.js';
import { AIService, AI_BOT_USER_ID, assistantPrompt, isAssistantTrigger } from '../../services/ai.service.js';
import {
    WSSendMessagePayload,
    WSMessageAckPayload,
    WSReceiptUpdatePayload,
} from '../../types/protocol.js';

export async function checkSendStatus(socket: WebSocket, user: string,
    ref: Pick<WSSendMessagePayload,'chat_id'|'temp_id'|'request_id'>, correlationId:string) {
    const id = submissionId(user,ref.chat_id,ref.temp_id,ref.request_id ?? '');
    const now = gatewayStore ? "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')" : "datetime('now')";
    const sql = `SELECT m.created_at, COALESCE((SELECT CASE MAX(CASE r.status
        WHEN 'READ' THEN 2 WHEN 'DELIVERED' THEN 1 ELSE 0 END)
        WHEN 2 THEN 'READ' WHEN 1 THEN 'DELIVERED' END
        FROM message_receipts r WHERE r.message_id=m.id AND r.user_id<>m.sender_id),'SENT') AS status
        FROM messages m JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=m.sender_id
        WHERE m.id=? AND m.chat_id=? AND m.sender_id=? AND m.is_deleted=0
        AND m.created_at>COALESCE(cm.cleared_at,'') AND (m.expires_at IS NULL OR m.expires_at>${now})`;
    const values = [id,ref.chat_id,user];
    let n = 0;
    const row = gatewayStore ? (await gatewayStore.query(sql.replaceAll('?',()=>'$'+ ++n),values)).rows[0]
        : db.prepare(sql).get(...values);
    const ids = {temp_id:ref.temp_id,chat_id:ref.chat_id};
    safeSend(socket,row ? createFrame('chat:message_ack',{...ids,message_id:id,created_at:row.created_at,
        status:row.status,reconciled:true},correlationId) : createFrame('chat:send_unconfirmed',ids,correlationId));
}

export async function handleSendMessage(
    socket: WebSocket,
    payload: WSSendMessagePayload,
    clientSession: { userId: string; deviceId?: string } | null,
    registeredClient: ConnectedClient | null,
    correlationId: string
): Promise<{
    clientSession: { userId: string; deviceId?: string } | null;
    registeredClient: ConnectedClient | null;
}> {
    const sendFrame = (type: string, payload: unknown) => {
        if (socket.readyState === WebSocket.OPEN) {
            const frame = {
                type,
                payload,
                correlation_id: correlationId,
                timestamp: Date.now(),
            };
            try {
                socket.send(JSON.stringify(frame));
            } catch (err) {
                // Socket closed between readyState check and send
                console.warn(
                    `[MessageHandler] sendFrame: Failed to send "${type}" (socket closed):`,
                    err instanceof Error ? err.message : String(err)
                );
            }
        }
    };

    const sendError = (code: string, message: string) => {
        sendFrame('error', { code, message });
    };

    // Every other handler rejects unauthenticated frames explicitly; without
    // this guard the membership check below would dereference a null session.
    if (!clientSession) {
        sendError('UNAUTHENTICATED', 'Must complete auth:handshake first');
        return { clientSession, registeredClient };
    }

    const msgPayload = payload;

    if (!msgPayload.chat_id) {
        sendError('INVALID_PAYLOAD', 'chat_id is required');
        return { clientSession, registeredClient };
    }

    // Authorization: sender must be allowed to send in the target chat.
    if (!await ChatService.isAllowedToSend(msgPayload.chat_id, clientSession.userId)) {
        sendError('FORBIDDEN', 'You are not allowed to send messages in this chat');
        return { clientSession, registeredClient };
    }

    const memberIds: string[] = gatewayStore
        ? (await gatewayStore.members(msgPayload.chat_id)).map(m => m.user_id)
        : ChatService.getChatMemberIds(msgPayload.chat_id);

    // The assistant's own conversation.
    //
    // The assistant is a service account: it has no device and no key
    // material on any client, so a conversation with it is spoken in the
    // clear and the server can read it — which is the only way it can
    // answer at all.
    const isAssistantChat = memberIds.includes(AI_BOT_USER_ID);

    // Whether the server can read this conversation.
    //
    // A sealed conversation stores its bodies as ciphertext and leaves the
    // text empty, so the server never sees what was said in it. The
    // assistant's answers are produced **by the server**, so it cannot
    // answer inside a sealed conversation — not because it would refuse,
    // but because anything it wrote there would be unreadable by the
    // clients. A question asked in a sealed conversation is routed to the
    // assistant's own conversation instead, and it is answered there.
    const chatIsSealed = await ChatService.isChatE2EE(msgPayload.chat_id);

    // The trigger, and the question inside it.
    //
    // The trigger used to be recognised in one place only — here — and only
    // when the text **started** with `@ai`. Both clients' "Ask Aether AI"
    // button inserted `🤖 @ai …`, which that test never matched, so the
    // button inserted a marker nothing answered. The rule is shared now
    // (`isAssistantTrigger`), and the clients ask the same question.
    const rawText = msgPayload.content || '';
    const hasAITrigger = isAssistantTrigger(rawText);
    const cleanPrompt = hasAITrigger ? assistantPrompt(rawText) : rawText;

    // Block check: verify if sender has blocked any recipient, or any recipient has blocked sender
    // For 1:1 chats, this checks the single peer. For groups, checks all members.
    const blocked = gatewayStore ? new Set(await gatewayStore.blockedIds(clientSession.userId,true)) : null;
    for (const memberId of memberIds) {
        if (memberId === clientSession.userId) continue;
        if (blocked ? blocked.has(memberId) : BlockService.isBlocked(clientSession.userId, memberId)) {
            sendError('BLOCKED', 'Message cannot be delivered due to blocking');
            return { clientSession, registeredClient };
        }
    }

    const offline = new Set<string>();
    if (replayEnabled()) {
        for (const member of memberIds) {
            if (member !== clientSession.userId && member !== AI_BOT_USER_ID &&
                !PresenceService.isUserOnline(member)) offline.add(member);
        }
    }
    const message = await MessageService.createMessage({
        offlineDelivery: {recipients:offline,tempId:msgPayload.temp_id,requestId:msgPayload.request_id},
        chatId: msgPayload.chat_id,
        senderId: clientSession.userId,
        // The trigger itself is not stored: the assistant is asked a
        // question, not shown a command. An empty remainder ("@ai" on its
        // own) keeps the original text, so the row is never empty.
        contentText: isAssistantChat && hasAITrigger ? cleanPrompt || rawText : rawText,
        type: msgPayload.type || 'TEXT',
        replyToMessageId: msgPayload.reply_to_id,
        ciphertextPayload: msgPayload.ciphertext_payload,
        mediaUrl: msgPayload.media_url,
        mediaMetadata: msgPayload.media_metadata,
    });

    // Record delivery for every online peer *before* the frame is built. Doing it
    // after broadcast meant chat:new_message shipped a stale `SENT` status, so the
    // recipient (and the sender's other devices) rendered the wrong tick state.
    const deliveredTo: string[] = [];
    for (const memberId of memberIds) {
        if (!offline.has(memberId) && memberId !== clientSession.userId && PresenceService.isUserOnline(memberId)) {
            if (gatewayStore) await gatewayStore.delivered(message.id,memberId);
            else MessageService.updateReceipt(message.id, memberId, 'DELIVERED');
            deliveredTo.push(memberId);
        }
    }
    if (deliveredTo.length > 0) {
        message.status = 'DELIVERED';
    } else {
        message.status = 'SENT';
    }

    // Acknowledge back to sender
    const ack: WSMessageAckPayload = {
        temp_id: msgPayload.temp_id,
        message_id: message.id,
        chat_id: message.chat_id,
        created_at: message.created_at,
        status: message.status,
    };
    sendFrame('chat:message_ack', ack);

    // Broadcast to chat members (excluding this specific socket, sending to all other sockets including other devices of the sender)
    // Ensure message has status field for consistency between ack and broadcast
    const messageForBroadcast = { ...message, status: message.status };
    const newMsgFrame = {
        type: 'chat:new_message',
        payload: { message: messageForBroadcast, chat_id: message.chat_id },
        timestamp: Date.now(),
    };

    PresenceService.broadcastToUsers(memberIds.filter(id => !offline.has(id)), newMsgFrame, socket);
    notifyRemoteReplay(offline);
    for (const id of offline) if (PresenceService.isUserOnline(id)) requestReplay(id);

    // Tell the sender (every device they are signed in on, not just this socket)
    // that the message reached an online peer.
    for (const memberId of deliveredTo) {
        const receiptPayload: WSReceiptUpdatePayload = {
            chat_id: message.chat_id,
            message_id: message.id,
            user_id: memberId,
            status: 'DELIVERED',
            timestamp: new Date().toISOString(),
        };
        PresenceService.broadcastToUsers([clientSession.userId], {
            type: 'chat:receipt_update',
            payload: receiptPayload,
            timestamp: Date.now(),
        });
    }

    // 🤖 The assistant answers.
    //
    // Two ways in:
    //
    //  - a question asked **in** the assistant's own conversation (any
    //    message there is addressed to it);
    //  - a question that carries the `@ai` trigger, asked in a conversation
    //    the server can read.
    //
    // A question asked in a conversation the server **cannot** read never
    // arrives here: the client routes it to the assistant's conversation
    // instead, with `assistant_source_chat_id` saying where it came from.
    // A trigger that *does* arrive in a sealed conversation — a client that
    // sent the plaintext instead of sealing it — is not answered there
    // either: the assistant would have nothing to read, and its answer
    // could not be opened by anybody.
    if (isAssistantChat || (hasAITrigger && !chatIsSealed)) {
        setTimeout(() => {
            // Send typing indicator from AI bot
            void PresenceService.broadcastTyping(message.chat_id, AI_BOT_USER_ID, memberIds, true)
                .catch(() => console.warn('Assistant typing notification unavailable'));

            setTimeout(async () => {
                void PresenceService.broadcastTyping(
                    message.chat_id,
                    AI_BOT_USER_ID,
                    memberIds,
                    false
                ).catch(() => console.warn('Assistant typing notification unavailable'));
                try {
                    const viewerId = clientSession.userId;
                    const history = (await MessageService.getChatMessagesPage(message.chat_id, 10, {viewerId})).messages;

                    // The conversation a **routed** question came from.
                    //
                    // The server does not take the client's word for it: the
                    // sender has to be a member of that conversation, and the
                    // server works out for itself whether it can read it. A
                    // conversation the server cannot read is reported as
                    // such, so the assistant says so instead of answering
                    // from nothing.
                    const sourceChatId = msgPayload.assistant_source_chat_id;
                    const routed =
                        sourceChatId && (gatewayStore
                            ? await gatewayStore.isMember(sourceChatId,viewerId)
                            : ChatService.isChatMember(sourceChatId,viewerId));

                    let contextMessages = history;
                    let contextUnreadable = false;

                    if (routed) {
                        contextMessages = (await MessageService.getChatMessagesPage(sourceChatId!, 10, {viewerId})).messages;
                        contextUnreadable =
                            (await ChatService.isChatE2EE(sourceChatId!)) ||
                            !AIService.hasReadableMessages(contextMessages);
                    } else {
                        // The question is not part of the thread it asks
                        // about. Summarising a conversation that ends with
                        // "summarize this conversation" reports the request
                        // back as one of its findings.
                        contextMessages = contextMessages.filter((m) => m.id !== message.id);
                    }

                    const botReplyText = AIService.generateBotResponse(
                        cleanPrompt,
                        contextMessages,
                        { contextUnreadable },
                    );

                    // The assistant writes through its own path: it is a
                    // service account with no roster seat, so it may answer
                    // in a conversation it is not a member of — but never in
                    // a sealed one, which `createAssistantMessage` refuses.
                    const botMessage = await MessageService.createAssistantMessage({
                        chatId: message.chat_id,
                        contentText: botReplyText,
                        replyToMessageId: message.id,
                    });
                    if (!botMessage) {
                        return;
                    }

                    const botFrame = {
                        type: 'chat:new_message',
                        payload: { message: botMessage, chat_id: message.chat_id },
                        timestamp: Date.now(),
                    };
                    PresenceService.broadcastToUsers(memberIds, botFrame);
                } catch (err) {
                    console.error('Failed to generate AI bot message:', err);
                }
            }, 1200);
        }, 400);
    }

    // Note: clientSession and registeredClient are unchanged in this handler
    return { clientSession, registeredClient };
}
