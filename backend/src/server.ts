// Bounded payload limits for base64 media uploads
import express from 'express';
import { pruneReplay, startClusterReplay } from './ws/replay.js';
import cors from 'cors';
import { router } from './http/routes.js';
import { config } from './config/index.js';
import { db } from './db/index.js';
import { initDatabase, postgresOnlyTest, postgresConfigured } from './db/index.js';
import { connectConfiguredStore, gatewayStore } from './db/gatewayStore.js';
import { setupWebSocketGateway } from './ws/gateway.js';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DashboardEventService } from './services/dashboardEventService.js';
import { ScheduledMessageService } from './services/scheduledMessage.service.js';
import { PresenceService } from './services/presence.service.js';
import { clusterBroker } from './services/cluster.service.js';
import { ChatService } from './services/chat.service.js';
import { getLogger } from './services/logger.service.js';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { UPLOADS_DIR } from './services/media-storage.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Initialize database
if (postgresConfigured) {
    if (postgresOnlyTest || process.env.DB_BACKUP_DIR) throw Error('Conflicting PostgreSQL and SQLite options');
    await connectConfiguredStore();
} else if (postgresOnlyTest) {
    if (!gatewayStore) throw Error('PostgreSQL rehearsal requires an installed store');
    if (process.env.TWINE_ENCRYPTED_BACKUPS === '1' || process.env.DB_BACKUP_DIR)
        throw Error('Cannot run SQLite backups during PostgreSQL rehearsal');
    await gatewayStore.query('SELECT 1 FROM chat_members LIMIT 1',[]);
} else initDatabase();

export let firstBackup: Promise<boolean> | undefined;
// One designated host. Run Restic and the temporary restore outside
// the socket process and never include paths or child output in diagnostics.
if (process.env.TWINE_ENCRYPTED_BACKUPS === '1') {
    const installed = resolve(__dirname, '../scripts/recovery.mjs');
    const worker = existsSync(installed) ? installed : resolve(__dirname, '../../scripts/recovery.mjs');
    if (!existsSync(worker) || config.mediaBackend !== 'local' ||
        !process.env.RESTIC_REPOSITORY || !process.env.RESTIC_PASSWORD_FILE) {
        throw Error('Encrypted backups require the recovery worker, local uploads and a configured Restic repository');
    }
    let inProgress = false;
    const checkBackup = (): Promise<boolean> => {
        if (inProgress) return Promise.resolve(false);
        inProgress = true;
        const args = postgresConfigured ? [worker,'scheduled-managed',UPLOADS_DIR]
            : [worker,'scheduled',resolve(config.dbPath),UPLOADS_DIR];
        return new Promise(resolveBackup => execFile(process.execPath, args,
            {windowsHide:true,timeout:45*60*1000}, (error,stdout) => {
                inProgress = false;
                let result: {ok?: boolean; created?: boolean} | undefined;
                try { result = JSON.parse(stdout); } catch { /* missing worker result */ }
                if (error || result?.ok !== true) console.error('Encrypted backup check failed');
                else if (result.created) console.info('Encrypted backup restored and verified');
                resolveBackup(!error && result?.ok === true);
            }));
    };
    firstBackup=checkBackup();
    setInterval(checkBackup,60*60*1000).unref();
}

// Only the designated database host should set this. Run the snapshot in
// a child process so VACUUM and integrity checks do not stall socket handlers.
if (process.env.DB_BACKUP_DIR) {
    const destination = resolve(process.env.DB_BACKUP_DIR);
    const script = resolve(__dirname, '../../scripts/sqlite-snapshot.mjs');
    const installed = existsSync(script) ? script : resolve(__dirname, '../scripts/sqlite-snapshot.mjs');
    if (!existsSync(installed)) throw Error('Missing SQLite snapshot utility');
    let running = false;
    const backup = () => {
        if (running) return;
        running = true;
        execFile(process.execPath, [installed, 'backup', config.dbPath, destination], { windowsHide: true },
            error => {
                running = false;
                if (error) console.error('Scheduled database snapshot failed', error.message);
                else console.info('Scheduled database snapshot verified');
            });
    };
    backup();
    setInterval(backup, 24 * 60 * 60 * 1000).unref();
}

// Repair databases that contain more than one direct chat for the same pair
// of users. Those duplicates make the two participants open different rows of
// what is supposed to be one conversation, so a message sent to one is never
// seen in the other. See ChatService.consolidateDuplicateDirectChats.
try {
    const merged = gatewayStore ? 0 : ChatService.consolidateDuplicateDirectChats();
    if (merged > 0) {
        getLogger().warn(
            `[startup] Merged ${merged} duplicate direct chat(s) into the conversation they belonged to.`
        );
    }
} catch (err) {
    getLogger().error({
        msg: 'Failed to consolidate duplicate direct chats:',
        err: err instanceof Error ? err.message : String(err),
    });
}

// Create Express app
const app = express();
app.disable('x-powered-by');

// Trust the first reverse proxy (Azure App Service / Nginx) so req.ip reflects the client
const trustProxyEnv = process.env.TRUST_PROXY;
if (trustProxyEnv) {
    app.set('trust proxy', /^\d+$/.test(trustProxyEnv) ? parseInt(trustProxyEnv, 10) : trustProxyEnv);
} else if (config.isProduction) {
    app.set('trust proxy', 1);
}

app.use((_req, res, next) => {
    res.set({
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: data:; connect-src 'self' wss:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
    });
    if (config.isProduction) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
});

// Scoped payload limits: 25MB only for upload/transfer endpoints, 2MB elsewhere
const largeJsonParser = express.json({ limit: '25mb' });
app.use('/api/media/upload', largeJsonParser);
app.use('/api/media/part', largeJsonParser);
app.use('/api/history-transfer/batch', largeJsonParser);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// CORS configuration honoring config.corsOrigin
app.use(
    cors({
        origin: config.corsOrigin,
    })
);

// Mount API routes
app.use('/api', router);

// Mount Frontend Client build if present (for production Docker containers)
const publicDir = resolve(process.cwd(), 'public');
if (existsSync(publicDir)) {
    app.use(express.static(publicDir));
    app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api') || req.path.startsWith('/uploads') || req.path.startsWith('/ws')) {
            return next();
        }
        res.sendFile(join(publicDir, 'index.html'));
    });
}

// Start server
if (process.env.GATEWAY_CLUSTER_NAMESPACE) {
    PresenceService.listenForRemoteFrames();
    await clusterBroker.connect({
        host: config.redisHost, port: config.redisPort, db: config.redisDb,
        password: config.redisPassword || undefined,
    }, process.env.GATEWAY_CLUSTER_NAMESPACE);
    PresenceService.startClusterPresence();
    startClusterReplay();
}
export const server = app.listen({port:config.port,host:postgresOnlyTest || process.env.TWINE_LOOPBACK_ONLY==='1' ? '127.0.0.1' : undefined}, () => {
    console.log(`🚀 Server running on http://localhost:${config.port}`);

    // Emit dashboard event for server started
    DashboardEventService.emitDashboardMetricsUpdate({
        event: 'server_started',
        port: config.port,
        timestamp: new Date().toISOString()
    });
});

export const gateway = setupWebSocketGateway(server);

// Background sweeps (self-rescheduling to avoid starvation under load):
//  * dispatchDue: delivers scheduled_messages whose time has come through the
//    normal send path (receipts + chat:new_message fanout).
//  * deleteExpiredMessages: enforces per-chat disappearing TTLs by hard-deleting
//    messages past expires_at and broadcasting chat:messages_deleted (batched).
const SWEEP_INTERVAL_MS = 15_000;
let sweepTimeout: NodeJS.Timeout | null = null;

// Periodic cleanup for dead WebSocket connections (every 30s)
const WS_CLEANUP_INTERVAL_MS = 30_000;
let wsCleanupTimeout: NodeJS.Timeout | null = null;

function runWsCleanup(): void {
    const cleaned = PresenceService.cleanupDeadConnections();
    if (cleaned > 0) {
        console.log(`[WS Cleanup] removed ${cleaned} dead connections`);
    }
    wsCleanupTimeout = setTimeout(runWsCleanup, WS_CLEANUP_INTERVAL_MS);
    wsCleanupTimeout.unref();
}

async function runSweep(): Promise<void> {
    const start = Date.now();
    ScheduledMessageService.dispatchDue().catch((err) =>
        console.error('[Scheduled Sweep]', err)
    );
    try {
        const removed = await ScheduledMessageService.deleteExpiredMessages();
        await pruneReplay();
        if (removed > 0) {
            console.log(`[TTL Sweep] removed ${removed} expired message(s)`);
        }
    } catch (err) {
        console.error('[TTL Sweep]', err);
    }
    const elapsed = Date.now() - start;
    const nextDelay = Math.max(100, SWEEP_INTERVAL_MS - elapsed); // yield if overrun
    sweepTimeout = setTimeout(runSweep, nextDelay);
    sweepTimeout.unref(); // Don't keep process alive for sweep
}

runSweep(); // Start the first sweep
runWsCleanup(); // Start the first WS cleanup

// Handle graceful shutdown
process.on('SIGTERM', () => {
    clusterBroker.disconnect();
    console.log('SIGTERM received, shutting down gracefully');
    if (sweepTimeout) clearTimeout(sweepTimeout);
    if (wsCleanupTimeout) clearTimeout(wsCleanupTimeout);
    server.close(() => {
        console.log('👋 Server closed');
        process.exit(0);
    });
});

process.on('SIGINT', () => {
    clusterBroker.disconnect();
    console.log('SIGINT received, shutting down gracefully');
    if (sweepTimeout) clearTimeout(sweepTimeout);
    if (wsCleanupTimeout) clearTimeout(wsCleanupTimeout);
    server.close(() => {
        console.log('👋 Server closed');
        process.exit(0);
    });
});
