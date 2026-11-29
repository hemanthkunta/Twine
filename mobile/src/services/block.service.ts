import api, { ApiError } from './api';

/**
 * The machine-readable codes this service raises.
 *
 *  - `BLOCK_INVALID_USER` — there is no user to block or unblock.
 *  - `BLOCK_SELF` — the user tried to block themselves. The backend refuses
 *    that too (`BlockService.blockUser` returns `false`), but the phone
 *    refuses it first so it never sends a request that cannot succeed.
 *  - `BLOCK_RESPONSE_INVALID` — a 2xx answer that carried no list (or no
 *    `success` where one was required).
 */
export const BLOCK_ERROR_CODES = {
  invalidUser: 'BLOCK_INVALID_USER',
  self: 'BLOCK_SELF',
  responseInvalid: 'BLOCK_RESPONSE_INVALID',
} as const;

/**
 * Blocking a contact — the mobile client's side of the backend's three
 * blocking routes.
 *
 * What blocking actually does, according to the backend:
 *
 *  - The WebSocket send handler refuses to deliver a message to a blocked
 *    contact (`BlockService.isBlocked(sender, recipient)` → the frame answers
 *    `BLOCKED`), and the WebRTC handler refuses the call.
 *  - The blocked contact's chat is **not** removed from the server, and the
 *    history is **not** deleted. Hiding the chat is a presentation choice the
 *    client makes — the server keeps the conversation, and unblocking brings
 *    it back.
 *
 * So the service reports what the server confirmed and nothing more. It does
 * not claim that the history was deleted, and it does not pretend the other
 * side knows: the backend never tells them.
 *
 * The service goes through `ApiService.call`, so every request carries the
 * access token, is renewed once when the server answers `419`, and every
 * failure arrives as an `ApiError` carrying the server's status and message.
 */
export class BlockService {
  /**
   * The users this account has blocked.
   *
   * The server answers `{ blockedUserIds }` — a list of ids, not profiles.
   * The client uses it to hide those conversations from the chat list.
   */
  static async list(): Promise<string[]> {
    const response = await api.call<{ blockedUserIds?: unknown }>('GET', '/users/blocked');

    const ids = response?.blockedUserIds;
    if (!Array.isArray(ids)) {
      // A 2xx without a list is not a list.
      throw new ApiError(
        'The server did not return the blocked contacts',
        undefined,
        BLOCK_ERROR_CODES.responseInvalid,
      );
    }
    return ids.filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  /**
   * Block a contact.
   *
   * The server answers `{ success, blocked_user_id }`.
   *
   * `selfUserId` is the signed-in account's own id. Blocking yourself is
   * refused before the request leaves the device: the server answers
   * `success: false` for it, which the client would have to report as a
   * failure anyway.
   */
  static async block(userId: string, selfUserId?: string | null): Promise<string> {
    const id = normalizeUserId(userId);
    refuseSelfBlock(selfUserId, id);

    const response = await api.call<{ success?: boolean; blocked_user_id?: string }>(
      'POST',
      `/users/${encodeURIComponent(id)}/block`,
    );

    if (!response?.success || response.blocked_user_id !== id) {
      throw new ApiError(
        'The server did not confirm the block',
        undefined,
        BLOCK_ERROR_CODES.responseInvalid,
      );
    }
    return id;
  }

  /**
   * Unblock a contact.
   *
   * The server answers `{ success, unblocked_user_id }`.
   */
  static async unblock(userId: string): Promise<string> {
    const id = normalizeUserId(userId);

    const response = await api.call<{ success?: boolean; unblocked_user_id?: string }>(
      'POST',
      `/users/${encodeURIComponent(id)}/unblock`,
    );

    if (!response?.success || response.unblocked_user_id !== id) {
      throw new ApiError(
        'The server did not confirm the unblock',
        undefined,
        BLOCK_ERROR_CODES.responseInvalid,
      );
    }
    return id;
  }

  /**
   * Is this user blocked?
   *
   * The list is kept as a `Set` by the caller, so this is a membership test.
   */
  static isBlocked(userId: string, blockedIds: ReadonlySet<string> | null | undefined): boolean {
    if (!blockedIds) return false;
    return blockedIds.has(userId);
  }
}

/**
 * The user id, or a refusal that names the problem.
 */
function normalizeUserId(userId: string): string {
  const id = typeof userId === 'string' ? userId.trim() : '';
  if (!id) {
    throw new ApiError(
      'There is nobody to block',
      undefined,
      BLOCK_ERROR_CODES.invalidUser,
    );
  }
  return id;
}

/**
 * The account's own id cannot be blocked.
 */
function refuseSelfBlock(selfUserId: string | null | undefined, targetUserId: string): void {
  if (!selfUserId) return;
  if (selfUserId !== targetUserId) return;
  throw new ApiError(
    'You cannot block yourself',
    undefined,
    BLOCK_ERROR_CODES.self,
  );
}

export default BlockService;
