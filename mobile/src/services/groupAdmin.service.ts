import api, { ApiError } from './api';
import type { Chat, ChatBan, ChatMember } from '../types';

/**
 * The machine-readable codes the group administration service raises.
 *
 * The backend answers a refusal with `{ error, code }`; the codes are the
 * ones `backend/src/services/chatAdmin.service.ts` defines, so the phone can
 * say *why* an action was refused instead of showing a generic failure.
 */
export const GROUP_ADMIN_ERROR_CODES = {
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
  responseInvalid: 'GROUP_RESPONSE_INVALID',
} as const;

/** The role a member can have. */
export type MemberRole = 'OWNER' | 'ADMIN' | 'MEMBER';

/** The chat types the phone can create. */
export type CreatableChatType = 'GROUP' | 'CHANNEL';

/**
 * The group / channel administration service — the phone's side of the four
 * administration routes the backend gained (`POST /chats/:id/members`,
 * `DELETE /chats/:id/members/:userId`, `PUT /chats/:id/members/:userId`,
 * `POST /chats/:id/leave`) and of the two routes that already existed
 * (`GET /chats/:id/members`, `POST /groups/create`).
 *
 * The rules are the backend's, and the service does not try to be cleverer
 * than them: it refuses the actions the backend would refuse anyway, so the
 * user gets an answer without a round trip — but the server has the last
 * word.
 */
export class GroupAdminService {
  /**
   * The members of a chat.
   *
   * The backend answers `{ members }`; a 2xx without a list is a failure —
   * an empty member list is not the same as "the server did not answer".
   */
  static async getMembers(chatId: string): Promise<ChatMember[]> {
    const response = await api.call<{ members?: unknown }>(
      'GET',
      `/chats/${chatId}/members`,
    );
    if (!Array.isArray(response?.members)) {
      throw new ApiError(
        'The server did not return the member list',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
    return response.members as ChatMember[];
  }

  /**
   * Add members to a chat.
   *
   * The people who are already members are skipped by the backend, so a
   * list that contains somebody who joined a second ago is not an error.
   */
  static async addMembers(chatId: string, userIds: string[]): Promise<ChatMember[]> {
    const wanted = [...new Set(userIds.filter((id) => typeof id === 'string' && id.trim()))];
    if (wanted.length === 0) {
      throw new ApiError(
        'Nobody was selected',
        undefined,
        GROUP_ADMIN_ERROR_CODES.userNotFound,
      );
    }

    const response = await api.call<{ members?: unknown }>(
      'POST',
      `/chats/${chatId}/members`,
      { userIds: wanted },
    );
    if (!Array.isArray(response?.members)) {
      throw new ApiError(
        'The server did not return the member list',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
    return response.members as ChatMember[];
  }

  /** Remove a member from a chat. */
  static async removeMember(chatId: string, userId: string): Promise<void> {
    const response = await api.call<{ success?: unknown }>(
      'DELETE',
      `/chats/${chatId}/members/${userId}`,
    );
    if (response?.success !== true) {
      throw new ApiError(
        'The server did not confirm the removal',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
  }

  /**
   * Change a member's role.
   *
   * Handing over the ownership is the one change that moves power, so the
   * phone asks for a confirmation before it is sent — and only the owner can
   * send it.
   */
  static async setRole(
    chatId: string,
    userId: string,
    role: MemberRole,
  ): Promise<ChatMember[]> {
    if (role !== 'OWNER' && role !== 'ADMIN' && role !== 'MEMBER') {
      throw new ApiError(
        'Role must be OWNER, ADMIN or MEMBER',
        undefined,
        GROUP_ADMIN_ERROR_CODES.invalidRole,
      );
    }

    const response = await api.call<{ members?: unknown }>(
      'PUT',
      `/chats/${chatId}/members/${userId}`,
      { role },
    );
    if (!Array.isArray(response?.members)) {
      throw new ApiError(
        'The server did not return the member list',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
    return response.members as ChatMember[];
  }

  /**
   * Leave a chat.
   *
   * The owner cannot leave before handing the ownership over — the server
   * says so, and the phone says it first.
   */
  static async leave(chatId: string): Promise<void> {
    const response = await api.call<{ success?: unknown }>(
      'POST',
      `/chats/${chatId}/leave`,
      {},
    );
    if (response?.success !== true) {
      throw new ApiError(
        'The server did not confirm that you left',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
  }

  // ── Bans ──────────────────────────────────────────────────────────
  //
  // A **removal** takes somebody out of the chat; a **ban** takes them out
  // *and* keeps them out. The difference is the row in `chat_bans`: while it
  // stands, the "add people" route refuses to put the person back. Without
  // the ban, "remove" and "ban" would be the same button and the second one
  // would be a lie.
  //
  // The rules are the backend's: an owner or an admin may ban, nobody may
  // ban themselves, the owner cannot be banned, and an admin may not ban
  // another admin.

  /**
   * The people who are banned from a chat.
   *
   * Only an administrator may read the list — it names who was kept out and
   * why — so a plain member gets an error here. That is the backend's rule.
   */
  static async getBans(chatId: string): Promise<ChatBan[]> {
    const response = await api.call<{ bans?: unknown }>('GET', `/chats/${chatId}/bans`);
    if (!Array.isArray(response?.bans)) {
      throw new ApiError(
        'The server did not return the ban list',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
    return response.bans as ChatBan[];
  }

  /**
   * Ban a member.
   *
   * The person is removed from the chat as part of the ban and cannot be
   * added back until the ban is lifted.
   */
  static async banMember(
    chatId: string,
    userId: string,
    reason?: string,
  ): Promise<ChatBan[]> {
    const response = await api.call<{ bans?: unknown }>(
      'POST',
      `/chats/${chatId}/bans`,
      { userId, reason },
    );
    if (!Array.isArray(response?.bans)) {
      throw new ApiError(
        'The server did not return the ban list',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
    return response.bans as ChatBan[];
  }

  /**
   * Lift a ban.
   *
   * The person stays out — lifting the ban does **not** add them back. The
   * chat's owner or an admin decides when they return, and that is the "add
   * people" action, which now works again.
   */
  static async unbanMember(chatId: string, userId: string): Promise<ChatBan[]> {
    const response = await api.call<{ bans?: unknown }>(
      'DELETE',
      `/chats/${chatId}/bans/${encodeURIComponent(userId)}`,
    );
    if (!Array.isArray(response?.bans)) {
      throw new ApiError(
        'The server did not return the ban list',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
    return response.bans as ChatBan[];
  }

  /**
   * Create a group or a channel.
   *
   * A **channel** is broadcast-only: the backend lets only its owner and its
   * admins post in it, and everybody else reads. The phone says so before
   * the chat is created, so the difference is not a surprise afterwards.
   */
  static async createGroup(params: {
    title: string;
    description?: string;
    type: CreatableChatType;
    memberIds: string[];
  }): Promise<Chat> {
    const title = params.title?.trim();
    if (!title) {
      throw new ApiError(
        'A group needs a name',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }

    const response = await api.call<{ chat?: Chat }>('POST', '/groups/create', {
      title,
      description: params.description?.trim() || undefined,
      type: params.type,
      memberIds: [...new Set(params.memberIds)],
    });

    const chat = response?.chat;
    if (!chat || !chat.id) {
      throw new ApiError(
        'The server did not return the created group',
        undefined,
        GROUP_ADMIN_ERROR_CODES.responseInvalid,
      );
    }
    return chat;
  }
}

export default GroupAdminService;
