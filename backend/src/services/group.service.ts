import crypto from 'node:crypto';
import { db } from '../db/index.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { BaseService } from './base.service.js';
import { Chat, ChatType, UserRole, UserSummary, Message } from '../types/protocol.js';
import { ChatService } from './chat.service.js';
import { MessageService } from './message.service.js';
import { PresenceService } from './presence.service.js';

export class GroupService {
    static async createGroup(params: {
        creatorId: string;
        title: string;
        description?: string;
        avatarUrl?: string;
        type: ChatType; // 'GROUP', 'SUPERGROUP', 'CHANNEL'
        memberIds?: string[];
    }): Promise<Chat> {
        const chatId = `chat_${params.type.toLowerCase()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const avatar =
            params.avatarUrl ||
            `https://api.dicebear.com/7.x/shapes/svg?seed=${encodeURIComponent(params.title)}`;

        if (gatewayStore) {
            const memberIds = [...new Set([params.creatorId,...(params.memberIds ?? [])])];
            await gatewayStore.adminTransaction(async query => {
                await query(`INSERT INTO chats(id,type,title,description,avatar_url,creator_id,is_e2ee)
                    VALUES ($1,$2,$3,$4,$5,$6,1)`,
                    [chatId,params.type,params.title,params.description || '',avatar,params.creatorId]);
                const rows = memberIds.map(uid=>({uid,id:'cm_'+crypto.randomUUID()}));
                await query(`INSERT INTO chat_members(id,chat_id,user_id,role)
                    SELECT id,$1,uid,CASE WHEN uid=$2 THEN 'OWNER' ELSE 'MEMBER' END
                    FROM jsonb_to_recordset($3::jsonb) AS m(id text,uid text)`,
                    [chatId,params.creatorId,JSON.stringify(rows)]);
                const message = 'msg_'+crypto.randomUUID();
                await query(`INSERT INTO messages(id,chat_id,sender_id,type,content_text)
                    VALUES ($1,$2,$3,'SYSTEM',$4)`,[message,chatId,params.creatorId,
                    params.type==='CHANNEL' ? 'Channel created.' : 'Group created.']);
                await query(`INSERT INTO message_receipts(id,message_id,user_id,status)
                    VALUES ($1,$2,$3,'SENT')`,['rcpt_'+crypto.randomUUID(),message,params.creatorId]);
            });
            PresenceService.broadcastToUsers(memberIds, {
                type:'chat:created',payload:{chat_id:chatId,title:params.title,type:params.type},timestamp:Date.now(),
            });
            return (await ChatService.getChatById(chatId,params.creatorId))!;
        }
        BaseService.execute(
            `
      INSERT INTO chats (id, type, title, description, avatar_url, creator_id, is_e2ee)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `,
            [chatId, params.type, params.title, params.description || '', avatar, params.creatorId]
        );

        // Add creator as OWNER
        const cmId = `cm_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        BaseService.execute(
            `
      INSERT INTO chat_members (id, chat_id, user_id, role)
      VALUES (?, ?, ?, 'OWNER')
    `,
            [cmId, chatId, params.creatorId]
        );

        // Add invited members
        if (params.memberIds && params.memberIds.length > 0) {
            for (const uid of params.memberIds) {
                if (uid !== params.creatorId) {
                    const mId = `cm_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
                    BaseService.execute(
                        `
            INSERT OR IGNORE INTO chat_members (id, chat_id, user_id, role)
            VALUES (?, ?, ?, 'MEMBER')
          `,
                        [mId, chatId, uid]
                    );
                }
            }
        }

        // System greeting message
        MessageService.createMessage({
            chatId,
            senderId: params.creatorId,
            contentText: `${params.type === 'CHANNEL' ? 'Channel' : 'Group'} "${params.title}" created.`,
            type: 'SYSTEM',
        });

        // `MessageService.createMessage` only persists; broadcasting is the
        // caller's job (the WS send handler does it for client sends). A group's
        // system greeting is created here, outside that path, so invited members
        // would otherwise never hear about the chat and it would not appear in
        // their chat list until their next full reload. Announce the chat
        // itself so every member can pull the new entry.
        const memberIds = [params.creatorId, ...(params.memberIds || [])].filter(
            (uid, index, all) => all.indexOf(uid) === index
        );
        PresenceService.broadcastToUsers(memberIds, {
            type: 'chat:created',
            payload: { chat_id: chatId, title: params.title, type: params.type },
            timestamp: Date.now(),
        });

        return (await ChatService.getChatById(chatId, params.creatorId))!;
    }

    static async addMember(
        chatId: string,
        userId: string,
        role: UserRole = 'MEMBER'
    ): Promise<Chat> {
        const mId = `cm_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        BaseService.execute(
            `
      INSERT OR IGNORE INTO chat_members (id, chat_id, user_id, role)
      VALUES (?, ?, ?, ?)
    `,
            [mId, chatId, userId, role]
        );

        BaseService.execute(`UPDATE chats SET updated_at = datetime('now') WHERE id = ?`, [chatId]);
        return (await ChatService.getChatById(chatId, userId))!;
    }

    static async addMembers(chatId: string, userIds: string[], addedByUserId: string) {
        for (const uid of userIds) {
            const mId = `cm_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
            BaseService.execute(
                `
        INSERT OR IGNORE INTO chat_members (id, chat_id, user_id, role)
        VALUES (?, ?, ?, 'MEMBER')
      `,
                [mId, chatId, uid]
            );
        }

        BaseService.execute(`UPDATE chats SET updated_at = datetime('now') WHERE id = ?`, [chatId]);

        // Same reason as createGroup: a newly added member has no idea this chat
        // exists until something tells them. `addedByUserId` is included so the
        // adder's display name refreshes for the new member's view.
        const title = BaseService.queryOne<{ title: string | null }>(
            `SELECT title FROM chats WHERE id = ?`,
            [chatId]
        )?.title ?? '';
        PresenceService.broadcastToUsers([addedByUserId, ...userIds], {
            type: 'chat:created',
            payload: { chat_id: chatId, title },
            timestamp: Date.now(),
        });
    }

    static removeMember(chatId: string, userId: string, ban?: {id:string; actor:string; reason:string|null}) {
        BaseService.transaction(conn => {
            if (ban) {
                conn.prepare('INSERT INTO chat_bans (id,chat_id,user_id,banned_by,reason) VALUES (?,?,?,?,?)')
                    .run(ban.id,chatId,userId,ban.actor,ban.reason);
            }
            conn.prepare('DELETE FROM chat_members WHERE chat_id=? AND user_id=?').run(chatId,userId);
            conn.prepare(`DELETE FROM outbox_queue WHERE chat_id=? AND recipient_user_id=?
                AND status='PENDING' AND id GLOB 'replay_*'`).run(chatId,userId);
        }, true);
    }

    static async changePin(chat: string, actor: string, message: string | null): Promise<boolean> {
        const now = new Date().toISOString();
        if (gatewayStore) return gatewayStore.adminTransaction(async query => {
            // Serialize competing pins, including when the chat has no pin yet.
            const membership = await query(`SELECT c.id FROM chats c JOIN chat_members cm ON cm.chat_id=c.id
                WHERE c.id=$1 AND cm.user_id=$2 FOR UPDATE OF c,cm`, [chat,actor]);
            if (!membership.length) return false;
            if (message !== null && !(await query(`SELECT id FROM messages WHERE chat_id=$1 AND id=$2
                AND is_deleted=0 AND (expires_at IS NULL OR expires_at::timestamptz>now()) FOR UPDATE`, [chat,message])).length) return false;
            await query('UPDATE messages SET is_pinned=0 WHERE chat_id=$1 AND is_pinned=1',[chat]);
            await query('DELETE FROM pinned_messages WHERE chat_id=$1',[chat]);
            if (message !== null) {
                await query('INSERT INTO pinned_messages(chat_id,message_id,pinned_by,created_at) VALUES ($1,$2,$3,$4)',[chat,message,actor,now]);
                await query('UPDATE messages SET is_pinned=1 WHERE chat_id=$1 AND id=$2',[chat,message]);
            }
            return true;
        });
        return BaseService.transaction(conn => {
            if (!conn.prepare('SELECT 1 FROM chat_members WHERE chat_id=? AND user_id=?').get(chat,actor)) return false;
            if (message !== null && !conn.prepare(`SELECT id FROM messages WHERE chat_id=? AND id=?
                AND is_deleted=0 AND (expires_at IS NULL OR datetime(expires_at)>datetime('now'))`).get(chat,message)) return false;
            conn.prepare('UPDATE messages SET is_pinned=0 WHERE chat_id=? AND is_pinned=1').run(chat);
            conn.prepare('DELETE FROM pinned_messages WHERE chat_id=?').run(chat);
            if (message !== null) {
                conn.prepare('INSERT INTO pinned_messages(chat_id,message_id,pinned_by,created_at) VALUES (?,?,?,?)').run(chat,message,actor,now);
                conn.prepare('UPDATE messages SET is_pinned=1 WHERE chat_id=? AND id=?').run(chat,message);
            }
            return true;
        }, true);
    }

    static async getPinnedMessage(chatId: string): Promise<Message | null> {
        const row = gatewayStore ? (await gatewayStore.query(
            'SELECT message_id FROM pinned_messages WHERE chat_id=$1',[chatId])).rows[0] : BaseService.queryOne<{ message_id: string }>(
            `SELECT message_id FROM pinned_messages WHERE chat_id = ?`,
            [chatId]
        );
        if (!row) return null;
        return await MessageService.getMessageById(row.message_id);
    }
}
