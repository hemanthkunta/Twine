import api, { ApiError } from './api';

/**
 * The machine-readable codes this service raises.
 *
 *  - `SESSION_RESPONSE_INVALID` — a 2xx answer that carried no session list
 *    (or no `success` where one was required).
 *  - `SESSION_INVALID_ID` — a session id that is not a non-empty string.
 */
export const SESSION_ERROR_CODES = {
  responseInvalid: 'SESSION_RESPONSE_INVALID',
  invalidId: 'SESSION_INVALID_ID',
} as const;

/** The label of a field the server did not send. */
export const SESSION_LABEL_UNKNOWN = 'unknown';

/**
 * An active session, as the sheet needs it.
 *
 * The server's row carries the user id and the client version as well. The
 * user id is the account's own — it is on every row — and the client version
 * is only set by some clients, so neither is worth showing.
 */
export interface SessionSummary {
  /** The session id the server allocated. */
  id: string;
  /** The device the session belongs to. */
  deviceName: string;
  /** What kind of client the session is (`mobile`, `web`, …). */
  deviceType: string;
  /** Where the session connected from, when the server recorded it. */
  ipAddress: string | null;
  /** When the session was last active. */
  lastActiveAt: string;
  /** When the session was created. */
  createdAt: string;
}

/** The session row as the server sends it (`getUserSessions` in the backend). */
interface UserSessionWire {
  id?: unknown;
  device_name?: unknown;
  device_type?: unknown;
  ip_address?: unknown;
  last_active_at?: unknown;
  created_at?: unknown;
}

/**
 * The active sessions of the signed-in account.
 *
 * A session is a signed-in client: revoking it signs that client out. It is
 * **not** the same thing as revoking a device — a device may hold several
 * sessions over its lifetime, and a session does not destroy any key
 * material. The two live in separate lists in the UI for that reason.
 *
 * The service goes through `ApiService.call`, so every request carries the
 * access token, is renewed once when the server answers `419`, and every
 * failure arrives as an `ApiError` carrying the server's status and message.
 */
export class SessionsService {
  /** The active sessions. */
  static async list(): Promise<SessionSummary[]> {
    const response = await api.call<{ sessions?: UserSessionWire[] }>(
      'GET',
      '/users/sessions',
    );

    const rows = Array.isArray(response?.sessions) ? response.sessions : null;
    if (!rows) {
      // A 2xx without a session list is not a session list.
      throw new ApiError(
        'The server did not return the active sessions',
        undefined,
        SESSION_ERROR_CODES.responseInvalid,
      );
    }

    const sessions: SessionSummary[] = [];
    for (const row of rows) {
      const id = typeof row?.id === 'string' ? row.id.trim() : '';
      if (!id) continue; // a session without an id cannot be revoked
      sessions.push({
        id,
        deviceName:
          typeof row.device_name === 'string' && row.device_name.trim()
            ? row.device_name.trim()
            : SESSION_LABEL_UNKNOWN,
        deviceType:
          typeof row.device_type === 'string' && row.device_type.trim()
            ? row.device_type.trim()
            : SESSION_LABEL_UNKNOWN,
        ipAddress: typeof row.ip_address === 'string' && row.ip_address ? row.ip_address : null,
        lastActiveAt: typeof row.last_active_at === 'string' ? row.last_active_at : '',
        createdAt: typeof row.created_at === 'string' ? row.created_at : '',
      });
    }
    return sessions;
  }

  /**
   * Revoke a session — the client it belongs to is signed out.
   *
   * The server answers `{ success: true }` and pushes `auth:session_revoked`
   * to the account's sockets, so the other clients of the account find out
   * on their own.
   */
  static async revoke(sessionId: string): Promise<void> {
    const id = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!id) {
      throw new ApiError(
        'That is not a session',
        undefined,
        SESSION_ERROR_CODES.invalidId,
      );
    }

    const response = await api.call<{ success?: boolean }>(
      'POST',
      `/users/sessions/${encodeURIComponent(id)}/revoke`,
    );

    if (!response?.success) {
      throw new ApiError(
        'The server did not revoke the session',
        undefined,
        SESSION_ERROR_CODES.responseInvalid,
      );
    }
  }
}

export default SessionsService;
