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
import { startChatRelay } from './services/relayDelivery.js';
import { PresenceService } from './services/presence.service.js';
import { startMaintenance } from './services/maintenance.js';
import { MetricsService } from './services/metrics.service.js';
import { ChatService } from './services/chat.service.js';
import { getLogger } from './services/logger.service.js';
import { existsSync } from 'node:fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Initialize database
initDatabase();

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

if (process.env.TWINE_CHAT_RELAY?.trim()) {
    startChatRelay(process.env.TWINE_CHAT_RELAY.trim());
}

// Start server
const server = app.listen(config.port, () => {
    console.log(`🚀 Server running on http://localhost:${config.port}`);

    // Emit dashboard event for server started
    DashboardEventService.emitDashboardMetricsUpdate({
        event: 'server_started',
        port: config.port,
        timestamp: new Date().toISOString()
    });
});

const gateway = setupWebSocketGateway(server);
MetricsService.init();
const stopMaintenance = startMaintenance();

let draining = false;
async function shutdown() {
    if (draining) return;
    draining = true;
    const deadline = setTimeout(() => {
        console.error('Shutdown exceeded 15 seconds');
        process.exit(1);
    }, 15000);
    const jobs = stopMaintenance();
    const httpClosed = new Promise<void>(resolve => server.close(() => resolve()));
    const socketsClosed = new Promise<void>(resolve => gateway.close(() => resolve()));
    for (const socket of gateway.clients) socket.close(1001, 'Server restarting');
    const forceClose = setTimeout(() => {
        for (const socket of gateway.clients) socket.terminate();
    }, 5000);
    await Promise.all([jobs, httpClosed, socketsClosed]);
    clearTimeout(forceClose);
    await PresenceService.relay?.close();
    db.close();
    clearTimeout(deadline);
    process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
