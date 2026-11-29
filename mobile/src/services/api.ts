import { User, Chat, Message, UserSession, LoginResult, TwoFactorChallenge, ChatMember } from '../types';

const API_BASE = process.env.EXPO_PUBLIC_API_BASE_URL || 'http://localhost:4000/api';

/**
 * The status the backend answers with for *every* authentication failure —
 * a missing header, a malformed token, an expired token, a revoked session.
 * See `authMiddleware` in `backend/src/http/routes.ts`.
 */
const AUTH_FAILED = 419;

/**
 * An API failure with the server's HTTP status and machine-readable code.
 *
 * The device registry uses those fields to distinguish a stale cached device
 * id (`409 DEVICE_CONFLICT`) from a device the user revoked
 * (`403 DEVICE_REVOKED`), and the Signal layer uses `404 DEVICE_404` to
 * recognise a peer installation that has since been removed.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Is this failure the end of the session, or a temporary problem?
 *
 * Only the server's *rejection* of the credentials ends a session: an
 * invalid or revoked refresh token answers `401`, a revoked session `419`.
 * Everything else — no network, a server that is down, a rate limiter — is
 * temporary. Treating those as "the session is over" signs the user out
 * every time the phone loses connectivity for a moment, which is both
 * wrong and destructive (the stored refresh token is thrown away with it).
 */
export function isSessionGoneError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const status = err.status;
  // No status at all: the request never reached the server.
  if (status === undefined) return false;
  // Only the two statuses the backend uses for a *credential* rejection:
  //   401 — the refresh token is invalid or revoked (`POST /auth/refresh`)
  //   419 — the access token is missing, invalid, expired, or its session was
  //         revoked (`authMiddleware` answers every auth failure with 419)
  //
  // Everything else says nothing about the session:
  //   403 — "not a member of this chat", "device has been revoked"
  //   404 — an unknown route, a missing key-directory entry
  //   400 — a validation error
  //   408 / 429 / 5xx — temporary, the client may try again
  //
  // Treating those as "the session is over" signed the user out **and threw
  // the stored refresh token away** over an ordinary permission error.
  return status === 401 || status === 419;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64url → a UTF-8 string. Returns null when the input is not base64. */
function decodeBase64Url(value: string): string | null {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);

  let binary = '';
  let buffer = 0;
  let bits = 0;
  for (const char of padded) {
    if (char === '=') break;
    const index = BASE64_ALPHABET.indexOf(char);
    if (index < 0) continue;
    buffer = (buffer << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      binary += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }

  try {
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return null;
  }
}

/**
 * When the access token expires, in milliseconds since the epoch.
 *
 * The claim is read from the token itself, so the client can renew a token
 * *before* the server rejects it. `null` means "the token does not say" —
 * the client then treats it as valid and lets the server decide.
 */
function readJwtExpiry(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const json = decodeBase64Url(parts[1]);
  if (!json) return null;

  try {
    const payload = JSON.parse(json);
    if (payload && typeof payload.exp === 'number') return payload.exp * 1000;
  } catch {
    // Not a JWT we understand — the server is the authority.
  }
  return null;
}

class ApiService {
  private token: string | null = null;
  private refreshToken: string | null = null;
  /** In-flight renewal, so parallel failures share one round trip. */
  private refreshPromise: Promise<string> | null = null;
  /**
   * Bumped whenever the session is replaced or cleared.
   *
   * A renewal is a round trip: while it is in flight the user can sign out
   * or sign in as somebody else. The answer belongs to the session that asked
   * for it, so it may only be applied while this counter is unchanged —
   * otherwise a stale renewal puts the *previous* account's credentials into
   * the current account's session (the UI would show Bob while every request
   * went out as Alice).
   */
  private sessionEpoch = 0;
  /** Told when the session cannot be renewed any more. */
  private sessionExpiredHandler: ((reason: Error) => void) | null = null;
  /** Told after every renewal, so the stored session can be updated. */
  private sessionRenewedHandler:
    | ((session: { token: string; refreshToken: string | null }) => void)
    | null = null;

  setToken(token: string) {
    this.token = token;
  }

  /**
   * Set the access token *and* the refresh token.
   *
   * The access token is short-lived (15 minutes). The refresh token is what
   * keeps the session alive past that, so a client that only stores the
   * access token silently stops working after a quarter of an hour.
   */
  setSession(token: string, refreshToken?: string | null) {
    // A new session invalidates every renewal that is still in flight: its
    // answer belongs to the session that was replaced.
    this.sessionEpoch++;
    this.refreshPromise = null;
    this.token = token;
    if (refreshToken !== undefined) this.refreshToken = refreshToken ?? null;
  }

  getAccessToken(): string | null {
    return this.token;
  }

  getRefreshToken(): string | null {
    return this.refreshToken;
  }

  /** Forget the session (sign-out, or a session the server refused). */
  clearSession() {
    this.sessionEpoch++;
    this.token = null;
    this.refreshToken = null;
    // A renewal that is still in flight belongs to the session that was just
    // cleared — it must not be shared with the next one.
    this.refreshPromise = null;
  }

  /**
   * Register the callback that runs when the session is gone for good.
   *
   * The app uses it to send the user back to the sign-in screen instead of
   * leaving a signed-out UI that keeps failing every request.
   */
  onSessionExpired(handler: ((reason: Error) => void) | null) {
    this.sessionExpiredHandler = handler;
  }

  /**
   * Register the callback that runs after every renewal.
   *
   * The server **rotates** the refresh token: the one that was used is
   * invalidated and a new one is handed out. A client that keeps the old one
   * (in the keystore, say) comes back with a refresh token the server has
   * already revoked — the next launch ends the session with "Invalid or
   * revoked refresh token". The app therefore rewrites the stored session
   * whenever the tokens change.
   */
  onSessionRenewed(
    handler: ((session: { token: string; refreshToken: string | null }) => void) | null,
  ) {
    this.sessionRenewedHandler = handler;
  }

  /**
   * Renew the access token with the refresh token.
   *
   * The server rotates the refresh token on every renewal, so the new one is
   * kept. Concurrent callers share one request: a burst of parallel calls
   * that all hit an expired token must not rotate the refresh token several
   * times in a row — the last rotation would win and the others would be
   * worthless.
   */
  async refreshSession(): Promise<string> {
    if (this.refreshPromise) return this.refreshPromise;

    const refreshToken = this.refreshToken;
    if (!refreshToken) {
      throw new ApiError(
        'The session cannot be renewed — sign in again',
        401,
        'AUTH_006',
      );
    }

    // The session this renewal belongs to. The server rotates the refresh
    // token, so the answer may only be applied to the session that asked for
    // it: a sign-out or a new sign-in that happens while the request is in
    // flight must not be overwritten by the answer to an older question.
    const epoch = this.sessionEpoch;

    const promise = (async () => {
      try {
        const res = await fetch(API_BASE + '/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        });

        const raw = await res.text();
        let payload: any = undefined;
        if (raw) {
          try {
            payload = JSON.parse(raw);
          } catch {
            payload = raw;
          }
        }

        if (!res.ok) {
          const message =
            payload && typeof payload === 'object' && typeof payload.error === 'string'
              ? payload.error
              : typeof payload === 'string' && payload
                ? payload
                : `HTTP ${res.status}`;
          const code =
            payload && typeof payload === 'object' && typeof payload.code === 'string'
              ? payload.code
              : undefined;
          throw new ApiError(message, res.status, code);
        }

        const token =
          payload && typeof payload.token === 'string'
            ? payload.token
            : payload && typeof payload.accessToken === 'string'
              ? payload.accessToken
              : null;
        if (!token) {
          throw new ApiError('The refresh response carried no access token', res.status);
        }

        // The session changed while the renewal was in flight — the user
        // signed out, or signed in as somebody else. The answer belongs to a
        // session that no longer exists, so it is dropped: applying it would
        // put the previous account's credentials into the current one.
        if (this.sessionEpoch !== epoch) {
          throw new ApiError(
            'The session changed while it was being renewed',
            409,
            'AUTH_008',
          );
        }

        this.token = token;
        if (payload && typeof payload.refreshToken === 'string') {
          this.refreshToken = payload.refreshToken;
        }
        // The refresh token was rotated: the stored session has to be
        // rewritten, or the next launch presents a revoked one.
        this.sessionRenewedHandler?.({
          token,
          refreshToken: this.refreshToken,
        });
        return token;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        // Only a rejection of the credentials ends the session. A phone that
        // is out of network for a moment must not be signed out — the stored
        // refresh token is the user's session, and throwing it away would
        // make them sign in again.
        //
        // The epoch guard matters here too: a renewal that failed after the
        // session was replaced must not clear — or report as expired — the
        // session that replaced it.
        if (isSessionGoneError(error) && this.sessionEpoch === epoch) {
          this.clearSession();
          this.sessionExpiredHandler?.(error);
        }
        throw error;
      }
    })();

    this.refreshPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.refreshPromise === promise) this.refreshPromise = null;
    }
  }

  /**
   * An access token that is valid right now.
   *
   * A token that is expired — or about to expire — is renewed first. This is
   * what the WebSocket uses before a reconnect: reconnecting with a dead
   * token would be closed by the server (`4001`) over and over again.
   */
  async ensureFreshToken(minRemainingMs = 60_000): Promise<string> {
    const token = this.token;
    if (!token) {
      throw new ApiError('Not signed in', 401, 'AUTH_006');
    }

    const expiresAt = readJwtExpiry(token);
    if (expiresAt !== null && expiresAt - Date.now() > minRemainingMs) {
      return token;
    }

    if (!this.refreshToken) {
      if (expiresAt !== null && expiresAt <= Date.now()) {
        throw new ApiError(
          'The session has expired — sign in again',
          401,
          'AUTH_007',
        );
      }
      // The token does not say when it expires: keep using it and let the
      // server decide.
      return token;
    }

    return this.refreshSession();
  }

  private async request<T>(
    method: string,
    path: string,
    body?: any,
    allowRefresh = true,
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.token) {
      headers['Authorization'] = 'Bearer ' + this.token;
    }

    const res = await fetch(API_BASE + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    const raw = await res.text();
    let payload: any = undefined;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = raw;
      }
    }

    if (!res.ok) {
      // The access token is short-lived. A client that has been open longer
      // than the token lives gets 419 on every call — while the *session* is
      // still perfectly alive. It is renewed with the refresh token and the
      // call is retried once.
      if (res.status === AUTH_FAILED && allowRefresh && this.refreshToken) {
        await this.refreshSession();
        return this.request<T>(method, path, body, false);
      }

      const message =
        payload && typeof payload === 'object' && typeof payload.error === 'string'
          ? payload.error
          : typeof payload === 'string' && payload
            ? payload
            : `HTTP ${res.status}`;
      const code =
        payload && typeof payload === 'object' && typeof payload.code === 'string'
          ? payload.code
          : undefined;
      throw new ApiError(message, res.status, code);
    }

    return payload as T;
  }

  /**
   * A public door to the request pipeline.
   *
   * The per-feature services (`poll.service.ts`, `thread.service.ts`, …) live
   * in their own modules so they can be developed and tested on their own,
   * but they must go through this client: it carries the access token, renews
   * it when the server answers `419`, and maps a failure to an `ApiError`
   * with the status and the machine-readable code. A feature service that
   * called `fetch` directly would lose all of that.
   *
   * `method` and `path` are the same pair `request` takes.
   */
  async call<T>(
    method: string,
    path: string,
    body?: any,
    allowRefresh = true,
  ): Promise<T> {
    return this.request<T>(method, path, body, allowRefresh);
  }

  // ── Auth ──────────────────────────────────────────────────────────
  async getDemoUsers() {
    return this.request<{
      users: Array<{ id: string; username: string }>;
    }>('GET', '/auth/demo-users');
  }

  async loginDemo(account: string) {
    const { users } = await this.getDemoUsers();
    const demoUser = users.find(
      (u) => u.username.toLowerCase() === account.toLowerCase(),
    );
    if (!demoUser) {
      throw new Error('Demo account "' + account + '" not found');
    }
    return this.request<{ user: User; token: string; refreshToken?: string }>(
      'POST',
      '/auth/demo-login',
      { userId: demoUser.id },
    );
  }

  async login(identifier: string, password: string): Promise<LoginResult> {
    const result = await this.request<LoginResult>('POST', '/auth/login', {
      identifier,
      password,
    });
    return result;
  }

  /**
   * Complete a second-factor challenge with a TOTP code or backup code.
   * The backend answers with the normal sign-in response.
   */
  async completeTwoFactorChallenge(
    challengeId: string,
    token: string,
  ): Promise<LoginResult & { user: User; token: string; refreshToken?: string }> {
    return this.request<LoginResult & { user: User; token: string; refreshToken?: string }>(
      'POST',
      '/auth/2fa/challenge',
      { challengeId, token },
    );
  }

  async getMe() {
    return this.request<{ user: User }>('GET', '/auth/me');
  }

  /**
   * End the session on the server.
   *
   * Without this the refresh token stays valid server-side until it expires,
   * so a sign-out only ever ended the session on this device.
   *
   * No renewal on the way out: a sign-out must not rotate the refresh token
   * (that would report a renewed session while the user is leaving, and the
   * renewed token would be written back to the keystore).
   */
  async logout() {
    return this.request<{ success: boolean }>(
      'POST',
      '/auth/logout',
      undefined,
      false,
    );
  }


  // ── Chats ─────────────────────────────────────────────────────────
  /**
   * Load every chat of the signed-in user.
   *
   * The server bounds the chat list (`limit`/`offset`) so that a long-lived
   * account cannot force an unbounded payload onto every client, so the pages
   * are fetched and concatenated here. The returned shape is unchanged for
   * callers.
   */
  async getChats() {
    const chats: Chat[] = [];
    const pageSize = 100;
    let offset = 0;

    for (;;) {
      const page = await this.request<{
        chats: Chat[];
        total?: number;
        has_more?: boolean;
      }>('GET', `/chats?limit=${pageSize}&offset=${offset}`);

      const pageChats = page.chats ?? [];
      chats.push(...pageChats);

      if (!page.has_more || pageChats.length === 0) break;
      offset += pageChats.length;
    }

    return { chats };
  }

  async createDirectChat(userId: string) {
    return this.request<{ chat: Chat }>('POST', '/chats/direct', {
      targetUserId: userId,
    });
  }

  async createGroup(title: string, memberIds: string[]) {
    return this.request<{ chat: Chat }>('POST', '/groups/create', {
      title,
      memberIds,
    });
  }

  // ── Messages ──────────────────────────────────────────────────────
  async getMessages(chatId: string, limit = 50, before?: string) {
    let path = '/chats/' + chatId + '/messages?limit=' + limit;
    if (before) path += '&before=' + before;
    return this.request<{ messages: Message[] }>('GET', path);
  }

  async markRead(chatId: string) {
    return this.request<{ success: boolean; count: number }>(
      'POST',
      '/chats/' + chatId + '/read-all',
    );
  }

  // ── Users ─────────────────────────────────────────────────────────
  async searchUsers(query: string) {
    return this.request<{ users: User[] }>('GET', '/users/search?q=' + encodeURIComponent(query));
  }

  async updateProfile(body: { displayName?: string; username?: string; bio?: string; avatarUrl?: string }) {
    return this.request<{ user: User }>('PUT', '/users/profile', body);
  }

  getApiOrigin() {
    return API_BASE.replace(/\/api\/?$/, '');
  }


  // ── Media Upload ──────────────────────────────────────────────────
  async uploadMedia(base64Data: string, fileName: string, mimeType: string, waveform?: number[]) {
    return this.request<{ media: { url: string; fileName: string; fileSize: number; mimeType: string } }>('POST', '/media/upload', {
      base64Data,
      fileName,
      mimeType,
      waveform,
    });
  }

  // ── Sessions ──────────────────────────────────────────────────────
  async getSessions() {
    return this.request<{ sessions: UserSession[] }>('GET', '/users/sessions');
  }

  async revokeSession(sessionId: string) {
    return this.request<{ success: boolean }>('POST', '/users/sessions/' + sessionId + '/revoke');
  }

  // ── E2EE keys and devices ─────────────────────────────────────────
  async publishPublicKey(publicKey: string) {
    return this.request<{ user_id: string; public_key: string }>('POST', '/keys/publish', {
      publicKey,
    });
  }

  async getPublicKey(userId: string) {
    return this.request<{ user_id: string; public_key: string }>('GET', '/keys/' + userId);
  }

  async publishPreKeyBundle(bundle: {
    registrationId: number;
    deviceId: number;
    preKeyId: number;
    preKeyPublic: string;
    signedPreKeyId: number;
    signedPreKeyPublic: string;
    signedPreKeySignature: string;
    identityKey: string;
    oneTimePreKeys: Array<{ id: number; publicKey: string }>;
  }) {
    const response = await this.request<{ success: boolean }>('POST', '/keys/bundle', bundle);
    return Boolean(response?.success);
  }

  async getPreKeyBundle(userId: string, deviceId?: number) {
    const encodedUserId = encodeURIComponent(userId);
    const path = deviceId
      ? '/keys/bundle/' + encodedUserId + '/' + deviceId
      : '/keys/bundle/' + encodedUserId;
    return this.request<{
      bundle: {
        registrationId: number;
        deviceId: number;
        preKeyId: number;
        preKeyPublic: string;
        signedPreKeyId: number;
        signedPreKeyPublic: string;
        signedPreKeySignature: string;
        identityKey: string;
        oneTimePreKeys: Array<{ id: number; publicKey: string }>;
      };
    }>('GET', path);
  }

  async listDevices() {
    return this.request<{
      devices: Array<{
        deviceId: number;
        deviceName: string | null;
        publicKey: string;
        isRevoked: boolean;
        installId: string | null;
        createdAt: string;
        lastSeenAt: string | null;
      }>;
    }>('GET', '/devices');
  }

  /**
   * Register this installation's Signal device.
   *
   * The server owns allocation. Omitting `deviceId` asks it for the next free
   * id; `installId` lets the server return the same id to a returning
   * installation. The public key is optional because the id is needed before
   * the Signal identity key exists; publishing the pre-key bundle fills it in.
   */
  async registerDevice(
    deviceId: number | undefined,
    deviceName: string | null,
    publicKey?: string,
    installId?: string,
  ) {
    const body: Record<string, unknown> = { deviceName, installId };
    if (deviceId !== undefined) body.deviceId = deviceId;
    if (publicKey !== undefined) body.publicKey = publicKey;

    return this.request<{
      device: {
        userId: string;
        deviceId: number;
        deviceName: string | null;
        publicKey: string;
        installId: string | null;
        isRevoked: boolean;
        createdAt: string;
        lastSeenAt: string | null;
      };
    }>('POST', '/devices', body);
  }

  /** The devices a peer has linked, including live identity and presence data. */
  async listPeerDevices(userId: string) {
    return this.request<{
      devices: Array<{
        deviceId: number;
        deviceName: string | null;
        publicKey: string;
        isRevoked: boolean;
        identityKey: string | null;
        registrationId: number | null;
        connected: boolean;
        lastSeenAt: string | null;
      }>;
    }>('GET', '/keys/devices/' + encodeURIComponent(userId));
  }

  /**
   * The published identity of one device.
   *
   * This endpoint is non-consuming: unlike the bundle endpoint, it never
   * spends one of the device's one-time pre-keys.
   */
  async getDeviceIdentity(userId: string, deviceId: number) {
    return this.request<{
      identity: {
        userId: string;
        deviceId: number;
        registrationId: number;
        identityKey: string;
      };
    }>('GET', '/keys/identity/' + encodeURIComponent(userId) + '/' + deviceId);
  }

  // ── Group sender keys ─────────────────────────────────────────────
  async getChatMembers(chatId: string) {
    return this.request<{ members: ChatMember[] }>('GET', '/chats/' + chatId + '/members');
  }

  async publishSenderKeys(
    chatId: string,
    keys: Array<{ recipientId: string; wrappedKey: string }>,
  ) {
    return this.request<{ success: boolean; stored: number }>(
      'POST',
      '/chats/' + chatId + '/sender-keys',
      { keys },
    );
  }

  async getSenderKeys(chatId: string) {
    return this.request<{
      keys: Array<{ sender_id: string; wrapped_key: string; updated_at?: string }>;
      my_recipients: string[];
    }>('GET', '/chats/' + chatId + '/sender-keys');
  }
}

export default new ApiService();
