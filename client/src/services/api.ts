import {
    User,
    UserSummary,
    Chat,
    ChatListFilter,
    ChatMember,
    ChatBan,
    Message,
    UserSession,
    ChannelAnalytics,
    UserRole,
    SmartRepliesAnswer,
    SmartReplyReason,
} from '../types/index';

const API_BASE = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, '') || '/api';

// TODO #39: Keep the refresh endpoint and wire shape in one place so the
// backend contract can be changed without touching the request queue.
const AUTH_REFRESH_ENDPOINT = '/auth/refresh';
type AuthRefreshResponse = {
    accessToken?: string;
    refreshToken?: string | null;
    token?: string;
};

const buildAuthRefreshRequest = (refreshToken: string): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
});

const parseAuthRefreshResponse = (
    data: unknown
): { accessToken: string; refreshToken: string | null } | null => {
    if (!data || typeof data !== 'object') return null;
    const response = data as AuthRefreshResponse;
    const accessToken =
        typeof response.accessToken === 'string'
            ? response.accessToken
            : typeof response.token === 'string'
              ? response.token
              : null;
    const refreshToken =
        typeof response.refreshToken === 'string' ? response.refreshToken : null;
    return accessToken ? { accessToken, refreshToken } : null;
};

export interface TwoFactorStatus {
    enabled: boolean;
    enabledAt: string | null;
    backupCodesRemaining: number;
    pending: boolean;
}

export interface TwoFactorChallenge {
    requiresTwoFactor: true;
    challengeId: string;
    method: 'totp' | 'backup';
}

export interface AuthSession {
    user: User;
    token: string;
    accessToken?: string;
    refreshToken?: string;
    sessionId?: string;
}

export type AuthSignInResponse = AuthSession | TwoFactorChallenge;

/**
 * What the server says about a one-time code it has just sent.
 *
 * `channel` is the server's own classification of the identifier — the
 * browser never guesses it. `identifier` is what the code was sent to, so the
 * UI can show the user where to look.
 */
export interface OtpRequestResponse {
    identifier: string;
    /** Present on the SMS channel. */
    phoneNumber?: string;
    /** Present on the email channel. */
    email?: string;
    channel: 'sms' | 'email';
    expiresInSeconds?: number;
    resendAfterSeconds?: number;
    /** Outside production only — the server echoes the code so the flow can be driven. */
    devCode?: string;
}

export interface ScheduledMessage {
    id: string;
    chat_id: string;
    sender_id: string;
    reply_to_message_id: string | null;
    content_text: string;
    type: string;
    media_url: string | null;
    media_metadata: string | null;
    scheduled_at: string;
    sent_message_id: string | null;
    created_at: string;
}

/**
 * Why a token refresh ended the way it did.
 *
 * The distinction matters: a *rejected* refresh means the server refused the
 * credentials and the session is over, while an *unreachable* server means
 * nobody could say anything about the credentials at all. Treating the second
 * like the first signs the user out over a network blip.
 */
type RefreshOutcome = 'refreshed' | 'rejected' | 'unreachable' | 'no-token';

const readSessionId = (jwt: string) =>
    JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).session_id;

export class ApiService {
    static localBot(method:'GET'|'PUT'|'DELETE'|'POST', command?:string) {
        const payload = method === 'PUT' ? {scope:'commands:receive',allow:true}
            : method === 'POST' ? {command} : undefined;
        return this.request<{expires?:number|null;eventId?:string}|null>(
            '/bots/local/' + (method === 'POST' ? 'commands' : 'consent'),
            {method,body:JSON.stringify(payload)});
    }
    private static token: string | null = localStorage.getItem('auth_token');
    private static refreshToken: string | null = localStorage.getItem('refresh_token');
    private static refreshPromise: Promise<RefreshOutcome> | null = null;
    private static autoRefreshTimer: any = null;

    static init() {
        if (typeof window !== 'undefined') {
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible' && this.getRefreshToken()) {
                    this.refreshSession().catch(() => {});
                }
            });
            window.addEventListener('focus', () => {
                if (this.getRefreshToken()) {
                    this.refreshSession().catch(() => {});
                }
            });
            this.scheduleAutoRefresh();
        }
    }

    private static scheduleAutoRefresh() {
        if (this.autoRefreshTimer) {
            clearInterval(this.autoRefreshTimer);
        }
        this.autoRefreshTimer = setInterval(() => {
            if (this.getRefreshToken()) {
                this.refreshSession().catch(() => {});
            }
        }, 10 * 60 * 1000);
    }

    static setToken(token: string | null, refreshToken?: string | null) {
        this.token = token;
        if (token) {
            localStorage.setItem('auth_token', token);
        } else {
            localStorage.removeItem('auth_token');
        }

        if (refreshToken !== undefined) {
            this.refreshToken = refreshToken;
            if (refreshToken) {
                localStorage.setItem('refresh_token', refreshToken);
            } else {
                localStorage.removeItem('refresh_token');
            }
        }

        if (token && this.refreshToken) {
            this.scheduleAutoRefresh();
        } else if (!token && !this.refreshToken && this.autoRefreshTimer) {
            clearInterval(this.autoRefreshTimer);
            this.autoRefreshTimer = null;
        }
    }

    static getToken(): string | null {
        return this.token || localStorage.getItem('auth_token');
    }

    static getRefreshToken(): string | null {
        return this.refreshToken || localStorage.getItem('refresh_token');
    }

    static getMediaUrl(url: string): string {
        if (!url) return '';
        if (
            url.startsWith('http://') ||
            url.startsWith('https://') ||
            url.startsWith('data:') ||
            url.startsWith('blob:')
        ) {
            return url;
        }
        if (url.startsWith('/uploads/') || url.startsWith('uploads/')) {
            const cleanUrl = url.startsWith('/') ? url.slice(1) : url;
            return `${API_BASE}/${cleanUrl}`;
        }
        return `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
    }

    private static async request<T>(
        endpoint: string,
        options: RequestInit = {},
        isRetry = false
    ): Promise<T> {
        const token = this.getToken();
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            ...(options.headers as Record<string, string>),
        };

        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        try {
            const res = await fetch(`${API_BASE}${endpoint}`, {
                ...options,
                headers,
                signal: options.signal || controller.signal,
            });

            clearTimeout(timeoutId);

            if (res.status === 204) {
                return null as unknown as T;
            }

            const contentType = res.headers.get('content-type') || '';
            const isJson = contentType.includes('application/json');
            const data = isJson ? await res.json() : await res.text();

            if (!res.ok) {
                const isAuthEndpoint =
                    endpoint.includes('/auth/login') ||
                    endpoint.includes('/auth/register') ||
                    endpoint.includes('/auth/refresh') ||
                    endpoint.includes('/auth/request-otp') ||
                    endpoint.includes('/auth/verify-otp') ||
                    endpoint.includes('/auth/demo-login') ||
                    endpoint.includes('/auth/2fa/challenge');

                // The backend signals "authentication required" with 419 (see
                // authMiddleware: missing/malformed header, invalid or expired
                // token, revoked session). It never sends 401. Handling only 401
                // here meant an expired session never triggered the refresh or
                // the forced logout, leaving the client stuck instead.
                const isAuthFailure = res.status === 401 || res.status === 419;

                if (isAuthFailure && !isAuthEndpoint && !isRetry) {
                    const outcome = await this.refreshSessionDetailed();
                    if (outcome === 'refreshed') {
                        return this.request<T>(endpoint, options, true);
                    }
                    if (outcome === 'unreachable') {
                        // The server could not be reached, so it never said the
                        // credentials were bad. The token is kept: the session
                        // is probably still valid, the transport was not. The
                        // failure is reported as a transport failure (no HTTP
                        // status), so the caller can offer a retry instead of
                        // a sign-in form.
                        console.warn(
                            `Could not reach the server while renewing the session for ${endpoint}. The session is kept.`
                        );
                        throw new Error(
                            `Could not reach the server while renewing the session (${endpoint})`
                        );
                    }
                    console.warn('Silent refresh failed. Session expired on:', endpoint);
                    this.setToken(null, null);
                    window.dispatchEvent(new CustomEvent('auth:unauthorized'));
                } else if (isAuthFailure && !isAuthEndpoint && isRetry) {
                    this.setToken(null, null);
                    window.dispatchEvent(new CustomEvent('auth:unauthorized'));
                }

                const errorMsg = isJson ? data.error || `HTTP ${res.status}` : data || `HTTP ${res.status}`;
                // Carry the status and the server's error code on the error, so
                // callers can react to a specific failure (e.g. "this device
                // id belongs to another installation") instead of matching on
                // the message text.
                const error = new Error(errorMsg) as Error & { status?: number; code?: string };
                error.status = res.status;
                if (isJson && typeof data.code === 'string') {
                    error.code = data.code;
                }
                throw error;
            }

            return data as T;
        } catch (err: any) {
            clearTimeout(timeoutId);
            if (err.name === 'AbortError') {
                throw new Error(`Request timeout for ${endpoint}`);
            }
            throw err;
        }
    }

    /**
     * Renew the access token.
     *
     * @returns `true` when a new token was obtained. The reason a renewal
     * failed is available through {@link refreshSessionDetailed}.
     */
    static async refreshSession(): Promise<boolean> {
        return (await this.refreshSessionDetailed()) === 'refreshed';
    }

    /**
     * Renew the access token and report *why* it failed.
     *
     * A renewal that never reached the server ('unreachable') must not be
     * treated like a renewal the server refused ('rejected'): the first is a
     * network problem, the second is the end of the session.
     */
    private static async refreshSessionDetailed(): Promise<RefreshOutcome> {
        const rToken = this.getRefreshToken();
        if (!rToken) return 'no-token';

        if (this.refreshPromise) {
            return this.refreshPromise;
        }

        const original = this.getToken();
        // Compare session IDs only for coordinating local tabs. The server
        // authenticates every request. Never replay work under another login.
        const adoptRotation = (): RefreshOutcome | undefined => {
            const current = localStorage.getItem('refresh_token');
            const access = localStorage.getItem('auth_token');
            if (current === rToken && access === original) return;
            if (!current || !access || !original) return 'unreachable';
            try {
                const id = readSessionId(original);
                if (!id || id !== readSessionId(access)) return 'unreachable';
                this.token = access;
                this.refreshToken = current;
                return 'refreshed';
            } catch {
                return 'unreachable';
            }
        };
        const renew = async (): Promise<RefreshOutcome> => {
            const previous = adoptRotation();
            if (previous) return previous;
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);
            try {
                const res = await fetch(`${API_BASE}${AUTH_REFRESH_ENDPOINT}`, {
                    ...buildAuthRefreshRequest(rToken),
                    signal: controller.signal,
                });

                if (!res.ok) {
                    const rotated = adoptRotation();
                    if (rotated) return rotated;
                    if (res.status === 429 || res.status >= 500) return 'unreachable';
                    // The server answered and refused the refresh token.
                    return 'rejected';
                }

                const data = parseAuthRefreshResponse(await res.json());
                const rotated = adoptRotation();
                if (rotated) return rotated;
                if (data) {
                    this.setToken(data.accessToken, data.refreshToken || rToken);
                    return 'refreshed';
                }
                // The server answered with something this client cannot use.
                return 'rejected';
            } catch {
                // The server could not be reached at all.
                return 'unreachable';
            } finally {
                clearTimeout(timeoutId);
            }
        };
        const serialized = async (): Promise<RefreshOutcome> => {
            if (!navigator.locks) return renew();
            return await navigator.locks.request('twine:session-refresh', renew);
        };
        this.refreshPromise = serialized().catch((): RefreshOutcome => 'unreachable').finally(() => {
            this.refreshPromise = null;
        });

        return this.refreshPromise;
    }

    static async getDemoUsers(): Promise<{ users: UserSummary[] }> {
        return this.request('/auth/demo-users');
    }

    static async demoLogin(
        userId: string
    ): Promise<{ user: User; token: string; refreshToken?: string }> {
        const data = await this.request<{ user: User; token: string; refreshToken?: string }>(
            '/auth/demo-login',
            {
                method: 'POST',
                body: JSON.stringify({ userId }),
            }
        );
        this.setToken(data.token, data.refreshToken);
        return data;
    }

    /**
     * Ask the server to send a one-time code.
     *
     * The identifier is a phone number **or** an email address. The server
     * classifies it and answers with the channel it used, so the UI can say
     * where to look for the code. An email address is the free path: a
     * commercial SMS gateway charges per message, a mailbox does not.
     */
    static async requestOTP(identifier: string): Promise<OtpRequestResponse> {
        const value = identifier.trim();
        const data = await this.request<OtpRequestResponse>('/auth/request-otp', {
            method: 'POST',
            body: JSON.stringify({ identifier: value }),
        });
        return data;
    }

    static async verifyOTPAndSignIn(params: { identifier: string; otp: string }): Promise<AuthSignInResponse> {
        const data = await this.request<AuthSignInResponse>(
            '/auth/verify-otp',
            {
                method: 'POST',
                body: JSON.stringify({ identifier: params.identifier.trim(), otp: params.otp.trim() }),
            }
        );
        if ('requiresTwoFactor' in data) {
            return data;
        }
        this.setToken(data.token, data.refreshToken);
        return data;
    }

    static startLink() {
        return this.request<{ id: string; secret: string; number: string }>('/auth/device-link/start', { method: 'POST' });
    }

    static approveLink(id: string, number: string) {
        return this.request('/auth/device-link/approve', { method: 'POST', body: JSON.stringify({ id, number }) });
    }

    static pollLink(id: string, secret: string) {
        return this.request<AuthSignInResponse | { pending: true }>('/auth/device-link/poll', {
            method: 'POST', body: JSON.stringify({ id, secret }),
        });
    }

    static async login(
        identifier: string,
        password?: string
    ): Promise<AuthSignInResponse> {
        const data = await this.request<AuthSignInResponse>(
            '/auth/login',
            {
                method: 'POST',
                body: JSON.stringify({ identifier, password }),
            }
        );
        if ('requiresTwoFactor' in data) {
            return data;
        }
        this.setToken(data.token, data.refreshToken);
        return data;
    }

    // --- Two-factor authentication ---

    static async enableTwoFactor(): Promise<{
        secret: string;
        qrCodeUri: string;
        qrCodeDataUrl: string;
        pending: boolean;
    }> {
        return this.request('/auth/2fa/enable', {
            method: 'POST',
        });
    }

    static async verifyTwoFactor(token: string): Promise<{ valid: boolean; activated: boolean }> {
        return this.request('/auth/2fa/verify', {
            method: 'POST',
            body: JSON.stringify({ token }),
        });
    }

    static async disableTwoFactor(token: string): Promise<{ success: boolean }> {
        return this.request('/auth/2fa/disable', {
            method: 'POST',
            body: JSON.stringify({ token }),
        });
    }

    static async regenerateBackupCodes(token: string): Promise<{ backupCodes: string[] }> {
        return this.request('/auth/2fa/backup-codes', {
            method: 'POST',
            body: JSON.stringify({ token }),
        });
    }

    static async getTwoFactorStatus(): Promise<TwoFactorStatus> {
        return this.request('/auth/2fa/status');
    }

    static async completeTwoFactorChallenge(challengeId: string, token: string): Promise<AuthSession> {
        const data = await this.request<AuthSession>(
            '/auth/2fa/challenge',
            {
                method: 'POST',
                body: JSON.stringify({ challengeId, token }),
            }
        );
        const accessToken = data.token || data.accessToken;
        if (accessToken) {
            this.setToken(accessToken, data.refreshToken);
        }
        return data;
    }

    static async register(params: {
        phoneNumber: string;
        username: string;
        displayName: string;
        password?: string;
    }): Promise<{ user: User; token: string; refreshToken?: string }> {
        const data = await this.request<{ user: User; token: string; refreshToken?: string }>(
            '/auth/register',
            {
                method: 'POST',
                body: JSON.stringify(params),
            }
        );
        this.setToken(data.token, data.refreshToken);
        return data;
    }

    static async getMe(): Promise<{ user: User }> {
        return this.request('/auth/me');
    }

    static async updateProfile(params: {
        displayName?: string;
        bio?: string;
        avatarUrl?: string;
        username?: string;
    }): Promise<{ user: User }> {
        return this.request('/users/profile', {
            method: 'PUT',
            body: JSON.stringify(params),
        });
    }

    static async getSessions(): Promise<{ sessions: UserSession[] }> {
        const { sessions } = await this.request<{ sessions: UserSession[] }>('/users/sessions');
        // Only label the browser in the UI. The server authorizes session operations.
        const token = this.getToken();
        let current: unknown;
        try { if (token) current = readSessionId(token); } catch { /* Keep server labels. */ }
        return { sessions: sessions.map(s => s.id === current ? { ...s, is_current: true } : s) };
    }

    static async revokeSession(sessionId: string): Promise<{ success: boolean }> {
        return this.request(`/users/sessions/${sessionId}/revoke`, {
            method: 'POST',
        });
    }

    static async logout(): Promise<void> {
        try {
            // Some WebKit builds expose service workers but cannot query push subscriptions.
            const canQueryPush = 'serviceWorker' in navigator && 'PushManager' in window &&
                'Notification' in window && Notification.permission === 'granted';
            const registration = canQueryPush ? await navigator.serviceWorker.getRegistration() : undefined;
            const subscription = await registration?.pushManager.getSubscription();
            if (subscription) {
                await this.request('/push/subscribe', { method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }) });
                await subscription.unsubscribe();
            }
        } catch { /* Logout must still revoke the session if push removal fails. */ }
        try {
            const rToken = this.getRefreshToken();
            await this.request('/auth/logout', {
                method: 'POST',
                body: JSON.stringify({ refreshToken: rToken }),
            });
        } catch {
            // Ignore network errors during logout
        } finally {
            this.setToken(null, null);
        }
    }

    /**
     * One page of the user's chat list.
     *
     * The server bounds the list, so a client can hold a page of it and ask
     * for the rest as it needs it. The page carries the total number of chats
     * under the same filter, whether there is another page, the cursor for
     * that page, and the unread count across **every** chat — the account
     * badge cannot be computed from one page.
     *
     * The **filter** is applied by the server: a paged list can only be
     * filtered over the rows the client happens to hold, so a client-side
     * filter would quietly hide every conversation that is not on the page it
     * loaded.
     *
     * The **cursor** is the paging token. It is the ordering key of the last
     * row of the page the client holds, so the next page starts exactly where
     * that one stopped — even when a conversation received a message in
     * between and moved to the top of the list. An offset would skip or
     * repeat a row in that case.
     */
    static async getChatsPage(options: {
        limit?: number;
        offset?: number;
        filter?: ChatListFilter;
        cursor?: string | null;
    } = {}): Promise<{
        chats: Chat[];
        total: number;
        has_more: boolean;
        next_cursor: string | null;
        unread_total: number;
    }> {
        const limit = Math.max(1, Math.trunc(options.limit ?? 50));
        const query = new URLSearchParams();
        query.set('limit', String(limit));

        const cursor = options.cursor?.trim();
        if (cursor) {
            query.set('cursor', cursor);
        } else {
            const offset = Math.max(0, Math.trunc(options.offset ?? 0));
            if (offset > 0) query.set('offset', String(offset));
        }

        const filter = options.filter && options.filter !== 'all' ? options.filter : null;
        if (filter) query.set('filter', filter);

        const page = await this.request<{
            chats: Chat[];
            total?: number;
            has_more?: boolean;
            next_cursor?: string | null;
            unread_total?: number;
        }>(`/chats?${query.toString()}`);

        return {
            chats: page.chats ?? [],
            total: page.total ?? 0,
            has_more: page.has_more === true,
            next_cursor: page.next_cursor ?? null,
            unread_total: page.unread_total ?? 0,
        };
    }

    /**
     * The chats of the signed-in user whose title — or whose peer's name —
     * matches a query.
     *
     * The search runs on the server because the chat list is **paged**: a
     * client that filtered the rows it happened to hold would stop finding
     * the conversations that are not on the page it loaded.
     */
    static async searchChats(
        query: string,
        options: { limit?: number } = {}
    ): Promise<{ chats: Chat[] }> {
        const needle = String(query ?? '').trim();
        if (needle.length === 0) return { chats: [] };

        const limit = Math.max(1, Math.trunc(options.limit ?? 50));
        const result = await this.request<{ chats?: Chat[] }>(
            `/chats/search?q=${encodeURIComponent(needle)}&limit=${limit}`
        );
        return { chats: result.chats ?? [] };
    }

    /**
     * One chat of the signed-in user, in the same shape a chat-list row has.
     *
     * The chat list is paged, so a client can name a chat that is not on the
     * page it holds — a conversation opened from a search result, or a chat
     * created while the list was showing older pages. This reads that one row.
     */
    static async getChat(chatId: string): Promise<{ chat: Chat }> {
        return this.request(`/chats/${encodeURIComponent(chatId)}`);
    }

    /**
     * Load every chat of the signed-in user.
     *
     * The server bounds the chat list (`limit`/`offset`) so that a long-lived
     * account cannot force an unbounded payload onto every client, so the
     * pages are fetched and concatenated here. The returned shape is
     * unchanged for callers.
     *
     * This is the **whole** list on purpose: it is what the history transfer
     * exports (every chat of the account is a candidate) and what the forward
     * picker offers (a message can be forwarded to any conversation). The chat
     * *list* itself uses `getChatsPage()` and never walks the whole account.
     */
    static async getChats(): Promise<{ chats: Chat[] }> {
        const chats: Chat[] = [];
        const pageSize = 100;
        let offset = 0;

        for (;;) {
            const page = await this.request<{
                chats: Chat[];
                total?: number;
                has_more?: boolean;
            }>(`/chats?limit=${pageSize}&offset=${offset}`);

            const pageChats = page.chats ?? [];
            chats.push(...pageChats);

            if (!page.has_more || pageChats.length === 0) break;
            offset += pageChats.length;
        }

        return { chats };
    }

    static async createDirectChat(targetUserId: string): Promise<{ chat: Chat }> {
        return this.request('/chats/direct', {
            method: 'POST',
            body: JSON.stringify({ targetUserId }),
        });
    }

    static async createGroup(params: {
        title: string;
        description?: string;
        avatarUrl?: string;
        type: 'GROUP' | 'SUPERGROUP' | 'CHANNEL';
        memberIds?: string[];
    }): Promise<{ chat: Chat }> {
        return this.request('/groups/create', {
            method: 'POST',
            body: JSON.stringify(params),
        });
    }

    static async getChatMembers(chatId: string): Promise<{ members: ChatMember[] }> {
        return this.request(`/chats/${chatId}/members`);
    }

    // --- Group / channel administration ---
    //
    // The backend owns the rules (`backend/src/services/chatAdmin.service.ts`):
    // an owner or an admin may add, remove and re-role members; an admin may
    // not touch another admin or the owner; only the owner hands over the
    // ownership; nobody removes themselves (leaving is its own action); the
    // owner cannot leave before handing the ownership over.
    //
    // The browser used to *read* the member list and nothing else, so
    // "manage the members of a group" was a gap here while the phone and the
    // backend both had it. These four calls close it.

    /** Add people to a group or a channel. */
    static async addChatMembers(
        chatId: string,
        userIds: string[]
    ): Promise<{ members: ChatMember[] }> {
        return this.request(`/chats/${chatId}/members`, {
            method: 'POST',
            body: JSON.stringify({ userIds }),
        });
    }

    /** Remove somebody from a group or a channel. */
    static async removeChatMember(
        chatId: string,
        userId: string
    ): Promise<{ success: boolean }> {
        return this.request(`/chats/${chatId}/members/${encodeURIComponent(userId)}`, {
            method: 'DELETE',
        });
    }

    /**
     * Change somebody's role.
     *
     * `OWNER` is the hand-over: the previous owner becomes an admin, so the
     * chat is never left without one.
     */
    static async setChatMemberRole(
        chatId: string,
        userId: string,
        role: UserRole
    ): Promise<{ members: ChatMember[] }> {
        return this.request(`/chats/${chatId}/members/${encodeURIComponent(userId)}`, {
            method: 'PUT',
            body: JSON.stringify({ role }),
        });
    }

    /** Leave a group or a channel. */
    static async leaveChat(chatId: string): Promise<{ success: boolean }> {
        return this.request(`/chats/${chatId}/leave`, {
            method: 'POST',
        });
    }

    // --- Moderation ---
    //
    // A **removal** takes somebody out of the chat; a **ban** takes them out
    // *and* keeps them out. The difference is the row in `chat_bans`: while
    // it stands, `addChatMembers` refuses to put the person back. Without the
    // ban, "remove" and "ban" would be the same button and the second one
    // would be a lie.
    //
    // The rules are the backend's (`ChatAdminService`): an owner or an admin
    // may ban, nobody may ban themselves, the owner cannot be banned, and an
    // admin may not ban another admin.

    static privacy(settings?: { calls: boolean; additions: boolean; phone: boolean; photo: boolean; lastSeen: boolean }) {
        return this.request<{ calls: boolean; additions: boolean; phone: boolean; photo: boolean; lastSeen: boolean }>(
            '/users/privacy', settings ? { method: 'PUT', body: JSON.stringify(settings) } : {}
        );
    }

    static preferences(update?: { envelope: string | null; previous: string | null }) {
        return this.request<{ envelope: string | null }>('/me/encrypted-preferences',
            update ? { method: 'PUT', body: JSON.stringify(update) } : {});
    }

    static draft(chatId: string, update?: { envelope: string | null; previous: string | null }) {
        return this.request<{ envelope: string | null }>(`/chats/${encodeURIComponent(chatId)}/draft`,
            update ? { method: 'PUT', body: JSON.stringify(update) } : {});
    }

    static joinLargeRoom(chatId: string) {
        return this.request<{url:string;token:string}>(`/chats/${encodeURIComponent(chatId)}/large-room`, {method:'POST'});
    }

    static createInvite(chatId: string, lifetime = 86400) {
        return this.request<{ code: string; digest?:string }>(`/chats/${encodeURIComponent(chatId)}/invites`, { method: 'POST', body: JSON.stringify({ lifetime }) });
    }

    static requestMembership(code: string) {
        return this.request('/group-invites/request', { method: 'POST', body: JSON.stringify({ code }) });
    }

    static revokeInvite(chatId: string, digest:string) {
        return this.request(`/chats/${encodeURIComponent(chatId)}/invites/${encodeURIComponent(digest)}`, { method:'DELETE' });
    }

    static listJoinRequests(chatId: string) {
        return this.request<{ links?: {digest:string; expires:number}[]; requests: { digest: string; username: string; display_name: string }[] }>(
            `/chats/${encodeURIComponent(chatId)}/invites`
        );
    }

    static decideMembership(chatId: string, digest: string, approve: boolean) {
        return this.request(`/chats/${encodeURIComponent(chatId)}/invites`, {
            method: 'PUT', body: JSON.stringify({ digest, approve }),
        });
    }

    static async groupSlowMode(chatId: string, seconds?: number): Promise<{ seconds: number }> {
        return this.request(`/chats/${encodeURIComponent(chatId)}/slow-mode`,
            seconds === undefined ? {} : { method: 'PUT', body: JSON.stringify({ seconds }) });
    }

    static async getChatBans(chatId: string): Promise<{ bans: ChatBan[] }> {
        return this.request(`/chats/${chatId}/bans`);
    }

    /**
     * Ban somebody from a group or a channel.
     *
     * The person is removed from the chat as part of the ban and cannot be
     * added back until the ban is lifted.
     */
    static async banChatMember(
        chatId: string,
        userId: string,
        reason?: string
    ): Promise<{ ban: ChatBan; bans: ChatBan[] }> {
        return this.request(`/chats/${chatId}/bans`, {
            method: 'POST',
            body: JSON.stringify({ userId, reason }),
        });
    }

    /**
     * Lift a ban.
     *
     * The person stays out — lifting the ban does **not** add them back.
     * The chat's owner or an admin decides when they return, and that is the
     * "add people" action, which now works again.
     */
    static async unbanChatMember(
        chatId: string,
        userId: string
    ): Promise<{ bans: ChatBan[] }> {
        return this.request(
            `/chats/${chatId}/bans/${encodeURIComponent(userId)}`,
            { method: 'DELETE' }
        );
    }

    // --- E2EE public key directory ---
    // Only public keys travel over the wire; the private half stays in IndexedDB.

    static async publishPublicKey(publicKey: string): Promise<{ user_id: string; public_key: string }> {
        return this.request('/keys/publish', {
            method: 'POST',
            body: JSON.stringify({ publicKey }),
        });
    }

    /** Throws when the peer has never published a key (surfaced as a 404). */
    static async getPublicKey(userId: string): Promise<{ user_id: string; public_key: string }> {
        return this.request(`/keys/${userId}`);
    }

    /** Publish a full pre-key bundle for X3DH key agreement. */
    static async publishPreKeyBundle(bundle: {
        registrationId: number;
        deviceId: number;
        preKeyId: number;
        preKeyPublic: string;
        signedPreKeyId: number;
        signedPreKeyPublic: string;
        signedPreKeySignature: string;
        identityKey: string;
        oneTimePreKeys?: Array<{ id: number; publicKey: string }>;
    }): Promise<{ success: boolean }> {
        return this.request('/keys/bundle', {
            method: 'POST',
            body: JSON.stringify(bundle),
        });
    }

    /** Fetch a pre-key bundle for a user and optional device (X3DH). */
    static async getPreKeyBundle(userId: string, deviceId?: number): Promise<{
        bundle: {
            registrationId: number;
            deviceId: number;
            identityKey: string;
            signedPreKeyId: number;
            signedPreKeyPublic: string;
            signedPreKeySignature: string;
            preKeyId: number;
            preKeyPublic: string;
            oneTimePreKeys: Array<{ id: number; publicKey: string }>;
        };
    }> {
        const url = deviceId ? `/keys/bundle/${userId}/${deviceId}` : `/keys/bundle/${userId}`;
        return this.request(url);
    }

    /**
     * Upload sealed copies of this device's group sender key, one per recipient.
     * The payloads are already encrypted client-side; the server stores them as-is.
     */
    static async publishSenderKeys(
        chatId: string,
        keys: Array<{
            recipientId: string;
            wrappedKey: string;
            senderDeviceId?: number | null;
            signature?: string | null;
        }>
    ): Promise<{ success: boolean; stored: number }> {
        return this.request(`/chats/${chatId}/sender-keys`, {
            method: 'POST',
            body: JSON.stringify({ keys }),
        });
    }

    /**
     * Sender keys addressed to the caller, plus the recipients this device has
     * already distributed to (so one round trip answers "is anything missing?").
     */
    static async getSenderKeys(chatId: string): Promise<{
        keys: Array<{
            sender_id: string;
            sender_device_id: number | null;
            wrapped_key: string;
            signature: string | null;
            updated_at: string;
        }>;
        my_recipients: string[];
    }> {
        return this.request(`/chats/${chatId}/sender-keys`);
    }

    static async getMessages(chatId: string, limit = 50): Promise<{ messages: Message[] }> {
        return this.request(`/chats/${chatId}/messages?limit=${limit}`);
    }

    /**
     * One page of a chat's history, oldest → newest.
     *
     * `cursor` is the opaque token the server handed out with the previous
     * page. It is passed back verbatim — the client must not build one, because
     * the token encodes the server's real ordering key (`created_at` **and**
     * the rowid tie-break), and a client-built cursor would skip messages that
     * share a second.
     */
    static async getMessagePage(
        chatId: string,
        limit = 50,
        cursor?: string | null
    ): Promise<{ messages: Message[]; has_more: boolean; next_cursor: string | null }> {
        const query = cursor
            ? `/chats/${chatId}/messages?limit=${limit}&cursor=${encodeURIComponent(cursor)}`
            : `/chats/${chatId}/messages?limit=${limit}`;
        return this.request(query);
    }

    static async forwardMessage(
        messageId: string,
        targetChatIds: string[],
        hideAttribution = false,
        destinationPayloads?: Record<string, string>
    ): Promise<{ messages: Message[] }> {
        return this.request('/messages/forward', {
            method: 'POST',
            body: JSON.stringify({ messageId, targetChatIds, hideAttribution, destinationPayloads }),
        });
    }
    static async markChatRead(
        chatId: string
    ): Promise<{ success: boolean; count: number; readMessageIds: string[] }> {
        return this.request(`/chats/${chatId}/read-all`, {
            method: 'POST',
        });
    }

    static async scheduleMessage(
        chatId: string,
        params: { content: string; scheduledAt: string; replyToMessageId?: string }
    ): Promise<{ scheduled: ScheduledMessage }> {
        return this.request(`/chats/${chatId}/schedule`, {
            method: 'POST',
            body: JSON.stringify(params),
        });
    }

    static async getScheduledMessages(
        chatId: string
    ): Promise<{ scheduled: ScheduledMessage[] }> {
        return this.request(`/chats/${chatId}/scheduled`);
    }

    static async cancelScheduledMessage(id: string): Promise<{ success: boolean }> {
        return this.request(`/scheduled-messages/${id}`, { method: 'DELETE' });
    }

    static async setDisappearingTimer(
        chatId: string,
        ttlSeconds: number
    ): Promise<{ success: boolean; ttlSeconds: number }> {
        return this.request(`/chats/${chatId}/disappearing`, {
            method: 'PUT',
            body: JSON.stringify({ ttlSeconds }),
        });
    }

    /** Clear history for the current user only; other members keep their copy. */
    static async clearChat(chatId: string): Promise<{ success: boolean }> {
        return this.request(`/chats/${chatId}/clear`, {
            method: 'POST',
        });
    }

    // --- Device Management ---
    static async listPeerDevices(userId: string): Promise<{
        devices: Array<{
            deviceId: number;
            deviceName: string | null;
            publicKey: string;
            isRevoked: boolean;
            /** The Signal identity key this device publishes. */
            identityKey: string | null;
            /** The Signal registration id this device publishes. */
            registrationId: number | null;
            /** Whether the device currently holds a live WebSocket. */
            connected: boolean;
            /** When the device was last seen. */
            lastSeenAt: string | null;
        }>;
    }> {
        return this.request(`/keys/devices/${encodeURIComponent(userId)}`);
    }
    static async listDevices(): Promise<{
        devices: Array<{
            deviceId: number;
            deviceName: string | null;
            publicKey: string;
            isRevoked: boolean;
            installId: string | null;
            createdAt: string;
            lastSeenAt: string | null;
        }>;
    }> {
        return this.request('/devices');
    }

    /**
     * Register this installation's device.
     *
     * `deviceId` may be omitted: the server then allocates the next free id
     * for the account. `installId` identifies the installation, so a reload
     * gets the same device id back and two profiles of one account never
     * share one.
     */
    static async registerDevice(
        deviceId: number | undefined,
        deviceName: string | null,
        publicKey: string | undefined,
        installId?: string | null
    ): Promise<{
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
    }> {
        const body: Record<string, unknown> = { deviceName, installId };
        if (deviceId !== undefined) body.deviceId = deviceId;
        if (publicKey !== undefined) body.publicKey = publicKey;
        return this.request('/devices', {
            method: 'POST',
            body: JSON.stringify(body),
        });
    }

    /**
     * The published identity of one device.
     *
     * Non-consuming: unlike the bundle endpoint, this never spends one of the
     * device's one-time prekeys.
     */
    static async getDeviceIdentity(userId: string, deviceId: number): Promise<{
        identity: {
            userId: string;
            deviceId: number;
            registrationId: number;
            identityKey: string;
        };
    }> {
        return this.request(`/keys/identity/${encodeURIComponent(userId)}/${deviceId}`);
    }

    static async getDevice(deviceId: number): Promise<{
        device: {
            userId: string;
            deviceId: number;
            deviceName: string | null;
            publicKey: string;
            isRevoked: boolean;
            createdAt: string;
            lastSeenAt: string | null;
        };
    }> {
        return this.request(`/devices/${deviceId}`);
    }

    static async revokeDevice(deviceId: number): Promise<{ success: boolean }> {
        return this.request(`/devices/${deviceId}`, { method: 'DELETE' });
    }

    static async getPreKeyBundleForDevice(userId: string, deviceId: number): Promise<{
        bundle: {
            registrationId: number;
            deviceId: number;
            identityKey: string;
            signedPreKeyId: number;
            signedPreKeyPublic: string;
            signedPreKeySignature: string;
            preKeyId: number;
            preKeyPublic: string;
            oneTimePreKeys: Array<{ id: number; publicKey: string }>;
        };
    }> {
        return this.request(`/keys/bundle/${userId}/${deviceId}`);
    }

    static async setChatMuted(
        chatId: string,
        muted: boolean
    ): Promise<{ success: boolean; is_muted: boolean }> {
        return this.request(`/chats/${chatId}/${muted ? 'mute' : 'unmute'}`, {
            method: 'POST',
        });
    }

    static async searchUsers(query: string): Promise<{ users: UserSummary[] }> {
        return this.request(`/users/search?q=${encodeURIComponent(query)}`);
    }

    static async searchMessages(params: {
        query: string;
        senderId?: string;
        startDate?: string;
        endDate?: string;
        messageType?: string;
        chatId?: string;
    }): Promise<{ messages: Message[] }> {
        const { query, senderId, startDate, endDate, messageType, chatId } = params;
        const queryParams = new URLSearchParams();
        if (query) queryParams.append('q', query);
        if (senderId) queryParams.append('senderId', senderId);
        if (startDate) queryParams.append('startDate', startDate);
        if (endDate) queryParams.append('endDate', endDate);
        if (messageType) queryParams.append('messageType', messageType);
        if (chatId) queryParams.append('chatId', chatId);
        return this.request(`/messages/search?${queryParams.toString()}`);
    }

    static async uploadLarge(file:File, signal:AbortSignal, progress:(percent:number)=>void) {
        const {largeUpload} = await import('./largeUpload');
        return largeUpload(file,signal,progress,(part,requestSignal)=>
            this.request<import('./largeUpload').LargeReply>('/media/large',{
                method:'POST',body:JSON.stringify(part),signal:requestSignal,
            }));
    }

    static async uploadMedia(params: {
        base64Data: string;
        fileName: string;
        mimeType: string;
        waveform?: number[];
    }, controls?: { signal: AbortSignal; progress: (percent:number) => void }): Promise<{
        media: {
            url: string;
            fileName: string;
            fileSize: number;
            mimeType: string;
            waveform?: number[];
        };
    }> {
        const data = params.base64Data.slice(params.base64Data.indexOf(',') + 1);
        const partSize = 2 * 1024 * 1024;
        if (!params.waveform && data.length > partSize && globalThis.crypto?.subtle) {
            if (data.length > Math.ceil(50 * 1024 * 1024 / 3) * 4) throw Error('File exceeds the 50 MB upload limit');
            const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
            const digest = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
            const metadata = { digest, length: data.length, fileName: params.fileName, mimeType: params.mimeType };
            const send = (part: object) => this.request<{
                offset: number;
                media?: { url: string; fileName: string; fileSize: number; mimeType: string };
            }>('/media/part', { method: 'POST', body: JSON.stringify({ ...metadata, ...part }) });
            if (controls?.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
            let { offset } = await send({});
            if (!Number.isSafeInteger(offset) || offset < 0 || offset % partSize || offset >= data.length)
                throw Error('Invalid upload checkpoint');
            while (offset < data.length) {
                if (controls?.signal.aborted) {
                    await send({ cancel: true });
                    throw new DOMException('Cancelled', 'AbortError');
                }
                controls?.progress(Math.floor(100 * offset / data.length));
                const result = await send({ offset, data: data.slice(offset, offset + partSize) });
                if (result.offset !== Math.min(offset + partSize, data.length)) throw Error('Upload checkpoint mismatch');
                if (result.offset === data.length && result.media?.url) return { media: result.media };
                offset = result.offset;
            }
            throw Error('Upload did not complete');
        }
        return this.request('/media/upload', {
            method: 'POST',
            body: JSON.stringify(params),
        });
    }

    static async getAISummary(chatId: string): Promise<{
        summary: string;
        keyPoints: string[];
        actionItems: string[];
        sentiment: 'positive' | 'neutral' | 'urgent';
    }> {
        return this.request('/ai/summarize', {
            method: 'POST',
            body: JSON.stringify({ chatId }),
        });
    }

    /**
     * The quick replies the server suggests for a conversation, and the reason
     * the list is what it is.
     *
     * The route answers `{ replies: string[], reason }`. The **reason** is
     * what tells the bar why there is nothing to show: an empty list has more
     * than one cause, and only the server knows which messages it can read.
     * A client that guessed from the chat's own encryption flag told the user
     * "the server cannot read this conversation" about a conversation the
     * server reads perfectly well.
     *
     * An answer that is not the promised shape is a **failure**, not an empty
     * list: the caller must not fall back to a reason it made up.
     */
    static async getSmartReplies(chatId: string): Promise<SmartRepliesAnswer> {
        const answer = await this.request<unknown>(`/ai/smart-replies/${chatId}`);

        const replies = (answer as { replies?: unknown })?.replies;
        const reason = (answer as { reason?: unknown })?.reason;

        if (
            !Array.isArray(replies) ||
            !replies.every((reply: unknown) => typeof reply === 'string') ||
            typeof reason !== 'string'
        ) {
            throw new Error('The server did not return smart replies');
        }

        return {
            replies: replies as string[],
            reason: reason as SmartReplyReason,
        };
    }

    static async translateMessage(
        text: string,
        targetLang: string
    ): Promise<{ original: string; translated: string; targetLang: string }> {
        return this.request('/ai/translate', {
            method: 'POST',
            body: JSON.stringify({ text, targetLang }),
        });
    }

    static async translateText(
        text: string,
        targetLang: string
    ): Promise<{ translatedText: string; detectedSourceLang: string }> {
        return this.request('/ai/translate', {
            method: 'POST',
            body: JSON.stringify({ text, targetLang }),
        });
    }

    static async semanticSearch(
        query: string,
        chatId?: string
    ): Promise<{ results: { message: Message; score: number; matchReason: string }[] }> {
        return this.request('/ai/semantic-search', {
            method: 'POST',
            body: JSON.stringify({ query, chatId }),
        });
    }

    static async transcribeVoice(
        audioUrl: string,
        duration?: number
    ): Promise<{ transcript: string; confidence: number; language: string }> {
        return this.request('/ai/transcribe-voice', {
            method: 'POST',
            body: JSON.stringify({ audioUrl, duration }),
        });
    }

    static async moderateContent(
        text: string,
        sensitivity?: 'LOW' | 'MEDIUM' | 'STRICT'
    ): Promise<{
        flagged: boolean;
        reason?: string;
        action: 'ALLOW' | 'WARN' | 'DELETE';
        category?: 'SPAM' | 'TOXICITY' | 'PHISHING' | 'CLEAN';
    }> {
        return this.request('/ai/moderate', {
            method: 'POST',
            body: JSON.stringify({ text, sensitivity }),
        });
    }

    static async getCallSummary(
        durationSeconds: number,
        callerName: string
    ): Promise<{
        title: string;
        summary: string;
        keyDecisions: string[];
        actionItems: string[];
        durationFormatted: string;
    }> {
        return this.request('/ai/call-summary', {
            method: 'POST',
            body: JSON.stringify({ durationSeconds, callerName }),
        });
    }

    static async suggestGroupTopics(
        chatId: string,
        chatTitle?: string
    ): Promise<{
        suggestedTopics: string[];
        suggestedRename?: string;
        activitySummary: string;
    }> {
        return this.request('/ai/suggest-topics', {
            method: 'POST',
            body: JSON.stringify({ chatId, chatTitle }),
        });
    }

    static async createPoll(params: {
        chatId: string;
        question: string;
        options: string[];
        isAnonymous?: boolean;
        isQuiz?: boolean;
        correctOptionId?: string;
        correctOptionIndex?: number;
        explanation?: string;
    }): Promise<{ message: Message }> {
        return this.request('/polls/create', {
            method: 'POST',
            body: JSON.stringify(params),
        });
    }

    static async votePoll(pollId: string, optionId: string): Promise<{ poll: any }> {
        return this.request('/polls/vote', {
            method: 'POST',
            body: JSON.stringify({ pollId, optionId }),
        });
    }

    static async getThreadMessages(
        parentMessageId: string
    ): Promise<{ parent: Message; messages: Message[] }> {
        return this.request(`/threads/${parentMessageId}`);
    }

    static async getChannelAnalytics(chatId: string): Promise<ChannelAnalytics> {
        return this.request(`/channels/${chatId}/analytics`);
    }

    static async getFederationStatus(): Promise<any> {
        return this.request('/federation/status');
    }

    static publishAnnouncement(body:string, id:string, confirmRoom:string) {
        return this.request<{sent:boolean}>('/federation/announcement',{
            method:'POST',body:JSON.stringify({body,id,confirmRoom})
        });
    }

    static async getPushConfig(): Promise<{ publicKey: string | null }> {
        return this.request('/push/config');
    }

    static async subscribePush(subscription: any): Promise<{ success: boolean }> {
        return this.request('/push/subscribe', {
            method: 'POST',
            body: JSON.stringify({ subscription }),
        });
    }

    static async blockUser(userId: string): Promise<{ success: boolean; blocked_user_id: string }> {
        return this.request(`/users/${userId}/block`, {
            method: 'POST',
        });
    }

    static async unblockUser(
        userId: string
    ): Promise<{ success: boolean; unblocked_user_id: string }> {
        return this.request(`/users/${userId}/unblock`, {
            method: 'POST',
        });
    }

    static async getBlockedUsers(): Promise<{ blockedUserIds: string[] }> {
        return this.request('/users/blocked');
    }

    /**
     * Fetch dynamic, time-limited TURN credentials (HMAC-SHA1) from the backend
     * Never cached beyond the lifetime of a single call.
     *
     * `relay_available` says whether the answer carries a real relay
     * (`turn:`/`turns:`). A STUN-only answer works on a simple network but
     * cannot carry a call through a restrictive one, so the call UI tells
     * the user rather than failing silently.
     */
    static async getTurnCredentials(): Promise<{
        urls: string[];
        username: string;
        credential: string;
        ttl: number;
        relay_available?: boolean;
    }> {
        return this.request('/turn-credentials');
    }

    /**
     * Fetch link preview data for a URL
     * Uses the backend link preview service to extract Open Graph/Twitter Card metadata
     */
    static async getLinkPreview(url: string): Promise<{ preview: any }> {
        return this.request('/links/preview', {
            method: 'POST',
            body: JSON.stringify({ url }),
        });
    }

    // =============================================================================
    // History Transfer API
    // =============================================================================

    /**
     * Initiate a history transfer from this device to another device.
     *
     * The source device generates its **own** ephemeral X25519 key pair and
     * sends the public half here: the server must never hold a private half,
     * because it relays the batches and could otherwise open them.
     */
    static async initiateHistoryTransfer(
        sourceUserId: string,
        sourceDeviceId: number,
        destUserId: string,
        destDeviceId: number,
        policy: { include_groups?: boolean; include_direct?: boolean; date_range?: { start?: string; end?: string } | null },
        sourceEphemeralPubKey: string
    ): Promise<{
        transferId: string;
        challenge: string; // base64
        sourceEphemeralPubKey: string; // base64
        expiresAt: string;
    }> {
        return this.request('/history-transfer/initiate', {
            method: 'POST',
            body: JSON.stringify({ sourceDeviceId, destDeviceId, destUserId, policy, sourceEphemeralPubKey }),
        });
    }

    /**
     * Sign the server's challenge with the **source** device's Ed25519
     * identity key.
     *
     * The destination signs the same challenge, so the server authenticates
     * both ends. The source's signature is what lets the destination check
     * the source's identity locally instead of trusting a pasted blob.
     */
    static async signHistoryTransferChallenge(
        transferId: string,
        signature: string
    ): Promise<{ success: boolean }> {
        return this.request('/history-transfer/sign', {
            method: 'POST',
            body: JSON.stringify({ transferId, signature }),
        });
    }

    /**
     * Authorize a history transfer on the destination device.
     */
    static async authorizeHistoryTransfer(
        transferId: string,
        signature: string,
        destEphemeralPubKey?: string
    ): Promise<{ success: boolean }> {
        return this.request('/history-transfer/authorize', {
            method: 'POST',
            body: JSON.stringify({ transferId, signature, destEphemeralPubKey }),
        });
    }

    /**
     * Check the status of a history transfer.
     *
     * The two ephemeral public keys travel with the status: the source needs
     * the destination's key (the destination generated it and only handed the
     * public half to the server) and the destination needs the source's key.
     * The **server's** copy is authoritative — a pasted payload is only a hint.
     */
    static async getHistoryTransferStatus(transferId: string): Promise<{
        transferId: string;
        status: string;
        isSource: boolean;
        isDest: boolean;
        sourceUserId: string;
        sourceDeviceId: number;
        destUserId: string;
        destDeviceId: number;
        createdAt: string;
        approvedAt: string | null;
        expiresAt: string;
        cancelledAt: string | null;
        sourceEphemeralPubKey: string | null;
        destEphemeralPubKey: string | null;
        sourceChallengeSignature: string | null;
        session: { status: string; totalBatches: number } | null;
        batches: Array<{
            batchSeq: number;
            status: string;
            messageCount: number;
            byteSize: number;
            sentAt: string | null;
            ackedAt: string | null;
        }>;
    }> {
        return this.request(`/history-transfer/status/${transferId}`);
    }

    /**
     * The batches of a transfer, without their envelopes.
     *
     * Both participants may read the list: the destination uses it to learn
     * what is waiting for it, the source to see what was acknowledged.
     */
    static async getHistoryTransferBatches(transferId: string): Promise<{
        batches: Array<{
            batchSeq: number;
            status: string;
            messageCount: number;
            byteSize: number;
            sentAt: string | null;
            ackedAt: string | null;
        }>;
        totalBatches: number;
    }> {
        return this.request(`/history-transfer/batches/${transferId}`);
    }

    /**
     * Read one batch envelope.
     *
     * Only the destination may read it — the source already holds the
     * plaintext it sealed, and the server cannot open it either.
     */
    static async getHistoryTransferBatch(
        transferId: string,
        batchSeq: number
    ): Promise<{
        batchSeq: number;
        envelope: string; // base64
        messageCount: number;
        byteSize: number;
        status: string;
    }> {
        return this.request(`/history-transfer/batch/${transferId}/${batchSeq}`);
    }

    /**
     * Cancel a history transfer.
     */
    static async cancelHistoryTransfer(transferId: string): Promise<{ success: boolean }> {
        return this.request(`/history-transfer/cancel/${transferId}`, { method: 'POST' });
    }

    /**
     * Complete a history transfer.
     */
    static async completeHistoryTransfer(transferId: string): Promise<{ success: boolean }> {
        return this.request(`/history-transfer/complete/${transferId}`, { method: 'POST' });
    }

    /**
     * Send a history batch to the destination device.
     *
     * `totalBatches` travels **inside** the encrypted plaintext, so the
     * receiver reads the real total from the batch it decrypts — the field
     * here is the server's bookkeeping, not the receiver's source of truth.
     */
    static async sendHistoryBatch(
        transferId: string,
        batchSeq: number,
        envelopeB64: string,
        messageCount?: number,
        totalBatches?: number
    ): Promise<{ success: boolean }> {
        return this.request(`/history-transfer/batch/${transferId}`, {
            method: 'POST',
            body: JSON.stringify({ batchSeq, envelope: envelopeB64, messageCount, totalBatches }),
        });
    }

    /**
     * Acknowledge receipt of a history batch.
     */
    static async acknowledgeHistoryBatch(
        transferId: string,
        batchSeq: number,
        success: boolean
    ): Promise<{ success: boolean }> {
        return this.request(`/history-transfer/ack/${transferId}`, {
            method: 'POST',
            body: JSON.stringify({ batchSeq, success }),
        });
    }

    /**
     * Get list of active transfers for the current user.
     */
    static async listActiveHistoryTransfers(): Promise<{
        transfers: Array<{
            transferId: string;
            role: 'source' | 'dest';
            status: string;
            partnerUserId: string;
            partnerDeviceId: number;
            createdAt: string;
            progress: { current: number; total: number };
        }>;
    }> {
        return this.request('/history-transfer/list');
    }
}
