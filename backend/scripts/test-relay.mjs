import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket } from 'ws';

if (!process.env.REDIS_PORT) throw new Error('Set REDIS_PORT to a disposable local Redis instance');
// Drop only the test backends' connections during the outage drill.
const redisPort = Number(process.env.REDIS_PORT);
const links = new Set();
let outage = false;
const proxy = createServer(socket => {
    if (outage) return socket.destroy();
    const upstream = createConnection(redisPort, '127.0.0.1');
    links.add(socket);
    socket.on('close', () => {
        links.delete(socket);
        upstream.destroy();
    });
    upstream.on('close', () => socket.destroy());
    socket.on('error', () => socket.destroy());
    upstream.on('error', () => upstream.destroy());
    socket.pipe(upstream).pipe(socket);
});
proxy.listen(0, '127.0.0.1');
await once(proxy, 'listening');
process.env.REDIS_PORT = String(proxy.address().port);
const dir = mkdtempSync(join(tmpdir(), 'twine-relay-'));
Object.assign(process.env, {
    NODE_ENV: 'test', DB_PATH: join(dir, 'test.db'), UPLOADS_DIR: join(dir, 'uploads'),
    JWT_SECRET: randomUUID(), TWINE_CHAT_RELAY: randomUUID(), REDIS_HOST: '127.0.0.1',
});
const { db, initDatabase } = await import('../dist/db/index.js');
const { AuthService } = await import('../dist/services/auth.service.js');
const { ChatService } = await import('../dist/services/chat.service.js');
const children = [];
const sockets = [];

async function start() {
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    probe.close();
    await once(probe, 'close');
    const child = spawn(process.execPath, ['dist/server.js'], {
        env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'ignore', 'inherit'],
    });
    children.push(child);
    for (let n = 0; n < 100; n++) {
        assert.equal(child.exitCode, null);
        const response = await fetch('http://127.0.0.1:' + port + '/api/ready').catch(() => null);
        if (response?.ok) return port;
        await wait(100);
    }
    throw new Error('Backend did not become ready');
}

async function connect(port, token) {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws');
    sockets.push(ws);
    const frames = [];
    ws.on('message', data => frames.push(JSON.parse(data.toString())));
    const send = (type, payload) => ws.send(JSON.stringify({ type, payload }));
    async function receive(type, predicate = () => true) {
        for (let i = 0; i < 200; i++) {
            const index = frames.findIndex(frame => frame.type === type && predicate(frame.payload));
            if (index >= 0) return frames.splice(index, 1)[0].payload;
            await wait(20);
        }
        throw new Error('Missing ' + type + ', received ' + frames.map(f => f.type).join(','));
    }
    await once(ws, 'open');
    send('auth:handshake', { token, device_id: randomUUID() });
    await receive('auth:ack');
    return { send, receive, frames };
}

async function checkReady(port, status) {
    for (let n = 0; n < 100; n++) {
        const response = await fetch('http://127.0.0.1:' + port + '/api/ready');
        if (response.status === status) return;
        await wait(50);
    }
    throw new Error('Readiness did not reach ' + status);
}

let failed = false;
try {
    initDatabase();
    const first = await start();
    const second = await start();
    const chat = await ChatService.getOrCreateDirectChat('usr_alice_001', 'usr_bob_002');
    db.run('UPDATE chats SET is_e2ee = 0 WHERE id = ?', [chat.id]);
    const alice = await connect(first, AuthService.login('alice', 'password123').token);
    const bob = await connect(second, AuthService.login('bob', 'password123').token);
    const other = await connect(first, AuthService.login('bob', 'password123').token);
    const send = text => alice.send('chat:send_message', {
        chat_id: chat.id, content: text, type: 'TEXT', temp_id: randomUUID(),
    });
    send('both');
    const firstMessage = await bob.receive('chat:new_message');
    assert.equal(firstMessage.message.content_text, 'both');
    assert.equal((await other.receive('chat:new_message')).message.id, firstMessage.message.id);
    sockets[2].close();
    await once(sockets[2], 'close');
    await wait(100);
    send('remote');
    const { message } = await bob.receive('chat:new_message');
    assert.equal(message.content_text, 'remote');
    const ids = { chat_id: chat.id, message_id: message.id };
    const receipt = status => alice.receive('chat:receipt_update', p =>
        p.message_id === message.id && p.status === status);
    await receipt('DELIVERED');
    alice.send('chat:edit_message', { ...ids, content_text: 'edited' });
    assert.equal((await bob.receive('chat:message_edited')).message.content_text, 'edited');
    bob.send('chat:read_receipt', ids);
    await receipt('READ');
    const { MessageService } = await import('../dist/services/message.service.js');
    assert.equal(MessageService.updateReceipt(message.id, 'usr_bob_002', 'DELIVERED').updated, false);
    assert.deepEqual(db.prepare('SELECT status FROM message_receipts WHERE message_id=? AND user_id=?')
        .all(message.id, 'usr_bob_002').map(row => row.status), ['READ']);
    alice.send('chat:delete_message', ids);
    assert.equal((await bob.receive('chat:message_deleted')).message_id, message.id);
    await wait(150);
    for (const client of [alice, bob, other]) {
        assert.equal(client.frames.filter(f => f.type === 'chat:new_message').length, 0);
    }
    outage = true;
    for (const link of links) link.destroy();
    await Promise.all([first, second].map(port => checkReady(port, 503)));
    outage = false;
    await Promise.all([first, second].map(port => checkReady(port, 200)));
    send('reconnected');
    assert.equal((await bob.receive('chat:new_message')).message.content_text, 'reconnected');
    console.log('Outage, readiness and resubscription checks passed');
    console.log('Two-server delivery, multi-device fanout, receipts, edit, deletion and echo checks passed');
} catch (error) {
    console.error(error);
    failed = true;
} finally {
    for (const ws of sockets) ws.terminate();
    await Promise.all(children.map(async child => {
        if (child.exitCode !== null || child.signalCode) return;
        const exit = once(child, 'exit');
        child.kill('SIGTERM');
        await exit;
    }));
    proxy.close();
    for (const link of links) link.destroy();
    db.close();
    rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
