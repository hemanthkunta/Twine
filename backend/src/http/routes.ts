import { Router, Request, Response, NextFunction } from 'express';
import { postgresAdmin } from '../services/postgresAdmin.js';
import { PostgresDevices } from '../services/postgresDevices.js';
import { gatewayStore } from '../db/gatewayStore.js';
import fs from 'node:fs';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { acceptPart } from '../services/uploadParts.js';
import { largeUpload, LargeUploadError } from '../services/largeUpload.js';
import { SpoolBusy } from '../services/sharedSpool.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { privateMediaUrl } from '../services/mediaCdn.js';
import { refreshRoom } from '../ws/groupRoom.js';
import { joinLargeRoom, reconcileLargeRooms } from '../services/largeRoom.js';
import { clusterBroker } from '../services/cluster.service.js';
import { localOperations } from '../services/localOperations.js';
import path from 'node:path';
import { AuthService } from '../services/auth.service.js';
import { ChatService, InvalidChatCursorError } from '../services/chat.service.js';
import { MessageService } from '../services/message.service.js';
import { GroupService } from '../services/group.service.js';
import { MediaService } from '../services/media.service.js';
import { getMediaStorage } from '../services/media-storage.service.js';
import { AIService } from '../services/ai.service.js';
import { PresenceService } from '../services/presence.service.js';
import { ChannelAnalyticsService } from '../services/analytics.service.js';
import { matrixStatus, publishMatrix } from '../services/localMatrix.js';
import { PushNotificationService } from '../services/push.service.js';
import { BlockService } from '../services/block.service.js';
import {
    ChatAdminService,
    ChatAdminError,
    CHAT_ADMIN_ERROR_CODES,
} from '../services/chatAdmin.service.js';
import {
    KeyDirectoryService,
    DeviceConflictError,
    DeviceNotFoundError,
    DeviceRevokedError,
} from '../services/keyDirectory.service.js';
import { SenderKeyService, BadRequestError, ForbiddenError } from '../services/senderKey.service.js';
import { ScheduledMessageService } from '../services/scheduledMessage.service.js';
import { HistoryTransferService, TransferError } from '../services/historyTransfer.service.js';
import { RateLimiter } from '../middleware/rateLimiter.js';
import { TurnService } from '../services/turn.service.js';
import { MetricsService } from '../services/metrics.service.js';
import { LinkPreviewService } from '../services/LinkPreviewService.js';
import { checkDbHealth, db } from '../db/index.js';
import { config } from '../config/index.js';
import { readBody } from './validation.js';
import {
    ADD_MEMBERS_BODY,
    AI_MODERATE_BODY,
    AI_SEMANTIC_SEARCH_BODY,
    AI_SUGGEST_TOPICS_BODY,
    AI_SUMMARIZE_BODY,
    AI_TRANSCRIBE_VOICE_BODY,
    AI_TRANSLATE_BODY,
    BAN_BODY,
    DEMO_LOGIN_BODY,
    DEVICE_REGISTER_BODY,
    DIRECT_CHAT_BODY,
    DISAPPEARING_BODY,
    FORWARD_BODY,
    GROUP_CREATE_BODY,
    HISTORY_TRANSFER_ACK_BODY,
    HISTORY_TRANSFER_AUTHORIZE_BODY,
    HISTORY_TRANSFER_BATCH_BODY,
    HISTORY_TRANSFER_INITIATE_BODY,
    HISTORY_TRANSFER_SIGN_BODY,
    KEY_BUNDLE_BODY,
    KEY_PUBLISH_BODY,
    LINK_PREVIEW_BODY,
    LOGIN_BODY,
    MEDIA_UPLOAD_BODY,
    POLL_CREATE_BODY,
    POLL_VOTE_BODY,
    PROFILE_BODY,
    PUSH_SUBSCRIBE_BODY,
    PUSH_UNSUBSCRIBE_BODY,
    REFRESH_BODY,
    REGISTER_BODY,
    REQUEST_OTP_BODY,
    SCHEDULE_BODY,
    SENDER_KEYS_BODY,
    SET_ROLE_BODY,
    TWO_FACTOR_BACKUP_CODES_BODY,
    TWO_FACTOR_CHALLENGE_BODY,
    TWO_FACTOR_DISABLE_BODY,
    TWO_FACTOR_VERIFY_BODY,
    VERIFY_OTP_BODY,
} from './bodySchemas.js';

import { localBot } from './localBot.js';
export const router = Router();
const botPort = Number(process.env.TWINE_LOCAL_BOT_PORT);
if (['development', 'test'].includes(process.env.NODE_ENV ?? '') &&
    Number.isInteger(botPort) && botPort >= 1024 && botPort <= 65535) {
    router.use('/bots/local', authMiddleware, localBot(botPort));
}

const authRateLimiter = RateLimiter.createMiddleware(100, 5.0); // 100 burst
const apiRateLimiter = RateLimiter.createMiddleware(500, 50.0); // 500 burst
const uploadRateLimiter = RateLimiter.createMiddleware(50, 5.0); // 50 burst

// Strict rate limiters for 2FA endpoints
const twofaVerifyLimiter = RateLimiter.createMiddleware(5, 5.0 / 60.0); // 5 per minute
const twofaDisableLimiter = RateLimiter.createMiddleware(3, 3.0 / (5 * 60.0)); // 3 per 5 minutes
const twofaBackupCodesLimiter = RateLimiter.createMiddleware(5, 5.0 / (60 * 60.0)); // 5 per hour
const twofaEnableLimiter = RateLimiter.createMiddleware(3, 3.0 / (60 * 60.0)); // 3 per hour
const twofaChallengeLimiter = RateLimiter.createMiddleware(20, 20.0 / 60.0); // 20 per minute

// Global request metric recording & general rate limit (300 req/min)
router.use((req: Request, res: Response, next: NextFunction) => {
    res.on('finish', () => {
        MetricsService.recordHttpRequest(req.method, req.route?.path || req.path, res.statusCode);
    });
    next();
});

// Attach general API rate limiter globally to all API routes
router.use(apiRateLimiter);

export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
    const header = req.headers.authorization;

    if (!header || !header.startsWith('Bearer ')) {
        res.status(419).json({
            error: 'Missing or malformed Authorization header',
            code: 'AUTH_001',
        });
        return;
    }

    const token = header.slice('Bearer '.length).trim();

    if (!token) {
        res.status(419).json({
            error: 'Missing access token',
            code: 'AUTH_002',
        });
        return;
    }

    const decoded = AuthService.verifyToken(token);

    if (!decoded) {
        res.status(419).json({
            error: 'Invalid or expired token',
            code: 'AUTH_003',
        });
        return;
    }

    // Every access token must be bound to a real database session.
    if (!decoded.session_id) {
        res.status(419).json({
            error: 'Invalid session',
            code: 'AUTH_004',
        });
        return;
    }

    // Check that the session still exists and has not been revoked.
    let sessionValid: boolean;
    try {
        sessionValid = gatewayStore
            ? await gatewayStore.validateSession(decoded.session_id, decoded.id)
            : AuthService.isSessionValid(decoded.session_id, decoded.id);
    } catch (error) {
        next(error);
        return;
    }

    if (!sessionValid) {
        res.status(419).json({
            error: 'Session expired or revoked',
            code: 'AUTH_005',
        });
        return;
    }

    // Keep the session's activity timestamp current.
    if (!gatewayStore) AuthService.touchSession(decoded.session_id, decoded.id);

    (req as any).user = decoded;

    next();
}

// 1. Auth Endpoints (Protected with Auth Rate Limiter)
// The QR contains only the public request ID. The requesting browser keeps
// the polling secret in memory. Approval also requires the separate number
// shown on that browser. Clustered gateways never fall back to a local
// approval if the shared store is unavailable.
const deviceLinks = new Map<string, {
    hash: string; number: string; expires: number; session?: string; user?: string;
}>();
router.post('/auth/device-link/start', authRateLimiter, async (_req, res) => {
    for (const [id, row] of deviceLinks) if (row.expires <= Date.now()) deviceLinks.delete(id);
    if (deviceLinks.size >= 500) return res.status(429).json({ error: 'Try again later' });
    const id = randomBytes(24).toString('hex');
    const secret = randomBytes(32).toString('hex');
    const number = String(randomInt(100000, 1000000));
    const hash = createHash('sha256').update(secret).digest('hex');
    if (process.env.GATEWAY_CLUSTER_NAMESPACE) {
        const status = await clusterBroker.deviceLink('start',id,hash,number).catch(()=>null);
        if (!status) return res.status(503).json({error:'Pairing temporarily unavailable'});
        if (status !== 'started') return res.status(429).json({error:'Try again later'});
    } else deviceLinks.set(id, { hash, number, expires: Date.now() + 90000 });
    res.set('Cache-Control', 'no-store').json({ id, secret, number });
});
router.post('/auth/device-link/approve', authMiddleware, authRateLimiter, async (req, res) => {
    const { id, number } = req.body ?? {};
    if (process.env.GATEWAY_CLUSTER_NAMESPACE) {
        const actor = (req as any).user;
        if (typeof id !== 'string' || !actor.session_id) return res.status(410).json({error:'Request unavailable'});
        const status = await clusterBroker.deviceLink('approve',id,
            typeof number === 'string' && number.length===6 ? number : '',actor.id,actor.session_id).catch(()=>null);
        if (!status) return res.status(503).json({error:'Pairing temporarily unavailable'});
        if (status === 'wrong') return res.status(400).json({error:'Number did not match. Start over.'});
        if (status !== 'approved') return res.status(410).json({error:'Request unavailable'});
        return res.json({approved:true});
    }
    const row = deviceLinks.get(id);
    if (!row || row.user || row.expires <= Date.now()) return res.status(410).json({ error: 'Request unavailable' });
    if (row.number !== number) {
        deviceLinks.delete(id);
        return res.status(400).json({ error: 'Number did not match. Start over.' });
    }
    row.user = (req as any).user.id;
    row.session = (req as any).user.session_id;
    res.json({ approved: true });
});
router.post('/auth/device-link/poll', authRateLimiter, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { id, secret } = req.body ?? {};
    const expired = () => res.status(410).json({error:'Request expired. Generate another code.'});
    if (typeof id !== 'string' || typeof secret !== 'string' || secret.length !== 64) return expired();
    const hash = createHash('sha256').update(secret).digest('hex');
    let row:{user:string;session:string};
    if (process.env.GATEWAY_CLUSTER_NAMESPACE) {
        const value = await clusterBroker.deviceLink('poll',id,hash).catch(()=>null);
        if (!value) return res.status(503).json({error:'Pairing temporarily unavailable'});
        if (value === 'gone') return expired();
        if (value === 'pending') return res.json({pending:true});
        try { row = JSON.parse(value); } catch { return expired(); }
        if (!row || typeof row.user !== 'string' || typeof row.session !== 'string') return expired();
    } else {
        const local = deviceLinks.get(id);
        if (!local || local.expires <= Date.now() || hash !== local.hash) return expired();
        if (!local.user || !local.session) return res.json({ pending: true });
        deviceLinks.delete(id);
        row = {user:local.user,session:local.session};
    }
    try {
        const user = await AuthService.profile(row.user);
        const valid = gatewayStore ? await gatewayStore.validateSession(row.session,row.user)
            : AuthService.isSessionValid(row.session,row.user);
        if (!user || !valid) return res.status(410).json({ error: 'Approval expired' });
        const deviceName = 'QR linked browser';
        if (user.is_2fa_enabled) {
            return res.json(await AuthService.publishChallenge(AuthService.createTwoFactorChallenge(
                user.id, 'otp', { deviceName, deviceType: 'web', ipAddress: req.ip })));
        }
        const session = await AuthService.issueSession(user, deviceName, 'web', req.ip);
        res.json({ user, ...session, token: AuthService.generateToken(user, session.sessionId) });
    } catch (error) { next(error); }
});

router.post('/auth/register', authRateLimiter, async (req: Request, res: Response) => {
    const body = readBody(res, REGISTER_BODY, req.body);
    if (!body) return;

    try {
        const result = await AuthService.registerHttp({
            phoneNumber: body.phoneNumber,
            username: body.username,
            displayName: body.displayName,
            password: body.password,
            bio: body.bio,
            avatarUrl: body.avatarUrl,
            deviceName: 'Web Browser',
            deviceType: 'web',
            ipAddress: req.ip,
        });

        res.status(201).json(result);
    } catch (err: any) {
        res.status(400).json({
            error: err.message || 'Registration failed',
        });
    }
});

router.post('/auth/login', authRateLimiter, async (req: Request, res: Response) => {
    const body = readBody(res, LOGIN_BODY, req.body);
    if (!body) return;

    try {
        const result = await AuthService.loginHttp(body.identifier,body.password,req.ip);

        // Accounts with 2FA enabled get a challenge instead of a session.
        if (result.kind === 'challenge') {
            res.json(await AuthService.publishChallenge(result.challenge));
            return;
        }

        res.json(result.session);
    } catch (err: any) {
        res.status(401).json({
            error: 'Invalid credentials',
        });
    }
});

router.post('/auth/refresh', authRateLimiter, async (req: Request, res: Response) => {
    const body = readBody(res, REFRESH_BODY, req.body);
    if (!body) return;

    try {
        if (gatewayStore) {
            const refreshToken = AuthService.generateRefreshToken();
            const session = await gatewayStore.rotateSession(
                AuthService.hashRefreshToken(body.refreshToken), AuthService.hashRefreshToken(refreshToken));
            const user = await AuthService.profile(session.user_id);
            if (!user) throw Error('User not found');
            res.json({token:AuthService.generateToken(user,session.id), refreshToken, sessionId:session.id});
            return;
        }
        const result = AuthService.refreshAccessToken(body.refreshToken);

        res.json(result);
    } catch {
        res.status(401).json({
            error: 'Invalid or revoked refresh token',
        });
    }
});

router.post('/auth/demo-login', authRateLimiter, async (req: Request, res: Response) => {
    if (config.isProduction) {
        res.status(403).json({
            error: 'Demo login is disabled in production environments',
            code: 'AUTH_006',
        });
        return;
    }

    const body = readBody(res, DEMO_LOGIN_BODY, req.body);
    if (!body) return;

    try {
        if (gatewayStore) {
            const user = await AuthService.profile(body.userId);
            if (!user) throw Error('Demo user not found');
            const {sessionId,refreshToken} = await AuthService.issueSession(user,'Desktop Client','desktop');
            res.json({user,token:AuthService.generateToken(user,sessionId),sessionId,refreshToken});
            return;
        }
        const result = AuthService.demoLogin(body.userId);
        res.json(result);
    } catch (err: any) {
        res.status(400).json({ error: err.message || 'Demo login failed' });
    }
});

// The one-time-code routes take ONE identifier that can be a phone number or
// an email address. The server classifies it (backend/src/services/
// identifier.service.ts) and answers with the channel it used, so a client can
// tell the user where to look for the code.
//
// The legacy `phoneNumber` field is still accepted, so an older client keeps
// working.
router.post('/auth/request-otp', authRateLimiter, async (req: Request, res: Response) => {
    const body = readBody(res, REQUEST_OTP_BODY, req.body);
    if (!body) return;

    try {
        const result = await AuthService.requestOTP({ identifier: body.identifier });
        res.json(result);
    } catch (err: any) {
        res.status(400).json({ error: err.message || 'Request OTP failed' });
    }
});

router.post('/auth/verify-otp', authRateLimiter, async (req: Request, res: Response) => {
    const body = readBody(res, VERIFY_OTP_BODY, req.body);
    if (!body) return;

    try {
        const result = await AuthService.verifyOTPAndSignInWithChallenge({
            identifier: body.identifier,
            otp: body.otp,
        });

        // Accounts with 2FA enabled get a challenge instead of a session.
        if (result.kind === 'challenge') {
            res.json(await AuthService.publishChallenge(result.challenge));
            return;
        }

        res.json(result.session);
    } catch (err: any) {
        if (err.message === 'Invalid or expired OTP') {
            res.status(400).json({ error: err.message });
        } else {
            res.status(400).json({ error: err.message || 'Verify OTP failed' });
        }
    }
});

// ==================== 2FA Routes ====================

// Start 2FA setup: returns secret, QR code URI, and QR code data URL.
// The secret is stored as pending; 2FA only becomes active after /auth/2fa/verify.
router.post('/auth/2fa/enable', twofaEnableLimiter, authMiddleware, async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user.id;
        const result = await AuthService.enable2FA(userId);
        res.json(result);
    } catch (err: any) {
        res.status(400).json({ error: err.message || 'Enable 2FA failed' });
    }
});

// Verify 2FA token. With a pending setup a correct code activates 2FA;
// otherwise the token is checked against the active secret.
// A wrong token is a normal response ({ valid: false }), not an error.
router.post('/auth/2fa/verify', twofaVerifyLimiter, authMiddleware, async (req: Request, res: Response) => {
    const body = readBody(res, TWO_FACTOR_VERIFY_BODY, req.body);
    if (!body) return;

    try {
        const userId = (req as any).user.id;
        const result = await AuthService.verifyTwoFactorToken(userId, body.token);
        res.json(result);
    } catch (err: any) {
        res.status(400).json({ error: err.message || 'Verify 2FA failed' });
    }
});

// Complete a login challenge with a TOTP code or an unused backup code.
// On success the normal sign-in response is returned and the challenge is consumed.
router.post('/auth/2fa/challenge', twofaChallengeLimiter, async (req: Request, res: Response) => {
    const body = readBody(res, TWO_FACTOR_CHALLENGE_BODY, req.body);
    if (!body) return;

    try {
        const session = await AuthService.completeTwoFactorChallenge(
            body.challengeId,
            body.token
        );
        res.json(session);
    } catch (err: any) {
        res.status(400).json({ error: err.message || 'Two-factor verification failed' });
    }
});

// Disable 2FA: requires TOTP token or backup code
router.post('/auth/2fa/disable', twofaDisableLimiter, authMiddleware, async (req: Request, res: Response) => {
    const body = readBody(res, TWO_FACTOR_DISABLE_BODY, req.body);
    if (!body) return;

    try {
        const userId = (req as any).user.id;
        const success = await AuthService.disable2FA(userId, body.token);
        if (!success) {
            res.status(400).json({ error: 'Invalid token or backup code' });
            return;
        }
        res.json({ success: true });
    } catch (err: any) {
        res.status(400).json({ error: err.message || 'Disable 2FA failed' });
    }
});

// Regenerate backup codes: requires valid TOTP token
router.post('/auth/2fa/backup-codes', twofaBackupCodesLimiter, authMiddleware, async (req: Request, res: Response) => {
    const body = readBody(res, TWO_FACTOR_BACKUP_CODES_BODY, req.body);
    if (!body) return;

    try {
        const userId = (req as any).user.id;
        const backupCodes = await AuthService.regenerateBackupCodes(userId, body.token);
        if (!backupCodes) {
            res.status(400).json({ error: 'Invalid token' });
            return;
        }
        res.json({ backupCodes });
    } catch (err: any) {
        res.status(400).json({ error: err.message || 'Regenerate backup codes failed' });
    }
});

// Get 2FA status
router.get('/auth/2fa/status', authMiddleware, async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user.id;
        const status = await AuthService.get2FAStatus(userId);
        res.json(status);
    } catch (err: any) {
        res.status(400).json({ error: err.message || 'Get 2FA status failed' });
    }
});


router.get('/auth/demo-users', authRateLimiter, async (_req: Request, res: Response, next) => {
    if (config.isProduction) {
        res.status(403).json({
            error: 'Demo user directory is disabled in production environments',
            code: 'AUTH_007',
        });
        return;
    }

    let users;
    try {
        users = gatewayStore ? (await gatewayStore.query(
            'SELECT id,username,display_name,avatar_url,last_seen_at,false AS is_bot FROM users WHERE is_bot=0 ORDER BY created_at,id', []
        )).rows : AuthService.getAllDemoUsers();
    } catch (error) { return next(error); }
    const enhanced = users.map((u) => ({
        ...u,
        is_online: u.is_bot ? true : PresenceService.isUserOnline(u.id),
    }));
    res.json({ users: enhanced });
});

router.get('/auth/me', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const user = await AuthService.profile(userId);
    if (!user) {
        res.status(404).json({ error: 'User not found' });
        return;
    }
    res.json({ user: { ...user, is_online: true } });
});

// 2. Profile & Sessions
router.get('/users/privacy', authMiddleware, async (req, res) => {
    const id = (req as any).user.id;
    const sql = 'SELECT allow_calls, allow_additions, phone_search, show_photo, show_last_seen FROM user_privacy WHERE user_id=';
    const row = gatewayStore ? (await gatewayStore.query(sql+'$1',[id])).rows[0] :
        db.prepare(sql+'?').get(id) as Record<string, number> | undefined;
    res.json({ calls: row?.allow_calls !== 0, additions: row?.allow_additions !== 0, phone: row?.phone_search !== 0,
        photo: row?.show_photo !== 0, lastSeen: row?.show_last_seen !== 0 });
});

router.put('/users/privacy', authMiddleware, async (req, res) => {
    const { calls, additions, phone, photo, lastSeen } = req.body ?? {};
    if (![calls, additions, phone, photo, lastSeen].every(value => typeof value === 'boolean')) {
        return res.status(400).json({ error: 'Choose a value for each privacy option' });
    }
    const values = [(req as any).user.id, Number(calls), Number(additions), Number(phone), Number(photo), Number(lastSeen)];
    if (gatewayStore) {
        await gatewayStore.query(`INSERT INTO user_privacy(user_id,allow_calls,allow_additions,phone_search,show_photo,show_last_seen)
            VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id) DO UPDATE SET allow_calls=$2,
            allow_additions=$3,phone_search=$4,show_photo=$5,show_last_seen=$6`,values);
    } else {
        db.prepare('INSERT OR REPLACE INTO user_privacy(user_id,allow_calls,allow_additions,phone_search,show_photo,show_last_seen) VALUES (?,?,?,?,?,?)')
            .run(...values);
    }
    res.json({ calls, additions, phone, photo, lastSeen });
});

router.put('/users/profile', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, PROFILE_BODY, req.body);
    if (!body) return;
    try {
        const patch = {
            displayName: body.displayName,
            bio: body.bio,
            avatarUrl: body.avatarUrl,
            username: body.username,
        };
        const updated = gatewayStore ? await gatewayStore.updateProfile(userId,patch) :
            AuthService.updateProfile(userId,patch);
        PresenceService.sendToUser(userId, {
            type: 'user:profile_updated',
            payload: { user: updated },
            timestamp: Date.now(),
        });
        res.json({ user: updated });
    } catch (err: any) {
        res.status(400).json({ error: err.message });
    }
});

router.get('/users/sessions', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const sessions = gatewayStore ? await gatewayStore.sessions(userId) : AuthService.getUserSessions(userId);
    res.json({ sessions });
});

router.post('/users/sessions/:id/revoke', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    if (gatewayStore) await gatewayStore.revokeSession(userId,req.params.id);
    else AuthService.revokeSession(userId, req.params.id);
    PresenceService.sendToUser(userId, {
        type: 'auth:session_revoked',
        payload: { session_id: req.params.id },
        timestamp: Date.now(),
    });
    PresenceService.closeSession(userId,req.params.id);
    res.json({ success: true });
});

// Server-side logout: revokes the caller's current session (the session_id is
// embedded in the auth token by the auth middleware).
router.post('/auth/logout', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const sessionId = (req as any).user.session_id;

    if (sessionId) {
        if (gatewayStore) await gatewayStore.revokeSession(userId,sessionId);
        else AuthService.revokeSession(userId, sessionId);

        PresenceService.sendToUser(userId, {
            type: 'auth:session_revoked',
            payload: { session_id: sessionId },
            timestamp: Date.now(),
        });
        PresenceService.closeSession(userId,sessionId);
    }

    res.json({ success: true });
});

// 3. User Directory & Search
router.get('/users/search', authMiddleware, async (req: Request, res: Response, next) => {
    const userId = (req as any).user.id;
    try {
        const users = await AuthService.searchUsers(String(req.query.q ?? ''),userId);
        await PresenceService.applyPeerPresence(userId,users);
        res.json({users});
    } catch (error) { next(error); }
});

// 4. Chats, Groups & Channels
router.get('/chats', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const limit = Number.parseInt(String((req.query.limit as string) ?? ''), 10);
    const offset = Number.parseInt(String((req.query.offset as string) ?? ''), 10);
    const filter = String((req.query.filter as string) ?? '').trim().toLowerCase();
    const cursor = String((req.query.cursor as string) ?? '').trim();

    let page;
    try {
        page = await ChatService.getUserChatsPage(userId, {
            limit: Number.isFinite(limit) ? limit : undefined,
            offset: Number.isFinite(offset) ? offset : undefined,
            filter: filter || undefined,
            cursor: cursor || undefined,
        });
    } catch (err: any) {
        // A cursor that cannot be read is the client's mistake, not a server
        // error: answering with the newest page would leave it re-reading the
        // conversations it already has.
        if (err instanceof InvalidChatCursorError) {
            res.status(400).json({ error: 'Invalid cursor' });
            return;
        }
        throw err;
    }

    const chats = page.chats;
    await PresenceService.applyPeerPresence(userId,chats.map(c=>c.peer_user));
    res.json({
        chats,
        total: page.total,
        has_more: page.has_more,
        next_cursor: page.next_cursor,
        unread_total: page.unread_total,
    });
});

/**
 * The chats of the caller whose title — or whose peer's name — matches a
 * query.
 *
 * The search runs on the server because the chat list is **paged**: a client
 * that filtered the rows it happened to hold would stop finding the
 * conversations that are not on the page it loaded. The route is registered
 * before `/chats/:id` on purpose — Express matches in order, and a
 * `/chats/search` request would otherwise be read as a chat whose id is
 * "search".
 */
router.get('/chats/search', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const query = String((req.query.q as string) ?? '').trim();
    if (query.length === 0) {
        res.json({ chats: [] });
        return;
    }
    const chats = await ChatService.searchUserChats(userId, query);
    await PresenceService.applyPeerPresence(userId,chats.map(c=>c.peer_user));
    res.json({chats});
});

/**
 * One chat of the caller, in the same shape a chat-list row has.
 *
 * The chat list is paged, so a client can name a chat that is not on the page
 * it holds — a conversation opened from a search result, or a chat that was
 * created while the list was showing older pages. This route hands back that
 * one row so the conversation pane can open it.
 *
 * A caller who is not a member of the chat gets a 404: the row carries the
 * viewer's role, the mute flag and the unread count, so it must never be
 * handed to somebody who cannot see the chat.
 */
router.get('/chats/:id', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chat = await ChatService.getUserChatById(req.params.id, userId);
    if (!chat) {
        res.status(404).json({ error: 'Chat not found' });
        return;
    }
    await PresenceService.applyPeerPresence(userId,[chat.peer_user]);
    res.json({ chat });
});

router.post('/chats/direct', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, DIRECT_CHAT_BODY, req.body);
    if (!body) return;
    try {
        const chat = await ChatService.getOrCreateDirectChat(userId, body.targetUserId);
        await PresenceService.applyPeerPresence(userId,[chat.peer_user]);
        res.json({ chat });
    } catch (err: any) {
        res.status(400).json({ error: err.message });
    }
});

async function requiresInvitation(ids: string[], actor: string) {
    if (gatewayStore) {
        const restricted = await gatewayStore.queryIn('SELECT user_id FROM user_privacy WHERE allow_additions=0 AND user_id IN ({{IN}})',
            ids.filter(id=>id!==actor));
        return restricted.length > 0;
    }
    const restricted = db.prepare('SELECT 1 FROM user_privacy WHERE user_id=? AND allow_additions=0');
    return ids.some(id => id !== actor && restricted.get(id));
}

router.post('/groups/create', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, GROUP_CREATE_BODY, req.body);
    if (!body) return;
    try {
        if (await requiresInvitation(body.memberIds ?? [], userId)) {
            return res.status(403).json({ error: 'A selected user requires an invite link' });
        }
        const group = await GroupService.createGroup({
            creatorId: userId,
            title: body.title,
            description: body.description,
            avatarUrl: body.avatarUrl,
            type: body.type || 'GROUP',
            memberIds: body.memberIds || [],
        });
        res.status(201).json({ chat: group });
    } catch (err: any) {
        res.status(400).json({ error: err.message });
    }
});

router.get('/chats/:id/members', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chatId = req.params.id;

    if (gatewayStore ? !await gatewayStore.isMember(chatId,userId) : !ChatService.isChatMember(chatId,userId)) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    const members = await ChatService.listMembers(chatId);
    res.json({ members });
});

// ── Group / channel administration ─────────────────────────────────────
//
// The backend had the operations (`GroupService.addMembers`, `removeMember`)
// and a channel-specific guard, but no route exposed them — which is why
// "manage the members of a group" was a gap on both clients.
//
// The rules are in one place (`ChatAdminService`) so that the route, the
// tests and the clients cannot drift apart:
//   * an owner or an admin may add, remove and re-role members,
//   * an admin may not touch another admin, and nobody may touch the owner,
//   * only the owner may hand over the ownership (and then the previous
//     owner becomes an admin),
//   * nobody removes themselves here — leaving is its own action.
const answerChatAdminError = (res: Response, err: unknown): void => {
    if (err instanceof ChatAdminError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
    }
    const message = err instanceof Error ? err.message : 'The action failed';
    res.status(400).json({ error: message });
};

/** Tell every member that the member list changed. */
async function requireGroupAdmin(chat: string, actor: string) {
    if (gatewayStore) await postgresAdmin(chat,actor,{kind:'check'});
    else ChatAdminService.requireAdmin(chat,actor);
}

async function addGroupMembers(chat: string, users: string[], actor: string) {
    if (!gatewayStore) return ChatAdminService.addMembers(chat,users,actor);
    await postgresAdmin(chat,actor,{kind:'add',users});
    return ChatService.listMembers(chat);
}

const broadcastMembersUpdated = async (chatId: string) => {
    void refreshRoom(chatId).catch(console.error);
    const members = await ChatService.listMembers(chatId);
    PresenceService.broadcastToUsers(members.map(member=>member.user_id), {
        type: 'chat:updated',
        payload: { chat_id: chatId, members },
        timestamp: Date.now(),
    });
};

/**
 * Tell a user that they are no longer in a chat.
 *
 * The member-list broadcast only reaches the members who are **still** in the
 * chat, so a removed member was left with a conversation in their chat list
 * that they could no longer open — a stale entry that only a refetch would
 * clear. This frame is the other half of the protocol: it reaches the person
 * who lost access, on every device they have open.
 */
const broadcastChatRemoved = (
    userIds: string[],
    chatId: string,
    reason: 'removed' | 'left' | 'banned'
): void => {
    if (userIds.length === 0) return;
    void reconcileLargeRooms();
    PresenceService.broadcastToUsers(userIds, {
        type: 'chat:removed',
        payload: { chat_id: chatId, reason },
        timestamp: Date.now(),
    });
};

router.post('/chats/:id/large-room', authMiddleware, async (req, res) => {
    res.set('Cache-Control','no-store');
    try {
        const grant = await joinLargeRoom(req.params.id,(req as any).user.id);
        if (!grant) return res.status(403).json({error:'Large room unavailable'});
        res.json(grant);
    } catch {
        res.status(503).json({error:'Local media server unavailable'});
    }
});

// A link is single-use and expires after 24 hours. Only an administrator can
// turn a pending request into membership, using the ordinary ban checks.
router.post('/group-invites/request', authMiddleware, async (req, res, next) => {
    const code = req.body?.code;
    if (typeof code !== 'string' || !/^[\w-]{43}$/.test(code)) return res.status(400).json({ error: 'Invalid invite' });
    const digest = createHash('sha256').update(code).digest('hex');
    const user = (req as any).user.id;
    if (gatewayStore) {
        try {
            const result = await gatewayStore.query(
                'INSERT INTO join_requests(digest,applicant) SELECT digest,$1 FROM group_invites i ' +
                'WHERE digest=$2 AND expires>extract(epoch FROM clock_timestamp()) ' +
                'AND NOT EXISTS (SELECT 1 FROM chat_members WHERE chat_id=i.chat_id AND user_id=$1) ' +
                'AND NOT EXISTS (SELECT 1 FROM chat_bans WHERE chat_id=i.chat_id AND user_id=$1) ' +
                'ON CONFLICT(digest) DO NOTHING',[user,digest]);
            if (!result.rowCount) return res.status(409).json({error:'Invite expired, used or unavailable'});
            return res.status(201).json({requested:true});
        } catch (error) { return next(error); }
    }
    const result = db.prepare(`INSERT OR IGNORE INTO join_requests(digest, applicant)
        SELECT digest, ? FROM group_invites i WHERE digest=? AND expires>unixepoch()
        AND NOT EXISTS (SELECT 1 FROM chat_members WHERE chat_id=i.chat_id AND user_id=?)
        AND NOT EXISTS (SELECT 1 FROM chat_bans WHERE chat_id=i.chat_id AND user_id=?)`)
        .run(user, digest, user, user);
    if (!Number(result.changes)) return res.status(409).json({ error: 'Invite expired, used or unavailable' });
    res.status(201).json({ requested: true });
});

// One account-scoped encrypted settings record. Compare and write in one
// statement so two clients starting from the same revision cannot both win.
router.get('/me/encrypted-preferences', authMiddleware, async (req,res,next) => {
    res.set('Cache-Control','no-store');
    try {
        const id = (req as any).user.id;
        const sql = 'SELECT envelope FROM encrypted_preferences WHERE user_id=$1';
        const row = gatewayStore ? (await gatewayStore.query(sql,[id])).rows[0] :
            db.prepare(sql.replace('$1','?')).get(id) as {envelope:string}|undefined;
        res.json({envelope:row?.envelope ?? null});
    } catch (error) { next(error); }
});
router.put('/me/encrypted-preferences', authMiddleware, async (req,res,next) => {
    const {previous,envelope} = req.body ?? {};
    const valid = (value:unknown) => value === null ||
        (typeof value === 'string' && /^p1:[a-f0-9]{58}$/.test(value));
    if (!valid(previous) || !valid(envelope) || previous === envelope)
        return res.status(400).json({error:'Invalid settings revision'});
    try {
        const sql = previous === null
            ? 'INSERT INTO encrypted_preferences(user_id,envelope) VALUES ($1,$2) ON CONFLICT(user_id) DO NOTHING'
            : envelope === null
                ? 'DELETE FROM encrypted_preferences WHERE user_id=$1 AND envelope=$2'
                : 'UPDATE encrypted_preferences SET envelope=$3 WHERE user_id=$1 AND envelope=$2';
        const values = [(req as any).user.id, previous ?? envelope];
        if (previous && envelope) values.push(envelope);
        const changed = gatewayStore ? (await gatewayStore.query(sql,values)).rowCount :
            db.prepare(sql).run(Object.fromEntries(values.map((v,i)=>[String(i+1),v]))).changes;
        if (!changed) return res.status(409).json({error:'Settings changed. Check the latest copy.'});
        res.json({ok:true});
    } catch (error) { next(error); }
});

// Explicit, encrypted draft handoff. Compare the previous ciphertext in the
// write itself so that two devices cannot silently replace one another's work.
router.get('/chats/:id/draft', authMiddleware, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try {
        const args = [(req as any).user.id, req.params.id];
        const sql = 'SELECT d.content_text FROM chat_members m LEFT JOIN chat_drafts d ' +
            'ON m.chat_id=d.chat_id AND m.user_id=d.user_id WHERE m.user_id=$1 AND m.chat_id=$2';
        const row = gatewayStore ? (await gatewayStore.query(sql,args)).rows[0] :
            db.prepare(sql.replace(/\$[12]/g,'?')).get(...args) as {content_text:string|null}|undefined;
        if (!row) return res.status(403).json({error:'Membership required'});
        if (row.content_text != null && !/^v1:[a-f0-9]{58,40000}$/.test(row.content_text))
            return res.status(409).json({error:'Unsupported draft format'});
        res.json({ envelope: row.content_text });
    } catch (error) { next(error); }
});
router.put('/chats/:id/draft', authMiddleware, async (req, res, next) => {
    const { envelope, previous } = req.body ?? {};
    const valid = (value: unknown) => value === null ||
        (typeof value === 'string' && /^v1:(?:[a-f0-9]{2}){29,20000}$/.test(value));
    if (!valid(envelope) || !valid(previous) || (previous === null && envelope === null))
        return res.status(400).json({error:'Invalid draft'});
    try {
        const args = [(req as any).user.id, req.params.id];
        const member = 'SELECT 1 FROM chat_members WHERE user_id=$1 AND chat_id=$2';
        const sql = envelope === null ?
            'DELETE FROM chat_drafts WHERE user_id=$1 AND chat_id=$2 AND content_text=$3 AND EXISTS ('+member+')' :
            previous === null ?
            'INSERT INTO chat_drafts(user_id,chat_id,content_text) SELECT $1,$2,$3 WHERE EXISTS ('+member+') ON CONFLICT(user_id,chat_id) DO NOTHING' :
            'UPDATE chat_drafts SET content_text=$3,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND chat_id=$2 AND content_text=$4 AND EXISTS ('+member+')';
        const values = [...args, envelope ?? previous];
        if (envelope && previous) values.push(previous);
        const changed = gatewayStore ? (await gatewayStore.query(sql,values)).rowCount :
            db.prepare(sql).run(Object.fromEntries(values.map((v,i)=>[String(i+1),v]))).changes;
        if (!changed) return res.status(409).json({error:'Draft changed or membership ended'});
        res.json({ok:true});
    } catch (error) { next(error); }
});

const inviteAdmin = async (req: Request, res: Response, next: NextFunction) => {
        try { await requireGroupAdmin(req.params.id, (req as any).user.id); }
        catch (error) { return answerChatAdminError(res, error); }
        next();
};
router.post('/chats/:id/invites', authMiddleware, inviteAdmin, async (req, res) => {
        const lifetime = req.body?.lifetime === undefined ? 86400 : req.body.lifetime;
        if (![900, 3600, 86400].includes(lifetime)) return res.status(400).json({error:'Invalid invite lifetime'});
        const code = randomBytes(32).toString('base64url');
        const digest = createHash('sha256').update(code).digest('hex');
        if (gatewayStore) {
            try {
                await postgresAdmin(req.params.id,(req as any).user.id,{kind:'issue',digest,lifetime});
                return res.status(201).json({code,digest});
            } catch (error) { return answerChatAdminError(res,error); }
        }
        db.prepare('DELETE FROM group_invites WHERE expires<=unixepoch()').run();
        db.prepare('INSERT INTO group_invites VALUES (?, ?, unixepoch()+?)').run(digest, req.params.id, lifetime);
        res.status(201).json({ code, digest });
});
router.delete('/chats/:id/invites/:digest', authMiddleware, inviteAdmin, async (req,res) => {
    const {id,digest} = req.params;
    if (!/^[a-f0-9]{64}$/.test(digest)) return res.status(400).json({error:'Invalid invite reference'});
    try {
        // The foreign key atomically removes the associated pending request.
        const rows = gatewayStore ? await postgresAdmin(id,(req as any).user.id,{kind:'revoke',digest}) :
            db.prepare('DELETE FROM group_invites WHERE chat_id=? AND digest=? AND expires>unixepoch() RETURNING digest')
                .all(id,digest);
        if (!rows.length) return res.status(404).json({error:'Invite expired or unavailable'});
        res.json({revoked:true});
    } catch (error) { return answerChatAdminError(res,error); }
});
router.get('/chats/:id/invites', authMiddleware, inviteAdmin, async (req, res) => {
        res.set('Cache-Control','no-store');
        if (gatewayStore) {
            try {
                const requests = await postgresAdmin(req.params.id,(req as any).user.id,{kind:'requests'});
                const links = await postgresAdmin(req.params.id,(req as any).user.id,{kind:'links'});
                return res.json({requests,links});
            } catch (error) { return answerChatAdminError(res,error); }
        }
        const requests = db.prepare(`SELECT r.digest, u.username, u.display_name FROM join_requests r
            JOIN group_invites i ON i.digest=r.digest JOIN users u ON u.id=r.applicant
            WHERE i.chat_id=? AND i.expires>unixepoch()`).all(req.params.id);
        const links = db.prepare('SELECT digest,expires FROM group_invites WHERE chat_id=? AND expires>unixepoch() ORDER BY expires,digest').all(req.params.id);
        res.json({ requests,links });
});
router.put('/chats/:id/invites', authMiddleware, inviteAdmin, async (req, res) => {
        const { digest, approve } = req.body ?? {};
        if (typeof digest !== 'string' || typeof approve !== 'boolean') return res.status(400).json({ error: 'Invalid decision' });
        if (gatewayStore) {
            try {
                await postgresAdmin(req.params.id,(req as any).user.id,{kind:'decide',digest,approve});
                if (approve) await broadcastMembersUpdated(req.params.id);
                return res.json({approved:approve});
            } catch (error) { return answerChatAdminError(res,error); }
        }
        const row = db.prepare(`DELETE FROM join_requests WHERE digest=? AND digest IN
            (SELECT digest FROM group_invites WHERE chat_id=? AND expires>unixepoch()) RETURNING applicant`)
            .get(digest, req.params.id) as { applicant: string } | undefined;
        if (!row) return res.status(404).json({ error: 'Request expired or already handled' });
        db.prepare('DELETE FROM group_invites WHERE digest=?').run(digest);
        if (approve) {
            try {
                await addGroupMembers(req.params.id, [row.applicant], (req as any).user.id);
                await broadcastMembersUpdated(req.params.id);
            } catch (error) { return answerChatAdminError(res, error); }
        }
        res.json({ approved: approve });
    });

router.post('/chats/:id/members', authMiddleware, async (req: Request, res: Response) => {
    const actorId = (req as any).user.id;
    const chatId = req.params.id;

    // The administration rules come first: somebody who may not administer
    // this chat is told that, and not told about their body.
    try {
        await requireGroupAdmin(chatId, actorId);
    } catch (err: any) {
        answerChatAdminError(res, err);
        return;
    }

    const body = readBody(res, ADD_MEMBERS_BODY, req.body);
    if (!body) return;

    // An empty selection is the service's business — it owns the rule
    // ("No user was given"), so the body may name nobody at all.
    const userIds: string[] = Array.isArray(body.userIds)
        ? body.userIds
        : body.userId
            ? [body.userId]
            : [];

    try {
        if (await requiresInvitation(userIds, actorId)) {
            return res.status(403).json({ error: 'A selected user requires an invite link' });
        }
        const members = await addGroupMembers(chatId, userIds, actorId);
        await broadcastMembersUpdated(chatId);
        res.status(201).json({ members });
    } catch (err: any) {
        answerChatAdminError(res, err);
    }
});

router.delete('/chats/:id/members/:userId', authMiddleware, async (req: Request, res: Response) => {
    const actorId = (req as any).user.id;
    const chatId = req.params.id;
    const removedUserId = req.params.userId;

    try {
        if (gatewayStore) {
            await postgresAdmin(chatId,actorId,{kind:'remove',target:removedUserId});
        } else {
            ChatAdminService.removeMember(chatId, removedUserId, actorId);
        }
        await broadcastMembersUpdated(chatId);
        // The member-list broadcast only reaches the members who are still in
        // the chat. The person who was removed needs to be told as well, or
        // their chat list keeps an entry they can no longer open.
        broadcastChatRemoved([removedUserId], chatId, 'removed');
        res.json({ success: true });
    } catch (err: any) {
        answerChatAdminError(res, err);
    }
});

router.put('/chats/:id/members/:userId', authMiddleware, async (req: Request, res: Response) => {
    const actorId = (req as any).user.id;
    const chatId = req.params.id;

    // The administration rules come before the body, exactly as they do
    // inside the service: somebody who may not administer this chat is told
    // that, and not told about their body.
    try {
        await requireGroupAdmin(chatId, actorId);
    } catch (err: any) {
        answerChatAdminError(res, err);
        return;
    }

    const body = readBody(res, SET_ROLE_BODY, req.body);
    if (!body) return;

    try {
        if (gatewayStore) await postgresAdmin(chatId,actorId,{kind:'role',target:req.params.userId,role:body.role});
        else ChatAdminService.setRole(chatId, req.params.userId, body.role, actorId);
        await broadcastMembersUpdated(chatId);
        res.json({ members: await ChatService.listMembers(chatId) });
    } catch (err: any) {
        answerChatAdminError(res, err);
    }
});

router.post('/chats/:id/leave', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chatId = req.params.id;

    try {
        if (gatewayStore) await postgresAdmin(chatId,userId,{kind:'leave'});
        else ChatAdminService.leave(chatId, userId);
        void refreshRoom(chatId).catch(console.error);
        // The member's own other devices hold the conversation too: they have
        // to drop it as well, or a second device keeps a chat that the
        // account is no longer in.
        broadcastChatRemoved([userId], chatId, 'left');
        res.json({ success: true });
    } catch (err: any) {
        answerChatAdminError(res, err);
    }
});

// ── Bans ──────────────────────────────────────────────────────────────
//
// A removal takes somebody out of the chat; a **ban** takes them out *and*
// keeps them out. The difference is the row in `chat_bans`: while it stands,
// the "add people" route refuses to put the person back.
//
// The rules are the removal rules plus the ban's own consequence, and they
// live in `ChatAdminService` together with the rest of the administration
// rules — the route only turns them into answers.

router.get('/chats/:id/bans', authMiddleware, async (req: Request, res: Response) => {
    const actorId = (req as any).user.id;
    const chatId = req.params.id;

    try {
        // Only an administrator may read the list — it names who was kept
        // out and why.
        if (gatewayStore) return res.json({bans:await postgresAdmin(chatId,actorId,{kind:'list'})});
        ChatAdminService.requireAdmin(chatId,actorId);
        res.json({ bans: ChatAdminService.listBans(chatId) });
    } catch (err: any) {
        answerChatAdminError(res, err);
    }
});

router.post('/chats/:id/bans', authMiddleware, async (req: Request, res: Response) => {
    const actorId = (req as any).user.id;
    const chatId = req.params.id;
    const body = readBody(res, BAN_BODY, req.body);
    if (!body) return;

    try {
        const bans = gatewayStore ? await postgresAdmin(chatId,actorId,
            {kind:'ban',target:body.userId,reason:body.reason}) : null;
        const ban = bans ? bans.find(row=>row.user_id===body.userId)
            : ChatAdminService.banMember(chatId,body.userId,actorId,body.reason);
        await broadcastMembersUpdated(chatId);
        // The banned person is out of the chat now, so the member-list
        // broadcast does not reach them — they have to be told separately.
        broadcastChatRemoved([body.userId], chatId, 'banned');
        res.status(201).json({ ban, bans: bans ?? ChatAdminService.listBans(chatId) });
    } catch (err: any) {
        answerChatAdminError(res, err);
    }
});

router.delete('/chats/:id/bans/:userId', authMiddleware, async (req: Request, res: Response) => {
    const actorId = (req as any).user.id;
    const chatId = req.params.id;

    try {
        if (gatewayStore) return res.json({bans:await postgresAdmin(chatId,actorId,
            {kind:'lift',target:req.params.userId})});
        ChatAdminService.unbanMember(chatId, req.params.userId, actorId);
        // The person stays out; only the ban is lifted. The member list did
        // not change, so there is nothing to broadcast — but the ban list
        // did, and the answer carries it.
        res.json({ bans: ChatAdminService.listBans(chatId) });
    } catch (err: any) {
        answerChatAdminError(res, err);
    }
});

router.get('/chats/:id/messages', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chatId = req.params.id;

    let member;
    try {
        member = gatewayStore ? await gatewayStore.isMember(chatId,userId) : ChatService.isChatMember(chatId,userId);
    } catch {
        res.status(503).json({error:'Chat access check temporarily unavailable'});
        return;
    }
    if (!member) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    const limit = Math.min(Math.max(parseInt((req.query.limit as string) || '50', 10), 1), 100);

    // `cursor` is the exact paging token: it carries the ordering key
    // (`created_at` **and** `rowid`) so a page break can never skip or repeat
    // a message. `before` is the older, lossy cursor (a bare `created_at`) and
    // is still accepted for callers that send it.
    const cursor = req.query.cursor as string | undefined;
    const before = req.query.before as string | undefined;

    try {
        const page = await MessageService.getChatMessagesPage(chatId, limit, {
            cursor,
            before,
            viewerId: userId,
        });
        res.json({
            messages: page.messages,
            has_more: page.hasMore,
            next_cursor: page.nextCursor,
        });
    } catch (err) {
        // A cursor that cannot be read is the client's mistake, not a server
        // failure: answering with the newest page would leave it re-reading
        // the messages it already has.
        res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid cursor',
        });
    }
});

router.post('/chats/:id/read-all', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chatId = req.params.id;

    if (gatewayStore ? !await gatewayStore.isMember(chatId,userId) : !ChatService.isChatMember(chatId, userId)) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    const readMessageIds = gatewayStore ? await gatewayStore.markRead(chatId,userId)
        : MessageService.markChatMessagesAsRead(chatId, userId);

    // A read is a view. The message ids are the ones this member had not
    // read before, so a post is counted once per reader.
    if (readMessageIds.length > 0) {
        await MessageService.incrementViewsBatch(readMessageIds);
    }

    // Immediately notify every connected member that these messages
    // have been read by this user.
    if (readMessageIds.length > 0) {
        const memberIds = gatewayStore ? await gatewayStore.memberIds(chatId) : ChatService.getChatMemberIds(chatId);

        for (const messageId of readMessageIds) {
            const updateFrame = {
                type: 'chat:receipt_update' as const,
                payload: {
                    chat_id: chatId,
                    message_id: messageId,
                    user_id: userId,
                    status: 'READ' as const,
                    timestamp: new Date().toISOString(),
                },
                timestamp: Date.now(),
            };

            PresenceService.broadcastToUsers(memberIds, updateFrame);
        }
    }

    res.json({
        success: true,
        count: readMessageIds.length,
        readMessageIds,
    });
});

// 5. Global Messages Search
router.get('/messages/search', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const query = (req.query.q as string) || '';
    const messages = await MessageService.searchMessages(userId, {
        query,
        chatId: (req.query.chatId as string) || undefined,
        senderId: (req.query.senderId as string) || undefined,
        // The client sends `messageType`; `type` is accepted as an alias.
        messageType: (req.query.messageType as string) || (req.query.type as string) || undefined,
        startDate: (req.query.startDate as string) || undefined,
        endDate: (req.query.endDate as string) || undefined,
    });
    res.json({ messages });
});

// 5b. Message Forwarding
// POST /messages/forward — copy a message into one or more chats the caller
// belongs to. hideAttribution drops forwarded_from_sender_id so recipients
// only see "Forwarded" without the original sender's name.
router.post('/messages/forward', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, FORWARD_BODY, req.body);
    if (!body) return;

    try {
        const messages = await MessageService.forwardMessage({
            userId,
            messageId: body.messageId,
            targetChatIds: body.targetChatIds,
            hideAttribution: Boolean(body.hideAttribution),
            destinationPayloads: body.destinationPayloads,
        });
        res.json({ messages });
    } catch (err: any) {
        const msg: string = err?.message ?? 'Forward failed';
        if (msg === 'Message not found') {
            return res.status(404).json({ error: msg });
        }
        if (msg.includes('not a member') || msg.includes('not allowed')) {
            return res.status(403).json({ error: msg });
        }
        res.status(400).json({ error: msg });
    }
});
// 5c. Scheduled Messages
// POST /chats/:id/schedule queues a message for future delivery; the sweep in
// server.ts dispatches it through the normal send path (receipts + fanout).
router.post('/chats/:id/schedule', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chatId = req.params.id;
    const body = readBody(res, SCHEDULE_BODY, req.body);
    if (!body) return;
    const when = new Date(body.scheduledAt);

    try {
        const scheduled = await ScheduledMessageService.create({
            chatId,
            senderId: userId,
            contentText: body.content,
            type: body.type,
            replyToMessageId: body.replyToMessageId,
            mediaUrl: body.mediaUrl,
            mediaMetadata: body.mediaMetadata,
            scheduledAt: when,
        });
        res.json({ scheduled });
    } catch (err: any) {
        const msg: string = err?.message ?? 'Failed to schedule message';
        if (msg.includes('not a member')) {
            return res.status(403).json({ error: msg });
        }
        res.status(400).json({ error: msg });
    }
});

router.get('/chats/:id/scheduled', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    try {
        const scheduled = await ScheduledMessageService.listPending(req.params.id, userId);
        res.json({ scheduled });
    } catch (err: any) {
        res.status(403).json({ error: err?.message ?? 'Forbidden' });
    }
});

router.delete('/scheduled-messages/:id', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    try {
        await ScheduledMessageService.cancel(req.params.id, userId);
        res.json({ success: true });
    } catch (err: any) {
        const msg: string = err?.message ?? 'Cancel failed';
        if (msg === 'Scheduled message not found') {
            return res.status(404).json({ error: msg });
        }
        res.status(msg.includes('authorized') ? 403 : 400).json({ error: msg });
    }
});

// 5d. Per-Chat Disappearing Messages (server-enforced TTL).
// Any member sets the chat default; new messages inherit it into expires_at
// and the sweep in server.ts hard-deletes them, broadcasting
// chat:message_deleted to all members/devices.
const slowModeAdmin = (req: Request, res: Response, next: NextFunction) => {
        if (gatewayStore) {
            const seconds = req.method === 'PUT' ? req.body?.seconds : undefined;
            if (req.method === 'PUT' && ![0, 10, 30, 60, 300, 3600].includes(seconds)) {
                res.status(400).json({error:'Unsupported slow mode interval'});
                return;
            }
            gatewayStore.slowMode(req.params.id,(req as any).user.id,seconds).then(value => {
                if (value === null) res.status(403).json({error:'Group administrator required'});
                else res.json({seconds:value});
            }).catch(next);
            return;
        }
        const admin = db.prepare(`SELECT 1 FROM chat_members cm JOIN chats c ON c.id=cm.chat_id
            WHERE cm.chat_id=? AND cm.user_id=? AND cm.role IN ('OWNER','ADMIN')
            AND c.type IN ('GROUP','SUPERGROUP')`).get(req.params.id, (req as any).user.id);
        if (!admin) return res.status(403).json({ error: 'Group administrator required' });
        next();
};
router.get('/chats/:id/slow-mode', authMiddleware, slowModeAdmin, (req, res) => {
        res.json(db.prepare('SELECT seconds FROM group_slow_mode WHERE chat_id=?').get(req.params.id) ?? { seconds: 0 });
});
router.put('/chats/:id/slow-mode', authMiddleware, slowModeAdmin, (req, res) => {
        const seconds = req.body?.seconds;
        if (![0, 10, 30, 60, 300, 3600].includes(seconds)) {
            return res.status(400).json({ error: 'Unsupported slow mode interval' });
        }
        if (seconds === 0) db.prepare('DELETE FROM group_slow_mode WHERE chat_id=?').run(req.params.id);
        else db.prepare('INSERT OR REPLACE INTO group_slow_mode(chat_id, seconds) VALUES (?, ?)').run(req.params.id, seconds);
        res.json({ seconds });
    });

router.put('/chats/:id/disappearing', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
    const userId = (req as any).user.id;
    const chatId = req.params.id;
    try {
        const allowed = gatewayStore ? await gatewayStore.isMember(chatId,userId)
            : ChatService.isChatMember(chatId,userId);
        if (!allowed) return res.status(403).json({error:'Not a member of this chat'});
        const body = readBody(res, DISAPPEARING_BODY, req.body);
        if (!body) return;
        const ttlSeconds = body.ttlSeconds;
        if (gatewayStore) {
            if (!await gatewayStore.setTimer(chatId,userId,ttlSeconds)) {
                return res.status(403).json({error:'Not a member of this chat'});
            }
        } else ChatService.setDisappearingTtl(chatId,ttlSeconds);
        const members = gatewayStore ? await gatewayStore.memberIds(chatId) : ChatService.getChatMemberIds(chatId);
        PresenceService.broadcastToUsers(members, {
            type: 'chat:updated',
            payload: { chat_id: chatId, disappearing_ttl_seconds: ttlSeconds },
            timestamp: Date.now(),
        });
        res.json({success:true,ttlSeconds});
    } catch (error) { next(error); }
});
//
// One authenticated, membership-checked handler serves two paths:
//   * `/media/:filename`   — the original route.
//   * `/uploads/:filename` — the exact URL shape `POST /media/upload` returns
//     (`UploadedMedia.url`) and that the client fetches via `getMediaUrl()`.
// Without the alias every uploaded file 404s, so pictures and voice notes never
// render even though the upload succeeded.
const serveMediaFile = async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const filename = req.params.filename;

    // Prevent path traversal.
    const safeFilename = path.basename(filename);

    if (!safeFilename || safeFilename !== filename) {
        res.status(400).json({
            error: 'Invalid media filename',
        });
        return;
    }

    try {
        // The bytes live wherever the storage backend keeps them: the server's
        // own disk by default (free), or an S3-compatible bucket when one is
        // configured. The authorisation check below is in front of the bytes
        // either way — the client never gets a direct link to the store.
        const storage = getMediaStorage();

        if (!(await storage.exists(safeFilename))) {
            res.status(404).json({
                error: 'Media file not found',
            });
            return;
        }

    // A file may be referenced by several chats or used as a profile photo.
    const mediaUrl = `/uploads/${safeFilename}`;

    const messageReference = `
            SELECT m.chat_id FROM messages m
            JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
            WHERE m.media_url = ? AND m.is_deleted = 0
              AND (m.expires_at IS NULL OR m.expires_at > ${gatewayStore
                ? "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')" : "datetime('now')"})
              AND m.created_at > COALESCE(cm.cleared_at, '')
            LIMIT 1`;

    const avatarReference = `SELECT u.id FROM users u
        JOIN media_upload_owners mo ON mo.media_url = u.avatar_url AND mo.user_id = u.id
        WHERE u.avatar_url = ? AND
        (u.id = ? OR (NOT EXISTS (SELECT 1 FROM user_privacy p WHERE p.user_id=u.id AND p.show_photo=0)
          AND EXISTS (SELECT 1 FROM chat_members owner JOIN chat_members viewer
          ON owner.chat_id = viewer.chat_id WHERE owner.user_id = u.id AND viewer.user_id = ?)))
        UNION SELECT c.id FROM chats c JOIN chat_members cm ON cm.chat_id = c.id
          JOIN media_upload_owners mo ON mo.media_url = c.avatar_url AND mo.user_id = c.creator_id
          WHERE c.avatar_url = ? AND cm.user_id = ? LIMIT 1`;
    const reference = async (sql:string, values:string[]) => {
        if (!gatewayStore) return db.prepare(sql).get(...values);
        let index = 0;
        return (await gatewayStore.query(sql.replaceAll('?',()=>'$'+(++index)),values)).rows[0];
    };
    const row = await reference(messageReference,[userId,mediaUrl]);
    const avatar = !row && await reference(avatarReference,[mediaUrl,userId,userId,mediaUrl,userId]);

    if (!row && !avatar) {
        res.status(403).json({
            error: 'You are not authorized to access this media',
        });
        return;
    }

    // User must belong to the chat containing the file.
    if (row && (gatewayStore ? !await gatewayStore.isMember(row.chat_id,userId) : !ChatService.isChatMember(row.chat_id, userId))) {
        res.status(403).json({
            error: 'You are not authorized to access this media',
        });
        return;
    }

    // Authenticate every seek before opening the local or remote stream.
    res.set('Cache-Control', 'private, no-store');
    const localPath = storage.localPath?.(safeFilename) ?? null;
    if (localPath) {
        res.sendFile(localPath);
        return;
    }

    if (storage.backend === 's3') {
        const url = privateMediaUrl(safeFilename);
        if (url) {
            res.set('Cache-Control', 'private, no-store');
            res.set('Referrer-Policy', 'no-referrer');
            res.redirect(302, url);
            return;
        }
    }
    if (storage.open) {
        const upstream = await storage.open(safeFilename, req.headers['if-range'] ? undefined : req.headers.range, req.method === 'HEAD');
        if (res.destroyed) { await upstream.body?.cancel(); return; }
        if (upstream.status === 404 || upstream.status === 416) {
            await upstream.body?.cancel();
            const range = upstream.headers.get('content-range');
            if (upstream.status === 416 && range) res.setHeader('Content-Range',range);
            res.status(upstream.status).end();
            return;
        }
        res.status(upstream.status);
        for (const name of ['content-range','content-length','content-type','accept-ranges','etag','last-modified']) {
            const value = upstream.headers.get(name);
            if (value) res.setHeader(name,value);
        }
        if (upstream.body) await pipeline(Readable.fromWeb(upstream.body),res);
        else res.end();
        return;
    }
    const object = await storage.read(safeFilename);
    if (!object) {
        res.status(404).json({
            error: 'Media file not found',
        });
        return;
    }

    res.setHeader('Content-Type', object.contentType || 'application/octet-stream');
    res.send(object.buffer);
    } catch (err: any) {
        if (res.destroyed || res.headersSent) { res.destroy(); return; }
        console.error('[media] delivery failed:', err?.message);
        res.status(500).json({
            error: 'The media store could not be reached',
        });
    }
};

router.get('/media/:filename', authMiddleware, serveMediaFile);
router.get('/uploads/:filename', authMiddleware, serveMediaFile);

router.post('/chats/:id/clear', authMiddleware, async (req, res, next) => {
    try {
        const user = (req as any).user.id;
        const chat = req.params.id;
        // Use the latest committed message, so clearing an empty chat cannot
        // hide its first arrival. Never delete another participant's copy.
        const sql = `UPDATE chat_members SET cleared_at=COALESCE(
            (SELECT MAX(m.created_at) FROM messages m WHERE m.chat_id=chat_members.chat_id
              AND m.created_at>COALESCE(chat_members.cleared_at,'')),cleared_at)
            WHERE chat_id=${gatewayStore ? '$1' : '?'} AND user_id=${gatewayStore ? '$2' : '?'}`;
        const count = gatewayStore ? (await gatewayStore.query(sql,[chat,user])).rowCount
            : db.prepare(sql).run(chat,user).changes;
        if (!count) res.status(403).json({error:'You are not a member of this chat'});
        else res.json({success:true,message:'Chat history cleared'});
    } catch (error) { next(error); }
});

const setChatMuted = (muted: boolean) => async (req: Request, res: Response, next: NextFunction) => {
    try {
        const user = (req as any).user.id;
        const chat = req.params.id;
        const updated = gatewayStore ? await gatewayStore.setMuted(chat,user,muted)
            : db.prepare('UPDATE chat_members SET is_muted=? WHERE chat_id=? AND user_id=?')
                .run(muted ? 1 : 0,chat,user).changes === 1;
        if (!updated) res.status(403).json({error:'You are not a member of this chat'});
        else res.json({success:true,is_muted:muted});
    } catch (error) { next(error); }
};
router.post('/chats/:id/mute', authMiddleware, setChatMuted(true));
router.post('/chats/:id/unmute', authMiddleware, setChatMuted(false));

// 6. Media Uploads
async function recordUploadOwner(url:string, user:string) {
    if (gatewayStore) {
        await gatewayStore.query('INSERT INTO media_upload_owners (media_url,user_id) VALUES ($1,$2)',[url,user]);
    } else {
        db.prepare('INSERT INTO media_upload_owners (media_url, user_id) VALUES (?, ?)').run(url,user);
    }
}
router.post('/media/large', authMiddleware, uploadRateLimiter, async (req,res) => {
    const user = (req as any).user.id;
    try {
        const result = await largeUpload(user,req.body,async url=>{
            const sql='INSERT INTO media_upload_owners(media_url,user_id) VALUES ($1,$2) ON CONFLICT(media_url) DO NOTHING';
            if (gatewayStore) await gatewayStore.query(sql,[url,user]);
            else db.prepare(sql.replace('$1','?').replace('$2','?')).run(url,user);
        });
        res.json(result);
    } catch(error) {
        if (error instanceof SpoolBusy) return res.set('Retry-After','1').status(503).json({error:'Upload busy. Resume shortly.'});
        if (error instanceof LargeUploadError) return res.status(error.status).json({error:error.message});
        res.status(503).json({error:'Upload interrupted. Select the same file to resume.'});
    }
});
router.post('/media/part', authMiddleware, uploadRateLimiter, async (req, res) => {
    const user = (req as any).user.id;
    try {
        const part = await acceptPart(user, req.body, async base64Data => {
            const body = readBody(res, MEDIA_UPLOAD_BODY, {
                base64Data, fileName: req.body.fileName, mimeType: req.body.mimeType,
            });
            if (!body) throw Error('Invalid media metadata');
            const media = await MediaService.saveBase64Media(body as Parameters<typeof MediaService.saveBase64Media>[0]);
            await recordUploadOwner(media.url,user);
            return media;
        });
        res.json(part);
    } catch (error) {
        if (res.headersSent) return;
        if (error instanceof SpoolBusy) return res.set('Retry-After','1').status(503).json({error:'Upload busy. Resume shortly.'});
        res.status(400).json({ error: 'Upload interrupted or invalid. Select the same file to resume.' });
    }
});

router.post('/media/upload', authMiddleware, uploadRateLimiter, async (req: Request, res: Response) => {
    const body = readBody(res, MEDIA_UPLOAD_BODY, req.body);
    if (!body) return;

    try {
        const uploaded = await MediaService.saveBase64Media({
            base64Data: body.base64Data,
            fileName: body.fileName,
            mimeType: body.mimeType,
            waveform: body.waveform,
        });
        await recordUploadOwner(uploaded.url,(req as any).user.id);
        res.json({ media: uploaded });
    } catch (err: any) {
        res.status(500).json({ error: err.message || 'Media upload failed' });
    }
});

const asyncRoute = (handler:(req:Request,res:Response)=>Promise<unknown>) =>
    (req:Request,res:Response,next:NextFunction) => { void handler(req,res).catch(next); };
const activeMember = (chatId:string,userId:string) =>
    gatewayStore ? gatewayStore.isMember(chatId,userId) : ChatService.isChatMember(chatId,userId);

// 7. AI Assistant Endpoints
router.post('/ai/summarize', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, AI_SUMMARIZE_BODY, req.body);
    if (!body) return;
    const chatId = body.chatId;

    if (!await activeMember(chatId, userId)) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    try {
        const messages = (await MessageService.getChatMessagesPage(chatId, 50, {viewerId:userId})).messages;
        const summary = AIService.summarizeChat(messages);
        res.json(summary);
    } catch (err: any) {
        res.status(500).json({
            error: err.message || 'Failed to summarize chat',
        });
    }
}));

router.get('/ai/smart-replies/:chatId', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chatId = req.params.chatId;

    if (!await activeMember(chatId, userId)) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    try {
        const messages = (await MessageService.getChatMessagesPage(chatId, 10, {viewerId:userId})).messages;
        // The answer carries the **reason** as well as the list: an empty
        // list has more than one cause, and only the server knows which
        // messages it can read. A client that guessed from the chat's own
        // encryption flag told the user "the server cannot read this
        // conversation" about a conversation the server reads perfectly well.
        const answer = AIService.generateSmartRepliesWithReason(messages, userId);
        res.json(answer);
    } catch (err: any) {
        res.status(500).json({
            error: err.message || 'Failed to generate smart replies',
        });
    }
});

router.post('/ai/translate', authMiddleware, (req: Request, res: Response) => {
    const body = readBody(res, AI_TRANSLATE_BODY, req.body);
    if (!body) return;
    const translated = AIService.translateMessage(body.text, body.targetLang);
    res.json({ original: body.text, translated, targetLang: body.targetLang });
});

router.post('/ai/semantic-search', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, AI_SEMANTIC_SEARCH_BODY, req.body);
    if (!body) return;
    const { query, chatId } = body;

    if (chatId && !await activeMember(chatId, userId)) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    const allMessages = chatId
        ? (await MessageService.getChatMessagesPage(chatId, 100, {viewerId:userId})).messages
        : await MessageService.searchMessages(userId, { query });

    const results = AIService.semanticSearch(query, allMessages.filter(m => !m.ciphertext_payload));
    res.json({ results });
}));

router.post('/ai/transcribe-voice', authMiddleware, (req: Request, res: Response) => {
    const body = readBody(res, AI_TRANSCRIBE_VOICE_BODY, req.body);
    if (!body) return;
    const transcription = AIService.transcribeVoice(body.audioUrl, body.duration);
    res.json(transcription);
});

router.post('/ai/moderate', authMiddleware, (req: Request, res: Response) => {
    const body = readBody(res, AI_MODERATE_BODY, req.body);
    if (!body) return;
    const moderation = AIService.moderateContent(body.text, body.sensitivity || 'MEDIUM');
    res.json(moderation);
});

// The call summary is the one body route with no schema: it tolerates
// whatever it is given and fills the gaps itself.
router.post('/ai/call-summary', authMiddleware, (req: Request, res: Response) => {
    const { durationSeconds, callerName } = req.body;
    const summary = AIService.generateCallSummary(durationSeconds || 120, callerName || 'Peer');
    res.json(summary);
});

router.post('/ai/suggest-topics', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, AI_SUGGEST_TOPICS_BODY, req.body);
    if (!body) return;
    const chatId = body.chatId;

    if (!await activeMember(chatId, userId)) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    const messages = (await MessageService.getChatMessagesPage(chatId, 30, {viewerId:userId})).messages;
    const suggestions = AIService.suggestGroupTopics(body.chatTitle || 'Group', messages);
    res.json(suggestions);
}));

// 8. Polls & Quizzes
router.post('/polls/create', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, POLL_CREATE_BODY, req.body);
    if (!body) return;
    const {
        chatId,
        question,
        options,
        isAnonymous,
        isQuiz,
        correctOptionId,
        correctOptionIndex,
        explanation,
    } = body;

    if (!await activeMember(chatId, userId)) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    // A quiz has to name its answer. An index outside the option list would
    // resolve to nothing and the poll would be published as a quiz with no
    // correct option — a question that cannot be answered correctly. Say no
    // instead of publishing one.
    if (isQuiz) {
        if (typeof correctOptionIndex === 'number') {
            if (
                !Number.isInteger(correctOptionIndex) ||
                correctOptionIndex < 0 ||
                correctOptionIndex >= options.length
            ) {
                res.status(400).json({
                    error: `correctOptionIndex must point at one of the ${options.length} options`,
                });
                return;
            }
        } else if (!correctOptionId) {
            res.status(400).json({
                error: 'A quiz needs a correct option: send correctOptionIndex or correctOptionId',
            });
            return;
        }
    }

    try {
        const message = await MessageService.createPoll({
            chatId,
            senderId: userId,
            question,
            options,
            isAnonymous,
            isQuiz,
            correctOptionId,
            // The option ids are minted by the server, so a client cannot name
            // the correct option of a poll that does not exist yet — it can
            // only say *which* option it means. The route used to drop the
            // index on the floor, which meant every quiz was created with no
            // correct answer at all. `MessageService.createPoll` resolves the
            // index against the generated ids.
            correctOptionIndex:
                typeof correctOptionIndex === 'number' ? correctOptionIndex : undefined,
            explanation,
        });

        res.json({ message });
    } catch (err: any) {
        res.status(400).json({
            error: err.message || 'Failed to create poll',
        });
    }
}));

router.post('/polls/vote', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, POLL_VOTE_BODY, req.body);
    if (!body) return;

    try {
        const poll = await MessageService.votePoll(body.pollId, body.optionId, userId);

        if (!poll) {
            res.status(404).json({
                error: 'Poll not found or closed',
            });
            return;
        }

        res.json({ poll });
    } catch (err: any) {
        if (err.message === 'You are not a member of this chat') {
            res.status(403).json({
                error: err.message,
            });
            return;
        }

        res.status(400).json({
            error: err.message || 'Failed to vote on poll',
        });
    }
}));

// 9. Threaded Replies
router.get('/threads/:parentMessageId', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const parentMessageId = req.params.parentMessageId;

    const parent = await MessageService.getMessageById(parentMessageId);

    if (!parent) {
        res.status(404).json({
            error: 'Message not found',
        });
        return;
    }

    if (gatewayStore ? !await gatewayStore.isMember(parent.chat_id,userId) : !ChatService.isChatMember(parent.chat_id, userId)) {
        res.status(403).json({
            error: 'You are not a member of this chat',
        });
        return;
    }

    const visible = gatewayStore ? (await gatewayStore.query(`SELECT 1 FROM chat_members cm
        JOIN messages m ON m.chat_id=cm.chat_id WHERE m.id=$1 AND cm.user_id=$2
        AND m.created_at>COALESCE(cm.cleared_at,'')`,[parentMessageId,userId])).rowCount
        : db.prepare(`SELECT 1 FROM chat_members cm JOIN messages m ON m.chat_id=cm.chat_id
          WHERE m.id=? AND cm.user_id=? AND m.created_at>COALESCE(cm.cleared_at,'')`).get(parentMessageId,userId);
    if (!visible) return res.status(404).json({error:'Message not found'});
    const messages = await MessageService.getThreadMessages(parentMessageId,userId);

    res.json({ parent, messages });
});

// 10. Channel Analytics & Federation
router.get('/channels/:chatId/analytics', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chatId = req.params.chatId;
    if (!await activeMember(chatId,userId)) {
        res.status(403).json({error:'You are not a member of this chat'});
        return;
    }
    const chat = gatewayStore
        ? (await gatewayStore.query('SELECT title FROM chats WHERE id=$1',[chatId])).rows[0]
        : await ChatService.getChatById(chatId,userId);
    res.json(await ChannelAnalyticsService.getChannelAnalytics(chatId,chat?.title ?? 'Channel',userId));
}));

router.get('/federation/status', authMiddleware, async (req, res, next) => {
    try { res.set('Cache-Control','no-store').json(await matrixStatus((req as any).user.id)); }
    catch(error) { next(error); }
});

router.post('/federation/announcement',authMiddleware,authRateLimiter,async(req,res,next)=>{
    try {
        const status=await publishMatrix((req as any).user.id,req.body);
        res.set('Cache-Control','no-store');
        if(status===200) return res.json({sent:true});
        res.status(status).json({error:status===422?'Remove sensitive details before publishing.':
            status===429?'Publishing limit reached. Try again later.':
            status===403?'Room access unavailable.':'Delivery unconfirmed. Retry without editing to reuse this request.'});
    } catch(error) {next(error);}
});

// 11. Push Notifications
// Android background jobs can consume one unread count, never read a chat.
// Store a digest and a per-session high-water mark in the mobile registration.
const checkPrefix = (key: string) => 'poll:' + createHash('sha256').update(key).digest('hex') + ':';
router.put('/push/periodic', authMiddleware, asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = (req as any).user;
    if (typeof req.body?.enabled !== 'boolean') return res.sendStatus(400);
    if (!req.body.enabled) {
        if (gatewayStore) await gatewayStore.query(
            "UPDATE user_sessions SET push_token=NULL WHERE user_id=$1 AND id=$2 AND push_token LIKE 'poll:%'",
            [user.id,user.session_id]);
        else db.prepare("UPDATE user_sessions SET push_token=NULL WHERE user_id=? AND id=? AND push_token GLOB 'poll:*'")
            .run(user.id, user.session_id);
        return res.json({ enabled: false });
    }
    const key = randomBytes(32).toString('hex');
    const changed = gatewayStore ? (await gatewayStore.query(`UPDATE user_sessions SET push_token=$1::text ||
        (SELECT COALESCE(MAX(rowid),0)::text FROM messages)
        WHERE user_id=$2 AND id=$3 AND is_revoked=0 AND (push_token IS NULL OR push_token LIKE 'poll:%')`,
        [checkPrefix(key),user.id,user.session_id])).rowCount :
        db.prepare(`UPDATE user_sessions SET push_token=? || (SELECT COALESCE(MAX(rowid),0) FROM messages)
        WHERE user_id=? AND id=? AND is_revoked=0 AND (push_token IS NULL OR push_token GLOB 'poll:*')`)
        .run(checkPrefix(key), user.id, user.session_id).changes;
    if (!changed) return res.sendStatus(409);
    res.json({ key });
}));

router.post('/push/periodic/check', asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const key = req.body?.key;
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return res.sendStatus(401);
    const prefix = checkPrefix(key);
    const session = gatewayStore ? (await gatewayStore.query(
        'SELECT id,user_id,push_token FROM user_sessions WHERE is_revoked=0 AND push_token LIKE $1',[prefix+'%'])).rows[0]
        : db.prepare('SELECT id,user_id,push_token FROM user_sessions WHERE is_revoked=0 AND push_token GLOB ?')
        .get(prefix + '*') as { id: string; user_id: string; push_token: string } | undefined;
    if (!session) return res.sendStatus(401);
    // Older clients send no ack. New clients send an empty string initially,
    // then echo an opaque receipt only after Android posts the notification.
    const [confirmed, pending, receipt] = session.push_token.slice(prefix.length).split(':');
    const ack = req.body.ack;
    // Keep the decimal cursor intact even past the JavaScript safe integer range.
    const cursor = receipt && receipt === ack ? pending : confirmed;
    const sql = `SELECT COUNT(*) AS count,
        (SELECT CAST(COALESCE(MAX(rowid),0) AS TEXT) FROM messages) AS "highWater" FROM messages m
        JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=${gatewayStore?'$1':'?'}
        WHERE m.rowid>CAST(${gatewayStore?'$2':'?'} AS BIGINT) AND m.sender_id!=cm.user_id AND m.is_deleted=0 AND COALESCE(cm.is_muted,0)=0
        AND m.created_at>COALESCE(cm.cleared_at,'') AND (m.expires_at IS NULL OR m.expires_at>${gatewayStore
            ? "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')" : "datetime('now')"})
        AND NOT EXISTS (SELECT 1 FROM message_receipts r WHERE r.message_id=m.id AND r.user_id=cm.user_id AND r.status='READ')
        AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE b.user_id=cm.user_id AND b.blocked_user_id=m.sender_id)`;
    const row = gatewayStore ? (await gatewayStore.query(sql,[session.user_id,cursor])).rows[0]
        : db.prepare(sql).get(session.user_id,cursor) as {count:number;highWater:string};
    const nextReceipt = typeof ack === 'string' && row.count > 0
        ? randomBytes(16).toString('hex') : undefined;
    const next = nextReceipt ? [cursor, row.highWater, nextReceipt].join(':') : String(row.highWater);
    const updated = gatewayStore ? (await gatewayStore.query(`UPDATE user_sessions SET push_token=$1
        WHERE id=$2 AND push_token=$3 AND is_revoked=0`,[prefix+next,session.id,session.push_token])).rowCount
        : db.prepare(`UPDATE user_sessions SET push_token=?
        WHERE id=? AND push_token=? AND is_revoked=0`).run(prefix + next, session.id, session.push_token).changes;
    if (!updated) return res.json({ count: 0 });
    res.json({ count: Number(row.count), receipt: nextReceipt });
}));

router.put('/push/mobile', authMiddleware, asyncRoute(async (req, res) => {
    const token = req.body?.token;
    if (token !== null && (typeof token !== 'string' || !/^(Expo|Exponent)PushToken\[[\w-]{8,200}\]$/.test(token))) {
        return res.status(400).json({ error: 'Invalid mobile push registration' });
    }
    const user = (req as any).user;
    if (gatewayStore) await gatewayStore.query(
        'UPDATE user_sessions SET push_token=$1 WHERE user_id=$2 AND id=$3 AND is_revoked=0',
        [token,user.id,user.session_id]);
    else db.prepare('UPDATE user_sessions SET push_token=? WHERE user_id=? AND id=? AND is_revoked=0')
        .run(token, user.id, user.session_id);
    res.json({ enabled: Boolean(token) });
}));

router.get('/push/config', authMiddleware, (_req, res) => {
    res.json({ publicKey: PushNotificationService.getPublicKey() });
});
router.delete('/push/subscribe', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const body = readBody(res, PUSH_UNSUBSCRIBE_BODY, req.body);
    if (!body) return;
    await PushNotificationService.removeSubscription((req as any).user.id, body.endpoint);
    res.json({ success: true });
}));
router.post('/push/subscribe', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, PUSH_SUBSCRIBE_BODY, req.body);
    if (!body) return;
    try {
        await PushNotificationService.saveSubscription({ ...body.subscription, userId });
        res.json({ success: true });
    } catch (error: any) {
        res.status(400).json({ error: error.message });
    }
});

// 12. User Blocking & Unblocking
router.post('/users/:id/block', authMiddleware, async (req: Request, res: Response, next) => {
    const userId = (req as any).user.id;
    const targetUserId = req.params.id;
    try {
        const success = gatewayStore ? await gatewayStore.setBlock(userId,targetUserId,true)
            : BlockService.blockUser(userId, targetUserId);
        if (success) void reconcileLargeRooms();
        res.json({ success, blocked_user_id: targetUserId });
    } catch (error) { next(error); }
});

router.post('/users/:id/unblock', authMiddleware, async (req: Request, res: Response, next) => {
    const userId = (req as any).user.id;
    const targetUserId = req.params.id;
    try {
        const success = gatewayStore ? await gatewayStore.setBlock(userId,targetUserId,false)
            : BlockService.unblockUser(userId, targetUserId);
        res.json({ success, unblocked_user_id: targetUserId });
    } catch (error) { next(error); }
});

router.get('/users/blocked', authMiddleware, async (req: Request, res: Response, next) => {
    const userId = (req as any).user.id;
    try {
        const blockedUserIds = gatewayStore ? await gatewayStore.blockedIds(userId)
            : BlockService.getBlockedUserIds(userId);
        res.json({ blockedUserIds });
    } catch (error) { next(error); }
});

// E2EE Public-Key Directory (identity keys + wrapped group sender keys).
// Only public keys and opaque sealed blobs travel over the wire; private key
// material never leaves the client (see client/src/services/e2ee.ts).

/**
 * Parse a numeric device id from a URL parameter.
 *
 * `parseInt('12abc')` returns 12, which would let a malformed path address a
 * different device than the caller wrote. Device ids are positive decimal
 * integers, so accept only that exact representation.
 */
function parseDeviceId(value: unknown): number | null {
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
    const deviceId = Number(value);
    return Number.isSafeInteger(deviceId) ? deviceId : null;
}

router.post('/keys/publish', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, KEY_PUBLISH_BODY, req.body);
    if (!body) return;
    const { publicKey } = body;
    // The schema checks the shape; the directory checks that the key is
    // actually base64 — a key of the right length can still be nonsense.
    if (!KeyDirectoryService.isValidPublicKey(publicKey)) {
        res.status(400).json({ error: 'Invalid public key format', code: 'KEYS_001' });
        return;
    }
    try {
        const stored = gatewayStore ? (await gatewayStore.query(
            `INSERT INTO identity_keys(user_id,public_key,created_at,updated_at) VALUES ($1,$2,$3,$3)
             ON CONFLICT(user_id) DO UPDATE SET public_key=excluded.public_key, updated_at=excluded.updated_at
             RETURNING user_id,public_key`, [userId, publicKey, new Date().toISOString()]
        )).rows[0] : KeyDirectoryService.publish(userId, publicKey);
        res.json({ user_id: stored.user_id, public_key: stored.public_key });
    } catch (err: any) {
        console.error('[Key Publish Error]', err);
        res.status(500).json({ error: 'Failed to publish identity key' });
    }
});

router.get('/keys/:userId', authMiddleware, async (req: Request, res: Response, next) => {
    let stored;
    try {
        stored = gatewayStore ? (await gatewayStore.query(
            'SELECT user_id,public_key FROM identity_keys WHERE user_id=$1',[req.params.userId]
        )).rows[0] : KeyDirectoryService.get(req.params.userId);
    } catch (error) { return next(error); }
    if (!stored) {
        res.status(404).json({ error: 'No identity key published for this user', code: 'KEYS_404' });
        return;
    }
    res.json({ user_id: stored.user_id, public_key: stored.public_key });
});

// E2EE Key Exchange - Pre-key Bundle Exchange (X3DH)
// Express 4 needs rejected directory queries forwarded to the error handler.
const deviceRoute = (handler:(req:Request,res:Response,next:NextFunction)=>Promise<unknown>) =>
    (req:Request,res:Response,next:NextFunction) => { void handler(req,res,next).catch(next); };

router.post('/keys/bundle', authMiddleware, deviceRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, KEY_BUNDLE_BODY, req.body);
    if (!body) return;
    const {
        registrationId,
        deviceId,
        preKeyId,
        preKeyPublic,
        signedPreKeyId,
        signedPreKeyPublic,
        signedPreKeySignature,
        identityKey,
        oneTimePreKeys
    } = body;

    // Verify the device is registered to this user and not revoked
    const device = gatewayStore ? await PostgresDevices.get(userId, deviceId) : KeyDirectoryService.getDevice(userId, deviceId);
    if (!device) {
        res.status(404).json({ error: 'Device not found or not registered to this user', code: 'DEVICE_404' });
        return;
    }
    if (device.isRevoked) {
        res.status(403).json({ error: 'Device has been revoked', code: 'DEVICE_REVOKED' });
        return;
    }

    // Validate the signed pre-key signature
    if (!await KeyDirectoryService.verifySignedPreKey(identityKey, signedPreKeyPublic, signedPreKeySignature)) {
        res.status(400).json({ error: 'Invalid signed pre-key signature', code: 'KEYS_003' });
        return;
    }

    try {
        const publication = {
            registrationId,
            deviceId,
            preKeyId,
            preKeyPublic,
            signedPreKeyId,
            signedPreKeyPublic,
            signedPreKeySignature,
            identityKey,
            oneTimePreKeys: oneTimePreKeys || []
        };
        if (gatewayStore) await PostgresDevices.publish(userId,publication);
        else {
            KeyDirectoryService.storePreKeyBundle(userId,publication);
            KeyDirectoryService.updateDevicePublicKey(userId, deviceId, identityKey);
        }
        res.json({ success: true });
    } catch (err: any) {
        if (err instanceof DeviceNotFoundError) {
            res.status(404).json({ error: 'Device not found', code: 'DEVICE_404' });
            return;
        }
        if (err instanceof DeviceRevokedError) {
            res.status(403).json({ error: 'Device has been revoked', code: 'DEVICE_REVOKED' });
            return;
        }
        console.error('[PreKey Bundle Store Error]', err);
        res.status(500).json({ error: 'Failed to store pre-key bundle', code: 'KEYS_500' });
    }
}));

router.get('/keys/bundle/:userId', authMiddleware, deviceRoute(async (req: Request, res: Response) => {
    const targetUserId = req.params.userId;
    const requesterId = (req as any).user.id;

    // Prevent users from requesting their own bundle
    if (targetUserId === requesterId) {
        res.status(400).json({ error: 'Cannot request own pre-key bundle', code: 'KEYS_004' });
        return;
    }

    const bundle = gatewayStore ? await PostgresDevices.bundle(targetUserId) : KeyDirectoryService.getPreKeyBundle(targetUserId);
    if (!bundle) {
        res.status(404).json({ error: 'No pre-key bundle available for this user', code: 'KEYS_404' });
        return;
    }

    // Consume a one-time pre-key. The pool may legitimately be empty, in which
    // case the client must omit the OPK entirely rather than reuse the base
    // prekey (see SignalClientService.ensureSession).
    if (!gatewayStore) {
        const oneTimePreKey = KeyDirectoryService.consumeOneTimePreKey(targetUserId, bundle.deviceId);
        bundle.oneTimePreKeys = oneTimePreKey ? [oneTimePreKey] : [];
    }

    res.json({ bundle });
}));

/**
 * The published identity of one device.
 *
 * Non-consuming by design: a peer that only wants to check or pin a peer's
 * identity must not spend one of that device's one-time prekeys to get it.
 * The bundle endpoint (`/keys/bundle/:userId/:deviceId`) consumes one on
 * every call, which drained the pool and — worse — let a peer read the
 * identity of whichever device published most recently rather than the
 * device it was actually talking to.
 */
router.get('/keys/identity/:userId/:deviceId', authMiddleware, deviceRoute(async (req: Request, res: Response) => {
    const targetUserId = req.params.userId;
    const targetDeviceId = parseDeviceId(req.params.deviceId);

    if (targetDeviceId === null) {
        res.status(400).json({ error: 'Invalid deviceId', code: 'KEYS_001' });
        return;
    }

    const device = gatewayStore ? await PostgresDevices.get(targetUserId, targetDeviceId) : KeyDirectoryService.getDevice(targetUserId, targetDeviceId);
    if (!device) {
        res.status(404).json({ error: 'Device not found', code: 'DEVICE_404' });
        return;
    }
    if (device.isRevoked) {
        res.status(403).json({ error: 'Device has been revoked', code: 'DEVICE_REVOKED' });
        return;
    }

    const identity = 'identityKey' in device && 'registrationId' in device
        ? device.identityKey && {userId:targetUserId,deviceId:targetDeviceId,identityKey:device.identityKey,registrationId:device.registrationId}
        : KeyDirectoryService.getDeviceIdentity(targetUserId, targetDeviceId);
    if (!identity) {
        res.status(404).json({ error: 'No identity published for this device', code: 'KEYS_404' });
        return;
    }

    res.json({ identity });
}));

// Device Management API
// List all registered devices for the authenticated user
router.get('/keys/devices/:userId', authMiddleware, deviceRoute(async (req, res, next) => {
    let connected: Set<number>;
    try { connected = await PresenceService.connectedDevicesAcrossGateways(req.params.userId); }
    catch (error) { return next(error); }
    const directory = gatewayStore ? await PostgresDevices.list(req.params.userId) : KeyDirectoryService.listDevices(req.params.userId);
    const devices = directory
        .filter(device => !device.isRevoked)
        .map(device => {
            const { deviceId, publicKey, isRevoked, deviceName, lastSeenAt } = device;
            // The Signal identity key of *this* device. It travels with the
            // device list so a sender can pin the key it seals to without a
            // second round trip per device — and, more importantly, without
            // asking the bundle endpoint, which spends one of the device's
            // one-time prekeys on every call.
            const identity = 'identityKey' in device && 'registrationId' in device ? device : KeyDirectoryService.getDeviceIdentity(req.params.userId, deviceId);
            return {
                deviceId,
                publicKey,
                isRevoked,
                deviceName,
                lastSeenAt,
                identityKey: identity?.identityKey ?? null,
                registrationId: identity?.registrationId ?? null,
                // Whether this device currently holds a live WebSocket. A sender
                // uses it to decide which of the recipient's devices are worth
                // sealing for right now.
                connected: connected.has(deviceId)
            };
        });
    res.json({ devices });
}));
router.get('/devices', authMiddleware, deviceRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const devices = gatewayStore ? await PostgresDevices.list(userId) : KeyDirectoryService.listDevices(userId);
    res.json({ devices });
}));

/**
 * How many devices one account may link at the same time.
 *
 * Every installation publishes its own pre-key bundle, and a direct message
 * is sealed once per device of the recipient. An account that links an
 * unbounded number of installations would therefore make every outgoing
 * message grow linearly — and every first contact to a new installation
 * would fetch one bundle per linked device. The limit keeps that fan-out
 * bounded; devices that are still connected are never evicted, so an active
 * session is never cut off.
 */
const MAX_DEVICES_PER_USER = (() => {
    const raw = Number(process.env.MAX_DEVICES_PER_USER ?? 10);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 10;
})();

/**
 * Revoke the least recently seen devices of an account once it links more
 * than `MAX_DEVICES_PER_USER` of them.
 *
 * The newest device and every currently connected device are kept: a device
 * that is live keeps a fresh `last_seen_at`, so it is never the one picked
 * for eviction.
 *
 * Evicted devices are *removed* rather than revoked. A revoked device stays
 * revoked until the user re-links it, which would leave an installation that
 * is merely out of date unable to come back at all.
 */
async function evictExcessDevices(userId: string, keepDeviceId: number) {
    if (KeyDirectoryService.listActiveDevices(userId).length <= MAX_DEVICES_PER_USER) return;
    let connected: Set<number>;
    try { connected = await PresenceService.connectedDevicesAcrossGateways(userId); }
    catch {
        console.warn('Deferring device eviction while cluster presence is unavailable');
        return;
    }
    const active = KeyDirectoryService.listActiveDevices(userId);
    let excess = active.length - MAX_DEVICES_PER_USER;

    for (const device of active) {
        if (excess <= 0) break;
        if (device.deviceId === keepDeviceId) continue;
        if (connected.has(device.deviceId)) continue;
        if (KeyDirectoryService.removeDevice(userId, device.deviceId)) {
            excess--;
        }
    }
}

/**
 * Register (or re-register) a device for the authenticated user.
 *
 * `installId` identifies the installation. It is what makes registration
 * safe: an installation that is already known keeps its device id, while a
 * device id owned by a *different* installation is refused with 409 instead
 * of being overwritten.
 *
 * `deviceId` may be omitted: the server then allocates the next free id for
 * the account. A client that has not generated its key material yet cannot
 * know which id it will end up with — the id is part of the key store's
 * address — so it asks for one first and publishes its bundle afterwards.
 *
 * `publicKey` may be omitted for that same first registration; the bundle
 * publish fills it in.
 */
router.post('/devices', authMiddleware, deviceRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, DEVICE_REGISTER_BODY, req.body);
    if (!body) return;
    const { deviceId, deviceName, publicKey, installId } = body;

    if (publicKey !== undefined && publicKey !== null && publicKey !== '' && !KeyDirectoryService.isValidPublicKey(publicKey)) {
        res.status(400).json({ error: 'Invalid public key format', code: 'DEVICE_002' });
        return;
    }

    try {
        // Allocation and insertion are one transaction inside the service. A
        // separate MAX(device_id) query would let two simultaneous installs
        // receive the same id.
        if (gatewayStore) {
            const connected = await PresenceService.connectedDevicesAcrossGateways(userId);
            const device = await PostgresDevices.register(userId,deviceId,deviceName ?? null,publicKey || '',
                installId || null,connected,MAX_DEVICES_PER_USER);
            return res.json({device});
        }
        const device = KeyDirectoryService.registerDevice(
            userId,
            deviceId,
            deviceName ?? null,
            typeof publicKey === 'string' && publicKey.length > 0 ? publicKey : '',
            typeof installId === 'string' && installId.length > 0 ? installId : null
        );
        await evictExcessDevices(userId, device.deviceId);
        res.json({ device });
    } catch (err: any) {
        if (err instanceof DeviceConflictError) {
            // Another installation owns this device id. The client must pick a
            // different one: sharing an id would let the two installations
            // overwrite each other's key material.
            res.status(409).json({
                error: 'Device id is already in use by another installation',
                code: 'DEVICE_CONFLICT',
                deviceId: err.deviceId
            });
            return;
        }
        if (err instanceof DeviceRevokedError) {
            res.status(403).json({ error: 'Device has been revoked', code: 'DEVICE_REVOKED' });
            return;
        }
        console.error('[Device Register Error]', err);
        res.status(500).json({ error: 'Failed to register device', code: 'DEVICE_500' });
    }
}));

// Get a specific device
router.get('/devices/:deviceId', authMiddleware, deviceRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const deviceId = parseDeviceId(req.params.deviceId);

    if (deviceId === null) {
        res.status(400).json({ error: 'Invalid deviceId', code: 'DEVICE_001' });
        return;
    }

    const device = gatewayStore ? await PostgresDevices.get(userId, deviceId) : KeyDirectoryService.getDevice(userId, deviceId);
    if (!device) {
        res.status(404).json({ error: 'Device not found', code: 'DEVICE_404' });
        return;
    }

    res.json({ device });
}));

// Revoke a device
router.delete('/devices/:deviceId', authMiddleware, deviceRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const deviceId = parseDeviceId(req.params.deviceId);

    if (deviceId === null) {
        res.status(400).json({ error: 'Invalid deviceId', code: 'DEVICE_001' });
        return;
    }

    const success = gatewayStore ? await PostgresDevices.revoke(userId,deviceId) : KeyDirectoryService.revokeDevice(userId, deviceId);
    if (!success) {
        res.status(404).json({ error: 'Device not found or already revoked', code: 'DEVICE_404' });
        return;
    }

    PresenceService.notifyDeviceRevoked(userId,deviceId);
    res.json({ success: true });
}));

// Get pre-key bundle for a specific device
router.get('/keys/bundle/:userId/:deviceId', authMiddleware, deviceRoute(async (req: Request, res: Response) => {
    const targetUserId = req.params.userId;
    const targetDeviceId = parseDeviceId(req.params.deviceId);
    const requesterId = (req as any).user.id;

    if (targetDeviceId === null) {
        res.status(400).json({ error: 'Invalid deviceId', code: 'KEYS_001' });
        return;
    }

    // Prevent users from requesting their own bundle
    if (targetUserId === requesterId) {
        res.status(400).json({ error: 'Cannot request own pre-key bundle', code: 'KEYS_004' });
        return;
    }

    // Verify the target device exists and is not revoked
    const device = gatewayStore ? await PostgresDevices.get(targetUserId, targetDeviceId) : KeyDirectoryService.getDevice(targetUserId, targetDeviceId);
    if (!device) {
        res.status(404).json({ error: 'Device not found', code: 'DEVICE_404' });
        return;
    }
    if (device.isRevoked) {
        res.status(403).json({ error: 'Device has been revoked', code: 'DEVICE_REVOKED' });
        return;
    }

    const bundle = gatewayStore ? await PostgresDevices.bundle(targetUserId, targetDeviceId) : KeyDirectoryService.getPreKeyBundle(targetUserId, targetDeviceId);
    if (!bundle) {
        res.status(404).json({ error: 'No pre-key bundle available for this device', code: 'KEYS_404' });
        return;
    }

    // Consume a one-time pre-key. An empty pool is a valid X3DH state; the
    // client omits the OPK rather than reusing the base prekey.
    if (!gatewayStore) {
        const oneTimePreKey = KeyDirectoryService.consumeOneTimePreKey(targetUserId, targetDeviceId);
        bundle.oneTimePreKeys = oneTimePreKey ? [oneTimePreKey] : [];
    }

    res.json({ bundle });
}));
// sealed to the recipient's identity key in the browser before upload, so the
// server stores and routes the blob but cannot read any group message.
router.post('/chats/:id/sender-keys', authMiddleware, async (req: Request, res: Response, next) => {
    const userId = (req as any).user.id;
    const chatId = req.params.id;

    // The membership rule comes first, exactly as it does inside the
    // service: somebody who is not in this chat is told that, and not told
    // about their body.
    let member: boolean;
    try {
        member = gatewayStore ? await gatewayStore.isMember(chatId,userId) : ChatService.isChatMember(chatId,userId);
    } catch (error) { return next(error); }
    if (!member) {
        res.status(403).json({ error: 'You are not a member of this chat', code: 'KEYS_403' });
        return;
    }

    const body = readBody(res, SENDER_KEYS_BODY, req.body);
    if (!body) return;
    const { keys } = body;
    try {
        // SenderKeyService validates membership (sender + every recipient),
        // the sealed {n,c} shape of each wrap, and per-request caps before
        // writing anything.
        const { stored } = await SenderKeyService.publishBatch(chatId, userId, keys);
        res.json({ success: true, stored });
    } catch (err: any) {
        if (err instanceof ForbiddenError) {
            res.status(403).json({ error: err.message, code: 'KEYS_403' });
            return;
        }
        if (err instanceof BadRequestError) {
            res.status(400).json({ error: err.message, code: 'KEYS_002' });
            return;
        }
        console.error('[Sender Keys Upload Error]', err);
        res.status(500).json({ error: 'Failed to store sender keys' });
    }
});

router.get('/chats/:id/sender-keys', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const chatId = req.params.id;
    try {
        // Sender keys this chat's members have addressed TO the caller, plus
        // the distinct recipients the CALLER has already distributed to, so
        // one round trip answers "is anything missing?".
        res.json(await SenderKeyService.directory(chatId,userId));
    } catch (err: any) {
        if (err instanceof ForbiddenError) {
            res.status(403).json({ error: err.message, code: 'KEYS_403' });
            return;
        }
        console.error('[Sender Keys Fetch Error]', err);
        res.status(500).json({ error: 'Failed to fetch sender keys' });
    }
});

// 13. WebRTC Dynamic Time-Limited TURN Credentials (HMAC-SHA1 / Managed API)
router.get('/turn-credentials', authMiddleware, async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user.id;
        const credentials = await TurnService.generateCredentials(userId);
        res.json(credentials);
    } catch (err: any) {
        console.error('[TURN Endpoint Error]', err);
        res.status(500).json({ error: 'Failed to generate TURN credentials' });
    }
});

// Link Preview Endpoint
router.post('/links/preview', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, LINK_PREVIEW_BODY, req.body);
    if (!body) return;
    const { url } = body;

    try {
        // Check if we have a cached preview first
        const cachedPreview = LinkPreviewService.getCachedPreview(url);
        if (cachedPreview) {
            res.json({ preview: cachedPreview });
            return;
        }

        // Fetch fresh preview
        const preview = await LinkPreviewService.fetchPreview(url);
        if (preview) {
            res.json({ preview });
        } else {
            res.status(404).json({
                error: 'Unable to fetch preview for the provided URL',
                code: 'LINK_PREVIEW_001',
            });
        }
    } catch (err: any) {
        console.error('[Link Preview Endpoint Error]', err);
        res.status(500).json({ error: 'Failed to generate link preview' });
    }
});

// 14. Health & Readiness Probes & Prometheus Metrics
router.get('/local-operations', async (req,res) => {
    const secret=process.env.TWINE_LOCAL_MONITOR_KEY;
    if (process.env.NODE_ENV==='production' || process.env.TWINE_LOOPBACK_ONLY!=='1' ||
        !secret || secret.length<32 || req.get('authorization')!=='Bearer '+secret) {
        return res.sendStatus(404);
    }
    res.set('Cache-Control','no-store');
    try { res.json(await localOperations()); }
    catch { res.status(503).json({issues:['database-unavailable']}); }
});

router.get('/health', (_req: Request, res: Response) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        onlineUsersCount: PresenceService.getOnlineUserIds().length,
    });
});

router.get('/ready', async (_req: Request, res: Response) => {
    const dbOk = gatewayStore
        ? await gatewayStore.query('SELECT 1 FROM chat_members LIMIT 1',[]).then(()=>true,()=>false)
        : checkDbHealth();
    if (dbOk) {
        res.json({
            status: 'ready',
            database: 'connected',
            timestamp: new Date().toISOString(),
        });
    } else {
        res.status(503).json({
            status: 'not_ready',
            database: 'disconnected',
            timestamp: new Date().toISOString(),
        });
    }
});

// =============================================================================
// History Transfer API
// =============================================================================

// Initiate a history transfer from source device
router.post('/history-transfer/initiate', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, HISTORY_TRANSFER_INITIATE_BODY, req.body);
    if (!body) return;
    const {
        sourceDeviceId,
        destDeviceId,
        destUserId,
        policy,
        sourceEphemeralPubKey
    } = body;

    // The source's ephemeral X25519 public key travels with the request: the
    // server keeps the public half only, so a server-generated key would
    // leave the source unable to derive the transfer key. The schema has
    // already refused a missing key and a key that is not 32 bytes.
    const sourceEphemeralKey = Buffer.from(sourceEphemeralPubKey, 'base64');

    try {
        const result = await HistoryTransferService.initiateTransfer(
            userId,
            sourceDeviceId,
            destUserId,
            destDeviceId,
            sourceEphemeralKey,
            policy || { include_groups: true, include_direct: true, date_range: null }
        );

        res.json({
            transferId: result.transferId,
            challenge: result.challenge.toString('base64'),
            sourceEphemeralPubKey: result.sourceEphemeralPubKey.toString('base64'),
            expiresAt: result.expiresAt,
        });
    } catch (err: any) {
        const code = err instanceof TransferError ? err.code : 'TRANSFER_003';
        res.status(400).json({ error: err.message || 'Failed to initiate transfer', code });
    }
});

// Destination device approves the transfer
router.post('/history-transfer/authorize', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, HISTORY_TRANSFER_AUTHORIZE_BODY, req.body);
    if (!body) return;
    const { transferId, signature, destEphemeralPubKey } = body;

    try {
        const result = await HistoryTransferService.authorizeTransfer(
            userId,
            transferId,
            signature,
            destEphemeralPubKey
        );
        res.json(result);
    } catch (err: any) {
        const code = err instanceof TransferError ? err.code : 'TRANSFER_005';
        const status = code === 'TRANSFER_404' ? 404 : 400;
        res.status(status).json({ error: err.message || 'Failed to authorize transfer', code });
    }
});

// The source device signs the challenge with its Ed25519 identity key.
// The server verifies it against the identity key registered for that
// device, so the destination can authenticate the source locally instead of
// trusting a pasted blob.
router.post('/history-transfer/sign', authMiddleware, async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const body = readBody(res, HISTORY_TRANSFER_SIGN_BODY, req.body);
    if (!body) return;
    const { transferId, signature } = body;

    try {
        const result = await HistoryTransferService.signTransferChallenge(userId, transferId, signature);
        res.json(result);
    } catch (err: any) {
        const code = err instanceof TransferError ? err.code : 'TRANSFER_005';
        const status = code === 'TRANSFER_404' ? 404 : 400;
        res.status(status).json({ error: err.message || 'Failed to sign transfer challenge', code });
    }
});

// Check transfer status
router.get('/history-transfer/status/:transferId', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { transferId } = req.params;

    const status = await HistoryTransferService.getTransferStatus(userId, transferId);
    if (!status) {
        res.status(404).json({ error: 'Transfer not found', code: 'TRANSFER_404' });
        return;
    }

    res.json(status);
}));

// Cancel a transfer
router.post('/history-transfer/cancel/:transferId', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { transferId } = req.params;

    try {
        await HistoryTransferService.cancelTransfer(userId, transferId);
        res.json({ success: true });
    } catch (err: any) {
        res.status(404).json({ error: err.message || 'Transfer not found', code: 'TRANSFER_404' });
    }
}));

// Complete a transfer
router.post('/history-transfer/complete/:transferId', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { transferId } = req.params;

    if (!await HistoryTransferService.isTransferValid(transferId)) {
        res.status(400).json({ error: 'Transfer is not active or has expired', code: 'TRANSFER_006' });
        return;
    }

    const status = await HistoryTransferService.getTransferStatus(userId, transferId);
    if (!status) {
        res.status(404).json({ error: 'Transfer not found', code: 'TRANSFER_404' });
        return;
    }

    await HistoryTransferService.completeTransfer(transferId);
    res.json({ success: true });
}));

// Relay an encrypted history batch from source to destination
router.post('/history-transfer/batch/:transferId', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { transferId } = req.params;
    const body = readBody(res, HISTORY_TRANSFER_BATCH_BODY, req.body);
    if (!body) return;
    const { batchSeq, envelope, messageCount, totalBatches } = body;

    // The schema has already refused a batch sequence that is not a whole
    // number, an envelope that is not a string, and a count that is not a
    // whole number — with the wording and the code the route used.

    const status = await HistoryTransferService.getTransferStatus(userId, transferId);
    if (!status) {
        res.status(404).json({ error: 'Transfer not found', code: 'TRANSFER_404' });
        return;
    }
    if (!status.isSource) {
        res.status(403).json({ error: 'Only the source device can send batches', code: 'TRANSFER_009' });
        return;
    }
    if (!await HistoryTransferService.isTransferValid(transferId)) {
        res.status(400).json({ error: 'Transfer is not active or has expired', code: 'TRANSFER_006' });
        return;
    }
    // The authorization stays `approved` after the transfer is closed — the
    // pairing was granted and the record says so — but the *session* is what
    // carries the history. A closed session must not take another batch: the
    // destination has already imported what it was given, and a late batch
    // would reset its status to `pending` and leave the source waiting for an
    // acknowledgement that will never come.
    if (!await HistoryTransferService.isSessionOpen(transferId)) {
        res.status(400).json({ error: 'Transfer is not active or has expired', code: 'TRANSFER_006' });
        return;
    }

    const envelopeBytes = Buffer.from(envelope, 'base64');
    await HistoryTransferService.recordBatchSent(
        transferId,
        batchSeq,
        typeof messageCount === 'number' ? messageCount : 0,
        envelopeBytes.length,
        envelopeBytes,
        typeof totalBatches === 'number' ? totalBatches : undefined
    );

    res.json({ success: true });
}));

// The batches of a transfer, without their envelopes. Both participants may
// read it: the destination learns what is waiting for it, the source sees
// which batches have been acknowledged.
router.get('/history-transfer/batches/:transferId', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { transferId } = req.params;

    const status = await HistoryTransferService.getTransferStatus(userId, transferId);
    if (!status) {
        res.status(404).json({ error: 'Transfer not found', code: 'TRANSFER_404' });
        return;
    }

    res.json({ batches: status.batches, totalBatches: status.session?.totalBatches ?? 0 });
}));

// Read one batch envelope. Destination only: the envelope is the encrypted
// payload the source sealed for the destination, and the source already holds
// the plaintext.
router.get('/history-transfer/batch/:transferId/:batchSeq', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { transferId } = req.params;
    const batchSeq = Number(req.params.batchSeq);

    if (!Number.isInteger(batchSeq) || batchSeq < 0) {
        res.status(400).json({ error: 'Invalid batchSeq', code: 'TRANSFER_007' });
        return;
    }

    const status = await HistoryTransferService.getTransferStatus(userId, transferId);
    if (!status) {
        res.status(404).json({ error: 'Transfer not found', code: 'TRANSFER_404' });
        return;
    }
    if (!status.isDest) {
        res.status(403).json({ error: 'Only the destination device can read batches', code: 'TRANSFER_013' });
        return;
    }

    const batch = await HistoryTransferService.getBatchEnvelope(transferId, batchSeq);
    if (!batch) {
        res.status(404).json({ error: 'Batch not found', code: 'TRANSFER_404' });
        return;
    }

    res.json({
        batchSeq: batch.batchSeq,
        envelope: batch.envelope.toString('base64'),
        messageCount: batch.messageCount,
        byteSize: batch.byteSize,
        status: batch.status,
    });
}));

// Acknowledge receipt of a history batch
router.post('/history-transfer/ack/:transferId', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    const { transferId } = req.params;
    const body = readBody(res, HISTORY_TRANSFER_ACK_BODY, req.body);
    if (!body) return;
    const { batchSeq, success } = body;

    // The schema has already refused a batch sequence that is not a whole
    // number, with the wording and the code the route used.

    const status = await HistoryTransferService.getTransferStatus(userId, transferId);
    if (!status) {
        res.status(404).json({ error: 'Transfer not found', code: 'TRANSFER_404' });
        return;
    }
    if (!status.isDest) {
        res.status(403).json({ error: 'Only the destination device can acknowledge batches', code: 'TRANSFER_010' });
        return;
    }

    await HistoryTransferService.recordBatchAck(transferId, batchSeq, success !== false);
    res.json({ success: true });
}));

// List active transfers for the current user
router.get('/history-transfer/list', authMiddleware, asyncRoute(async (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    res.json({ transfers: await HistoryTransferService.listActiveTransfers(userId) });
}));

router.get('/metrics', authMiddleware, (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/plain; version=0.0.4');
    res.send(MetricsService.getMetricsText());
});
