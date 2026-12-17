import crypto from 'node:crypto';
import { gatewayStore } from '../db/gatewayStore.js';
import { db } from '../db/index.js';
import { BaseService } from './base.service.js';
import { Chat, ChatMember, UserSummary, ChatType, UserRole } from '../types/protocol.js';
import { MessageService } from './message.service.js';
import { SignalProtocolService } from './signalProtocol.service.js';

function unexpiredMessage() {
    const now = gatewayStore ? "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')" : "datetime('now')";
    return `(m.expires_at IS NULL OR m.expires_at > ${now})`;
}

// Only fixed chat-list SQL uses this adapter. All user values stay bound.
async function listRows<T>(sql: string, values: (string | number)[]): Promise<T[]> {
    if (!gatewayStore) return BaseService.query<T>(sql, values);
    let index = 0;
    return (await gatewayStore.query(sql.replaceAll('?', () => '$' + ++index), values)).rows;
}

async function listBatch<T>(sql: string, ids: string[], prefix: string[]): Promise<T[]> {
    if (!gatewayStore) return BaseService.queryIn<T>(sql, ids, prefix);
    if (!ids.length) return [];
    return listRows<T>(sql.replace('{{IN}}', ids.map(() => '?').join(',')), [...prefix,...ids]);
}

async function listCount(sql: string, values: string[]) {
    return Number((await listRows<{count:number|string}>(sql, values))[0]?.count ?? 0);
}

/**
 * The chat list is paged so that a long-lived account cannot force an
 * unbounded payload onto every client. The default keeps a full list of a
 * typical account in one round trip; the maximum is a hard ceiling.
 */
const DEFAULT_CHAT_PAGE_SIZE = 50;
const MAX_CHAT_PAGE_SIZE = 200;

/**
 * The ways a chat list can be narrowed.
 *
 * The filters are applied by the **server**, not by the client: a list that is
 * paged can only be filtered over the rows the client happens to hold, so a
 * client-side filter would quietly hide every conversation that is not on the
 * page it loaded. The browser's sidebar filters (Direct / Groups / Channels /
 * Unread) are therefore a query, not a `filter()` over the rows in hand.
 */
export type ChatListFilter = 'all' | 'direct' | 'groups' | 'channels' | 'unread';

/**
 * A filter name the server does not know is treated as `all`.
 *
 * A bad query parameter must not produce an empty list or an error page: it
 * produces the whole list, which is what the caller meant anyway.
 */
export function normalizeChatListFilter(value: unknown): ChatListFilter {
    switch (String(value ?? '').trim().toLowerCase()) {
        case 'direct':
            return 'direct';
        case 'groups':
        case 'group':
            return 'groups';
        case 'channels':
        case 'channel':
            return 'channels';
        case 'unread':
            return 'unread';
        default:
            return 'all';
    }
}

/**
 * One row of the chat list, with the ordering key the cursor is built from.
 */
interface ChatOrderRow {
    id: string;
    updated_at: string | null;
    type: string;
}

/**
 * One page of the chat list.
 */
export interface ChatListPage {
    /** The conversations on this page. */
    chats: Chat[];
    /** How many conversations the account has under the same filter. */
    total: number;
    /** Whether there is a page after this one. */
    has_more: boolean;
    /**
     * The cursor for the page **after** this one, or `null` when there is
     * none.
     *
     * The cursor is the ordering key of the last row of this page, so the next
     * page starts exactly where this one stopped — even when a conversation
     * received a message in between and moved to the top of the list.
     */
    next_cursor: string | null;
    /**
     * Unread messages across **every** chat of the user, not only the ones on
     * this page.
     *
     * The client shows one badge for the whole account. A client that only
     * ever holds one page would otherwise count the unread messages of the
     * chats it happens to have loaded and report a number that is wrong in
     * both directions — too small while older pages are missing, too large
     * once a chat has been read.
     */
    unread_total: number;
}

/**
 * A chat-list cursor that cannot be read.
 *
 * The route turns this into a `400`: the client asked for the page *after*
 * the one it holds, and answering with the newest page would leave it
 * re-reading the conversations it already has.
 */
export class InvalidChatCursorError extends Error {
    constructor() {
        super('Invalid chat cursor');
        this.name = 'InvalidChatCursorError';
    }
}

/**
 * One row of the chat list, with everything the client needs to render the
 * chat-list entry itself (as opposed to the chat's messages, which are
 * hydrated separately).
 */
interface ChatListRow {
    id: string;
    type: string;
    title: string | null;
    description: string | null;
    avatar_url: string | null;
    creator_id: string | null;
    is_e2ee: number;
    disappearing_ttl_seconds: number;
    created_at: string;
    updated_at: string;
    member_count: number;
    pinned_message_id: string | null;
    is_muted: number;
    /** The viewer's own role in the chat (the joined `cm` row is theirs). */
    viewer_role: string;
}

export class ChatService {
    /**
     * Predicate that hides messages a member has cleared from their own view.
     *
     * "Clear history" is per-user: it stamps `chat_members.cleared_at` and only
     * hides earlier messages from that member, leaving every other member's copy
     * untouched. Bind one `?` for the member's user id; alias messages as `m`.
     */
    static readonly NOT_CLEARED_PREDICATE = `m.created_at > COALESCE((SELECT cm.cleared_at FROM chat_members cm WHERE cm.chat_id = m.chat_id AND cm.user_id = ?), '')`;

    /**
     * The one chat id a pair of users shares.
     *
     * Derived from the two user ids so that every process computes the same
     * value for the same pair. A direct chat is therefore *addressable*: two
     * clients racing to open the same conversation converge on one row instead
     * of creating two, and a lookup never has to guess between several
     * equally-valid candidates.
     */
    static directChatId(userAId: string, userBId: string): string {
        const [first, second] = [userAId, userBId].sort();
        const digest = crypto.createHash('sha256').update(`${first}:${second}`).digest('hex');
        return `dm_${digest.slice(0, 24)}`;
    }

    /**
     * Find the direct chat two users share, if any.
     *
     * When more than one row matches (a database written before direct chats
     * were idempotent), the most recently active one wins so that both clients
     * pick the same conversation. `consolidateDuplicateDirectChats` repairs such
     * databases at startup.
     */
    static findDirectChat(userAId: string, userBId: string): { id: string } | null {
        return BaseService.queryOne<{ id: string }>(
            `
      SELECT c.id
      FROM chats c
      JOIN chat_members cm1 ON c.id = cm1.chat_id AND cm1.user_id = ?
      JOIN chat_members cm2 ON c.id = cm2.chat_id AND cm2.user_id = ?
      WHERE c.type = 'DIRECT'
      ORDER BY c.updated_at DESC, c.id ASC
      LIMIT 1
    `,
            [userAId, userBId]
        );
    }

    static async getOrCreateDirectChat(userAId: string, userBId: string): Promise<Chat> {
        if (userAId === userBId) {
            throw new Error('Cannot start a direct chat with yourself');
        }

        // A conversation with the **assistant** is deliberately not encrypted.
        //
        // The assistant is a service account: it has no device, no password
        // and no key material on any client, so there is nobody on the other
        // end to hold a private key — a sealed message to it could never be
        // opened, and the send failed with "Peer has no active devices". Its
        // answers are produced **by the server**, so the server has to be
        // able to read the conversation; a row that claims to be encrypted
        // and is not only produces unreadable `[ENCRYPTED:base64]` replies.
        //
        // The rule is about the *peer*, not about the caller: one of the two
        // users may be the assistant.
        const peerIsBot = BaseService.queryOne<{ is_bot: number }>(
            'SELECT is_bot FROM users WHERE id IN (?, ?) AND is_bot = 1 LIMIT 1',
            [userAId, userBId]
        );

        // The whole lookup-then-create runs inside one IMMEDIATE transaction:
        // the write lock is taken before the first read, so a second caller
        // waits for this one to commit and then observes the chat it created.
        // With a deferred transaction the second caller would read "no chat
        // exists" from its own snapshot and insert a second one.
        const chatId = BaseService.transaction((conn) => {
            const existing = conn
                .prepare(
                    `
          SELECT c.id
          FROM chats c
          JOIN chat_members cm1 ON c.id = cm1.chat_id AND cm1.user_id = ?
          JOIN chat_members cm2 ON c.id = cm2.chat_id AND cm2.user_id = ?
          WHERE c.type = 'DIRECT'
          ORDER BY c.updated_at DESC, c.id ASC
          LIMIT 1
        `
                )
                .get(userAId, userBId) as { id: string } | undefined;

            if (existing) {
                // Repair an older row: the assistant's conversation used to be
                // created with the encryption flag on, and a reply written
                // into it was stored as a placeholder no client could open.
                if (peerIsBot) {
                    conn.prepare('UPDATE chats SET is_e2ee = 0 WHERE id = ? AND is_e2ee = 1').run(existing.id);
                }
                return existing.id;
            }

            // Deterministic id: two concurrent creators compute the same value,
            // and INSERT OR IGNORE makes the second one a no-op even if the
            // transaction above were ever bypassed.
            const id = ChatService.directChatId(userAId, userBId);
            conn
                .prepare(`INSERT OR IGNORE INTO chats (id, type, is_e2ee) VALUES (?, 'DIRECT', ?)`)
                .run(id, peerIsBot ? 0 : 1);
            conn
                .prepare(
                    `INSERT OR IGNORE INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'MEMBER')`
                )
                .run(`cm_${id}_${userAId}`, id, userAId);
            conn
                .prepare(
                    `INSERT OR IGNORE INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'MEMBER')`
                )
                .run(`cm_${id}_${userBId}`, id, userBId);
            return id;
        }, true);

        return (await this.getChatById(chatId, userAId))!;
    }

    /**
     * Merge direct chats that duplicate the same pair of users.
     *
     * A direct chat is a conversation with one person, so a user must never see
     * two of them with the same peer. Duplicates used to be possible because
     * the "does this chat exist?" check and the insert were not atomic, and the
     * schema placed no constraint on the pair. The result is not merely a
     * cosmetic wart: the two clients can open different rows, so a message sent
     * to one is invisible in the other — it looks exactly like a lost message.
     *
     * The repair keeps the busiest conversation, moves the other rows' messages
     * into it, and drops the emptied duplicates. Nothing is deleted: every
     * message ends up in the surviving chat.
     *
     * @returns the number of duplicate chats that were merged away
     */
    static consolidateDuplicateDirectChats(): number {
        const duplicates = BaseService.query<{ chat_id: string; user_a: string; user_b: string; n: number }>(
            `
      SELECT members.chat_id AS chat_id,
             members.user_a AS user_a,
             members.user_b AS user_b,
             COUNT(*) AS n
      FROM (
        SELECT c.id AS chat_id,
               MIN(cm.user_id) AS user_a,
               MAX(cm.user_id) AS user_b,
               COUNT(cm.user_id) AS member_count
        FROM chats c
        JOIN chat_members cm ON cm.chat_id = c.id
        WHERE c.type = 'DIRECT'
        GROUP BY c.id
      ) AS members
      WHERE members.member_count = 2
      GROUP BY members.user_a, members.user_b
      HAVING COUNT(*) > 1
    `
        );

        let merged = 0;

        for (const group of duplicates) {
            const chats = BaseService.query<{ id: string; created_at: string; message_count: number }>(
                `
        SELECT c.id AS id,
               c.created_at AS created_at,
               (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id) AS message_count
        FROM chats c
        JOIN chat_members cm ON cm.chat_id = c.id
        WHERE c.type = 'DIRECT'
          AND c.id IN (
            SELECT chat_id FROM chat_members
            WHERE user_id IN (?, ?)
          )
        GROUP BY c.id
        ORDER BY message_count DESC, created_at ASC, id ASC
      `,
                [group.user_a, group.user_b]
            );

            if (chats.length < 2) continue;

            const canonical = chats[0].id;

            BaseService.transaction((conn) => {
                for (const dup of chats.slice(1)) {
                    // Move the conversation content over to the surviving chat.
                    conn.prepare(`UPDATE messages SET chat_id = ? WHERE chat_id = ?`).run(canonical, dup.id);
                    conn.prepare(`UPDATE scheduled_messages SET chat_id = ? WHERE chat_id = ?`).run(canonical, dup.id);
                    conn.prepare(`UPDATE outbox_queue SET chat_id = ? WHERE chat_id = ?`).run(canonical, dup.id);

                    // Single-row-per-chat tables: only carry the row over when the
                    // surviving chat does not have one yet.
                    const hasPinned = conn
                        .prepare(`SELECT 1 AS present FROM pinned_messages WHERE chat_id = ?`)
                        .get(canonical);
                    if (!hasPinned) {
                        conn.prepare(`UPDATE pinned_messages SET chat_id = ? WHERE chat_id = ?`).run(canonical, dup.id);
                    }

                    // Drafts are keyed by (user, chat): keep the surviving chat's
                    // draft, and adopt the duplicate's only where it has none.
                    conn
                        .prepare(
                            `
              UPDATE chat_drafts SET chat_id = ?
              WHERE chat_id = ?
                AND user_id NOT IN (SELECT user_id FROM chat_drafts WHERE chat_id = ?)
            `
                        )
                        .run(canonical, dup.id, canonical);

                    // Deleting the chat cascades its member rows away; the
                    // surviving chat already has a row for both users.
                    conn.prepare(`DELETE FROM chats WHERE id = ?`).run(dup.id);
                }
            }, true);

            merged += chats.length - 1;
        }

        return merged;
    }

    static async getChatById(chatId: string, userId: string): Promise<Chat | null> {
        if (gatewayStore) return (await this.buildChatsByIds([chatId],userId))[0] ?? null;
        const row = BaseService.queryOne<{
            id: string;
            type: string;
            title: string | null;
            description: string | null;
            avatar_url: string | null;
            creator_id: string | null;
            is_e2ee: number;
            disappearing_ttl_seconds: number;
            created_at: string;
            updated_at: string;
        }>(`SELECT * FROM chats WHERE id = ?`, [chatId]);
        if (!row) return null;

        let peerUser: UserSummary | undefined = undefined;
        if (row.type === 'DIRECT') {
            const peerRow = BaseService.queryOne<{
                id: string;
                username: string;
                display_name: string;
                avatar_url: string;
                last_seen_at: string;
                is_bot: number;
            }>(
                `
        SELECT u.id, u.username, u.display_name, u.avatar_url, u.last_seen_at, u.is_bot
        FROM chat_members cm
        JOIN visible_profiles u ON cm.user_id = u.id
        WHERE cm.chat_id = ? AND cm.user_id != ?
      `,
                [chatId, userId]
            );

            if (peerRow) {
                peerUser = {
                    id: peerRow.id,
                    username: peerRow.username!,
                    display_name: peerRow.display_name!,
                    avatar_url: peerRow.avatar_url,
                    last_seen_at: peerRow.last_seen_at,
                    is_bot: Boolean(peerRow.is_bot),
                };
            }
        }

        // Member count
        const memberCountRow = BaseService.queryOne<{ count: number }>(
            'SELECT COUNT(*) as count FROM chat_members WHERE chat_id = ?',
            [chatId]
        );

        // Last message
        // `created_at` only has second resolution, so two messages sent in the
        // same second tie. `rowid` is the insertion order and breaks the tie
        // in favour of the message that was actually sent last — without it
        // the preview could show the older of the two.
        const lastMsgRow = BaseService.queryOne<{ id: string }>(
            `
      SELECT m.id FROM messages m
      WHERE m.chat_id = ? AND m.is_deleted = 0
        AND ${unexpiredMessage()}
        AND ${ChatService.NOT_CLEARED_PREDICATE}
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1
    `,
            [chatId, userId]
        ) as { id: string } | undefined;

        const lastMessage = lastMsgRow
            ? ((await MessageService.getMessageById(lastMsgRow.id)) ?? undefined)
            : undefined;

        // Unread count
        const unreadRow = BaseService.queryOne<{ count: number }>(
            `
      SELECT COUNT(*) as count FROM messages m
      WHERE m.chat_id = ? AND m.sender_id != ? AND m.is_deleted = 0
      AND ${unexpiredMessage()}
      AND ${ChatService.NOT_CLEARED_PREDICATE}
      AND NOT EXISTS (
        SELECT 1 FROM message_receipts mr
        WHERE mr.message_id = m.id AND mr.user_id = ? AND mr.status = 'READ'
      )
    `,
            [chatId, userId, userId, userId]
        );

        // Pinned message
        const pinRow = BaseService.queryOne<{ message_id: string }>(
            `SELECT message_id FROM pinned_messages WHERE chat_id = ?`,
            [chatId]
        );
        const pinnedMessage = pinRow
            ? ((await MessageService.getMessageById(pinRow.message_id)) ?? undefined)
            : undefined;

        // Whether this member has muted notifications for the chat
        const muteRow = BaseService.queryOne<{ is_muted: number }>(
            `SELECT is_muted FROM chat_members WHERE chat_id = ? AND user_id = ?`,
            [chatId, userId]
        );

        return {
            id: row.id,
            type: row.type as ChatType,
            title:
                row.type === 'DIRECT' && peerUser
                    ? peerUser.display_name
                    : (row.title ?? undefined),
            description: row.description ?? undefined,
            avatar_url:
                row.type === 'DIRECT' && peerUser
                    ? peerUser.avatar_url
                    : (row.avatar_url ?? undefined),
            creator_id: row.creator_id ?? undefined,
            is_e2ee: Boolean(row.is_e2ee),
            disappearing_ttl_seconds: row.disappearing_ttl_seconds ?? 0,
            member_count: memberCountRow ? memberCountRow.count : 1,
            created_at: row.created_at,
            updated_at: row.updated_at,
            peer_user: peerUser,
            last_message: lastMessage,
            pinned_message: pinnedMessage,
            unread_count: unreadRow ? unreadRow.count : 0,
            is_muted: Boolean(muteRow?.is_muted),
            // `row.type`, `row.is_e2ee` and `peerUser` are already resolved above, so the
            // safety number is computed from those. Previously this called
            // getSafetyNumber(), which called getChatById() again: the resulting
            // unbounded recursion starved the microtask queue and hung every chat load.
            safety_number:
                (await this.calculateSafetyNumber(
                    userId,
                    row.type,
                    Boolean(row.is_e2ee),
                    peerUser?.id
                )) ?? undefined,
        };
    }

    static async getOrCreateSavedMessagesChat(userId: string): Promise<Chat> {
        const existing = BaseService.queryOne<{ id: string }>(
            `
              SELECT c.id FROM chats c
              JOIN chat_members cm ON c.id = cm.chat_id
              WHERE c.type = 'SAVED' AND cm.user_id = ?
            `,
            [userId]
        );

        if (existing) {
            return (await this.getChatById(existing.id, userId))!;
        }

        const chatId = `saved_${userId}`;
        BaseService.execute(
            `
      INSERT OR REPLACE INTO chats (id, type, title, description, is_e2ee)
      VALUES (?, 'SAVED', 'Saved Messages', 'Personal cloud storage & notes', 1)
    `,
            [chatId]
        );

        BaseService.execute(
            `
      INSERT OR REPLACE INTO chat_members (id, chat_id, user_id, role)
      VALUES (?, ?, ?, 'OWNER')
    `,
            [`cm_saved_${userId}`, chatId, userId]
        );

        return (await this.getChatById(chatId, userId))!;
    }

    /**
     * Rows the chat list needs, resolved with set-based queries.
     *
     * The former implementation called `getChatById` once per chat, and each
     * of those calls ran about ten separate queries (peer, member count, last
     * message, unread count, pin, mute, plus the lookups behind the message
     * formatter). With a hundred chats in the list that was over a thousand
     * round trips per request. Every lookup below is resolved once for the
     * whole page instead.
     */
    private static async buildChats(
        rows: ChatListRow[],
        userId: string
    ): Promise<Chat[]> {
        if (rows.length === 0) return [];

        const chatIds = rows.map((r) => r.id);

        // Peers of the 1:1 chats.
        const directIds = rows.filter((r) => r.type === 'DIRECT').map((r) => r.id);
        const peers = new Map<string, UserSummary>();
        if (directIds.length > 0) {
            const peerRows = await listBatch<{
                chat_id: string;
                id: string;
                username: string;
                display_name: string;
                avatar_url: string;
                last_seen_at: string;
                is_bot: number;
            }>(
                `SELECT cm.chat_id AS chat_id, u.id AS id, u.username AS username,
                        u.display_name AS display_name, u.avatar_url AS avatar_url,
                        u.last_seen_at AS last_seen_at, u.is_bot AS is_bot
                 FROM chat_members cm
                 JOIN chat_members vm ON vm.chat_id = cm.chat_id AND vm.user_id = ?
                 JOIN visible_profiles u ON u.id = cm.user_id
                 WHERE cm.chat_id IN ({{IN}}) AND cm.user_id != vm.user_id`,
                directIds,
                [userId]
            );
            for (const peer of peerRows) {
                peers.set(peer.chat_id, {
                    id: peer.id,
                    username: peer.username,
                    display_name: peer.display_name,
                    avatar_url: peer.avatar_url,
                    last_seen_at: peer.last_seen_at,
                    is_bot: Boolean(peer.is_bot),
                });
            }
        }

        // The newest message of every chat (the chat-list preview).
        const lastMessageIds = new Map<string, string>();
        const lastRows = await listBatch<{ chat_id: string; id: string }>(
            `SELECT chat_id, id FROM (
                 SELECT m.chat_id AS chat_id, m.id AS id,
                        ROW_NUMBER() OVER (
                            PARTITION BY m.chat_id
                            ORDER BY m.created_at DESC, m.rowid DESC
                        ) AS rn
                 FROM messages m
                 JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
                 WHERE m.chat_id IN ({{IN}})
                   AND m.is_deleted = 0
                   AND ${unexpiredMessage()}
                   AND m.created_at > COALESCE(cm.cleared_at, '')
             ) AS ranked WHERE rn = 1`,
            chatIds,
            [userId]
        );
        for (const last of lastRows) {
            lastMessageIds.set(last.chat_id, last.id);
        }

        // Unread counters: messages from other members that the viewer has not
        // acknowledged with a READ receipt.
        const unreadCounts = new Map<string, number>();
        const unreadRows = await listBatch<{ chat_id: string; count: number }>(
            `SELECT m.chat_id AS chat_id, COUNT(*) AS count
             FROM messages m
             JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
             WHERE m.chat_id IN ({{IN}})
               AND m.sender_id != cm.user_id
               AND m.is_deleted = 0
               AND ${unexpiredMessage()}
               AND m.created_at > COALESCE(cm.cleared_at, '')
               AND NOT EXISTS (
                   SELECT 1 FROM message_receipts mr
                   WHERE mr.message_id = m.id
                     AND mr.user_id = cm.user_id
                     AND mr.status = 'READ'
               )
             GROUP BY m.chat_id`,
            chatIds,
            [userId]
        );
        for (const unread of unreadRows) {
            unreadCounts.set(unread.chat_id, Number(unread.count));
        }

        // The last and pinned messages of every chat, formatted in one batch.
        const messageIds = [
            ...new Set(
                [
                    ...lastMessageIds.values(),
                    ...rows.map((r) => r.pinned_message_id).filter(Boolean),
                ].filter((id): id is string => Boolean(id))
            ),
        ];
        const messages = await MessageService.getMessagesByIds(messageIds);

        // Safety numbers only exist for 1:1 E2EE chats; resolve them together
        // so a user with several direct chats does not serialise the work.
        const safetyNumbers = new Map<string, string | undefined>();
        await Promise.all(
            rows.map(async (row) => {
                if (row.type !== 'DIRECT' || !row.is_e2ee) return;
                const peerUser = peers.get(row.id);
                if (!peerUser) return;
                safetyNumbers.set(
                    row.id,
                    (await this.calculateSafetyNumber(
                        userId,
                        row.type,
                        Boolean(row.is_e2ee),
                        peerUser.id
                    )) ?? undefined
                );
            })
        );

        const chats: Chat[] = [];
        for (const row of rows) {
            const peerUser = row.type === 'DIRECT' ? peers.get(row.id) : undefined;
            const lastMessageId = lastMessageIds.get(row.id);
            const chat: Chat = {
                id: row.id,
                type: row.type as ChatType,
                title:
                    row.type === 'DIRECT' && peerUser
                        ? peerUser.display_name
                        : (row.title ?? undefined),
                description: row.description ?? undefined,
                avatar_url:
                    row.type === 'DIRECT' && peerUser
                        ? peerUser.avatar_url
                        : (row.avatar_url ?? undefined),
                creator_id: row.creator_id ?? undefined,
                is_e2ee: Boolean(row.is_e2ee),
                disappearing_ttl_seconds: row.disappearing_ttl_seconds ?? 0,
                member_count: Number(row.member_count ?? 1),
                created_at: row.created_at,
                updated_at: row.updated_at,
                peer_user: peerUser,
                last_message: lastMessageId ? messages.get(lastMessageId) : undefined,
                pinned_message: row.pinned_message_id
                    ? messages.get(row.pinned_message_id)
                    : undefined,
                unread_count: unreadCounts.get(row.id) ?? 0,
                is_muted: Boolean(row.is_muted),
                safety_number: safetyNumbers.get(row.id),
                viewer_role: (row.viewer_role ?? 'MEMBER') as UserRole,
            };

            if (row.type === 'SAVED') {
                chat.is_saved_messages = true;
            }

            chats.push(chat);
        }
        return chats;
    }

    /**
     * The chat-list rows of a known set of chat ids, in the order the server
     * ordered them.
     *
     * Every chat-list reader — the paged list, the search and the single-chat
     * read — goes through here, so all three answer with the **same** row
     * shape. A client that reads one chat on its own gets the same fields as
     * a client that read the whole list, which is what lets the browser open
     * a conversation that is not on the page it holds.
     */
    private static async buildChatsByIds(
        chatIds: string[],
        userId: string
    ): Promise<Chat[]> {
        if (chatIds.length === 0) return [];

        const rows = await listBatch<ChatListRow>(
            `SELECT c.id AS id, c.type AS type, c.title AS title,
                    c.description AS description, c.avatar_url AS avatar_url,
                    c.creator_id AS creator_id, c.is_e2ee AS is_e2ee,
                    c.disappearing_ttl_seconds AS disappearing_ttl_seconds,
                    c.created_at AS created_at, c.updated_at AS updated_at,
                    (SELECT COUNT(*) FROM chat_members mc WHERE mc.chat_id = c.id) AS member_count,
                    (SELECT pm.message_id FROM pinned_messages pm WHERE pm.chat_id = c.id LIMIT 1) AS pinned_message_id,
                    cm.is_muted AS is_muted,
                    cm.role AS viewer_role
             FROM chats c
             JOIN chat_members cm ON c.id = cm.chat_id AND cm.user_id = ?
             WHERE c.id IN ({{IN}})
             ORDER BY (c.type = 'SAVED') DESC, c.updated_at DESC, c.id ASC`,
            chatIds,
            [userId]
        );

        return this.buildChats(rows, userId);
    }

    /**
     * The SQL that narrows the chat list, and the parameters it binds.
     *
     * The unread filter repeats the conditions of the unread counter: a
     * message counts as unread when it came from somebody else, was not
     * deleted, is newer than the viewer's own clear-history mark, and carries
     * no READ receipt from the viewer. The same four conditions decide the
     * per-chat badge and whether a chat appears under "Unread" — if the two
     * disagreed, the tab and the badge would tell different stories.
     */
    private static filterClause(
        filter: ChatListFilter,
        userId: string
    ): { clause: string; params: string[] } {
        switch (filter) {
            case 'direct':
                return { clause: `AND c.type = 'DIRECT'`, params: [] };
            case 'groups':
                return { clause: `AND c.type IN ('GROUP', 'SUPERGROUP')`, params: [] };
            case 'channels':
                return { clause: `AND c.type = 'CHANNEL'`, params: [] };
            case 'unread':
                return {
                    clause: `AND EXISTS (
                        SELECT 1
                        FROM messages m
                        JOIN chat_members cm2 ON cm2.chat_id = m.chat_id AND cm2.user_id = ?
                        WHERE m.chat_id = c.id
                          AND m.sender_id != cm2.user_id
                          AND m.is_deleted = 0
                          AND ${unexpiredMessage()}
                          AND m.created_at > COALESCE(cm2.cleared_at, '')
                          AND NOT EXISTS (
                              SELECT 1 FROM message_receipts mr
                              WHERE mr.message_id = m.id
                                AND mr.user_id = cm2.user_id
                                AND mr.status = 'READ'
                          )
                    )`,
                    params: [userId],
                };
            default:
                return { clause: '', params: [] };
        }
    }

    /**
     * Encode the ordering key of a chat-list row as an opaque cursor.
     *
     * The key is `(updated_at, id)`. `updated_at` alone is not enough: it has
     * **second** resolution, so a hundred chats can share one stamp, and a
     * cursor carrying only the stamp would either repeat those rows or skip
     * them. The id is the tie-break, so it travels with the cursor.
     */
    private static encodeChatCursor(updatedAt: string, id: string): string {
        return Buffer.from(`${updatedAt}|${id}`, 'utf8').toString('base64url');
    }

    /**
     * Read a chat-list cursor back.
     *
     * A cursor that cannot be read is an error, not a silent "start from the
     * newest page": the client asked for the page *after* the one it holds, and
     * answering with the newest page would leave it re-reading the
     * conversations it already has.
     */
    private static decodeChatCursor(cursor: string): { updatedAt: string; id: string } {
        let raw: string;
        try {
            raw = Buffer.from(cursor, 'base64url').toString('utf8');
        } catch {
            throw new InvalidChatCursorError();
        }
        const separator = raw.lastIndexOf('|');
        const id = separator > 0 ? raw.slice(separator + 1) : '';
        const updatedAt = separator > 0 ? raw.slice(0, separator) : '';
        if (!updatedAt || !id) {
            throw new InvalidChatCursorError();
        }
        return { updatedAt, id };
    }

    static async getUserChatsPage(
        userId: string,
        options: {
            limit?: number;
            offset?: number;
            filter?: ChatListFilter | string;
            cursor?: string | null;
        } = {}
    ): Promise<ChatListPage> {
        // Ensure Saved Messages chat exists
        if (gatewayStore) await gatewayStore.ensureSaved(userId);
        else await this.getOrCreateSavedMessagesChat(userId);

        const limit = Math.min(
            Math.max(Math.trunc(options.limit ?? DEFAULT_CHAT_PAGE_SIZE), 1),
            MAX_CHAT_PAGE_SIZE
        );
        const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
        const filter = normalizeChatListFilter(options.filter);
        const { clause, params: filterParams } = this.filterClause(filter, userId);

        const total =
            await listCount(
                `SELECT COUNT(*) as count
                 FROM chats c
                 JOIN chat_members cm ON c.id = cm.chat_id
                 WHERE cm.user_id = ? ${clause}`,
                [userId, ...filterParams]
            );

        const unreadTotal =
            await listCount(
                `SELECT COUNT(*) as count
                 FROM messages m
                 JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
                 WHERE m.sender_id != cm.user_id
                   AND m.is_deleted = 0
                   AND ${unexpiredMessage()}
                   AND m.created_at > COALESCE(cm.cleared_at, '')
                   AND NOT EXISTS (
                       SELECT 1 FROM message_receipts mr
                       WHERE mr.message_id = m.id
                         AND mr.user_id = cm.user_id
                         AND mr.status = 'READ'
                   )`,
                [userId]
            );

        const decoded = options.cursor ? this.decodeChatCursor(options.cursor) : null;

        let rows: ChatOrderRow[];
        let hasMore = false;
        let nextCursor: string | null = null;

        if (decoded) {
            // The page **after** the cursor.
            //
            // This is a keyset page, not an offset page: the comparison is on
            // the ordering key itself, so a conversation that received a
            // message while the client was reading cannot shift the page
            // boundary and make a row disappear. An offset would.
            rows = await listRows<ChatOrderRow>(
                `SELECT c.id AS id, c.updated_at AS updated_at, c.type AS type
                 FROM chats c
                 JOIN chat_members cm ON c.id = cm.chat_id AND cm.user_id = ?
                 ${clause}
                   AND c.type != 'SAVED'
                   AND (COALESCE(c.updated_at, '') < ?
                        OR (COALESCE(c.updated_at, '') = ? AND c.id > ?))
                 ORDER BY COALESCE(c.updated_at, '') DESC, c.id ASC
                 LIMIT ?`,
                [
                    userId,
                    ...filterParams,
                    decoded.updatedAt,
                    decoded.updatedAt,
                    decoded.id,
                    limit + 1,
                ]
            );
            hasMore = rows.length > limit;
            if (hasMore) rows.pop();
            const last = rows[rows.length - 1];
            // No cursor without a next page: the client would ask for a page
            // that does not exist and get an empty answer.
            nextCursor =
                hasMore && last ? this.encodeChatCursor(last.updated_at ?? '', last.id) : null;
        } else if (offset > 0) {
            // The legacy offset page — what the phone walks through the list.
            // It answers exactly as it did before the cursor existed.
            rows = await listRows<ChatOrderRow>(
                `SELECT c.id AS id, c.updated_at AS updated_at, c.type AS type
                 FROM chats c
                 JOIN chat_members cm ON c.id = cm.chat_id AND cm.user_id = ?
                 ${clause}
                 ORDER BY (c.type = 'SAVED') DESC, c.updated_at DESC, c.id ASC
                 LIMIT ? OFFSET ?`,
                [userId, ...filterParams, limit, offset]
            );
            hasMore = offset + rows.length < total;
        } else {
            // The first page: the Saved Messages chat first, then the rest by
            // recency.
            //
            // Two rows more than asked for: one to tell whether there is
            // another page, and one because the Saved chat does not count
            // against the page — a page holds `limit` conversations either way.
            rows = await listRows<ChatOrderRow>(
                `SELECT c.id AS id, c.updated_at AS updated_at, c.type AS type
                 FROM chats c
                 JOIN chat_members cm ON c.id = cm.chat_id AND cm.user_id = ?
                 ${clause}
                 ORDER BY (c.type = 'SAVED') DESC, COALESCE(c.updated_at, '') DESC, c.id ASC
                 LIMIT ?`,
                [userId, ...filterParams, limit + 2]
            );
            const saved = rows.filter((r) => r.type === 'SAVED');
            const regular = rows.filter((r) => r.type !== 'SAVED');
            const room = Math.max(1, limit - saved.length);
            hasMore = regular.length > room;
            const kept = regular.slice(0, room);
            rows = [...saved, ...kept];
            const last = kept[kept.length - 1];
            // No cursor without a next page: the client would ask for a page
            // that does not exist and get an empty answer.
            nextCursor =
                hasMore && last ? this.encodeChatCursor(last.updated_at ?? '', last.id) : null;
        }

        const chats = await this.buildChatsByIds(
            rows.map((r) => r.id),
            userId
        );
        return {
            chats,
            total,
            has_more: hasMore,
            next_cursor: nextCursor,
            unread_total: unreadTotal,
        };
    }

    /**
     * The chats of a user whose title — or whose peer's name — matches a
     * query.
     *
     * The search is a **server** search on purpose. The browser's sidebar used
     * to filter the rows it already held, which was free only because the
     * browser held every chat; with a paged list the same search would have
     * quietly stopped finding the conversations that are not on the page.
     *
     * The match is on the same text the sidebar shows: the chat's own title
     * (a group or a channel) or the display name / username of the other
     * member (a direct chat). An empty query matches nothing — the caller
     * asks for the whole list with `GET /chats`, not with a search.
     */
    static async searchUserChats(
        userId: string,
        query: string,
        options: { limit?: number } = {}
    ): Promise<Chat[]> {
        const needle = String(query ?? '').trim().toLowerCase();
        if (needle.length === 0) return [];

        const limit = Math.min(
            Math.max(Math.trunc(options.limit ?? DEFAULT_CHAT_PAGE_SIZE), 1),
            MAX_CHAT_PAGE_SIZE
        );
        const pattern = `%${needle}%`;

        const idRows = await listRows<{ id: string }>(
            `SELECT c.id
             FROM chats c
             JOIN chat_members cm ON c.id = cm.chat_id AND cm.user_id = ?
             WHERE (
                 LOWER(COALESCE(c.title, '')) LIKE ?
                 OR EXISTS (
                     SELECT 1
                     FROM chat_members cm2
                     JOIN visible_profiles u ON u.id = cm2.user_id
                     WHERE cm2.chat_id = c.id
                       AND cm2.user_id != cm.user_id
                       AND (LOWER(COALESCE(u.display_name, '')) LIKE ?
                            OR LOWER(COALESCE(u.username, '')) LIKE ?)
                 )
             )
             ORDER BY (c.type = 'SAVED') DESC, c.updated_at DESC, c.id ASC
             LIMIT ?`,
            [userId, pattern, pattern, pattern, limit]
        );

        const chatIds = idRows.map((r) => r.id);
        if (chatIds.length === 0) return [];
        return this.buildChatsByIds(chatIds, userId);
    }

    /**
     * One chat of the user, in the same shape a chat-list row has.
     *
     * The chat list is paged, so a client can hold a chat that is not on the
     * page it loaded — a conversation opened from a search result, or a chat
     * that was created while the list was showing older pages. Fetching that
     * one row is what keeps the conversation pane openable; without it the
     * client would know the id and nothing else.
     *
     * A user who is not a member of the chat gets `null`: the row carries the
     * viewer's role, the mute flag and the unread count, so it must never be
     * handed to somebody who cannot see the chat.
     */
    static async getUserChatById(chatId: string, userId: string): Promise<Chat | null> {
        const rows = BaseService.query<ChatListRow>(
            `SELECT c.id AS id, c.type AS type, c.title AS title,
                    c.description AS description, c.avatar_url AS avatar_url,
                    c.creator_id AS creator_id, c.is_e2ee AS is_e2ee,
                    c.disappearing_ttl_seconds AS disappearing_ttl_seconds,
                    c.created_at AS created_at, c.updated_at AS updated_at,
                    (SELECT COUNT(*) FROM chat_members mc WHERE mc.chat_id = c.id) AS member_count,
                    (SELECT pm.message_id FROM pinned_messages pm WHERE pm.chat_id = c.id LIMIT 1) AS pinned_message_id,
                    cm.is_muted AS is_muted,
                    cm.role AS viewer_role
             FROM chats c
             JOIN chat_members cm ON c.id = cm.chat_id AND cm.user_id = ?
             WHERE c.id = ?`,
            [userId, chatId]
        );

        if (rows.length === 0) return null;

        const chats = await this.buildChats(rows, userId);
        return chats[0] ?? null;
    }

    static async getUserChats(
        userId: string,
        options: { type?: ChatType } = {}
    ): Promise<Chat[]> {
        // Ensure Saved Messages chat exists
        await this.getOrCreateSavedMessagesChat(userId);

        const idRows = BaseService.query<{ id: string }>(
            `
      SELECT c.id
      FROM chats c
      JOIN chat_members cm ON c.id = cm.chat_id
      WHERE cm.user_id = ?
      ${options.type ? 'AND c.type = ?' : ''}
      ORDER BY (c.type = 'SAVED') DESC, c.updated_at DESC, c.id ASC
    `,
            options.type ? [userId, options.type] : [userId]
        );

        if (idRows.length === 0) return [];

        const rows = BaseService.queryIn<ChatListRow>(
            `SELECT c.id AS id, c.type AS type, c.title AS title,
                    c.description AS description, c.avatar_url AS avatar_url,
                    c.creator_id AS creator_id, c.is_e2ee AS is_e2ee,
                    c.disappearing_ttl_seconds AS disappearing_ttl_seconds,
                    c.created_at AS created_at, c.updated_at AS updated_at,
                    (SELECT COUNT(*) FROM chat_members mc WHERE mc.chat_id = c.id) AS member_count,
                    (SELECT pm.message_id FROM pinned_messages pm WHERE pm.chat_id = c.id LIMIT 1) AS pinned_message_id,
                    cm.is_muted AS is_muted,
                    cm.role AS viewer_role
             FROM chats c
             JOIN chat_members cm ON c.id = cm.chat_id AND cm.user_id = ?
             WHERE c.id IN ({{IN}})
             ORDER BY (c.type = 'SAVED') DESC, c.updated_at DESC, c.id ASC`,
            idRows.map((r) => r.id),
            [userId]
        );

        return await this.buildChats(rows, userId);
    }

    static getChatMemberIds(chatId: string): string[] {
        const rows = BaseService.query<{ user_id: string }>(
            `
              SELECT user_id FROM chat_members WHERE chat_id = ?
            `,
            [chatId]
        );
        return rows.map((r) => r.user_id);
    }

    /**
     * Check if a chat is configured for end-to-end encryption
     */
    static async isGroupRoom(id:string) {
        const sql="SELECT type FROM chats WHERE id=";
        const row=gatewayStore ? (await gatewayStore.query(sql+'$1',[id])).rows[0]
            : BaseService.queryOne<{type:string}>(sql+'?',[id]);
        return row?.type !== 'DIRECT';
    }

    static async isChatE2EE(chatId: string): Promise<boolean> {
        if (gatewayStore) return Boolean((await gatewayStore.query(
            'SELECT is_e2ee FROM chats WHERE id=$1',[chatId])).rows[0]?.is_e2ee);
        const row = BaseService.queryOne<{ is_e2ee: number }>(
            'SELECT is_e2ee FROM chats WHERE id = ?',
            [chatId]
        );
        return row ? Boolean(row.is_e2ee) : false;
    }

    /** Per-chat disappearing timer in seconds (0 = off). */
    static getDisappearingTtl(chatId: string): number {
        const row = BaseService.queryOne<{ disappearing_ttl_seconds: number }>(
            'SELECT disappearing_ttl_seconds FROM chats WHERE id = ?',
            [chatId]
        );
        return row?.disappearing_ttl_seconds ?? 0;
    }

    /** Set the chat's disappearing timer. 0 disables it. Caller (route) must
     *  have already verified membership. */
    static setDisappearingTtl(chatId: string, ttlSeconds: number): void {
        BaseService.execute(
            'UPDATE chats SET disappearing_ttl_seconds = ? WHERE id = ?',
            [ttlSeconds, chatId]
        );
    }

    static isChatMember(chatId: string, userId: string): boolean {
        const row = BaseService.queryOne<{ 1: number }>(
            `
                SELECT 1
                FROM chat_members
                WHERE chat_id = ?
                    AND user_id = ?
                LIMIT 1
            `,
            [chatId, userId]
        );

        return Boolean(row);
    }

    /**
     * Get the safety number for E2EE verification in a direct chat
     * @param chatId The chat ID
     * @param userId The current user's ID (to identify which peer to calculate with)
     * @returns Safety number string or null if not a direct chat or E2EE not enabled
     */
    static async getSafetyNumber(chatId: string, userId: string): Promise<string | null> {
        // Resolve the chat shape with a direct query instead of getChatById(): that
        // call already computes the safety number, so delegating to it created a
        // cycle (getChatById -> getSafetyNumber -> getChatById) that never settled.
        const chatRow = BaseService.queryOne<{ type: string; is_e2ee: number }>(
            `SELECT type, is_e2ee FROM chats WHERE id = ?`,
            [chatId]
        );
        if (!chatRow) {
            return null;
        }

        const peerUserId = this.getChatMemberIds(chatId).find((id) => id !== userId);
        return this.calculateSafetyNumber(
            userId,
            chatRow.type,
            Boolean(chatRow.is_e2ee),
            peerUserId
        );
    }

    /**
     * Shared safety-number computation for a direct chat.
     *
     * Deliberately takes the already-known chat shape as arguments and never calls
     * getChatById(), so it is safe to invoke from getChatById() itself. Returns null
     * for any chat that is not a 1:1 E2EE chat, or when the peer's identity key
     * cannot be resolved.
     */
    private static async calculateSafetyNumber(
        userId: string,
        chatType: string,
        isE2EE: boolean,
        peerUserId?: string
    ): Promise<string | null> {
        if (chatType !== 'DIRECT' || !isE2EE || !peerUserId) {
            return null;
        }

        try {
            return await SignalProtocolService.calculateSafetyNumber(userId, peerUserId);
        } catch (error) {
            console.warn('Failed to calculate safety number for chat:', error);
            return null;
        }
    }

    static getChatMembers(chatId: string): ChatMember[] {
        const rows = BaseService.query(
            `
      SELECT cm.*, u.username, u.display_name, u.avatar_url, u.is_bot
      FROM chat_members cm
      JOIN visible_profiles u ON cm.user_id = u.id
      WHERE cm.chat_id = ?
    `,
            [chatId]
        ) as any[];

        return this.formatMembers(rows);
    }

    static async listMembers(chatId: string): Promise<ChatMember[]> {
        return gatewayStore ? this.formatMembers(await gatewayStore.members(chatId)) : this.getChatMembers(chatId);
    }

    private static formatMembers(rows: any[]): ChatMember[] {
        return rows.map((r) => ({
            id: r.id,
            chat_id: r.chat_id,
            user_id: r.user_id,
            role: r.role,
            last_read_message_id: r.last_read_message_id,
            unread_count: r.unread_count,
            is_muted: Boolean(r.is_muted),
            joined_at: r.joined_at,
            user: {
                id: r.user_id,
                username: r.username,
                display_name: r.display_name,
                avatar_url: r.avatar_url,
                is_bot: Boolean(r.is_bot),
            },
        }));
    }

    static async isAllowedToSend(chatId: string, userId: string): Promise<boolean> {
        if (gatewayStore) return gatewayStore.canSend(chatId,userId);
        const chatRow = BaseService.queryOne<{ type: string }>(
            `SELECT type FROM chats WHERE id = ?`,
            [chatId]
        );
        if (!chatRow) return false;

        const memberRow = BaseService.queryOne<{ role: string }>(
            `SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?`,
            [chatId, userId]
        );
        if (!memberRow) return false;

        if (chatRow.type !== 'CHANNEL') {
            return true;
        }

        return memberRow.role === 'OWNER' || memberRow.role === 'ADMIN';
    }
}
