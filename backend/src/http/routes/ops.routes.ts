import { Router, Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { PresenceService } from '../../services/presence.service.js';
import { MetricsService } from '../../services/metrics.service.js';
import { gatewayStore } from '../../db/gatewayStore.js';
import { checkDbHealth } from '../../db/index.js';

export const opsRouter = Router();

opsRouter.get('/health', (_req: Request, res: Response) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        onlineUsersCount: PresenceService.getOnlineUserIds().length,
    });
});

opsRouter.get('/ready', async (_req: Request, res: Response) => {
    const dbOk = gatewayStore
        ? await gatewayStore.query('SELECT 1 FROM chat_members LIMIT 1', []).then(() => true, () => false)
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

opsRouter.get('/metrics', (req: Request, res: Response) => {
    const secret = process.env.METRICS_TOKEN;
    const token = Buffer.from(req.headers.authorization || '');
    const expected = Buffer.from('Bearer ' + secret);
    if (!secret || secret.length < 32 || token.length !== expected.length || !timingSafeEqual(token, expected)) {
        return res.sendStatus(403);
    }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4');
    res.send(MetricsService.getMetricsText());
});
