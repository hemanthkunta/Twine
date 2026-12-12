import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const dir = mkdtempSync(join(tmpdir(), 'twine-ops-'));
process.env.DB_PATH = join(dir, 'ops.db');
process.env.NODE_ENV = 'test';
const { db, initDatabase } = await import('../db/index.js');
const { MetricsService } = await import('../services/metrics.service.js');
const { startJob } = await import('../services/maintenance.js');
initDatabase();
try {
    MetricsService.recordHttpRequest('GET', '/chats/:id/messages', 200);
    assert.ok(MetricsService.getMetricsText().includes('path="/chats/:id/messages",status="200"'));
    let calls = 0;
    let release!: () => void;
    const stop = startJob('dispatch', 100, async () => {
        calls++;
        await new Promise<void>(done => { release = done; });
        return 4;
    });
    await wait(150);
    assert.equal(calls, 1);
    const drained = stop();
    release();
    await drained;
    await wait(150);
    assert.equal(calls, 1);
    assert.match(MetricsService.getMetricsText(), /aerogram_job_items_total\{task="dispatch"\} 4/);

    const query = `SELECT * FROM scheduled_messages
        WHERE chat_id = ? AND sender_id = ? AND sent_message_id IS NULL ORDER BY scheduled_at ASC`;
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + query).all('c','u');
    assert.match(JSON.stringify(plan), /idx_scheduled_owner/);
    assert.doesNotMatch(JSON.stringify(plan), /TEMP B-TREE/);
    console.log('Metrics, single-flight dispatch, shutdown drain and schedule index checks passed');
} finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
