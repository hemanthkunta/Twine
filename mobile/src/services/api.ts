import { User, Chat, Message, UserSession, LoginResult, TwoFactorChallenge, ChatMember } from '../types';

const API_BASE = process.env.EXPO_PUBLIC_API_BASE_URL || 'http://localhost:4000/api';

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

class ApiService {
  private token: string | null = null;

  setToken(token: string) {
    this.token = token;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: any,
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
    return this.request<{ user: User; token: string }>(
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
  ): Promise<LoginResult & { user: User; token: string }> {
    return this.request<LoginResult & { user: User; token: string }>(
      'POST',
      '/auth/2fa/challenge',
      { challengeId, token },
    );
  }

  async getMe() {
    return this.request<{ user: User }>('GET', '/auth/me');
  }

  async logout() {
    return this.request<{ success: boolean }>('POST', '/auth/logout');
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
