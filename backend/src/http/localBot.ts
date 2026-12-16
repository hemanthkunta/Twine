import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { setTimeout as delay } from 'node:timers/promises';

// One operator-configured loopback receiver. Consent expires on gateway restart.
// Only explicitly submitted commands are shared. No chat access or callback URLs.
export function localBot(port: number) {
    const router = Router();
    const grants = new Map<string, { controller: AbortController; expires: number }>();
    const quotas = new Map<string, { remaining: number; until: number }>();
    const scope = 'commands:receive';
    function revoke(id: string) {
        grants.get(id)?.controller.abort();
        grants.delete(id);
    }
    router.use((_req, _res, next) => {
        const now = Date.now();
        for (const [id, grant] of grants) if (grant.expires <= now) revoke(id);
        for (const [id, quota] of quotas) if (quota.until <= now) quotas.delete(id);
        next();
    });
    router.get('/consent', (req, res) => {
        res.json({ scope, expires: grants.get((req as any).user.id)?.expires ?? null });
    });
    router.put('/consent', (req, res) => {
        if (req.body?.scope !== scope || req.body?.allow !== true) {
            res.sendStatus(400);
            return;
        }
        const id = (req as any).user.id;
        const expires = Date.now() + 3600000;
        revoke(id);
        grants.set(id, { controller: new AbortController(), expires });
        res.json({ scope, expires });
    });
    router.delete('/consent', (req, res) => {
        revoke((req as any).user.id);
        res.sendStatus(204);
    });
    router.post('/commands', async (req, res) => {
        const id = (req as any).user.id;
        const grant = grants.get(id);
        if (!grant) return void res.sendStatus(403);
        const command = req.body?.command;
        if (typeof command !== 'string' || !command.trim() || command.length > 512) {
            return void res.sendStatus(400);
        }
        const quota = quotas.get(id) ?? { remaining: 10, until: Date.now() + 60000 };
        if (!quota.remaining) return void res.sendStatus(429);
        quotas.set(id, quota);
        quota.remaining--;
        const eventId = randomUUID();
        const body = JSON.stringify({ eventId, command });
        const signal = grant.controller.signal;
        for (let attempt = 0; attempt < 3; attempt++) {
            if (attempt) await delay(150 * attempt, undefined, { signal }).catch(() => {});
            if (signal.aborted || Date.now() >= grant.expires) return void res.sendStatus(403);
            try {
                const response = await fetch('http://127.0.0.1:' + port + '/commands', {
                    method: 'POST', body, redirect: 'manual',
                    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': eventId },
                    signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
                });
                await response.body?.cancel().catch(() => {});
                if (response.ok) return void res.json({ eventId });
                if (response.status < 500 && response.status !== 429) break;
            } catch {
                if (signal.aborted) return void res.sendStatus(403);
            }
        }
        // A lost acknowledgement is ambiguous. The receiver must deduplicate by eventId.
        res.status(502).json({ eventId, error: 'Delivery unconfirmed' });
    });
    return router;
}
