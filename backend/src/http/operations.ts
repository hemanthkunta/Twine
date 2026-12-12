import type { Request, RequestHandler, Response, Router } from 'express';
import { checkDbHealth } from '../db/index.js';
import { MetricsService } from '../services/metrics.service.js';
import { PresenceService } from '../services/presence.service.js';

export function registerOperationsRoutes(router: Router, authMiddleware: RequestHandler) {
    router.get('/health', (_req: Request, res: Response) => {
        res.json({
            status: 'ok',
            timestamp: new Date().toISOString(),
            onlineUsersCount: PresenceService.getOnlineUserIds().length,
        });
    });

    router.get('/ready', (_req: Request, res: Response) => {
        const dbOk = checkDbHealth();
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

    router.get('/metrics', authMiddleware, (_req: Request, res: Response) => {
        res.setHeader('Content-Type', 'text/plain; version=0.0.4');
        res.send(MetricsService.getMetricsText());
    });
}
