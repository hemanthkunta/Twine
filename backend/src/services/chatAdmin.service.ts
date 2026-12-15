import { BaseService } from './base.service.js';
import { GroupService } from './group.service.js';
import { ChatService } from './chat.service.js';
import { ChatBan, ChatMember, UserRole, UserSummary } from '../types/protocol.js';
import crypto from 'node:crypto';

/**
 * The machine-readable codes the admin service raises.
 *
 * The routes turn them into statuses; the clients read the `code` so they
 * can tell *why* an action was refused instead of showing a generic failure.
 */
export const CHAT_ADMIN_ERROR_CODES = {
    chatNotFound: 'CHAT_NOT_FOUND',
    notAMember: 'NOT_A_MEMBER',
    notAnAdmin: 'NOT_AN_ADMIN',
    userNotFound: 'USER_NOT_FOUND',
    alreadyAMember: 'ALREADY_A_MEMBER',
    cannotRemoveOwner: 'CANNOT_REMOVE_OWNER',
    cannotDemoteOwner: 'CANNOT_DEMOTE_OWNER',
    onlyOwnerCanChangeAdmin: 'ONLY_OWNER_CAN_CHANGE_ADMIN',
    ownerCannotLeave: 'OWNER_CANNOT_LEAVE',
    cannotRemoveSelf: 'CANNOT_REMOVE_SELF',
    invalidRole: 'INVALID_ROLE',
    userIsBanned: 'USER_IS_BANNED',
    alreadyBanned: 'ALREADY_BANNED',
    notBanned: 'NOT_BANNED',
    cannotBanSelf: 'CANNOT_BAN_SELF',
    cannotBanOwner: 'CANNOT_BAN_OWNER',
} as const;

export type ChatAdminErrorCode =
    (typeof CHAT_ADMIN_ERROR_CODES)[keyof typeof CHAT_ADMIN_ERROR_CODES];

/** The HTTP status each code maps to. */
export const CHAT_ADMIN_ERROR_STATUS: Record<ChatAdminErrorCode, number> = {
    CHAT_NOT_FOUND: 404,
    NOT_A_MEMBER: 403,
    NOT_AN_ADMIN: 403,
    USER_NOT_FOUND: 404,
    ALREADY_A_MEMBER: 409,
    CANNOT_REMOVE_OWNER: 400,
    CANNOT_DEMOTE_OWNER: 400,
    ONLY_OWNER_CAN_CHANGE_ADMIN: 403,
    OWNER_CANNOT_LEAVE: 400,
    CANNOT_REMOVE_SELF: 400,
    INVALID_ROLE: 400,
    USER_IS_BANNED: 403,
    ALREADY_BANNED: 409,
    NOT_BANNED: 404,
    CANNOT_BAN_SELF: 400,
    CANNOT_BAN_OWNER: 400,
};

/** An admin action that was refused, with the reason and its status. */
export class ChatAdminError extends Error {
    readonly code: ChatAdminErrorCode;
    readonly status: number;

    constructor(code: ChatAdminErrorCode, message: string) {
        super(message);
        this.name = 'ChatAdminError';
        this.code = code;
        this.status = CHAT_ADMIN_ERROR_STATUS[code];
    }
}

/**
 * The group / channel administration rules.
 *
 * The backend already had the *operations* (`GroupService.addMember`,
 * `removeMember`), but **no route** exposed them — the browser and the phone
 * had nothing to call, which is why the feature was listed as
 * "known-incomplete".
 *
 * The rules this service enforces, for every chat type (`GROUP`,
 * `SUPERGROUP`, `CHANNEL`):
 *
 *  - an **owner** or an **admin** may add, remove and re-role members;
 *  - an **admin** may not touch another admin, and may not touch the owner;
 *  - only the **owner** may hand over the ownership, and handing it over
 *    makes the previous owner an admin;
 *  - the **owner** cannot be removed or demoted — the ownership has to be
 *    handed over first;
 *  - nobody may remove *themselves* through the removal route — leaving is
 *    its own action, with its own answer;
 *  - a **ban** is a removal with a consequence: the person cannot be added
 *    back until the ban is lifted.
 *
 * The rules are the same for a channel and for a group on purpose: a channel
 * that only its owner may administer and a group that anybody may turn into
 * a zoo are both worse than one rule everybody can predict.
 */
export class ChatAdminService {
    /** The chat's type, or `null` when the chat does not exist. */
    static getChatType(chatId: string): string | null {
        const row = BaseService.queryOne<{ type: string }>(
            `SELECT type FROM chats WHERE id = ?`,
            [chatId]
        );
        return row?.type ?? null;
    }

    /** The member row of one user, or `null` when they are not a member. */
    static getMembership(chatId: string, userId: string): { role: UserRole } | null {
        const row = BaseService.queryOne<{ role: UserRole }>(
            `SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?`,
            [chatId, userId]
        );
        return row ?? null;
    }

    /**
     * The caller's role.
     *
     * Throws when the chat does not exist (404) or when the caller is not a
     * member (403) — a stranger must not learn whether the chat is there.
     */
    static requireMembership(chatId: string, userId: string): UserRole {
        if (!ChatAdminService.getChatType(chatId)) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.chatNotFound,
                'Chat not found'
            );
        }
        const membership = ChatAdminService.getMembership(chatId, userId);
        if (!membership) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.notAMember,
                'You are not a member of this chat'
            );
        }
        return membership.role;
    }

    /**
     * The caller's role, and the refusal when they may not administer.
     *
     * The refusal is the same for a group and for a channel, so the rule is
     * one rule.
     */
    static requireAdmin(chatId: string, actorId: string): UserRole {
        const role = ChatAdminService.requireMembership(chatId, actorId);
        if (role !== 'OWNER' && role !== 'ADMIN') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.notAnAdmin,
                'Only the owner or an admin can perform this action'
            );
        }
        return role;
    }

    /** Whether the user exists at all. */
    private static userExists(userId: string): boolean {
        const row = BaseService.queryOne<{ id: string }>(
            `SELECT id FROM users WHERE id = ?`,
            [userId]
        );
        return Boolean(row);
    }

    /**
     * Add members to a chat.
     *
     * The users who are already members are skipped rather than refused: a
     * list that contains somebody who joined a second ago is not an error.
     *
     * A **banned** user is refused, and the whole request fails with it: a
     * ban is a decision, and quietly adding the person anyway would make
     * the button a lie. The ban has to be lifted first.
     */
    static async addMembers(
        chatId: string,
        userIds: string[],
        actorId: string
    ): Promise<ChatMember[]> {
        ChatAdminService.requireAdmin(chatId, actorId);

        const wanted = [...new Set(userIds.filter((id) => typeof id === 'string' && id.trim()))];
        if (wanted.length === 0) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.userNotFound,
                'No user was given'
            );
        }

        for (const userId of wanted) {
            if (!ChatAdminService.userExists(userId)) {
                throw new ChatAdminError(
                    CHAT_ADMIN_ERROR_CODES.userNotFound,
                    `No such user: ${userId}`
                );
            }
        }

        const banned = wanted.filter((userId) => ChatAdminService.isBanned(chatId, userId));
        if (banned.length > 0) {
            const names = banned
                .map((userId) => ChatAdminService.getUserSummary(userId)?.display_name || userId)
                .join(', ');
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.userIsBanned,
                `${names} ${banned.length === 1 ? 'is' : 'are'} banned from this chat — lift the ban first`
            );
        }

        const fresh = wanted.filter(
            (userId) => !ChatAdminService.getMembership(chatId, userId)
        );

        if (fresh.length > 0) {
            await GroupService.addMembers(chatId, fresh, actorId);
        }

        return ChatService.getChatMembers(chatId);
    }

    /**
     * Remove a member.
     *
     * The owner cannot be removed (the ownership has to be handed over
     * first) and nobody may remove themselves through this route (leaving is
     * its own action).
     */
    static removeMember(chatId: string, targetUserId: string, actorId: string): void {
        ChatAdminService.requireRemovableMember(chatId, targetUserId, actorId);
        GroupService.removeMember(chatId, targetUserId);
    }

    static requireRemovableMember(chatId: string, targetUserId: string, actorId: string): void {
        const actorRole = ChatAdminService.requireAdmin(chatId, actorId);

        if (targetUserId === actorId) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.cannotRemoveSelf,
                'Use the leave action to remove yourself'
            );
        }

        const target = ChatAdminService.getMembership(chatId, targetUserId);
        if (!target) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.userNotFound,
                'That user is not a member of this chat'
            );
        }

        if (target.role === 'OWNER') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.cannotRemoveOwner,
                'The owner cannot be removed — hand over the ownership first'
            );
        }

        if (target.role === 'ADMIN' && actorRole !== 'OWNER') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.onlyOwnerCanChangeAdmin,
                'Only the owner can remove an admin'
            );
        }

    }

    /**
     * Change a member's role.
     *
     * Handing over the ownership is the one change that moves power: only the
     * current owner may do it, and the previous owner becomes an admin.
     */
    static setRole(
        chatId: string,
        targetUserId: string,
        role: UserRole,
        actorId: string
    ): void {
        const actorRole = ChatAdminService.requireAdmin(chatId, actorId);

        if (role !== 'OWNER' && role !== 'ADMIN' && role !== 'MEMBER') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.invalidRole,
                'Role must be OWNER, ADMIN or MEMBER'
            );
        }

        const target = ChatAdminService.getMembership(chatId, targetUserId);
        if (!target) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.userNotFound,
                'That user is not a member of this chat'
            );
        }

        if (target.role === 'OWNER' && role !== 'OWNER') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.cannotDemoteOwner,
                'The owner cannot be demoted — hand over the ownership first'
            );
        }

        if (role === 'OWNER') {
            if (actorRole !== 'OWNER') {
                throw new ChatAdminError(
                    CHAT_ADMIN_ERROR_CODES.onlyOwnerCanChangeAdmin,
                    'Only the owner can hand over the ownership'
                );
            }
            // The new owner becomes the owner and the previous owner keeps
            // the chat as an admin — otherwise the chat would be left without
            // an owner.
            if (actorId === targetUserId) return;
            BaseService.transaction(conn => {
                const change = conn.prepare(`UPDATE chat_members
                    SET role = CASE WHEN user_id=? THEN 'OWNER' ELSE 'ADMIN' END
                    WHERE chat_id=? AND user_id IN (?,?)`)
                    .run(targetUserId, chatId, targetUserId, actorId);
                if (Number(change.changes) !== 2) throw Error('Membership changed during transfer');
            }, true);
            return;
        }

        if (target.role === 'ADMIN' && actorRole !== 'OWNER') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.onlyOwnerCanChangeAdmin,
                'Only the owner can change an admin’s role'
            );
        }

        BaseService.execute(
            `UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?`,
            [role, chatId, targetUserId]
        );
    }

    /**
     * Leave a chat.
     *
     * The owner has to hand over the ownership first — a chat without an
     * owner has nobody who could administer it.
     */
    static leave(chatId: string, userId: string): void {
        const role = ChatAdminService.requireMembership(chatId, userId);
        if (role === 'OWNER') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.ownerCannotLeave,
                'Hand over the ownership before leaving'
            );
        }
        GroupService.removeMember(chatId, userId);
    }

    // ── Bans ──────────────────────────────────────────────────────────
    //
    // A **removal** takes somebody out of the chat; a **ban** takes them out
    // *and* keeps them out. The difference is the row in `chat_bans`: while
    // it stands, `addMembers` refuses to put the person back. Without it
    // "remove" and "ban" would be the same button, and the second one would
    // be a lie.

    /**
     * Whether the user is banned from this chat.
     *
     * A banned user is not a member any more — the ban removes them — so
     * this is the only thing that keeps them out when somebody tries to add
     * them back.
     */
    static isBanned(chatId: string, userId: string): boolean {
        if (!chatId || !userId) return false;
        const row = BaseService.queryOne<{ id: string }>(
            `SELECT id FROM chat_bans WHERE chat_id = ? AND user_id = ? LIMIT 1`,
            [chatId, userId]
        );
        return Boolean(row);
    }

    /** The bans of one chat, newest first. */
    static listBans(chatId: string): ChatBan[] {
        const rows = BaseService.query<{
            id: string;
            chat_id: string;
            user_id: string;
            banned_by: string | null;
            reason: string | null;
            created_at: string;
        }>(
            `
        SELECT id, chat_id, user_id, banned_by, reason, created_at
        FROM chat_bans
        WHERE chat_id = ?
        ORDER BY created_at DESC, rowid DESC
      `,
            [chatId]
        );

        return rows.map((row) => ({ ...row, user: ChatAdminService.getUserSummary(row.user_id) }));
    }

    /** The public summary of one user, or `undefined` when there is none. */
    private static getUserSummary(userId: string): UserSummary | undefined {
        const row = BaseService.queryOne<{
            id: string;
            username: string;
            display_name: string;
            avatar_url: string | null;
            is_bot: number;
        }>(
            `SELECT id, username, display_name, avatar_url, is_bot FROM visible_profiles WHERE id = ?`,
            [userId]
        );
        if (!row) return undefined;
        return {
            id: row.id,
            username: row.username,
            display_name: row.display_name,
            avatar_url: row.avatar_url ?? undefined,
            is_bot: Boolean(row.is_bot),
        };
    }

    /**
     * Ban a member.
     *
     * The rules mirror the removal rules, because a ban *is* a removal with
     * a consequence:
     *
     *  - the caller must be an owner or an admin;
     *  - nobody may ban themselves — leaving is its own action;
     *  - the owner cannot be banned — the ownership has to be handed over
     *    first;
     *  - an admin may not ban another admin; only the owner may;
     *  - a person who is already banned is not banned twice.
     *
     * The member is removed from the chat as part of the ban. The caller has
     * to tell them — the member-list broadcast only reaches the members who
     * are **still** in the chat.
     */
    static banMember(
        chatId: string,
        targetUserId: string,
        actorId: string,
        reason?: string
    ): ChatBan {
        const actorRole = ChatAdminService.requireAdmin(chatId, actorId);

        if (targetUserId === actorId) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.cannotBanSelf,
                'Use the leave action to remove yourself'
            );
        }

        if (ChatAdminService.isBanned(chatId, targetUserId)) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.alreadyBanned,
                'That person is already banned from this chat'
            );
        }

        const target = ChatAdminService.getMembership(chatId, targetUserId);
        if (!target) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.userNotFound,
                'That user is not a member of this chat'
            );
        }

        if (target.role === 'OWNER') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.cannotBanOwner,
                'The owner cannot be banned — hand over the ownership first'
            );
        }

        if (target.role === 'ADMIN' && actorRole !== 'OWNER') {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.onlyOwnerCanChangeAdmin,
                'Only the owner can ban an admin'
            );
        }

        const banId = `ban_${crypto.randomBytes(8).toString('hex')}`;
        const trimmedReason = typeof reason === 'string' ? reason.trim() : '';

        GroupService.removeMember(chatId, targetUserId, {
            id: banId, actor: actorId, reason: trimmedReason || null,
        });

        return {
            id: banId,
            chat_id: chatId,
            user_id: targetUserId,
            banned_by: actorId,
            reason: trimmedReason || null,
            created_at: new Date().toISOString(),
            user: ChatAdminService.getUserSummary(targetUserId),
        };
    }

    /**
     * Lift a ban.
     *
     * The person stays out — lifting the ban does **not** add them back.
     * The chat's owner or an admin decides when they return, and that is
     * the "add people" action, which now works again.
     */
    static unbanMember(chatId: string, targetUserId: string, actorId: string): void {
        ChatAdminService.requireAdmin(chatId, actorId);

        if (!ChatAdminService.isBanned(chatId, targetUserId)) {
            throw new ChatAdminError(
                CHAT_ADMIN_ERROR_CODES.notBanned,
                'That person is not banned from this chat'
            );
        }

        BaseService.execute(`DELETE FROM chat_bans WHERE chat_id = ? AND user_id = ?`, [
            chatId,
            targetUserId,
        ]);
    }
}
