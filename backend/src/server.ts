// Bounded payload limits for base64 media uploads
import express from 'express';
import cors from 'cors';
import { router } from './http/routes.js';
import { config } from './config/index.js';
import { db } from './db/index.js';
import { initDatabase } from './db/index.js';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Initialize database
initDatabase();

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
    const merged = ChatService.consolidateDuplicateDirectChats();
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

// Bounded payload limits for base64 media uploads
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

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
}
const server = app.listen(config.port, () => {
    console.log(`🚀 Server running on http://localhost:${config.port}`);

    // Emit dashboard event for server started
    DashboardEventService.emitDashboardMetricsUpdate({
        event: 'server_started',
        port: config.port,
        timestamp: new Date().toISOString()
    });
});

setupWebSocketGateway(server);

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

function runSweep(): void {
    const start = Date.now();
    ScheduledMessageService.dispatchDue().catch((err) =>
        console.error('[Scheduled Sweep]', err)
    );
    try {
        const removed = ScheduledMessageService.deleteExpiredMessages();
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
