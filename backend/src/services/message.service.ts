import { messageWrites, submissionId, pushWrites } from '../db/messageWrites.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { readMessagePage } from '../db/messagePage.js';
import crypto from 'node:crypto';
import { db } from '../db/index.js';
import { BaseService } from './base.service.js';
import { ChatService } from './chat.service.js';
import { RedisService } from './redis.service.js';
import { PresenceService } from './presence.service.js';
import { LinkPreviewData } from './LinkPreviewService.js';
import { SignalProtocolService } from './signalProtocol.service.js';
import { DashboardEventService } from './dashboardEventService.js';
import { AI_BOT_USER_ID } from './ai.service.js';
import { PushNotificationService } from './push.service.js';
import {
    Message,
    MessageType,
    ReceiptStatus,
    UserSummary,
    Poll,
    PollOption,
    MediaMetadata,
    MessageSummary,
} from '../types/protocol.js';

interface RawMessageRow {
    id: string;
    chat_id: string;
    sender_id: string;
    reply_to_message_id: string | null;
    type: string;
    content_text: string;
    ciphertext_payload: string | null;
    media_url: string | null;
    media_metadata: string | null;
    is_pinned: number;
    is_edited: number;
    edit_timestamp: string | null;
    is_deleted: number;
    forwarded_from_message_id: string | null;
    forwarded_from_sender_id: string | null;
    expires_at: string | null;
    created_at: string;
}

interface MessageRowWithSender extends RawMessageRow {
    sender_username: string;
    sender_name: string;
    sender_avatar: string | null;
    sender_is_bot: number;
    /** SQLite's insertion order — the tie-break behind `created_at`. */
    rowid?: string;
}

/**
 * One page of a chat's history.
 *
 * `nextCursor` is an **opaque** token the client hands back to ask for the
 * page before this one. It is opaque on purpose: it encodes the ordering key
 * the server actually sorts by, and a client that understands it could build
 * a broken one.
 */
export interface MessagePage {
    messages: Message[];
    /** Is there anything older than the last message of this page? */
    hasMore: boolean;
    /** The cursor for the next (older) page, or `null` at the start of a chat. */
    nextCursor: string | null;
}

/**
 * Pre-computed lookups for formatting a batch of message rows.
 *
 * `formatMessageRow` normally issues its own lookups per row (receipts,
 * reactions, thread counts, reply targets, …). Loading the chat list formats
 * two messages per chat, so those per-row lookups became the dominant cost of
 * `GET /api/chats`. When a context is supplied, every lookup is performed
 * once for the whole batch instead of once per row.
 */
interface MessageFormatContext {
    isE2EE: Map<string, boolean>;
    receipts: Map<string, ReceiptStatus>;
    reactions: Map<string, Record<string, string[]>>;
    threadCounts: Map<string, number>;
    replyTargets: Map<string, MessageSummary>;
    forwardedSenders: Map<string, { id: string; display_name: string }>;
    views: Map<string, number>;
    polls: Map<string, Poll>;
}

/**
 * What a message is made of.
 *
 * The shape is shared by {@link MessageService.createMessage} (a person's
 * message) and {@link MessageService.createAssistantMessage} (the
 * assistant's reply), so both write the same kind of row.
 */
interface CreateMessageParams {
    /** Internal gateway routing only. Never populated from a client payload. */
    offlineDelivery?: { recipients: ReadonlySet<string>; tempId: string; requestId?:string };
    chatId: string;
    senderId: string;
    contentText: string;
    type?: MessageType;
    replyToMessageId?: string;
    ciphertextPayload?: string;
    mediaUrl?: string;
    poll?: Poll;
    mediaMetadata?: {
        width?: number;
        height?: number;
        duration?: number;
        size?: number;
        blurhash?: string;
        mime_type?: string;
        file_name?: string;
        waveform?: number[];
        pollId?: string;
    };
    /** Set (with forwardedFromSenderId unless attribution is hidden) when
     *  this message is a forward of another message. Internal — populated
     *  by forwardMessage, not by client sends. */
    forwardedFromMessageId?: string;
    forwardedFromSenderId?: string;
    /** Disappearing-message TTL in seconds. When omitted (or undefined),
     *  the chat's `disappearing_ttl_seconds` default applies; an explicit
     *  0 forces a persistent message. */
    ttlSeconds?: number;
    /** Internal sweep only. Commit the send and schedule together. */
    scheduleId?: string;
}

export class MessageService {
    static async createMessage(params: CreateMessageParams): Promise<Message> {
        return this.insertMessage(params, { requireMembership: true });
    }

    /**
     * The assistant's reply.
     *
     * The assistant is a **service account**: it has no device, no password
     * and no key material on any client. It answers in the conversation it
     * was asked in, so its reply has to be able to land in a conversation it
     * is not a member of — the group somebody asked the question in. The
     * membership rule exists to stop a *person* posting into somebody else's
     * conversation; the assistant has no such power, because it can only
     * answer a question that was asked by a member of that conversation.
     *
     * The bot is deliberately **not** given a roster seat: a seat would
     * change the member count of every conversation it answered in, and it
     * would have to be taken away again when it left.
     *
     * A **sealed** conversation is refused outright (`null`): the assistant
     * holds no private key, so a reply it could write there would be stored
     * in a form no client could open. A question asked in a sealed
     * conversation is routed to the assistant's own conversation instead.
     */
    static async createAssistantMessage(params: {
        chatId: string;
        contentText: string;
        replyToMessageId?: string;
    }): Promise<Message | null> {
        if (await ChatService.isChatE2EE(params.chatId)) {
            return null;
        }
        return this.insertMessage(
            {
                chatId: params.chatId,
                senderId: AI_BOT_USER_ID,
                contentText: params.contentText,
                type: 'TEXT',
                replyToMessageId: params.replyToMessageId,
            },
            { requireMembership: false }
        );
    }

    /**
     * The write both message paths share.
     *
     * `requireMembership` is the difference between a person's message and
     * the assistant's reply. It is `false` on exactly one path, and that
     * path fixes the sender to the assistant account itself.
     */
    private static async insertMessage(
        params: CreateMessageParams,
        options: { requireMembership: boolean }
    ): Promise<Message> {
        // Enforce chat membership authorization
        //
        // The assistant's reply is the one exception, and it reaches this
        // point only through `createAssistantMessage`, which fixes the
        // sender to the assistant account.
        if (options.requireMembership) {
            if (!gatewayStore && !ChatService.isChatMember(params.chatId, params.senderId)) {
                throw new Error(
                    `User ${params.senderId} is not authorized to send messages in chat ${params.chatId}`
                );
            }
            if (!await ChatService.isAllowedToSend(params.chatId, params.senderId)) {
                throw new Error('You are not allowed to send messages in this chat');
            }
        }

        // Enforce maximum payload text limit (10,000 characters)
        if (params.contentText && params.contentText.length > 10000) {
            throw new Error('Message text exceeds maximum allowed limit of 10,000 characters');
        }

        // Check if chat is E2E-enabled and encrypt content if needed
        // If ciphertext_payload is already provided (client-side encryption), preserve it
        let contentToStore = params.contentText;
        let ciphertextToStore = params.ciphertextPayload;
        const isE2EE = await ChatService.isChatE2EE(params.chatId);
        if (isE2EE) {
            // If client already provided encrypted content, use it as-is
            if (params.ciphertextPayload) {
                // Client did the encryption - preserve their work
                contentToStore = ''; // Keep content empty as client sent it
                ciphertextToStore = params.ciphertextPayload;
            } else if (params.type === 'POLL' && params.poll) {
                // The structured poll already holds the question. Never feed a
                // duplicate preview through the server's legacy Signal store.
                contentToStore = '';
            } else if (params.contentText) {
                // Server needs to encrypt (e.g., bot messages, system messages)
                contentToStore = await SignalProtocolService.encryptMessage(
                    params.senderId,
                    params.chatId, // Using chatId as recipient identifier for simplicity
                    params.contentText
                );
            }
        }

        const msgId = params.offlineDelivery?.requestId !== undefined
            ? submissionId(params.senderId,params.chatId,params.offlineDelivery.tempId,params.offlineDelivery.requestId)
            : `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const msgType = params.type || 'TEXT';
        const metadataStr = params.mediaMetadata ? JSON.stringify(params.mediaMetadata) : null;

        // Disappearing messages: resolve the effective TTL (per-message
        // override, else the chat default), then stamp expires_at. The sweep
        // in server.ts hard-deletes rows past this timestamp.
        const ttl = params.ttlSeconds ?? (gatewayStore ? 0 : ChatService.getDisappearingTtl(params.chatId));
        const expiresAt = gatewayStore ? await gatewayStore.expiration(params.chatId, params.ttlSeconds) :
            ttl > 0
                ? new Date(Date.now() + Math.min(ttl, 31536000) * 1000)
                      .toISOString()
                      .replace('T', ' ')
                      .slice(0, 19)
                : null;

        const write = {
            poll: params.poll,
            id: msgId, chatId: params.chatId, senderId: params.senderId,
            receiptId: 'rcpt_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16),
            replyTo: params.replyToMessageId || null, type: msgType,
            content: contentToStore, ciphertext: ciphertextToStore || null,
            mediaUrl: params.mediaUrl || null, metadata: metadataStr,
            forwardedMessage: params.forwardedFromMessageId || null,
            forwardedSender: params.forwardedFromSenderId || null, expiresAt,
        };
        if (gatewayStore) {
            await gatewayStore.save(write, params.offlineDelivery?.recipients ?? new Set<string>(),
                params.offlineDelivery?.tempId ?? msgId,params.scheduleId);
            const saved = await gatewayStore.load(msgId);
            if (!saved) throw new Error('Committed message unavailable');
            if (process.env.TWINE_DURABLE_PUSH !== '1')
                void PushNotificationService.notifyOfflineMessage(params.chatId,params.senderId,msgId);
            return this.formatMessageRow(saved, await this.buildFormatContext([saved], gatewayStore));
        }
        const writes = messageWrites('sqlite', write);
        db.transaction(conn => {
            for (const { sql, values } of writes) conn.prepare(sql).run(...values);
            if (process.env.TWINE_DURABLE_PUSH === '1') {
                for (const job of pushWrites('sqlite',msgId)) conn.prepare(job.sql).run(...job.values);
            }
            if (params.scheduleId) {
                const result = conn.prepare(`UPDATE scheduled_messages SET sent_message_id=?
                    WHERE id=? AND chat_id=? AND sender_id=? AND sent_message_id IS NULL`)
                    .run(msgId,params.scheduleId,params.chatId,params.senderId);
                if (!result.changes) throw Error('Schedule no longer pending');
            }
            if (params.offlineDelivery?.recipients.size) {
                const enqueue = conn.prepare(`INSERT INTO outbox_queue
                    (id,chat_id,sender_id,recipient_user_id,message_id,temp_id,payload_json)
                    SELECT ?,chat_id,?,user_id,?,?,json_object('membership',id)
                    FROM chat_members WHERE chat_id=? AND user_id=?`);
                for (const recipient of params.offlineDelivery.recipients) {
                    enqueue.run('replay_' + crypto.randomUUID(), params.senderId, msgId,
                        params.offlineDelivery.tempId, params.chatId, recipient);
                }
            }
        }, true);

        // Emit dashboard event for message sent
        DashboardEventService.emitMessageFlowMetricsUpdate({
            event: 'message_sent',
            chatId: params.chatId,
            senderId: params.senderId,
            timestamp: new Date().toISOString()
        });

        const message = (await this.getMessageById(msgId))!;
        if (process.env.TWINE_DURABLE_PUSH !== '1')
            void PushNotificationService.notifyOfflineMessage(message.chat_id, message.sender_id, message.id);
        return message;
    }

    static async getMessageById(id: string): Promise<Message | null> {
        if (gatewayStore) {
            const saved = await gatewayStore.load(id);
            return saved ? this.formatMessageRow(saved, await this.buildFormatContext([saved], gatewayStore)) : null;
        }
        const row = BaseService.queryOne<MessageRowWithSender>(
            `
      SELECT m.*, u.username as sender_username, u.display_name as sender_name, u.avatar_url as sender_avatar, u.is_bot as sender_is_bot
      FROM messages m
      JOIN visible_profiles u ON m.sender_id = u.id
      WHERE m.id = ?
    `,
            [id]
        );

        if (!row) return null;
        return await this.formatMessageRow(row);
    }

    /**
     * Load a chat's messages.
     *
     * @param viewerId When supplied, messages the viewer has cleared from their
     *   own history are omitted. Callers that intentionally read the raw shared
     *   history instead of one member's view (such as the AI bot's context)
     *   simply omit it.
     */
    static async getChatMessages(
        chatId: string,
        limit = 50,
        beforeCreatedAt?: string,
        viewerId?: string
    ): Promise<Message[]> {
        let query = `
      SELECT m.*, u.username as sender_username, u.display_name as sender_name, u.avatar_url as sender_avatar, u.is_bot as sender_is_bot
      FROM messages m
      JOIN visible_profiles u ON m.sender_id = u.id
      WHERE m.chat_id = ? AND m.is_deleted = 0
      -- Belt-and-braces: the sweep hard-deletes expired messages, but a
      -- request can race it, so expired rows must never be served.
      AND (m.expires_at IS NULL OR m.expires_at > datetime('now'))
    `;
        const params: (string | number)[] = [chatId];

        // Hide messages this member cleared from their own history.
        if (viewerId) {
            query += ` AND ${ChatService.NOT_CLEARED_PREDICATE}`;
            params.push(viewerId);
        }

        if (beforeCreatedAt) {
            query += ` AND m.created_at < ?`;
            params.push(beforeCreatedAt);
        }

        // `limit` selects the most recent page, not the first one ever written:
        // ASC + LIMIT returns the oldest N rows, so in any chat longer than one
        // page the newest messages would never be reachable (the client has no
        // pagination UI). Take the newest rows, then flip them back into
        // chronological order for rendering.
        query += ` ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`;
        params.push(limit);

        const rows = BaseService.query<MessageRowWithSender>(query, params);
        rows.reverse();

        const messages: Message[] = [];
        for (const r of rows) {
            messages.push(await this.formatMessageRow(r));
        }
        return messages;
    }

    /**
     * One page of a chat's history, oldest → newest, with a cursor for the
     * page before it.
     *
     * This is the paging counterpart of `getChatMessages`, which keeps
     * returning the newest N messages and is used by the AI routes and the
     * chat-list preview.
     *
     * `options.cursor` is the exact cursor (`created_at` **and** `rowid`).
     * `options.before` is the legacy cursor — a bare `created_at` — which
     * cannot page exactly, because `created_at` has second resolution: a chat
     * that sent three messages in the same second has three rows with the same
     * stamp, and a `created_at`-only comparison skips or repeats them. It is
     * kept for callers that still send it; the clients use `cursor`.
     */
    static async getChatMessagesPage(
        chatId: string,
        limit = 50,
        options: { cursor?: string | null; before?: string | null; viewerId?: string } = {}
    ): Promise<MessagePage> {
        const { rows, hasMore, nextCursor } = await readMessagePage<MessageRowWithSender & {rowid:string}>(gatewayStore ?? {
            engine: 'sqlite',
            all: (sql, params) => BaseService.query<MessageRowWithSender & { rowid: string }>(sql, params)
        }, chatId, limit, options);

        const context = gatewayStore ? await this.buildFormatContext(rows, gatewayStore) : undefined;
        const messages: Message[] = [];
        for (const r of rows) {
            messages.push(await this.formatMessageRow(r, context));
        }
        return { messages, hasMore, nextCursor };
    }

    static async editSealedMessage(id: string, sender: string, previous: string, next: string) {
        if (!previous || !next.trim() || next === previous) return null;
        const changed = gatewayStore
            ? (await gatewayStore.query(`UPDATE messages m SET content_text='', ciphertext_payload=$4,
                is_edited=1, edit_timestamp=to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')
                FROM chat_members cm WHERE m.id=$1 AND m.sender_id=$2 AND m.ciphertext_payload=$3
                AND cm.chat_id=m.chat_id AND cm.user_id=$2 AND m.is_deleted=0 AND m.type='TEXT'
                AND (m.expires_at IS NULL OR m.expires_at::timestamp > clock_timestamp() AT TIME ZONE 'UTC')`,
                [id,sender,previous,next])).rowCount
            : db.prepare(`UPDATE messages SET content_text='', ciphertext_payload=?, is_edited=1,
                edit_timestamp=datetime('now') WHERE id=? AND sender_id=? AND ciphertext_payload=?
                AND is_deleted=0 AND type='TEXT' AND (expires_at IS NULL OR datetime(expires_at)>datetime('now'))
                AND EXISTS (SELECT 1 FROM chat_members WHERE chat_id=messages.chat_id AND user_id=?)`)
                .run(next,id,sender,previous,sender).changes;
        return changed === 1 ? this.getMessageById(id) : null;
    }

    static async editMessage(
        messageId: string,
        senderId: string,
        newText: string
    ): Promise<Message | null> {
        if (gatewayStore) {
            if (!await gatewayStore.edit(messageId, senderId, newText)) return null;
            return this.getMessageById(messageId);
        }
        const msg = db
            .prepare(
                `
            SELECT sender_id, chat_id, is_deleted
            FROM messages
            WHERE id = ?
            `
            )
            .get(messageId) as
            | {
                  sender_id: string;
                  chat_id: string;
                  is_deleted: number;
              }
            | undefined;

        if (!msg) {
            throw new Error('Message not found');
        }

        if (msg.is_deleted) {
            throw new Error('Cannot edit a deleted message');
        }

        if (!ChatService.isChatMember(msg.chat_id, senderId)) {
            throw new Error('You are not a member of this chat');
        }

        if (msg.sender_id !== senderId) {
            throw new Error('Not authorized to edit this message');
        }

        const result = BaseService.execute(
            `
            UPDATE messages
            SET content_text = ?,
                is_edited = 1,
                edit_timestamp = datetime('now')
            WHERE id = ?
              AND sender_id = ?
              AND is_deleted = 0
              AND ciphertext_payload IS NULL
              AND (expires_at IS NULL OR datetime(expires_at)>datetime('now'))
        `,
            [newText, messageId, senderId]
        );

        if (result.changes === 0) {
            throw new Error('Message could not be edited');
        }

        // Emit dashboard event for message edited
        DashboardEventService.emitMessageFlowMetricsUpdate({
            event: 'message_edited',
            messageId: messageId,
            senderId: senderId,
            timestamp: new Date().toISOString()
        });

        return await this.getMessageById(messageId);
    }

    static deleteMessage(messageId: string, userId: string): { success: boolean; chatId: string } {
        const msg = BaseService.queryOne<{
            chat_id: string;
            sender_id: string;
            is_deleted: number;
        }>(
            `
      SELECT chat_id, sender_id, is_deleted
      FROM messages
      WHERE id = ?
      `,
            [messageId]
        );

        if (!msg) {
            throw new Error('Message not found');
        }

        if (msg.is_deleted) {
            return {
                success: true,
                chatId: msg.chat_id,
            };
        }

        if (msg.sender_id !== userId) {
            throw new Error('Not authorized to delete this message');
        }

        BaseService.execute(
            `
      UPDATE messages
      SET is_deleted = 1
      WHERE id = ?
        AND sender_id = ?
        AND is_deleted = 0
      `,
            [messageId, userId]
        );

        // Emit dashboard event for message deleted
        DashboardEventService.emitMessageFlowMetricsUpdate({
            event: 'message_deleted',
            messageId: messageId,
            userId: userId,
            timestamp: new Date().toISOString()
        });

        return {
            success: true,
            chatId: msg.chat_id,
        };
    }

    /**
     * Delete a message as a **moderator**.
     *
     * The sender may delete their own message (`deleteMessage`); an owner or
     * an admin of the chat may remove anybody's. The authorization is the
     * caller's job — the WebSocket handler asks `ChatAdminService.requireAdmin`
     * first — so the two rules cannot drift apart, and this method only
     * performs the write.
     *
     * The row is flagged exactly like a self-deletion: `is_deleted = 1`, and
     * every read path already skips a deleted message (the history, the
     * search and the analytics all filter on `is_deleted = 0`).
     */
    static deleteMessageAsModerator(
        messageId: string,
        actorId: string
    ): { success: boolean; chatId: string } {
        const msg = BaseService.queryOne<{
            chat_id: string;
            is_deleted: number;
        }>(
            `
      SELECT chat_id, is_deleted
      FROM messages
      WHERE id = ?
      `,
            [messageId]
        );

        if (!msg) {
            throw new Error('Message not found');
        }

        if (msg.is_deleted) {
            return {
                success: true,
                chatId: msg.chat_id,
            };
        }

        BaseService.execute(
            `
      UPDATE messages
      SET is_deleted = 1
      WHERE id = ?
        AND is_deleted = 0
      `,
            [messageId]
        );

        DashboardEventService.emitMessageFlowMetricsUpdate({
            event: 'message_deleted',
            messageId: messageId,
            userId: actorId,
            timestamp: new Date().toISOString()
        });

        return {
            success: true,
            chatId: msg.chat_id,
        };
    }

    static async toggleReaction(messageId: string, userId: string, emoji: string) {
        if (typeof emoji !== 'string' || !emoji.trim() || emoji.length > 64 ||
            Object.hasOwn(Object.prototype, emoji)) throw Error('Invalid reaction');
        const id = 're_' + crypto.randomUUID();
        const result = gatewayStore ? await gatewayStore.adminTransaction(async query => {
            const [message] = await query(`SELECT m.chat_id FROM messages m
                JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=$2
                WHERE m.id=$1 AND m.is_deleted=0
                AND (m.expires_at IS NULL OR m.expires_at::timestamptz>now())
                FOR UPDATE OF m,cm`, [messageId,userId]);
            if (!message) throw Error('Message unavailable');
            const removed = await query(`DELETE FROM message_reactions
                WHERE message_id=$1 AND user_id=$2 AND emoji=$3 RETURNING id`, [messageId,userId,emoji]);
            if (!removed.length) await query(`INSERT INTO message_reactions(id,message_id,user_id,emoji,created_at)
                VALUES ($1,$2,$3,$4,$5)`, [id,messageId,userId,emoji,new Date().toISOString()]);
            const rows = await query('SELECT emoji,user_id FROM message_reactions WHERE message_id=$1',[messageId]);
            return { chatId: message.chat_id as string, removed: !!removed.length, rows };
        }) : BaseService.transaction(conn => {
            const message = conn.prepare(`SELECT m.chat_id FROM messages m
                JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=?
                WHERE m.id=? AND m.is_deleted=0
                AND (m.expires_at IS NULL OR datetime(m.expires_at)>datetime('now'))`).get(userId,messageId);
            if (!message) throw Error('Message unavailable');
            const removed = conn.prepare(`DELETE FROM message_reactions
                WHERE message_id=? AND user_id=? AND emoji=?`).run(messageId,userId,emoji).changes;
            if (!removed) conn.prepare('INSERT INTO message_reactions(id,message_id,user_id,emoji) VALUES (?,?,?,?)')
                .run(id,messageId,userId,emoji);
            const rows = conn.prepare('SELECT emoji,user_id FROM message_reactions WHERE message_id=?').all(messageId);
            return {chatId: message.chat_id as string, removed: !!removed, rows};
        }, true);
        DashboardEventService.emitMessageFlowMetricsUpdate({
            event: result.removed ? 'reaction_removed' : 'reaction_added',
            messageId, userId, emoji, timestamp: new Date().toISOString()
        });
        const reactions: Record<string, string[]> = Object.create(null);
        for (const row of result.rows) (reactions[String(row.emoji)] ??= []).push(String(row.user_id));
        return {chatId: result.chatId, reactions};
    }

    static getMessageReactions(messageId: string): Record<string, string[]> {
        const rows = BaseService.query(
            `
      SELECT emoji, user_id FROM message_reactions WHERE message_id = ?
    `,
            [messageId]
        ) as { emoji: string; user_id: string }[];

        const result: Record<string, string[]> = Object.create(null);
        for (const r of rows) {
            if (!result[r.emoji]) result[r.emoji] = [];
            result[r.emoji].push(r.user_id);
        }
        return result;
    }

    /**
     * Forward a message into one or more target chats (with or without
     * attribution). Each forward is a normal new message authored by the
     * forwarding user; forwarded_from_* columns link it back to the source.
     */
    static async forwardMessage(params: {
        userId: string;
        messageId: string;
        targetChatIds: string[];
        hideAttribution?: boolean;
        destinationPayloads?: Record<string, string>;
    }): Promise<Message[]> {
        const { userId, messageId, targetChatIds, hideAttribution } = params;

        if (!Array.isArray(targetChatIds) || targetChatIds.length === 0) {
            throw new Error('targetChatIds must be a non-empty array');
        }
        if (targetChatIds.length > 100) {
            throw new Error('Cannot forward to more than 100 chats at once');
        }

        const sourceSql = `SELECT m.* FROM messages m
            JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=?
            WHERE m.id=? AND m.is_deleted=0 AND m.created_at > COALESCE(cm.cleared_at,'')
              AND (m.expires_at IS NULL OR m.expires_at > ${gatewayStore
                  ? "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')"
                  : "datetime('now')"})`;
        const source: RawMessageRow | undefined = gatewayStore
            ? (await gatewayStore.query(sourceSql.replace('?','$1').replace('?','$2'),[userId,messageId])).rows[0]
            : BaseService.queryOne<RawMessageRow>(sourceSql,[userId,messageId]) ?? undefined;
        if (!source) {
            throw new Error('Message not found');
        }

        const targets = [...new Set(targetChatIds)];
        // Validate every destination before creating any copies.
        for (const targetChatId of targets) {
            if (typeof targetChatId !== 'string') throw new Error('Invalid target chat');
            if (gatewayStore ? !await gatewayStore.isMember(targetChatId,userId) : !ChatService.isChatMember(targetChatId, userId)) {
                throw new Error(`You are not a member of chat ${targetChatId}`);
            }
            if (!await ChatService.isAllowedToSend(targetChatId, userId)) {
                throw new Error('You are not allowed to send messages in this chat');
            }
            const payload = params.destinationPayloads?.[targetChatId];
            if (payload !== undefined && (typeof payload !== 'string' || !payload || payload.length > 1000000)) {
                throw new Error('Invalid destination ciphertext');
            }
            if (source.ciphertext_payload && (!payload || payload === source.ciphertext_payload)) {
                throw new Error('Encrypted forwards require fresh destination ciphertext');
            }
        }

        const created: Message[] = [];
        for (const targetChatId of targets) {
            const msg = await this.createMessage({
                chatId: targetChatId,
                senderId: userId,
                contentText: params.destinationPayloads?.[targetChatId] ? '' : source.content_text || '',
                type: source.type as MessageType,
                ciphertextPayload: params.destinationPayloads?.[targetChatId],
                mediaUrl: source.media_url || undefined,
                mediaMetadata: source.media_metadata ? JSON.parse(source.media_metadata) : undefined,
                forwardedFromMessageId: source.id,
                forwardedFromSenderId: hideAttribution ? undefined : source.sender_id,
            });
            created.push(msg);

            // Fan out exactly like a normal send: recipients receive
            // chat:new_message with the forwardedFrom field populated.
            const memberIds = gatewayStore ? await gatewayStore.memberIds(targetChatId) : ChatService.getChatMemberIds(targetChatId);
            for (const memberId of memberIds) {
                if (memberId !== userId && PresenceService.isUserOnline(memberId)) {
                    if (gatewayStore) await gatewayStore.delivered(msg.id, memberId);
                    else this.updateReceipt(msg.id, memberId, 'DELIVERED');
                    msg.status = 'DELIVERED';
                }
            }
            PresenceService.broadcastToUsers(memberIds, {
                type: 'chat:new_message',
                payload: { message: msg, chat_id: msg.chat_id },
                timestamp: Date.now(),
            });
        }

        return created;
    }

    static async searchMessages(
        userId: string,
        params: {
            query: string;
            senderId?: string;
            startDate?: string;
            endDate?: string;
            messageType?: string;
            chatId?: string;
        }
    ): Promise<Message[]> {
        const { query, senderId, startDate, endDate, messageType, chatId } = params;
        const trimmedQuery = query.trim();

        // Build query dynamically. The chat_members join is already scoped to the
        // requesting user, so history they cleared must not surface in search
        // results either.
        let sql = `
              SELECT m.*, u.username as sender_username, u.display_name as sender_name, u.avatar_url as sender_avatar, u.is_bot as sender_is_bot
              FROM messages m
              JOIN visible_profiles u ON m.sender_id = u.id
              JOIN chat_members cm ON m.chat_id = cm.chat_id AND cm.user_id = ?
              WHERE m.is_deleted = 0
                AND (m.ciphertext_payload IS NULL OR m.ciphertext_payload = '')
                AND (m.expires_at IS NULL OR m.expires_at > ${gatewayStore ? "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')" : "datetime('now')"})
                AND m.created_at > COALESCE(cm.cleared_at, '')
          `;

        const paramsArray: string[] = [userId];

        // True full-text search via the FTS5 mirror table. Each token is
        // double-quoted (escaping inner quotes) so user input can never break
        // the MATCH syntax; tokens are OR-ed like the old LIKE behaviour
        // matched any substring. Falls back to LIKE only if the FTS query
        // itself throws (e.g. mirror table missing on a very old database).
        let useFts = !gatewayStore && trimmedQuery !== '';
        if (gatewayStore && trimmedQuery) {
            sql += " AND to_tsvector('simple',coalesce(m.content_text,'')) @@ plainto_tsquery('simple',?)";
            paramsArray.push(trimmedQuery);
        }
        let ftsMatch = '';
        if (useFts) {
            ftsMatch = trimmedQuery
                .split(/\s+/)
                .filter(Boolean)
                .map((token) => `"${token.replace(/"/g, '""')}"`)
                .join(' OR ');
            sql += ` AND m.id IN (SELECT message_id FROM messages_fts WHERE messages_fts MATCH ?)`;
            paramsArray.push(ftsMatch);
        }

        const pushFiltersAndRun = async (): Promise<MessageRowWithSender[]> => {
            let filteredSql = sql;
            const allParams = [...paramsArray];

            if (senderId) {
                filteredSql += ` AND m.sender_id = ?`;
                allParams.push(senderId);
            }

            if (startDate) {
                filteredSql += ` AND m.created_at >= ?`;
                allParams.push(startDate);
            }

            if (endDate) {
                filteredSql += ` AND m.created_at <= ?`;
                allParams.push(endDate);
            }

            if (messageType) {
                filteredSql += ` AND m.type = ?`;
                allParams.push(messageType);
            }

            if (chatId) {
                filteredSql += ` AND m.chat_id = ?`;
                allParams.push(chatId);
            }

            filteredSql += ` ORDER BY m.created_at DESC LIMIT 30`;
            if (gatewayStore) {
                let index = 0;
                return (await gatewayStore.query(filteredSql.replaceAll('?',()=>'$'+ ++index),allParams)).rows;
            }
            return BaseService.query(filteredSql, allParams) as MessageRowWithSender[];
        };

        let rows: MessageRowWithSender[];
        try {
            rows = await pushFiltersAndRun();
        } catch (err) {
            if (!useFts) throw err;
            // Defensive fallback to the pre-FTS LIKE semantics.
            useFts = false;
            sql = sql.replace(
                ` AND m.id IN (SELECT message_id FROM messages_fts WHERE messages_fts MATCH ?)`,
                ` AND LOWER(m.content_text) LIKE ?`
            );
            paramsArray[paramsArray.length - 1] = `%${trimmedQuery.toLowerCase()}%`;
            rows = await pushFiltersAndRun();
        }

        const context = gatewayStore ? await this.buildFormatContext(rows,gatewayStore) : undefined;
        return Promise.all(rows.map((r) => this.formatMessageRow(r,context)));
    }

    static updateReceipt(
        messageId: string,
        userId: string,
        status: ReceiptStatus
    ): { updated: boolean; chat_id: string } {
        const msg = BaseService.queryOne<{ chat_id: string }>(
            'SELECT chat_id FROM messages WHERE id = ?',
            [messageId]
        );
        if (!msg) return { updated: false, chat_id: '' };

        const existing = BaseService.queryOne(
            `
      SELECT * FROM message_receipts WHERE message_id = ? AND user_id = ?
    `,
            [messageId, userId]
        ) as any;

        if (existing) {
            const weight: Record<ReceiptStatus, number> = {
                QUEUED: 0,
                SENT: 1,
                DELIVERED: 2,
                READ: 3,
                FAILED: -1,
            };
            if (weight[status] > (weight[existing.status as ReceiptStatus] || 0)) {
                BaseService.execute(
                    `
            UPDATE message_receipts SET status = ?, timestamp = datetime('now')
            WHERE id = ?
          `,
                    [status, existing.id]
                );
                return { updated: true, chat_id: msg.chat_id };
            }
            return { updated: false, chat_id: msg.chat_id };
        }

        const rcptId = `rcpt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        BaseService.execute(
            `
      INSERT INTO message_receipts (id, message_id, user_id, status)
      VALUES (?, ?, ?, ?)
    `,
            [rcptId, messageId, userId, status]
        );

        return { updated: true, chat_id: msg.chat_id };
    }

    static markChatMessagesAsRead(chatId: string, userId: string): string[] {
        const unreadMessages = BaseService.query<{ id: string }>(
            `
      SELECT m.id FROM messages m
      WHERE m.chat_id = ? AND m.sender_id != ?
      AND m.is_deleted = 0 AND (m.expires_at IS NULL OR m.expires_at > datetime('now'))
      AND ${ChatService.NOT_CLEARED_PREDICATE}
      AND NOT EXISTS (
        SELECT 1 FROM message_receipts mr
        WHERE mr.message_id = m.id AND mr.user_id = ? AND mr.status = 'READ'
      )
    `,
            [chatId, userId, userId, userId]
        );

        for (const { id } of unreadMessages) {
            this.updateReceipt(id, userId, 'READ');
        }

        return unreadMessages.map((m) => m.id);
    }

    // Using Redis-backed storage instead of in-memory maps

    static async createPoll(params: {
        chatId: string;
        senderId: string;
        question: string;
        options: string[];
        isAnonymous?: boolean;
        isQuiz?: boolean;
        correctOptionId?: string;
        correctOptionIndex?: number;
        explanation?: string;
    }): Promise<Message> {
        if (!await ChatService.isAllowedToSend(params.chatId, params.senderId)) {
            throw new Error('You are not allowed to send messages in this chat');
        }
        const pollId = `poll_${crypto.randomUUID().slice(0, 12)}`;
        const pollOptions: PollOption[] = params.options.map((optText, idx) => ({
            id: `opt_${idx}_${crypto.randomUUID().slice(0, 6)}`,
            text: optText,
            vote_count: 0,
            voter_ids: [],
        }));

        const correctOptionId =
            typeof params.correctOptionIndex === 'number'
                ? pollOptions[params.correctOptionIndex]?.id
                : params.correctOptionId;

        const poll: Poll = {
            id: pollId,
            question: params.question,
            options: pollOptions,
            is_anonymous: Boolean(params.isAnonymous),
            is_quiz: Boolean(params.isQuiz),
            correct_option_id: correctOptionId,
            explanation: params.explanation,
            total_votes: 0,
            closed: false,
        };

        const msg = await this.createMessage({
            chatId: params.chatId,
            senderId: params.senderId,
            contentText: `📊 Poll: ${params.question}`,
            type: 'POLL', poll,
            mediaMetadata: { pollId },
        });

        // Emit dashboard event for poll created
        DashboardEventService.emitMessageFlowMetricsUpdate({
            event: 'poll_created',
            pollId: pollId,
            chatId: params.chatId,
            senderId: params.senderId,
            question: params.question,
            optionsCount: params.options.length,
            timestamp: new Date().toISOString()
        });

        msg.poll = poll;
        return msg;
    }

    static async votePoll(pollId: string, optionId: string, userId: string): Promise<Poll | null> {

        const poll = await this.getPoll(pollId);

        if (!poll || poll.closed) {
            return null;
        }

        if (gatewayStore) {
            if (!poll.options.some(option => option.id === optionId)) throw Error('Poll option not found');
            await gatewayStore.vote(pollId,optionId,userId);
            return this.getPoll(pollId);
        }
        // Locate the message containing this poll.
        const message = BaseService.queryOne<{ chat_id: string }>(
            `
            SELECT chat_id
            FROM messages
            WHERE type = 'POLL'
              AND media_metadata LIKE ?
            LIMIT 1
        `,
            [`%\"pollId\":\"${pollId}\"%`]
        );

        if (!message) {
            throw new Error('Poll message not found');
        }

        // Only members of the poll's chat may vote.
        if (!ChatService.isChatMember(message.chat_id, userId)) {
            throw new Error('You are not a member of this chat');
        }

        const targetOpt = poll.options.find((option: PollOption) => option.id === optionId);

        if (!targetOpt) {
            throw new Error('Poll option not found');
        }

        db.transaction(conn => {
            conn.prepare(`INSERT INTO poll_votes(poll_id,option_id,user_id) VALUES (?,?,?)
                ON CONFLICT(poll_id,user_id) DO UPDATE SET option_id=excluded.option_id`)
                .run(pollId,optionId,userId);
            conn.prepare('UPDATE polls SET total_votes=(SELECT COUNT(*) FROM poll_votes WHERE poll_id=?) WHERE id=?')
                .run(pollId,pollId);
        },true);
        return this.getPoll(pollId);
    }

    static async getPoll(pollId: string, store = gatewayStore): Promise<Poll | null> {
        const pollRow = store ? (await store.query('SELECT * FROM polls WHERE id=$1',[pollId])).rows[0] : db
            .prepare(
                `
            SELECT id, question, is_anonymous, is_quiz, correct_option_id, explanation, closed
            FROM polls
            WHERE id = ?
            `
            )
            .get(pollId) as
            | {
                  id: string;
                  question: string;
                  is_anonymous: number;
                  is_quiz: number;
                  correct_option_id: string | null;
                  explanation: string | null;
                  closed: number;
              }
            | undefined;

        if (!pollRow) {
            return null;
        }

        const optionRows: Array<{id:string; position:number; text:string}> = store ?
            (await store.query('SELECT id, position, text FROM poll_options WHERE poll_id=$1 ORDER BY position',[pollId])).rows : db
            .prepare(
                `
            SELECT id, position, text
            FROM poll_options
            WHERE poll_id = ?
            ORDER BY position ASC
            `
            )
            .all(pollId) as Array<{ id: string; position: number; text: string }>;

        const voteRows = store ?
            (await store.query('SELECT option_id, user_id FROM poll_votes WHERE poll_id=$1',[pollId])).rows : db
            .prepare(
                `
            SELECT option_id, user_id
            FROM poll_votes
            WHERE poll_id = ?
            `
            )
            .all(pollId) as Array<{ option_id: string; user_id: string }>;

        const voterIdsByOption = new Map<string, string[]>();
        for (const vote of voteRows) {
            const voters = voterIdsByOption.get(vote.option_id) ?? [];
            voters.push(vote.user_id);
            voterIdsByOption.set(vote.option_id, voters);
        }

        const options: PollOption[] = optionRows.map((option) => {
            const voterIds = voterIdsByOption.get(option.id) ?? [];
            return {
                id: option.id,
                text: option.text,
                vote_count: voterIds.length,
                voter_ids: voterIds,
            };
        });

        return {
            id: pollRow.id,
            question: pollRow.question,
            options,
            is_anonymous: Boolean(pollRow.is_anonymous),
            is_quiz: Boolean(pollRow.is_quiz),
            correct_option_id: pollRow.correct_option_id || undefined,
            explanation: pollRow.explanation || undefined,
            total_votes: options.reduce((sum, o) => sum + o.vote_count, 0),
            closed: Boolean(pollRow.closed),
        };
    }

    static async incrementViews(messageId: string): Promise<number> {
        return await RedisService.getInstance().incrementViews(messageId);
    }

    /**
     * Raise the view counter of many messages at once.
     *
     * A read is a view: a member who has read a post has seen it. The
     * counters are per message, so a post's view count is the number of
     * members who have read it.
     */
    static async incrementViewsBatch(messageIds: string[]): Promise<number> {
        if (messageIds.length === 0) return 0;
        return await RedisService.getInstance().incrementViewsBatch(messageIds);
    }

    static async getViews(messageId: string): Promise<number> {
        return await RedisService.getInstance().getViews(messageId);
    }

    static async getThreadMessages(parentMessageId: string, viewer?: string): Promise<Message[]> {
        const args = viewer ? [parentMessageId,viewer] : [parentMessageId];
        const now = gatewayStore ? "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')" : "datetime('now')";
        const sql = `
      SELECT m.*, u.username as sender_username, u.display_name as sender_name, u.avatar_url as sender_avatar, u.is_bot as sender_is_bot
      FROM messages m
      JOIN visible_profiles u ON m.sender_id = u.id
      JOIN messages parent ON parent.id=m.reply_to_message_id AND parent.chat_id=m.chat_id
      WHERE parent.id=${gatewayStore?'$1':'?'} AND m.is_deleted=0 AND parent.is_deleted=0
        AND (m.expires_at IS NULL OR m.expires_at>${now})
        AND (parent.expires_at IS NULL OR parent.expires_at>${now})
        ${viewer ? `AND EXISTS (SELECT 1 FROM chat_members cm WHERE cm.chat_id=m.chat_id
          AND cm.user_id=${gatewayStore?'$2':'?'} AND m.created_at>COALESCE(cm.cleared_at,''))` : ''}
      ORDER BY m.created_at,m.rowid`;
        const rows: MessageRowWithSender[] = gatewayStore ? (await gatewayStore.query(sql,args)).rows
            : BaseService.query<MessageRowWithSender>(sql,args);
        if (!rows.length) return [];
        const context = await this.buildFormatContext(rows,gatewayStore);
        return Promise.all(rows.map(r => this.formatMessageRow(r,context)));
    }

    /**
     * Resolve every lookup `formatMessageRow` needs for a whole batch of rows.
     *
     * Each lookup is issued once for the batch instead of once per row, which
     * is what makes loading the chat list cheap.
     */
    private static async buildFormatContext(
        rows: MessageRowWithSender[],
        store?: typeof gatewayStore
    ): Promise<MessageFormatContext> {
        const lookup = <T>(sql: string, ids: string[]) => store
            ? store.queryIn<T>(sql, ids) : BaseService.queryIn<T>(sql, ids);
        const ctx: MessageFormatContext = {
            isE2EE: new Map(),
            receipts: new Map(),
            reactions: new Map(),
            threadCounts: new Map(),
            replyTargets: new Map(),
            forwardedSenders: new Map(),
            views: new Map(),
            polls: new Map(),
        };
        if (rows.length === 0) return ctx;

        const ids = rows.map((r) => r.id);
        const chatIds = [...new Set(rows.map((r) => r.chat_id))];

        // E2EE flag per chat
        for (const chat of await lookup<{ id: string; is_e2ee: number }>(
            `SELECT id, is_e2ee FROM chats WHERE id IN ({{IN}})`,
            chatIds
        )) {
            ctx.isE2EE.set(chat.id, chat.is_e2ee === 1);
        }

        // Receipts: the sender's own receipt is ignored, and READ wins over
        // DELIVERED, which wins over SENT.
        const receiptRank: Record<string, number> = { SENT: 0, DELIVERED: 1, READ: 2 };
        for (const receipt of await lookup<{
            message_id: string;
            status: ReceiptStatus;
        }>(
            `SELECT mr.message_id, mr.status
             FROM message_receipts mr
             JOIN messages m ON m.id = mr.message_id
             WHERE mr.message_id IN ({{IN}}) AND mr.user_id != m.sender_id`,
            ids
        )) {
            const current = ctx.receipts.get(receipt.message_id) ?? 'SENT';
            const currentRank = receiptRank[current] ?? 0;
            const nextRank = receiptRank[receipt.status] ?? 0;
            ctx.receipts.set(
                receipt.message_id,
                nextRank > currentRank ? receipt.status : current
            );
        }

        // Reactions
        for (const reaction of await lookup<{
            message_id: string;
            emoji: string;
            user_id: string;
        }>(
            `SELECT message_id, emoji, user_id FROM message_reactions WHERE message_id IN ({{IN}})`,
            ids
        )) {
            let entry = ctx.reactions.get(reaction.message_id);
            if (!entry) {
                entry = Object.create(null) as Record<string, string[]>;
                ctx.reactions.set(reaction.message_id, entry);
            }
            if (!entry[reaction.emoji]) entry[reaction.emoji] = [];
            entry[reaction.emoji].push(reaction.user_id);
        }

        // Thread reply counts
        for (const thread of await lookup<{
            reply_to_message_id: string;
            count: number;
        }>(
            `SELECT reply_to_message_id, COUNT(*) as count FROM messages
             WHERE reply_to_message_id IN ({{IN}}) AND is_deleted = 0
             GROUP BY reply_to_message_id`,
            ids
        )) {
            ctx.threadCounts.set(thread.reply_to_message_id, Number(thread.count));
        }

        // Reply targets
        const replyIds = [
            ...new Set(rows.map((r) => r.reply_to_message_id).filter(Boolean)),
        ] as string[];
        if (replyIds.length > 0) {
            for (const parent of await lookup<MessageSummary>(
                `SELECT m.id, m.sender_id, m.content_text, m.type, u.display_name as sender_name
                 FROM messages m
                 JOIN visible_profiles u ON m.sender_id = u.id
                 WHERE m.id IN ({{IN}}) AND m.is_deleted=0`,
                replyIds
            )) {
                ctx.replyTargets.set(parent.id, parent);
            }
        }

        // Original senders of forwarded messages
        const forwardedSenderIds = [
            ...new Set(rows.map((r) => r.forwarded_from_sender_id).filter(Boolean)),
        ] as string[];
        if (forwardedSenderIds.length > 0) {
            for (const sender of await lookup<{ id: string; display_name: string }>(
                `SELECT id, display_name FROM users WHERE id IN ({{IN}})`,
                forwardedSenderIds
            )) {
                ctx.forwardedSenders.set(sender.id, sender);
            }
        }

        // View counters (one Redis round trip for the whole batch)
        ctx.views = await RedisService.getInstance().getViewsBatch(ids);

        // Polls referenced by the messages' media metadata
        const pollIds = new Set<string>();
        for (const row of rows) {
            if (!row.media_metadata) continue;
            try {
                const metadata = JSON.parse(row.media_metadata);
                if (metadata?.pollId) pollIds.add(metadata.pollId);
            } catch {
                // Malformed metadata is ignored, exactly as in the single-row path.
            }
        }
        if (pollIds.size > 0) {
            const pollIdList = [...pollIds];
            const loaded = await Promise.all(
                pollIdList.map((pollId) => this.getPoll(pollId, store))
            );
            pollIdList.forEach((pollId, index) => {
                const poll = loaded[index];
                if (poll) ctx.polls.set(pollId, poll);
            });
        }

        return ctx;
    }

    /**
     * Load many messages at once.
     *
     * Used by the chat list, which needs the last and the pinned message of
     * every chat. The rows are fetched in a single query and all of their
     * lookups are resolved in a single batch, instead of one round trip per
     * message.
     */
    static async getMessagesByIds(ids: string[]): Promise<Map<string, Message>> {
        const messages = new Map<string, Message>();
        const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
        if (unique.length === 0) return messages;

        const sql = `SELECT m.*, u.username as sender_username, u.display_name as sender_name, u.avatar_url as sender_avatar, u.is_bot as sender_is_bot
             FROM messages m
             JOIN visible_profiles u ON m.sender_id = u.id
             WHERE m.id IN ({{IN}}) AND m.is_deleted=0`;
        const rows = gatewayStore
            ? await gatewayStore.queryIn<MessageRowWithSender>(sql, unique)
            : BaseService.queryIn<MessageRowWithSender>(sql, unique);
        if (rows.length === 0) return messages;

        const ctx = await this.buildFormatContext(rows, gatewayStore);
        for (const row of rows) {
            messages.set(row.id, await this.formatMessageRow(row, ctx));
        }
        return messages;
    }

    private static async formatMessageRow(
        row: MessageRowWithSender,
        ctx?: MessageFormatContext
    ): Promise<Message> {
        // Server-side decryption exists only for the legacy `[ENCRYPTED:...]`
        // placeholder format this service itself produces. Real client-sealed
        // WebCrypto envelopes ({"v":1,"n":...,"c":...}) MUST stay sealed here:
        // copying the ciphertext into content_text would make the client's
        // decryptIncoming skip it (see client/src/services/e2ee.ts) and the UI
        // would render raw ciphertext JSON.
        let contentText = row.content_text;
        const isE2EE = ctx
            ? ctx.isE2EE.get(row.chat_id) ?? false
            : await ChatService.isChatE2EE(row.chat_id);
        if (isE2EE) {
            if (row.ciphertext_payload) {
                // Client-sealed payload: leave content_text as stored (blank) and
                // let the recipient's browser open the envelope. Only the legacy
                // placeholder format and direct envelopes the server itself
                // produced are server-decryptable; group envelopes (g:1) are
                // sealed to sender keys the server never sees.
                if (SignalProtocolService.isServerDecryptable(row.ciphertext_payload)) {
                    try {
                        const decrypted = await SignalProtocolService.decryptMessage(
                            row.chat_id, // Using chatId as recipient identifier for simplicity
                            row.sender_id,
                            row.ciphertext_payload
                        );
                        if (decrypted) {
                            contentText = decrypted;
                        }
                    } catch (err) {
                        // A direct envelope the server has no session for is
                        // client-sealed: expected, and the client opens it.
                        if (SignalProtocolService.isLegacyPlaceholder(row.ciphertext_payload)) {
                            console.warn(`Failed to decrypt message ${row.id}:`, err);
                        }
                    }
                }
            }
            // If no ciphertext_payload, the content may still be the legacy
            // server-side placeholder (bot/system messages in E2EE chats).
            else if (row.content_text) {
                if (SignalProtocolService.isServerDecryptable(row.content_text)) {
                    try {
                        const decrypted = await SignalProtocolService.decryptMessage(
                            row.chat_id, // Using chatId as recipient identifier for simplicity
                            row.sender_id,
                            row.content_text
                        );
                        // Only use decrypted content if decryption succeeded and returned different content
                        if (decrypted && decrypted !== row.content_text) {
                            contentText = decrypted;
                        }
                    } catch (err) {
                        // A direct envelope the server has no session for is
                        // client-sealed: expected, and the client opens it.
                        if (SignalProtocolService.isLegacyPlaceholder(row.content_text)) {
                            console.warn(`Failed to decrypt message ${row.id}:`, err);
                        }
                    }
                }
            }
        }

        let status: ReceiptStatus = 'SENT';
        if (ctx) {
            status = ctx.receipts.get(row.id) ?? 'SENT';
        } else {
            const receipts = BaseService.query<{ status: ReceiptStatus }>(
                `
      SELECT status FROM message_receipts WHERE message_id = ? AND user_id != ?
    `,
                [row.id, row.sender_id]
            );

            if (receipts.some((r) => r.status === 'READ')) {
                status = 'READ';
            } else if (receipts.some((r) => r.status === 'DELIVERED')) {
                status = 'DELIVERED';
            }
        }

        let replyTo: MessageSummary | undefined;
        if (row.reply_to_message_id) {
            const parent = ctx
                ? ctx.replyTargets.get(row.reply_to_message_id)
                : BaseService.queryOne<MessageSummary>(
                      `
            SELECT m.id, m.sender_id, m.content_text, m.type, u.display_name as sender_name
            FROM messages m
            JOIN visible_profiles u ON m.sender_id = u.id
            WHERE m.id = ? AND m.is_deleted=0
          `,
                      [row.reply_to_message_id]
                  );

            if (parent) {
                replyTo = {
                    id: parent.id,
                    sender_id: parent.sender_id,
                    sender_name: parent.sender_name,
                    content_text: parent.content_text,
                    type: parent.type,
                };
            }
        }

        // Parse media metadata if present
        let mediaMetadata = undefined;
        let poll: Poll | undefined = undefined;
        let linkPreview: LinkPreviewData | undefined = undefined;
        if (row.media_metadata) {
            try {
                mediaMetadata = JSON.parse(row.media_metadata);
                if (mediaMetadata && mediaMetadata.pollId) {
                    // Load poll from SQLite (persists across restarts)
                    poll = ctx
                        ? ctx.polls.get(mediaMetadata.pollId)
                        : ((await this.getPoll(mediaMetadata.pollId)) ?? undefined);
                }
                // Extract link preview data if present
                if (mediaMetadata && mediaMetadata.url) {
                    linkPreview = {
                        url: mediaMetadata.url,
                        title: mediaMetadata.title,
                        description: mediaMetadata.description,
                        imageUrl: mediaMetadata.imageUrl,
                        siteName: mediaMetadata.siteName,
                        faviconUrl: mediaMetadata.faviconUrl,
                        type: mediaMetadata.type,
                    };
                }
            } catch {}
        }

        // Thread replies count
        let threadMessageCount = 0;
        if (ctx) {
            threadMessageCount = ctx.threadCounts.get(row.id) ?? 0;
        } else {
            const threadCountRow = BaseService.queryOne<{ count: number }>(
                `
      SELECT COUNT(*) as count FROM messages WHERE reply_to_message_id = ? AND is_deleted = 0
    `,
                [row.id]
            );
            threadMessageCount = threadCountRow ? threadCountRow.count : 0;
        }

        // Forwarding provenance: attribution fields are present only when the
        // forwarder kept attribution (forwarded_from_sender_id set).
        let forwardedFrom: Message['forwardedFrom'];
        if (row.forwarded_from_message_id) {
            forwardedFrom = { messageId: row.forwarded_from_message_id };
            if (row.forwarded_from_sender_id) {
                const originalSender = ctx
                    ? ctx.forwardedSenders.get(row.forwarded_from_sender_id)
                    : BaseService.queryOne<{
                          id: string;
                          display_name: string;
                      }>(`SELECT id, display_name FROM users WHERE id = ?`, [
                          row.forwarded_from_sender_id,
                      ]);
                if (originalSender) {
                    forwardedFrom.senderId = originalSender.id;
                    forwardedFrom.senderName = originalSender.display_name;
                }
            }
        }

        // Get views from Redis. A post nobody has read has no views: the
        // counter starts at zero and is only raised by a real read.
        const views = ctx
            ? ctx.views.get(row.id) ?? 0
            : await RedisService.getInstance().getViews(row.id);

        return {
            id: row.id,
            chat_id: row.chat_id,
            sender_id: row.sender_id,
            reply_to_message_id: row.reply_to_message_id || undefined,
            reply_to: replyTo,
            type: row.type as MessageType,
            content_text: contentText,
            ciphertext_payload: row.ciphertext_payload || undefined,
            media_url: row.media_url || undefined,
            media_metadata: mediaMetadata,
            poll,
            views_count: views,
            thread_message_count: threadMessageCount,
            reactions: ctx ? ctx.reactions.get(row.id) ?? {} : this.getMessageReactions(row.id),
            is_pinned: Boolean(row.is_pinned),
            is_edited: Boolean(row.is_edited),
            edit_timestamp: row.edit_timestamp || undefined,
            is_deleted: Boolean(row.is_deleted),
            created_at: row.created_at,
            expires_at: row.expires_at ?? null,
            status,
            linkPreview,
            forwardedFrom,
            sender: {
                id: row.sender_id,
                username: row.sender_username,
                display_name: row.sender_name,
                avatar_url: row.sender_avatar ?? undefined,
                is_bot: Boolean(row.sender_is_bot),
            },
        };
    }
}
