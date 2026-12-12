import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

const portProbe = createServer().listen(0, '127.0.0.1');
await once(portProbe, 'listening');
const port = portProbe.address().port;
portProbe.close();
await once(portProbe, 'close');
const dir = mkdtempSync(join(tmpdir(), 'twine-shutdown-'));
const child = spawn(process.execPath, ['dist/server.js'], {
    env: { ...process.env, PORT: String(port), DB_PATH: join(dir, 'test.db'),
           UPLOADS_DIR: join(dir, 'uploads'), NODE_ENV: 'test' },
    stdio: 'inherit'
});
const exit = once(child, 'exit');
const timeout = setTimeout(() => child.kill('SIGKILL'), 30000);
try {
    const host = '127.0.0.1:' + port;
    for (let n = 0; n < 100; n++) {
        assert.equal(child.exitCode, null);
        if ((await fetch('http://' + host + '/api/ready').catch(() => null))?.ok) break;
        await wait(100);
    }
    const socket = new WebSocket('ws://' + host + '/ws');
    await once(socket, 'open');
    const closed = once(socket, 'close');
    child.kill('SIGTERM');
    assert.equal((await closed)[0], 1001);
    assert.equal((await exit)[0], 0);
    console.log('Live WebSocket restart and graceful shutdown passed');
} finally {
    clearTimeout(timeout);
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await exit;
    rmSync(dir, { recursive: true, force: true });
}
