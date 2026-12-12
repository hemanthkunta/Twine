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
    async function receive(type, predicate = () => true, timeout = 4000) {
        for (let i = 0; i < timeout / 20; i++) {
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
    const token = AuthService.login('alice', 'password123').token;
    const alice = await connect(first, token);
    async function checkMetrics(ready) {
        const response = await fetch('http://127.0.0.1:' + first + '/api/metrics', {
            headers: { Authorization: 'Bearer ' + token },
        });
        assert.equal(response.status, 200);
        const metrics = await response.text();
        assert.ok(metrics.includes('aerogram_relay_ready ' + ready + '\n'));
        assert.match(metrics, /aerogram_relay_delivery_errors_total 0\n/);
    }
    await checkMetrics(1);
    const bob = await connect(second, AuthService.login('bob', 'password123').token);
    const bobStatus = p => p.user_id === 'usr_bob_002';
    assert.equal((await alice.receive('presence:update', bobStatus)).is_online, true);
    const other = await connect(first, AuthService.login('bob', 'password123').token);
    const send = text => alice.send('chat:send_message', {
        chat_id: chat.id, content: text, type: 'TEXT', temp_id: randomUUID(),
    });
    for (const is_typing of [true, false]) {
        alice.send('chat:typing', {chat_id: chat.id, is_typing});
        for (const client of [bob, other]) {
            const event = await client.receive('chat:user_typing');
            assert.equal(event.user_id, 'usr_alice_001');
            assert.equal(event.is_typing, is_typing);
        }
    }
    assert.ok(!alice.frames.some(f => f.type === 'chat:user_typing'));
    send('both');
    const firstMessage = await bob.receive('chat:new_message');
    assert.equal(firstMessage.message.content_text, 'both');
    assert.equal((await other.receive('chat:new_message')).message.id, firstMessage.message.id);
    sockets[2].close();
    await once(sockets[2], 'close');
    await wait(100);
    assert.ok(!alice.frames.some(f => f.type === 'presence:update' && bobStatus(f.payload) && !f.payload.is_online));
    const offer = { call_id: 'video-1', target_user_id: 'usr_bob_002', call_type: 'video',
        offer: { type: 'offer', sdp: 'offer-test' } };
    alice.send('webrtc:call_user', offer);
    assert.deepEqual((await bob.receive('webrtc:incoming_call')).offer, offer.offer);
    bob.send('webrtc:answer', {call_id: offer.call_id, target_user_id: 'usr_alice_001',
        answer: {type: 'answer', sdp: 'answer-test'}});
    assert.equal((await alice.receive('webrtc:call_accepted')).answer.sdp, 'answer-test');
    alice.send('webrtc:ice_candidate', {...offer, candidate: {candidate: 'ice-test'}});
    assert.equal((await bob.receive('webrtc:ice_candidate')).candidate.candidate, 'ice-test');
    alice.send('webrtc:renegotiate', {...offer, is_screen_sharing: true});
    assert.equal((await bob.receive('webrtc:renegotiate')).is_screen_sharing, true);
    alice.send('webrtc:hangup', {...offer, reason: 'ended'});
    assert.equal((await bob.receive('webrtc:call_ended')).call_id, offer.call_id);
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
    // Two independent servers race to read the same chat. Only one may
    // increment the views and both sockets should see the resulting receipt.
    db.exec(`
        INSERT INTO chats(id,type,is_e2ee) VALUES ('read_race','GROUP',0);
        INSERT INTO chat_members(id,chat_id,user_id) VALUES
            ('race_a','read_race','usr_alice_001'), ('race_b','read_race','usr_bob_002');
        INSERT INTO messages(id,chat_id,sender_id,content_text)
            VALUES ('race_msg','read_race','usr_bob_002','concurrent');
    `);
    const results = await Promise.all([first, second].map(async port => {
        const response = await fetch('http://127.0.0.1:' + port + '/api/chats/read_race/read-all', {
            method: 'POST', headers: { Authorization: 'Bearer ' + token },
        });
        assert.equal(response.status, 200);
        return response.json();
    }));
    assert.deepEqual(results.flatMap(result => result.readMessageIds), ['race_msg']);
    for (const client of [alice, bob]) {
        const update = await client.receive('chat:receipt_update', p => p.message_id === 'race_msg');
        assert.equal(update.status, 'READ');
        assert.equal(update.user_id, 'usr_alice_001');
    }
    const history = await fetch('http://127.0.0.1:' + second + '/api/chats/read_race/messages', {
        headers: { Authorization: 'Bearer ' + token },
    });
    assert.equal((await history.json()).messages[0].views_count, 1);
    console.log('Concurrent cross-server reads, receipt fanout and single view passed');
    outage = true;
    for (const link of links) link.destroy();
    await Promise.all([first, second].map(port => checkReady(port, 503)));
    alice.send('webrtc:call_user', {...offer, call_id: 'during-outage'});
    assert.equal((await alice.receive('webrtc:call_ended')).call_id, 'during-outage');
    await checkMetrics(0);
    for (const text of ['missed-one', 'deleted-before-recovery', 'missed-two']) {
        alice.send('chat:send_message', {
            chat_id: chat.id, content: text, type: 'TEXT', temp_id: text,
        });
        const ack = await alice.receive('chat:message_ack', p => p.temp_id === text);
        if (text === 'deleted-before-recovery') {
            alice.send('chat:delete_message', { chat_id: chat.id, message_id: ack.message_id });
            await alice.receive('chat:message_deleted', p => p.message_id === ack.message_id);
        }
    }
    outage = false;
    await Promise.all([first, second].map(port => checkReady(port, 200)));
    await checkMetrics(1);
    for (const expected of ['missed-one', 'missed-two']) {
        const recovered = await bob.receive('chat:new_message');
        assert.equal(recovered.message.content_text, expected);
        await alice.receive('chat:receipt_update', p => p.message_id === recovered.message.id && p.status === 'DELIVERED');
    }
    console.log('Ordered outage recovery, deleted-message suppression and receipts passed');
    send('reconnected');
    assert.equal((await bob.receive('chat:new_message')).message.content_text, 'reconnected');
    sockets[1].close();
    await once(sockets[1], 'close');
    assert.equal((await alice.receive('presence:update', bobStatus)).is_online, false);
    alice.send('webrtc:call_user', {...offer, call_id: 'offline'});
    assert.equal((await alice.receive('webrtc:call_ended')).call_id, 'offline');
    assert.ok(!alice.frames.some(f => f.type === 'webrtc:call_ended'));
    await connect(second, AuthService.login('bob', 'password123').token);
    assert.equal((await alice.receive('presence:update', bobStatus)).is_online, true);
    const exited = once(children[1], 'exit');
    children[1].kill('SIGKILL');
    await exited;
    assert.equal((await alice.receive('presence:update', bobStatus, 45000)).is_online, false);
    await checkReady(first, 200);
    const replacement = await start();
    const recovered = await connect(replacement, AuthService.login('bob', 'password123').token);
    assert.equal((await alice.receive('presence:update', bobStatus)).is_online, true);
    alice.send('chat:typing', {chat_id: chat.id, is_typing: true});
    assert.equal((await recovered.receive('chat:user_typing')).is_typing, true);
    send('after restart');
    assert.equal((await recovered.receive('chat:new_message')).message.content_text, 'after restart');
    console.log('Typing, relay metrics, abrupt process loss, presence expiry and replacement passed');
    console.log('Cross-process presence, video signaling and offline checks passed');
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
