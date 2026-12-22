import dotenv from 'dotenv';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getLogger } from '../services/logger.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Go up three levels: backend/src/config -> backend/src -> backend -> messagingproject
const projectRoot = path.resolve(__dirname, '../../../');
const logger = getLogger();
logger.debug('[config] projectRoot: %s', projectRoot);
logger.debug('[config] DB_PATH env: %s', process.env.DB_PATH);

dotenv.config({ path: path.resolve(projectRoot, '.env') });

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';

// 1. JWT Secret Validation & Ephemeral Generation
let jwtSecret = process.env.JWT_SECRET;
if (isProduction) {
    if (!jwtSecret || jwtSecret.includes('development') || jwtSecret.length < 32) {
        throw new Error('FATAL: JWT_SECRET must be configured with at least 32 characters in production');
    }
} else if (!jwtSecret) {
    jwtSecret = crypto.randomBytes(32).toString('hex');
    console.warn('⚠️ [DEV WARNING] JWT_SECRET is unset. Generated in-memory ephemeral secret for this session.');
}

// 2. TURN Shared Secret Validation & Ephemeral Generation
let turnSharedSecret = process.env.TURN_SHARED_SECRET;
if (isProduction) {
    if (!turnSharedSecret || turnSharedSecret.length < 16) {
        throw new Error('FATAL: TURN_SHARED_SECRET must be configured with at least 16 characters in production for Coturn HMAC-SHA1 auth');
    }
} else if (!turnSharedSecret) {
    turnSharedSecret = crypto.randomBytes(32).toString('hex');
    console.warn('⚠️ [DEV WARNING] TURN_SHARED_SECRET is unset. Generated in-memory ephemeral secret for this session.');
}

// 3. TURN Server URLs Validation
let turnUrls: string[];
if (process.env.TURN_URLS) {
    turnUrls = process.env.TURN_URLS.split(',').map((s) => s.trim()).filter(Boolean);
} else if (isProduction) {
    throw new Error('FATAL: TURN_URLS must be configured in production (e.g. "turn:turn.yourdomain.com:3478,turns:turn.yourdomain.com:5349")');
} else {
    // Development default: empty array (STUN-only) unless explicitly configured
    turnUrls = [];
}

/**
 * Does the configured TURN_URLS contain a RELAY (`turn:` / `turns:`)?
 *
 * STUN alone discovers the public address of a candidate but cannot carry
 * media through a symmetric NAT or a firewall that blocks the direct path.
 * A deployment with no relay is a deployment where some calls cannot be
 * made at all, so the gap is said out loud instead of being discovered by
 * a user whose call never connects.
 */
const hasRelay = (urls: string[]): boolean =>
    urls.some((u) => /^turns?:/i.test(u.trim()));

const turnRelayConfigured = hasRelay(turnUrls);
const meteredConfigured = Boolean(process.env.METERED_API_KEY && process.env.METERED_APP_NAME);

if (isProduction && !turnRelayConfigured && !meteredConfigured) {
    console.warn(
        '⚠️ [PRODUCTION WARNING] No TURN relay is configured. TURN_URLS holds ' +
            `${turnUrls.length} URL(s), none of them a relay. Calls will work on ` +
            'simple networks and FAIL on symmetric NATs and firewalls that block ' +
            'the direct path. Set TURN_URLS to a turn:/turns: URL, or configure ' +
            'METERED_API_KEY + METERED_APP_NAME.'
    );
}

// Resolve database path
const dbPath = process.env.DB_PATH || path.join(projectRoot, 'messaging.db');
logger.debug('[config] Resolved dbPath: %s', dbPath);

// 4. CORS Origin Validation (never fall back to localhost in production)
let corsOrigin: string | false;
if (process.env.CORS_ORIGIN) {
    corsOrigin = process.env.CORS_ORIGIN;
} else if (isProduction) {
    console.warn(
        '⚠️ [PRODUCTION WARNING] CORS_ORIGIN is unset. Cross-origin requests will be disabled (same-origin only).'
    );
    corsOrigin = false;
} else {
    corsOrigin = 'http://localhost:3000';
}

// 5. TOTP Secret Encryption Key (AES-256-GCM at rest)
// Uses TOTP_ENCRYPTION_KEY when set; otherwise derives a domain-separated key
// from JWT_SECRET so existing deployments continue working without downtime.
const rawTotpKey = process.env.TOTP_ENCRYPTION_KEY;
if (isProduction && !rawTotpKey) {
    console.warn(
        '⚠️ [PRODUCTION WARNING] TOTP_ENCRYPTION_KEY is unset. Deriving TOTP secret encryption key from JWT_SECRET. Set a dedicated TOTP_ENCRYPTION_KEY for key separation.'
    );
}
const totpEncryptionKey: Buffer = crypto
    .createHash('sha256')
    .update(rawTotpKey ? `totp-key:${rawTotpKey}` : `totp-key-derived:${jwtSecret}`)
    .digest();

// 6. Safely parse SMS_WEBHOOK_HEADERS
let smsWebhookHeaders: Record<string, string> | undefined;
if (process.env.SMS_WEBHOOK_HEADERS) {
    try {
        const parsed = JSON.parse(process.env.SMS_WEBHOOK_HEADERS);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            smsWebhookHeaders = parsed as Record<string, string>;
        } else {
            throw new Error('SMS_WEBHOOK_HEADERS must be a JSON object');
        }
    } catch (err) {
        throw new Error(
            `FATAL: Invalid SMS_WEBHOOK_HEADERS JSON: ${err instanceof Error ? err.message : String(err)}`
        );
    }
}

export const config = {
    port: parseInt(process.env.PORT || '4000', 10),
    nodeEnv,
    isProduction,
    jwtSecret,
    totpEncryptionKey,
    corsOrigin,
    dbPath,
    accessTokenExpiresIn: '15m',
    refreshTokenExpiresIn: '30d',
    refreshTokenMaxAgeMs: 30 * 24 * 60 * 60 * 1000,
    redisHost: process.env.REDIS_HOST || 'localhost',
    redisPort: parseInt(process.env.REDIS_PORT || '6379', 10),
    redisPassword: process.env.REDIS_PASSWORD || undefined,
    redisDb: parseInt(process.env.REDIS_DB || '0', 10),
    logLevel: process.env.LOG_LEVEL || 'info',

    // Server-side-only TURN time-limited credential generation config
    // ⚠️ TURN_SHARED_SECRET is never exposed to the frontend/client
    turnSharedSecret,
    turnUrls,
    turnTtl: parseInt(process.env.TURN_TTL || '3600', 10),
    /**
     * True when the deployment can actually relay media (a `turn:`/`turns:`
     * URL, or a managed provider that hands one out).
     */
    turnRelayConfigured: turnRelayConfigured || meteredConfigured,

    // Managed Provider Config (Optional alternative to Coturn).
    // Coturn (docker-compose.coturn.yml) is the FREE path and the default;
    // a managed relay is only needed when the host has no public UDP port.
    meteredApiKey: process.env.METERED_API_KEY,
    meteredAppName: process.env.METERED_APP_NAME,

    // Code delivery by EMAIL — the free path that needs no paid SMS gateway.
    // EMAIL_PROVIDER: 'smtp' (real delivery) | 'console' (development: the
    // code is logged). Unset outside production falls back to 'console'; in
    // production an explicit provider is mandatory.
    emailProvider: process.env.EMAIL_PROVIDER,
    emailSmtpHost: process.env.EMAIL_SMTP_HOST,
    emailSmtpPort: parseInt(process.env.EMAIL_SMTP_PORT || '587', 10),
    emailSmtpSecure: process.env.EMAIL_SMTP_SECURE === 'true',
    emailSmtpUser: process.env.EMAIL_SMTP_USER,
    emailSmtpPassword: process.env.EMAIL_SMTP_PASSWORD,
    emailSmtpFrom: process.env.EMAIL_SMTP_FROM,
    emailSmtpStartTls: process.env.EMAIL_SMTP_STARTTLS !== 'false',

    // SMS Provider Config (Optional — the free paths are listed below).
    // Free, no paid account needed:
    //   'webhook' — any self-hosted SMS gateway / free-tier HTTP sender
    //   'test'    — development only: the code is logged
    // Paid (optional — only if you want a managed gateway):
    //   'twilio', 'vonage'
    smsProvider: process.env.SMS_PROVIDER,
    // Twilio (paid — optional)
    twilioAccountSid: process.env.TWILIO_ACCOUNT_SID,
    twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
    twilioFromNumber: process.env.TWILIO_FROM_NUMBER,
    // Vonage / Nexmo (paid — optional)
    vonageApiKey: process.env.VONAGE_API_KEY,
    vonageApiSecret: process.env.VONAGE_API_SECRET,
    vonageFromNumber: process.env.VONAGE_FROM_NUMBER,
    // Generic HTTP webhook (free — a self-hosted gateway or a free-tier sender)
    smsWebhookUrl: process.env.SMS_WEBHOOK_URL,
    smsWebhookHeaders,
    smsWebhookMethod: process.env.SMS_WEBHOOK_METHOD || 'POST',
    smsWebhookHmacSecret: process.env.SMS_WEBHOOK_HMAC_SECRET,

    // Where uploaded media lives.
    //
    // 'local' (the default) keeps the bytes on the server's own disk — a
    // container volume, a VM disk, a NAS. That is free and needs no account.
    // 's3' points at ANY S3-compatible endpoint, which can be a self-hosted
    // MinIO (also free) or Cloudflare R2's free tier.
    mediaBackend: process.env.MEDIA_BACKEND || 'local',
    mediaS3Endpoint: process.env.MEDIA_S3_ENDPOINT,
    mediaS3Bucket: process.env.MEDIA_S3_BUCKET,
    mediaS3Region: process.env.MEDIA_S3_REGION || 'auto',
    mediaS3AccessKeyId: process.env.MEDIA_S3_ACCESS_KEY_ID,
    mediaS3SecretAccessKey: process.env.MEDIA_S3_SECRET_ACCESS_KEY,
    // Path-style (`endpoint/bucket/key`) works with MinIO and R2 alike;
    // virtual-host style only works with AWS.
    mediaS3ForcePathStyle: process.env.MEDIA_S3_FORCE_PATH_STYLE !== 'false',
    // The public base URL of the bucket, when the objects are served straight
    // from the store (a CDN or a public bucket). Unset means the server keeps
    // serving the bytes itself through /uploads/:filename.
    mediaPublicBaseUrl: process.env.MEDIA_PUBLIC_BASE_URL,
};
