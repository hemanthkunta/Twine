import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { localBot } from '../http/localBot.js';

async function run() {
    const receiver = express();
    const events: any[] = [];
    const keys: unknown[] = [];
    let notify!: () => void;
    const pending = new Promise<void>(resolve => { notify = resolve; });
    receiver.use(express.json());
    receiver.post('/commands', (req, res) => {
        events.push(req.body);
        keys.push(req.headers['idempotency-key']);
        if (req.body.command === 'cancel') {
            notify();
            return void res.sendStatus(503);
        }
        if (req.body.command === 'redirect') return void res.redirect(307, '/commands');
        res.sendStatus(events.length === 1 ? 503 : 204);
    });
    const target = receiver.listen(0, '127.0.0.1');
    await once(target, 'listening');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        (req as any).user = { id: req.headers['x-test-user'] };
        next();
    });
    app.use(localBot((target.address() as AddressInfo).port));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const request = async (method: string, body?: object, user = 'alice') => {
        const path = method === 'POST' ? '/commands' : '/consent';
        const response = await fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + path, {
            method, body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', 'X-Test-User': user },
        });
        await response.text();
        return response.status;
    };
    const consent = { scope: 'commands:receive', allow: true };
    const send = { command: 'hello', history: 'never forward' };
    assert.equal(await request('POST', send), 403);
    assert.equal(await request('PUT', { ...consent, scope: '*' }), 400);
    assert.equal(await request('PUT', consent), 200);
    assert.equal(await request('POST', send, 'bob'), 403);
    assert.equal(await request('POST', send), 200);
    assert.equal(events.length, 2);
    assert.ok(keys[0]);
    assert.deepEqual(events[0], { eventId: keys[0], command: 'hello' });
    assert.deepEqual(events[1], events[0]);
    assert.equal(keys[0], keys[1]);
    assert.equal(await request('POST', { command: 'redirect' }), 502);
    assert.equal(events.length, 3);
    const flight = request('POST', { command: 'cancel' });
    await pending;
    assert.equal(await request('DELETE'), 204);
    assert.equal(await flight, 403);
    assert.equal(events.length, 4);
    assert.equal(await request('POST', send), 403);
    assert.equal(await request('PUT', consent), 200);
    for (let i = 0; i < 7; i++) assert.equal(await request('POST', send), 200);
    assert.equal(await request('POST', send), 429);
    server.close();
    target.close();
    console.log('PASS local webhook consent, isolation, stable retries, redirect refusal, revocation and quota');
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
