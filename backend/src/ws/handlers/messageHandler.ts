import { WebSocket } from 'ws';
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

    const memberIds = ChatService.getChatMemberIds(msgPayload.chat_id);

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
    for (const memberId of memberIds) {
        if (memberId === clientSession.userId) continue;
        if (BlockService.isBlocked(clientSession.userId, memberId)) {
            sendError('BLOCKED', 'Message cannot be delivered due to blocking');
            return { clientSession, registeredClient };
        }
    }

    const message = await MessageService.createMessage({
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
        if (memberId !== clientSession.userId && PresenceService.isUserOnline(memberId)) {
            MessageService.updateReceipt(message.id, memberId, 'DELIVERED');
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

    PresenceService.broadcastToUsers(memberIds, newMsgFrame, socket);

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
            PresenceService.broadcastTyping(message.chat_id, AI_BOT_USER_ID, memberIds, true);

            setTimeout(async () => {
                PresenceService.broadcastTyping(
                    message.chat_id,
                    AI_BOT_USER_ID,
                    memberIds,
                    false
                );
                try {
                    const history = await MessageService.getChatMessages(message.chat_id, 10);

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
                        Boolean(sourceChatId) &&
                        ChatService.isChatMember(sourceChatId!, clientSession.userId);

                    let contextMessages = history;
                    let contextUnreadable = false;

                    if (routed) {
                        contextMessages = await MessageService.getChatMessages(sourceChatId!, 10);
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
