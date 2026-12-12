import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const large = process.argv.includes('--large');
const chats = large ? 32 : 8;
const size = large ? 2000 : 500;
const dir = mkdtempSync(join(tmpdir(), 'twine-load-'));
Object.assign(process.env, {
    DB_PATH: join(dir, 'load.db'), UPLOADS_DIR: join(dir, 'uploads'),
    NODE_ENV: 'test', REDIS_HOST: '127.0.0.1', REDIS_PORT: '1', TWINE_CHAT_RELAY: '',
});
const { db, initDatabase } = await import('../dist/db/index.js');
const { router } = await import('../dist/http/routes.js');
const { AuthService } = await import('../dist/services/auth.service.js');
initDatabase();
const server = express().use(express.json()).use('/api', router).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port + '/api/chats/';
const headers = { Authorization: 'Bearer ' + AuthService.login('alice', 'password123').token };
const samples = [];
async function request(i, write) {
    const start = performance.now();
    const response = await fetch(base + 'load_' + i + (write ? '/read-all' : '/messages?limit=20'),
        { method: write ? 'POST' : 'GET', headers });
    assert.equal(response.status, 200);
    const body = await response.json();
    if (!write) assert.equal(body.messages.length, 20);
    samples.push(performance.now() - start);
    return body;
}
let failed = false;
try {
    db.transaction(conn => {
        const insert = conn.prepare('INSERT INTO messages(id,chat_id,sender_id,content_text) VALUES(?,?,?,?)');
        for (let i = 0; i < chats; i++) {
            const id = 'load_' + i;
            conn.prepare("INSERT INTO chats(id,type,title,is_e2ee) VALUES(?,'GROUP',?,0)").run(id,id);
            for (const user of ['usr_alice_001','usr_bob_002']) {
                conn.prepare('INSERT INTO chat_members(id,chat_id,user_id) VALUES(?,?,?)').run(id + user,id,user);
            }
            for (let j = 0; j < size; j++) insert.run(id + '_' + j,id,'usr_bob_002','test ' + j);
        }
    });
    await request(0, false);
    samples.length = 0;
    const start = performance.now();
    await Promise.all(Array.from({length: chats}, async (_, i) => {
        const reads = await Promise.all([request(i,true), request(i,true)]);
        assert.deepEqual(reads.map(r => r.count).sort((a,b) => a-b), [0,size]);
        for (let n = 0; n < 10; n++) await request(i,false);
    }));
    const elapsed = performance.now() - start;
    const result = db.prepare("SELECT count(*) AS n FROM message_receipts WHERE status='READ' AND user_id='usr_alice_001' AND message_id GLOB 'load_*'").get();
    assert.equal(result.n, chats * size);
    samples.sort((a,b) => a-b);
    console.log(JSON.stringify({requests:samples.length, receipts:result.n, elapsedMs:Math.round(elapsed),
        requestsPerSecond:Math.round(samples.length * 1000 / elapsed),
        p95Ms:Math.round(samples[Math.ceil(samples.length * .95)-1])}));
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    server.close();
    db.close();
    rmSync(dir, {recursive:true,force:true});
}
process.exit(failed ? 1 : 0);
