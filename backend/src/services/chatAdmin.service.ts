import { BaseService } from './base.service.js';
import { GroupService } from './group.service.js';
import { ChatService } from './chat.service.js';
import { ChatMember, UserRole } from '../types/protocol.js';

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
 * `removeMember`) and a channel-specific guard
 * (`ChannelService.assertChannelAdmin`), but **no route** exposed them — the
 * browser and the phone had nothing to call, which is why the feature was
 * listed as "known-incomplete".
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
 *    its own action, with its own answer.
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

        GroupService.removeMember(chatId, targetUserId);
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
            BaseService.execute(
                `UPDATE chat_members SET role = 'OWNER' WHERE chat_id = ? AND user_id = ?`,
                [chatId, targetUserId]
            );
            BaseService.execute(
                `UPDATE chat_members SET role = 'ADMIN' WHERE chat_id = ? AND user_id = ?`,
                [chatId, actorId]
            );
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
}
