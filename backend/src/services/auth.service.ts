import {reserve,exchange,readChallenge} from './challengeStore.js';
import { sqliteLifetime } from './releasePolicy.js';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { db } from '../db/index.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { BaseService } from './base.service.js';
import { OTPService, OtpChannel } from './otp.service.js';
import { classifyIdentifier, displayNameFor } from './identifier.service.js';
import { config } from '../config/index.js';
import { User, UserSession, UserSummary } from '../types/protocol.js';
import { generateSecret, verifySync, generateURI } from 'otplib';
import QRCode from 'qrcode';

export interface AccessTokenPayload {
    id: string;
    username: string | null;
    /**
     * The account's phone number, or `null` for an account that signed up with
     * an email address (the free code-delivery path).
     */
    phone_number: string | null;
    session_id: string;
}

/** Which kind of second factor a login challenge accepts. */
export type TwoFactorMethod = 'totp' | 'backup';

export interface TwoFactorStatus {
    enabled: boolean;
    enabledAt: string | null;
    backupCodesRemaining: number;
    /** A setup was started but not confirmed yet: 2FA is NOT active. */
    pending: boolean;
}

/**
 * A completed sign-in. `token` is the historical field name used across the
 * codebase; `accessToken` is an alias so clients can use either spelling.
 */
export interface SessionSignIn {
    user: User;
    token: string;
    accessToken: string;
    sessionId: string;
    refreshToken: string;
    twofa?: TwoFactorStatus;
}

/** Returned instead of a session when the account has 2FA enabled. */
export interface TwoFactorChallenge {
    requiresTwoFactor: true;
    challengeId: string;
    method: TwoFactorMethod;
}

export type SignInOutcome =
    | { kind: 'session'; session: SessionSignIn }
    | { kind: 'challenge'; challenge: TwoFactorChallenge };

export class AuthService {
    /**
     * Create a short-lived access token bound to a database session.
     */
    static generateToken(user: User, sessionId: string): string {
        return (jwt.sign as any)(
            {
                id: user.id,
                username: user.username,
                phone_number: user.phone_number,
                session_id: sessionId,
            },
            config.jwtSecret,
            {
                expiresIn: config.accessTokenExpiresIn,
            }
        );
    }

    static generateRefreshToken(): string {
        return crypto.randomBytes(48).toString('base64url');
    }

    static hashRefreshToken(refreshToken: string): string {
        return crypto.createHash('sha256').update(refreshToken).digest('hex');
    }

    /**
     * Verify JWT signature and expiration.
     */
    static verifyToken(token: string): AccessTokenPayload | null {
        try {
            const payload = jwt.verify(token, config.jwtSecret) as AccessTokenPayload;

            if (
                !payload ||
                typeof payload.id !== 'string' ||
                typeof payload.session_id !== 'string'
            ) {
                return null;
            }

            return payload;
        } catch {
            return null;
        }
    }

    /**
     * Verify that the JWT's database session still exists and has not
     * been revoked.
     */
    static isSessionValid(sessionId: string, userId: string): boolean {
        const session = BaseService.queryOne<{ id: string }>(
            `
            SELECT id
            FROM user_sessions
            WHERE id = ?
              AND user_id = ?
              AND is_revoked = 0 AND ${sqliteLifetime}
            LIMIT 1
            `,
            [sessionId, userId]
        );

        return Boolean(session);
    }

    /**
     * Update the activity timestamp of an authenticated session.
     */
    static touchSession(sessionId: string, userId: string): void {
        db.prepare(
            `
            UPDATE user_sessions
            SET last_active_at = datetime('now')
            WHERE id = ?
              AND user_id = ?
              AND is_revoked = 0
            `
        ).run(sessionId, userId);
    }

    private static prepareAccount(params: {
        phoneNumber: string;
        username: string;
        displayName: string;
        password?: string;
        bio?: string;
        avatarUrl?: string;
        deviceName?: string;
        deviceType?: string;
        ipAddress?: string;
    }) {
        const normalizedUsername = params.username.trim().toLowerCase();
        const normalizedPhone = params.phoneNumber.trim();

        const existing = gatewayStore ? undefined : db
            .prepare('SELECT * FROM users WHERE phone_number = ? OR username = ?')
            .get(normalizedPhone, normalizedUsername) as User | undefined;

        if (existing) {
            if (existing.phone_number === normalizedPhone) {
                throw new Error('Phone number already registered');
            }

            throw new Error('Username already taken');
        }

        if (!params.password || params.password.length < 8) {
            throw new Error('Password must be at least 8 characters');
        }

        const userId = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

        const passwordHash = bcrypt.hashSync(params.password, 12);

        const avatarUrl =
            params.avatarUrl ||
            `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(
                normalizedUsername
            )}`;

        return {id:userId,phone:normalizedPhone,username:normalizedUsername,display:params.displayName.trim(),
            bio:params.bio || '',avatar:avatarUrl,passwordHash};
    }

    private static insertAccount(account: ReturnType<typeof AuthService.prepareAccount>): User {
        db.prepare(
            `
        INSERT INTO users (
            id,
            phone_number,
            username,
            display_name,
            bio,
            avatar_url,
            password_hash
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
        `
        ).run(
            account.id,account.phone,account.username,account.display,account.bio,account.avatar,
            account.passwordHash
        );

        const user = this.getUserById(account.id);

        if (!user) {
            throw new Error('Failed to create user');
        }
        return user;
    }

    static register(params: Parameters<typeof AuthService.prepareAccount>[0]) {
        const user = this.insertAccount(this.prepareAccount(params));
        const session = this.createSession(
            user.id,
            params.deviceName || 'Web Browser',
            params.deviceType || 'web',
            params.ipAddress
        );

        const token = this.generateToken(user, session.sessionId);

        return {
            user,
            token,
            sessionId: session.sessionId,
            refreshToken: session.refreshToken,
        };
    }

    static login(
        identifier: string,
        password: string,
        options?: {
            deviceName?: string;
            deviceType?: string;
            ipAddress?: string;
        }
    ): SessionSignIn {
        const outcome = this.loginWithTwoFactor(identifier, password, options);

        if (outcome.kind === 'challenge') {
            throw new Error('Two-factor authentication required');
        }

        return outcome.session;
    }

    /**
     * Password sign-in that defers session creation when 2FA is enabled.
     *
     * When the account has 2FA active no session and no token are created:
     * the caller receives a short-lived challenge that must be completed with
     * a TOTP code or a backup code before any credential is issued.
     */
    private static checkPassword(
        identifier: string,
        password: string,
        options?: {
            deviceName?: string;
            deviceType?: string;
            ipAddress?: string;
        }
    ): { kind: 'verified'; user: User } | { kind: 'challenge'; challenge: TwoFactorChallenge } {
        const normalized = identifier.trim().toLowerCase();

        const user = db
            .prepare(
                `
            SELECT *
            FROM users
            WHERE LOWER(username) = ?
               OR phone_number = ?
            LIMIT 1
            `
            )
            .get(normalized, identifier.trim()) as
            | (User & { password_hash?: string | null })
            | undefined;

        return this.verifyPasswordAccount(user,password,options);
    }

    private static verifyPasswordAccount(
        user: {id:string;password_hash?:string|null} | undefined,
        password:string, options?: {deviceName?:string;deviceType?:string;ipAddress?:string},
        profile?: User | null
    ): {kind:'verified';user:User} | {kind:'challenge';challenge:TwoFactorChallenge} {
        if (!user) throw new Error('Invalid credentials');

        if (!user.password_hash) {
            throw new Error('Password authentication is not configured for this account');
        }

        const isValid = bcrypt.compareSync(password, user.password_hash);

        if (!isValid) {
            throw new Error('Invalid credentials');
        }

        const cleanUser = profile === undefined ? this.getUserById(user.id) : profile;

        if (!cleanUser) {
            throw new Error('User account no longer exists');
        }

        if (cleanUser.is_2fa_enabled) {
            return {
                kind: 'challenge',
                challenge: this.createTwoFactorChallenge(cleanUser.id, 'password', {
                    deviceName: options?.deviceName || 'Web Browser',
                    deviceType: options?.deviceType || 'web',
                    ipAddress: options?.ipAddress,
                }),
            };
        }

        return {kind:'verified',user:cleanUser};
    }

    static loginWithTwoFactor(identifier:string, password:string,
        options?: Parameters<typeof AuthService.checkPassword>[2]): SignInOutcome {
        const checked = this.checkPassword(identifier,password,options);
        if (checked.kind === 'challenge') return checked;
        const cleanUser = checked.user;
        const session = this.createSession(
            cleanUser.id,
            options?.deviceName || 'Web Browser',
            options?.deviceType || 'web',
            options?.ipAddress
        );

        const token = this.generateToken(cleanUser, session.sessionId);

        return {
            kind: 'session',
            session: {
                user: cleanUser,
                token,
                accessToken: token,
                sessionId: session.sessionId,
                refreshToken: session.refreshToken,
            },
        };
    }

    static loginWithPassword(
        identifier: string,
        password: string,
        options?: {
            deviceName?: string;
            deviceType?: string;
            ipAddress?: string;
        }
    ): SessionSignIn {
        return this.login(identifier, password, options);
    }

    /**
     * Demo login is retained temporarily so we don't break the existing
     * development UI. It must be removed/disabled before production.
     */
    static demoLogin(userId: string): {
        user: User;
        token: string;
        sessionId: string;
        refreshToken: string;
    } {
        if (config.isProduction) {
            throw new Error('Demo login is disabled in production environments');
        }

        const user = this.getUserById(userId);

        if (!user) {
            throw new Error('Demo user not found');
        }

        const session = this.createSession(userId, 'Desktop Client', 'desktop');

        const token = this.generateToken(user, session.sessionId);

        return {
            user,
            token,
            sessionId: session.sessionId,
            refreshToken: session.refreshToken,
        };
    }

    static async profile(id: string) {
        return gatewayStore ? gatewayStore.profile(id) : this.getUserById(id);
    }

    static getUserById(id: string): User | null {
        const row = BaseService.queryOne<User>(
            `
            SELECT
                id,
                phone_number,
                email,
                username,
                display_name,
                bio,
                avatar_url,
                is_2fa_enabled,
                is_bot,
                last_seen_at,
                created_at,
                updated_at
            FROM users
            WHERE id = ?
            `,
            [id]
        );

        if (!row) {
            return null;
        }

        return {
            ...row,
            is_bot: Boolean(row.is_bot),
        };
    }

    static updateProfile(
        userId: string,
        params: {
            displayName?: string;
            bio?: string;
            avatarUrl?: string;
            username?: string;
        }
    ): User {
        if (params.avatarUrl?.startsWith('/uploads/')) {
            const owned = db.prepare('SELECT 1 FROM media_upload_owners WHERE media_url = ? AND user_id = ?')
                .get(params.avatarUrl, userId);
            if (!owned) throw new Error('Avatar must be one of your uploads');
        }
        if (params.username) {
            const normalizedUsername = params.username.trim().toLowerCase();

            const existing = db
                .prepare('SELECT id FROM users WHERE LOWER(username) = ? AND id != ?')
                .get(normalizedUsername, userId);

            if (existing) {
                throw new Error('Username already taken');
            }

            db.prepare('UPDATE users SET username = ? WHERE id = ?').run(
                normalizedUsername,
                userId
            );
        }

        if (params.displayName !== undefined) {
            db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(
                params.displayName.trim(),
                userId
            );
        }

        if (params.bio !== undefined) {
            db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(params.bio, userId);
        }

        if (params.avatarUrl !== undefined) {
            db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(
                params.avatarUrl,
                userId
            );
        }

        db.prepare(`UPDATE users SET updated_at = datetime('now') WHERE id = ?`).run(userId);

        return this.getUserById(userId)!;
    }

    static getAllDemoUsers(): UserSummary[] {
        const rows = BaseService.query<UserSummary>(
            `
                SELECT
                    id,
                    username,
                    display_name,
                    avatar_url,
                    last_seen_at,
                    is_bot
                FROM users
                WHERE is_bot = 0
                ORDER BY created_at ASC
            `,
            []
        );

        return rows.map((r) => ({
            ...r,
            is_bot: Boolean(r.is_bot),
        }));
    }

    static async searchUsers(query: string, currentUserId: string): Promise<UserSummary[]> {
        const q = `%${query.trim().toLowerCase()}%`;

        const sql = `
                SELECT id, username, display_name, avatar_url, last_seen_at, is_bot
                FROM visible_profiles
                WHERE id != ?
                  AND (
                      LOWER(username) LIKE ?
                      OR LOWER(display_name) LIKE ?
                      OR id IN (SELECT u.id FROM users u LEFT JOIN user_privacy p ON p.user_id=u.id
                          WHERE u.phone_number LIKE ? AND COALESCE(p.phone_search,1)=1)
                  )
                LIMIT 20
            `;
        const args = [currentUserId,q,q,q];
        let index=0;
        const rows:UserSummary[] = gatewayStore
            ? (await gatewayStore.query(sql.replaceAll('?',()=>'$'+ ++index),args)).rows
            : BaseService.query<UserSummary>(sql,args);

        return rows.map((r) => ({
            ...r,
            is_bot: Boolean(r.is_bot),
        }));
    }

    static updateLastSeen(userId: string): void {
        BaseService.execute(`UPDATE users SET last_seen_at = datetime('now') WHERE id = ?`, [userId]);
    }

    static async issueSession(user: User, deviceName: string, deviceType: string, ipAddress?: string) {
        if (!gatewayStore) return this.createSession(user.id,deviceName,deviceType,ipAddress);
        const refreshToken = this.generateRefreshToken();
        const sessionId = await gatewayStore.createSession(user,this.hashRefreshToken(refreshToken),
            deviceName,deviceType,ipAddress);
        return {sessionId,refreshToken};
    }

    private static dummyPasswordHash = bcrypt.hashSync('twine-timing-dummy-value', 12);

    private static async prepareAccountAsync(params: Parameters<typeof AuthService.prepareAccount>[0]) {
        const normalizedUsername = params.username.trim().toLowerCase();
        const normalizedPhone = params.phoneNumber.trim();

        const existing = gatewayStore ? undefined : db
            .prepare('SELECT * FROM users WHERE phone_number = ? OR username = ?')
            .get(normalizedPhone, normalizedUsername) as User | undefined;

        if (existing) {
            if (existing.phone_number === normalizedPhone) {
                throw new Error('Phone number already registered');
            }
            throw new Error('Username already taken');
        }

        if (!params.password || params.password.length < 8) {
            throw new Error('Password must be at least 8 characters');
        }

        const userId = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const passwordHash = await bcrypt.hash(params.password, 12);
        const avatarUrl =
            params.avatarUrl ||
            `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(
                normalizedUsername
            )}`;

        return {
            id: userId,
            phone: normalizedPhone,
            username: normalizedUsername,
            display: params.displayName.trim(),
            bio: params.bio || '',
            avatar: avatarUrl,
            passwordHash,
        };
    }

    private static async verifyPasswordAccountAsync(
        user: { id: string; password_hash?: string | null } | undefined,
        password: string,
        options?: { deviceName?: string; deviceType?: string; ipAddress?: string },
        profile?: User | null
    ): Promise<{ kind: 'verified'; user: User } | { kind: 'challenge'; challenge: TwoFactorChallenge }> {
        const hashToCheck = user?.password_hash || this.dummyPasswordHash;
        const isValid = await bcrypt.compare(password, hashToCheck);

        if (!user || !user.password_hash || !isValid) {
            throw new Error('Invalid credentials');
        }

        const cleanUser = profile === undefined ? this.getUserById(user.id) : profile;
        if (!cleanUser) {
            throw new Error('User account no longer exists');
        }

        if (cleanUser.is_2fa_enabled) {
            return {
                kind: 'challenge',
                challenge: this.createTwoFactorChallenge(cleanUser.id, 'password', {
                    deviceName: options?.deviceName || 'Web Browser',
                    deviceType: options?.deviceType || 'web',
                    ipAddress: options?.ipAddress,
                }),
            };
        }

        return { kind: 'verified', user: cleanUser };
    }

    static async registerHttp(params: Parameters<typeof AuthService.prepareAccount>[0]) {
        const account = await this.prepareAccountAsync(params);
        if (!gatewayStore) {
            const user = this.insertAccount(account);
            const session = this.createSession(
                user.id,
                params.deviceName || 'Web Browser',
                params.deviceType || 'web',
                params.ipAddress
            );
            const token = this.generateToken(user, session.sessionId);
            return { user, token, sessionId: session.sessionId, refreshToken: session.refreshToken };
        }
        const refreshToken = this.generateRefreshToken();
        const sessionId = await gatewayStore.register(
            account,
            this.hashRefreshToken(refreshToken),
            params.deviceName || 'Web Browser',
            params.deviceType || 'web',
            params.ipAddress
        );
        const user = await gatewayStore.profile(account.id);
        if (!user) throw Error('Registered account unavailable');
        return { user, sessionId, refreshToken, token: this.generateToken(user, sessionId) };
    }

    static async loginHttp(identifier: string, password: string, ipAddress?: string): Promise<SignInOutcome> {
        let account: { id: string; password_hash?: string | null } | undefined;
        let profile: User | null | undefined;
        if (gatewayStore) {
            account = await gatewayStore.passwordAccount(identifier);
            profile = account ? await gatewayStore.profile(account.id) : null;
        } else {
            const normalized = identifier.trim().toLowerCase();
            account = db
                .prepare(
                    `SELECT * FROM users WHERE LOWER(username) = ? OR phone_number = ? LIMIT 1`
                )
                .get(normalized, identifier.trim()) as
                | { id: string; password_hash?: string | null }
                | undefined;
        }
        const checked = await this.verifyPasswordAccountAsync(account, password, { ipAddress }, profile);
        if (checked.kind === 'challenge') return checked;
        const user = checked.user;
        const session = await this.issueSession(user, 'Web Browser', 'web', ipAddress);
        const token = this.generateToken(user, session.sessionId);
        return { kind: 'session', session: { user, ...session, token, accessToken: token } };
    }

    static createSession(
        userId: string,
        deviceName: string,
        deviceType: string,
        ipAddress?: string,
        clientVersion?: string
    ): { sessionId: string; refreshToken: string } {
        const sessionId = `sess_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

        const refreshToken = this.generateRefreshToken();
        const refreshTokenHash = this.hashRefreshToken(refreshToken);

        db.prepare(
            `
        INSERT INTO user_sessions (
            id,
            user_id,
            device_name,
            device_type,
            client_version,
            refresh_token_hash,
            ip_address,
            last_active_at,
            created_at,
            is_revoked
        )
        VALUES (
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            datetime('now'),
            datetime('now'),
            0
        )
        `
        ).run(
            sessionId,
            userId,
            deviceName,
            deviceType,
            clientVersion || null,
            refreshTokenHash,
            ipAddress || null
        );

        return {
            sessionId,
            refreshToken,
        };
    }

    static refreshAccessToken(refreshToken: string): {
        token: string;
        refreshToken: string;
        sessionId: string;
    } {
        if (!refreshToken) {
            throw new Error('Refresh token is required');
        }

        const refreshTokenHash = this.hashRefreshToken(refreshToken);

        const session = db
            .prepare(
                `
            SELECT
                id,
                user_id,
                is_revoked,
                created_at,
                last_active_at
            FROM user_sessions
            WHERE refresh_token_hash = ? AND ${sqliteLifetime}
            LIMIT 1
            `
            )
            .get(refreshTokenHash) as
            | {
                  id: string;
                  user_id: string;
                  is_revoked: number;
                  created_at?: string;
                  last_active_at?: string;
              }
            | undefined;

        if (!session || session.is_revoked) {
            throw new Error('Invalid or revoked refresh token');
        }

        const sessionTimestamp = session.last_active_at || session.created_at;
        if (sessionTimestamp) {
            const parsedMs = Date.parse(sessionTimestamp.includes('T') ? sessionTimestamp : `${sessionTimestamp.replace(' ', 'T')}Z`);
            if (Number.isFinite(parsedMs) && Date.now() - parsedMs > config.refreshTokenMaxAgeMs) {
                db.prepare('UPDATE user_sessions SET is_revoked = 1 WHERE id = ?').run(session.id);
                throw new Error('Invalid or revoked refresh token');
            }
        }

        const user = this.getUserById(session.user_id);

        if (!user) {
            throw new Error('User not found');
        }

        // Only one worker can replace the hash presented by this request.
        const newRefreshToken = this.generateRefreshToken();
        const newRefreshTokenHash = this.hashRefreshToken(newRefreshToken);

        const rotation = db.prepare(
            `
        UPDATE user_sessions
        SET
            refresh_token_hash = ?,
            last_active_at = datetime('now')
        WHERE id = ?
          AND user_id = ?
          AND is_revoked = 0
          AND refresh_token_hash = ? AND ${sqliteLifetime}
        `
        ).run(newRefreshTokenHash, session.id, session.user_id, refreshTokenHash);
        if (Number(rotation.changes) !== 1) {
            throw new Error('Invalid or revoked refresh token');
        }

        const token = this.generateToken(user, session.id);

        return {
            token,
            refreshToken: newRefreshToken,
            sessionId: session.id,
        };
    }

    static getUserSessions(userId: string): UserSession[] {
        const rows = db
            .prepare(
                `
                SELECT
                    id,
                    user_id,
                    device_name,
                    device_type,
                    client_version,
                    ip_address,
                    last_active_at,
                    created_at
                FROM user_sessions
                WHERE user_id = ?
                  AND is_revoked = 0 AND ${sqliteLifetime}
                ORDER BY last_active_at DESC
                `
            )
            .all(userId) as any[];

        return rows;
    }

    static revokeSession(userId: string, sessionId: string): boolean {
        const result = db
            .prepare(
                `
                UPDATE user_sessions
                SET is_revoked = 1
                WHERE id = ?
                  AND user_id = ?
                  AND is_revoked = 0
                `
            )
            .run(sessionId, userId);

        return result.changes > 0;
    }
    /**
     * Request a one-time code for a phone number **or** an email address.
     *
     * If the identifier is not registered, a new user will be created upon OTP
     * verification.
     *
     * The identifier decides the channel: an address with an `@` is delivered
     * by email (the free path — no per-message gateway fee), anything else by
     * SMS. The response says which channel was used, so a client can tell
     * the user where to look for the code.
     *
     * Resends are throttled per identifier (independent of the HTTP rate
     * limiter) and, outside production, the generated code is echoed back so
     * the flow can be completed without any provider at all.
     */
    static async requestOTP(params: { identifier?: string; phoneNumber?: string }): Promise<{
        identifier: string;
        phoneNumber?: string;
        email?: string;
        channel: OtpChannel;
        expiresInSeconds: number;
        resendAfterSeconds: number;
        devCode?: string;
    }> {
        const raw = params.identifier ?? params.phoneNumber ?? '';
        const { channel, value } = classifyIdentifier(raw);

        const cooldown = OTPService.getResendCooldownSeconds(value);
        if (cooldown > 0) {
            throw new Error(`Please wait ${cooldown}s before requesting another code`);
        }

        const otp = OTPService.generateOTP();
        await OTPService.issue(value,otp,channel);

        return {
            identifier: value,
            // The legacy field is kept for the SMS channel so an older client
            // still finds the number it asked for.
            ...(channel === 'sms' ? { phoneNumber: value } : { email: value }),
            channel,
            expiresInSeconds: Math.floor(OTPService.OTP_EXPIRY_TIME / 1000),
            resendAfterSeconds: Math.floor(OTPService.RESEND_COOLDOWN_TIME / 1000),
            // Dev-only echo. Gated on isProduction so a production deployment can
            // never leak a live login code to an unauthenticated caller.
            ...(config.isProduction ? {} : { devCode: OTPService.peekOTP(value) ?? undefined }),
        };
    }

    /**
     * Verify a one-time code and sign in or create a user.
     * Returns user, access token, session ID, and refresh token.
     *
     * Accounts with 2FA enabled must use verifyOTPAndSignInWithChallenge():
     * this entry point refuses to mint a session for them.
     */
    static async verifyOTPAndSignIn(params: { identifier?: string; phoneNumber?: string; otp: string }): Promise<{
        user: User;
        token: string;
        accessToken: string;
        sessionId: string;
        refreshToken: string;
        twofa: TwoFactorStatus;
    }> {
        const outcome = await this.verifyOTPAndSignInWithChallenge(params);

        if (outcome.kind === 'challenge') {
            throw new Error('Two-factor authentication required');
        }

        const session = outcome.session;

        return {
            user: session.user,
            token: session.token,
            accessToken: session.accessToken,
            sessionId: session.sessionId,
            refreshToken: session.refreshToken,
            twofa: session.twofa ?? await this.get2FAStatus(session.user.id),
        };
    }

    /**
     * Verify a one-time code and sign in, deferring session creation when 2FA
     * is enabled.
     *
     * Same credential check as verifyOTPAndSignIn(); when the account has 2FA
     * active the caller gets a challenge instead of a session.
     */
    static async verifyOTPAndSignInWithChallenge(params: { identifier?: string; phoneNumber?: string; otp: string }): Promise<SignInOutcome> {
        const raw = params.identifier ?? params.phoneNumber ?? '';
        const { channel, value } = classifyIdentifier(raw);
        const enteredOTP = (params.otp ?? '').trim();

        if (!await OTPService.consume(value, enteredOTP)) {
            throw new Error('Invalid or expired OTP');
        }

        // Check if the account exists for this identifier.
        let user: User | null | undefined;
        if (gatewayStore) {
            user = await gatewayStore.otpProfile(channel,value,displayNameFor({channel,value}));
        } else {
            user = (
                channel === 'email'
                    ? db.prepare('SELECT * FROM users WHERE email = ?').get(value)
                    : db.prepare('SELECT * FROM users WHERE phone_number = ?').get(value)
            ) as User | null | undefined;

            if (!user) {
                // Create a new user with minimal info
                const userId = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
                // The identifier itself is the display name until the user changes it.
                const displayName = displayNameFor({ channel, value });
                db.prepare(
                    `
                INSERT INTO users (
                    id,
                    phone_number,
                    email,
                    username,
                    display_name,
                    bio,
                    avatar_url,
                    password_hash
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                `
                ).run(
                    userId,
                    channel === 'sms' ? value : null, // no phone number for an email account
                    channel === 'email' ? value : null, // no email for a phone account
                    null, // username not set yet
                    displayName,
                    '', // bio empty
                    null, // avatar URL
                    null // password_hash null because no password set
                );
                user = this.getUserById(userId);
                if (!user) {
                    throw new Error('Failed to create user');
                }
            } else {
                // Ensure user record is fresh
                user = this.getUserById(user.id);
                if (!user) {
                    throw new Error('User not found');
                }
            }

        }
        // Include 2FA status in response so client knows if challenge is needed
        const twofaStatus = await this.get2FAStatus(user.id);

        if (twofaStatus.enabled) {
            return {
                kind: 'challenge',
                challenge: this.createTwoFactorChallenge(user.id, 'otp', {
                    deviceName: 'OTP Login',
                    deviceType: 'unknown',
                }),
            };
        }

        // Create session
        const session = await this.issueSession(
            user,
            'OTP Login', // device name
            'unknown',   // device type
            undefined    // IP address optional
        );

        const token = this.generateToken(user, session.sessionId);

        return {
            kind: 'session',
            session: {
                user,
                token,
                accessToken: token,
                sessionId: session.sessionId,
                refreshToken: session.refreshToken,
                twofa: twofaStatus,
            },
        };
    }

    // ==================== 2FA Methods ====================

    private static async factorState(id: string) {
        const sql = 'SELECT is_2fa_enabled, twofa_enabled_at, totp_secret, totp_pending_secret, backup_codes FROM users WHERE id=';
        const row = gatewayStore ? (await gatewayStore.query(sql+'$1',[id])).rows[0] :
            db.prepare(sql+'?').get(id);
        return row as {is_2fa_enabled:number;twofa_enabled_at:string|null;totp_secret:string|null;
            totp_pending_secret:string|null;backup_codes:string|null} | undefined;
    }

    private static async factorUpdate(setAndWhere: string, values: string[]): Promise<boolean> {
        const sql = 'UPDATE users SET ' + setAndWhere;
        if (!gatewayStore) return Number(db.prepare(sql).run(...values).changes) === 1;
        let position = 0;
        return (await gatewayStore.query(sql.replaceAll('?', () => '$' + ++position), values)).rowCount === 1;
    }

    /**
     * Start 2FA setup. Generates a TOTP secret, backup codes, and QR code.
     *
     * The secret is stored as PENDING and 2FA is NOT activated yet: the user
     * has to confirm a code first. This keeps a half-finished setup from
     * locking the account out with a secret nobody saved.
     *
     * Returns the secret and QR code URI. Backup codes are NOT returned here
     * for security.
     */
    static async enable2FA(userId: string): Promise<{
        secret: string;
        qrCodeUri: string;
        qrCodeDataUrl: string;
        pending: true;
    }> {
        const user = await this.profile(userId);
        if (!user) {
            throw new Error('User not found');
        }
        if (user.is_2fa_enabled) {
            throw new Error('2FA is already enabled');
        }

        // Generate TOTP secret (base32 encoded, 20 bytes = 160 bits)
        const secret = generateSecret();

        // Generate QR code URI for authenticator apps
        const serviceName = 'Twine';
        const accountName = user.username || user.phone_number || user.email || user.id;
        const qrCodeUri = generateURI({
            issuer: serviceName,
            label: accountName,
            secret,
        });

        // Generate 10 backup codes (8 alphanumeric chars each)
        const backupCodes = Array.from({ length: 10 }, () =>
            crypto.randomBytes(5).toString('base64url').slice(0, 8).toUpperCase()
        );

        // Hash backup codes for storage
        const backupCodeHashes = await Promise.all(
            backupCodes.map((code) => bcrypt.hash(code, 10))
        );

        const staged = await this.factorUpdate(
            'totp_pending_secret=?, totp_pending_backup_codes=? WHERE id=? AND is_2fa_enabled=0',
            [this.encryptTotpSecret(secret), JSON.stringify(backupCodeHashes), userId]);
        if (!staged) throw Error('Two-factor setup changed');

        // Generate QR code as data URL (for display in client)
        const qrCodeDataUrl = await QRCode.toDataURL(qrCodeUri);

        return {
            secret,
            qrCodeUri,
            qrCodeDataUrl,
            pending: true,
        };
    }

    private static readonly TOTP_ENC_PREFIX = 'enc:v1:';
    private static totpLastAcceptedStep = new Map<string, number>();

    private static encryptTotpSecret(plaintext: string): string {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', config.totpEncryptionKey, iv);
        const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        return `${this.TOTP_ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
    }

    private static decryptTotpSecret(stored: string | null | undefined): string | null {
        if (!stored) return null;
        if (!stored.startsWith(this.TOTP_ENC_PREFIX)) {
            // Backward compatibility for legacy plaintext TOTP rows.
            return stored;
        }
        const parts = stored.slice(this.TOTP_ENC_PREFIX.length).split(':');
        if (parts.length !== 3) return null;
        try {
            const [ivB64, tagB64, ctB64] = parts;
            const iv = Buffer.from(ivB64, 'base64');
            const tag = Buffer.from(tagB64, 'base64');
            const ct = Buffer.from(ctB64, 'base64');
            const decipher = crypto.createDecipheriv('aes-256-gcm', config.totpEncryptionKey, iv);
            decipher.setAuthTag(tag);
            return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
        } catch {
            return null;
        }
    }

    /**
     * Verify a TOTP token against a stored (encrypted or legacy plaintext) secret.
     * Allows ±1 time window (30 seconds) for clock drift and rejects replayed steps
     * when a userId is supplied.
     */
    private static verifyTotpSecret(
        secret: string | null | undefined,
        token: string,
        userId?: string
    ): boolean {
        const decrypted = this.decryptTotpSecret(secret);
        if (!decrypted || !token) {
            return false;
        }

        try {
            // epochTolerance: 30 allows one 30-second period of clock drift
            const result = verifySync({
                token,
                secret: decrypted,
                epochTolerance: 30,
            });
            if (!result.valid) {
                return false;
            }
            if (userId) {
                const currentStep = Math.floor(Date.now() / 30_000);
                const lastStep = this.totpLastAcceptedStep.get(userId);
                if (lastStep !== undefined && lastStep >= currentStep) {
                    return false;
                }
                this.totpLastAcceptedStep.set(userId, currentStep);
                if (this.totpLastAcceptedStep.size > 50_000) {
                    const oldestKey = this.totpLastAcceptedStep.keys().next().value;
                    if (oldestKey !== undefined) this.totpLastAcceptedStep.delete(oldestKey);
                }
            }
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Verify a token against the pending setup (promoting it on success) or,
     * when there is no pending setup, against the active secret.
     *
     * A wrong token is a normal outcome: `valid` is false and nothing changes.
     */
    static async verifyTwoFactorToken(userId: string, token: string) {
        const user = await this.factorState(userId);
        if (!user) {
            return { valid: false, activated: false };
        }

        if (user.totp_pending_secret) {
            if (!this.verifyTotpSecret(user.totp_pending_secret, token, userId)) {
                return { valid: false, activated: false };
            }

            const activated = await this.factorUpdate(
                'is_2fa_enabled=1, totp_secret=totp_pending_secret, backup_codes=totp_pending_backup_codes, ' +
                'totp_pending_secret=NULL, totp_pending_backup_codes=NULL, twofa_enabled_at=? ' +
                'WHERE id=? AND totp_pending_secret=? AND is_2fa_enabled=0',
                [new Date().toISOString().slice(0,19).replace('T',' '),userId,user.totp_pending_secret]);
            return {valid:activated,activated};
        }

        if (!user.totp_secret) {
            return { valid: false, activated: false };
        }

        return { valid: this.verifyTotpSecret(user.totp_secret, token, userId), activated: false };
    }

    /**
     * Retrieve plaintext backup codes. Requires valid TOTP token for authorization.
     * Returns the codes only once per call; caller must store them securely.
     */
    static async getBackupCodes(_userId: string, _token: string): Promise<string[] | null> {
        // Only hashes exist. Regeneration is the only way to obtain new codes.
        return null;
    }

    /**
     * Regenerate backup codes and return new plaintext codes.
     * Requires valid TOTP token. Old codes are invalidated.
     */
    static async regenerateBackupCodes(userId: string, token: string): Promise<string[] | null> {
        const current = await this.factorState(userId);
        if (!current?.totp_secret || !this.verifyTotpSecret(current.totp_secret, token, userId)) {
            return null;
        }

        const backupCodes = Array.from({ length: 10 }, () =>
            crypto.randomBytes(5).toString('base64url').slice(0, 8).toUpperCase()
        );

        const backupCodeHashes = await Promise.all(
            backupCodes.map((code) => bcrypt.hash(code, 10))
        );

        const stored = await this.factorUpdate('backup_codes=? WHERE id=? AND totp_secret=?',
            [JSON.stringify(backupCodeHashes),userId,current.totp_secret]);
        return stored ? backupCodes : null;
    }

    /**
     * Verify a TOTP token for 2FA login or enabling flow.
     * Allows ±1 time window (30 seconds) for clock drift.
     */
    static async verify2FAToken(userId: string, token: string): Promise<boolean> {
        const user = await this.factorState(userId);
        return this.verifyTotpSecret(user?.totp_secret, token, userId);
    }

    static async disable2FA(userId: string, tokenOrBackupCode: string): Promise<boolean> {
        const user = await this.factorState(userId);
        if (!user?.totp_secret) return false;
        if (!this.verifyTotpSecret(user.totp_secret, tokenOrBackupCode, userId) &&
            !await this.verifyBackupCode(userId,tokenOrBackupCode)) return false;
        return this.factorUpdate('is_2fa_enabled=0,totp_secret=NULL,backup_codes=NULL,' +
            'totp_pending_secret=NULL,totp_pending_backup_codes=NULL,twofa_enabled_at=NULL ' +
            'WHERE id=? AND totp_secret=?',[userId,user.totp_secret]);
    }

    /**
     * Verify and consume a backup code. Returns true if valid and unused.
     */
    static async verifyBackupCode(userId: string, code: string): Promise<boolean> {
        const user = await this.factorState(userId);
        if (!user || !user.backup_codes) {
            return false;
        }

        let backupCodeHashes: string[];
        try {
            backupCodeHashes = JSON.parse(user.backup_codes);
        } catch {
            return false;
        }

        for (let i = 0; i < backupCodeHashes.length; i++) {
            const hash = backupCodeHashes[i];
            const matches = await bcrypt.compare(code, hash);
            if (matches) {
                // Consume the backup code by removing it from the array
                backupCodeHashes.splice(i, 1);
                return this.factorUpdate('backup_codes=? WHERE id=? AND backup_codes=?',
                    [JSON.stringify(backupCodeHashes),userId,user.backup_codes]);
            }
        }

        return false;
    }

    /**
     * Check if 2FA is enabled for a user.
     */
    static is2FAEnabled(userId: string): boolean {
        const user = db.prepare('SELECT is_2fa_enabled FROM users WHERE id = ?').get(userId) as { is_2fa_enabled: number } | undefined;
        return user?.is_2fa_enabled === 1;
    }

    /**
     * Get 2FA status for a user (enabled, when enabled, backup codes remaining,
     * and whether a setup is waiting to be confirmed).
     */
    static async get2FAStatus(userId: string): Promise<TwoFactorStatus> {
        const user = await this.factorState(userId);
        if (!user) {
            return { enabled: false, enabledAt: null, backupCodesRemaining: 0, pending: false };
        }
        let backupCodesRemaining = 0;
        if (user.backup_codes) {
            try {
                backupCodesRemaining = JSON.parse(user.backup_codes).length;
            } catch {
                backupCodesRemaining = 0;
            }
        }
        return {
            enabled: user.is_2fa_enabled === 1,
            enabledAt: user.twofa_enabled_at,
            backupCodesRemaining,
            pending: Boolean(user.totp_pending_secret),
        };
    }

    // ==================== Login Challenge ====================

    /**
     * Pending second-factor challenges.
     *
     * Held in memory on purpose: a challenge is a short-lived, single-use
     * bearer of "the password was already checked". A multi-instance
     * deployment would need a shared store (Redis) for this to work across
     * processes.
     */
    private static challenges: Map<string, TwoFactorChallengeState> = new Map();
    private static readonly CHALLENGE_TTL_MS = 5 * 60 * 1000;
    private static readonly CHALLENGE_MAX_ATTEMPTS = 5;

    /**
     * Create a second-factor challenge for an already authenticated (by
     * password or OTP) user. No session is created until it is completed.
     */
    static createTwoFactorChallenge(
        userId: string,
        origin: 'password' | 'otp',
        options?: {
            deviceName?: string;
            deviceType?: string;
            ipAddress?: string;
        }
    ): TwoFactorChallenge {
        this.pruneChallenges();

        const challengeId = crypto.randomUUID();
        this.challenges.set(challengeId, {
            challengeId,
            userId,
            origin,
            method: 'totp',
            deviceName: options?.deviceName || 'Web Browser',
            deviceType: options?.deviceType || 'web',
            ipAddress: options?.ipAddress,
            expiresAt: Date.now() + this.CHALLENGE_TTL_MS,
            attempts: 0,
            maxAttempts: this.CHALLENGE_MAX_ATTEMPTS,
        });

        return {
            requiresTwoFactor: true,
            challengeId,
            method: 'totp',
        };
    }

    /**
     * Drop expired challenges. Called whenever a challenge is created so the
     * map cannot grow without bound.
     */
    private static pruneChallenges(): void {
        const now = Date.now();
        for (const [id, challenge] of this.challenges.entries()) {
            if (challenge.expiresAt <= now) {
                this.challenges.delete(id);
            }
        }
    }

    /**
     * Complete a second-factor challenge and issue the sign-in session.
     *
     * A wrong code leaves the challenge usable but counts towards the attempt
     * limit; after too many wrong codes the challenge is invalidated and the
     * user has to sign in again.
     */
    // Hand off the synchronous login helper's result before exposing its id over HTTP.
    static async persistChallenge(response: TwoFactorChallenge) {
        const id = response.challengeId;
        const state = this.challenges.get(id);
        this.challenges.delete(id);
        if (!state || !await reserve('factor:'+id,state,this.CHALLENGE_TTL_MS))
            throw Error('Could not start sign-in challenge');
        return response;
    }

    static async completeTwoFactorChallenge(challengeId: string, token: string): Promise<SessionSignIn> {
        const key = 'factor:'+challengeId;
        const row = await readChallenge<TwoFactorChallengeState>(key);
        const challenge = row?.data ?? this.challenges.get(challengeId);
        if (!challenge || challenge.expiresAt <= Date.now() || challenge.attempts >= challenge.maxAttempts)
            throw Error('Two-factor challenge expired or already used');

        const totpValid = await this.verify2FAToken(challenge.userId, token);
        const backupValid = totpValid ? false : await this.verifyBackupCode(challenge.userId, token);
        const good = totpValid || backupValid;
        const locked = ++challenge.attempts >= challenge.maxAttempts;
        const consumed = row ? await exchange(key, row.version, good || locked ? undefined : challenge)
            : (!good && !locked) || this.challenges.delete(challengeId);
        if (!consumed || challenge.expiresAt <= Date.now()) throw Error('Two-factor challenge expired or already used');
        if (!good) throw Error(locked ? 'Too many invalid attempts. Please sign in again.' : 'Invalid two-factor code');

        const user = await this.profile(challenge.userId);
        if (!user) {
            throw new Error('User not found');
        }

        const session = await this.issueSession(
            user,
            challenge.deviceName,
            challenge.deviceType,
            challenge.ipAddress
        );

        const sessionToken = this.generateToken(user, session.sessionId);

        const sessionSignIn: SessionSignIn = {
            user,
            token: sessionToken,
            accessToken: sessionToken,
            sessionId: session.sessionId,
            refreshToken: session.refreshToken,
        };

        // The OTP sign-in response carries the 2FA status; mirror that shape.
        if (challenge.origin === 'otp') {
            sessionSignIn.twofa = await this.get2FAStatus(user.id);
        }

        return sessionSignIn;
    }
}

interface TwoFactorChallengeState {
    challengeId: string;
    userId: string;
    origin: 'password' | 'otp';
    method: TwoFactorMethod;
    deviceName: string;
    deviceType: string;
    ipAddress?: string;
    expiresAt: number;
    attempts: number;
    maxAttempts: number;
}
