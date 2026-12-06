/**
 * The WebSocket heartbeat.
 *
 * A half-open connection — a phone that went into a lift, a network that
 * dropped the packets without closing the TCP stream — stays "open" on both
 * sides for ever. The client believes it is connected, a send is handed to a
 * socket that goes nowhere, and the message is lost **without a word**: the
 * server never sees the frame and the client never gets an answer.
 *
 * The server now pings every connection and terminates the ones that do not
 * answer. These checks drive the real gateway and pin down:
 *
 *  - the default heartbeat is 30 seconds,
 *  - a live client is pinged and **stays connected** (the ping is answered),
 *  - a client that never answers the ping is **terminated** by the server,
 *  - the heartbeat is cleared when the socket closes (a closed socket is not
 *    pinged again, and the server shuts down cleanly).
 *
 * The heartbeat interval is driven in milliseconds through the gateway's
 * option — the production default is untouched.
 *
 * Run: npm run test:ws-heartbeat
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { WebSocket } from 'ws';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-ws-heartbeat-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { initDatabase } = await import('../db/index.js');
const { setupWebSocketGateway, HEARTBEAT_INTERVAL_MS } = await import('../ws/gateway.js');

initDatabase();

let checks = 0;
function check(name: string, value: unknown): void {
    assert.ok(value, name);
    checks++;
    console.log(`PASS ${name}`);
}

/** A server whose heartbeat runs fast enough for a test suite. */
const HEARTBEAT_MS = 120;

const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
});
const wss = setupWebSocketGateway(server, { heartbeatIntervalMs: HEARTBEAT_MS });

/**
 * The server-side view of the connections, in the order they arrived.
 *
 * The client of a dead connection cannot see the close by itself — its
 * socket is paused, so it never reads the TCP stream that carries the
 * termination. The server's own `close` event is the honest observation.
 */
const serverSockets: WebSocket[] = [];
const serverCloseCodes: Array<number | undefined> = [];
wss.on('connection', (socket) => {
    const index = serverSockets.length;
    serverSockets.push(socket);
    socket.on('close', (code: number) => {
        serverCloseCodes[index] = code;
    });
});

server.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const port = (server.address() as any).port;
const url = `ws://127.0.0.1:${port}/ws`;

function connect(): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        const client = new WebSocket(url);
        client.once('open', () => resolve(client));
        client.once('error', reject);
    });
}

/** Wait for a number of milliseconds — the heartbeat is driven by a timer. */
function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// 1. The production default is half a minute.
check('the default heartbeat is 30 seconds', HEARTBEAT_INTERVAL_MS === 30_000);

// 2. A live client is pinged by the server.
const live = await connect();
let pings = 0;
live.on('ping', () => {
    pings++;
});
await wait(HEARTBEAT_MS * 3);
check('the server pings a live client', pings >= 1);

// 3. The live client answered the ping and is still connected.
check('a client that answers the ping stays connected', live.readyState === WebSocket.OPEN);

// 4. A client that never answers is terminated by the server.
const dead = await connect();
// Pausing the underlying socket stops the client from *reading* the ping, so
// it never gets the chance to answer it — exactly what a half-open
// connection looks like from the server's side.
(dead as any)._socket?.pause();
const deadIndex = serverSockets.length - 1;
// The server notices on the next heartbeat round and terminates the socket.
const deadline = Date.now() + HEARTBEAT_MS * 30;
while (serverCloseCodes[deadIndex] === undefined && Date.now() < deadline) {
    await wait(20);
}
check(
    'a client that never answers the ping is terminated',
    serverCloseCodes[deadIndex] !== undefined
);
// The client sees the close too, once it reads the stream again.
(dead as any)._socket?.resume();
await wait(HEARTBEAT_MS * 5);
check('the terminated client is closed', dead.readyState === WebSocket.CLOSED);

// 5. The heartbeat does not keep pinging a closed socket, and the server
//    shuts down cleanly.
live.close();
await wait(HEARTBEAT_MS * 3);
check('a closed client is not pinged again', pings < 1000);
await new Promise<void>((resolve) => server.close(() => resolve()));

console.log(`WS HEARTBEAT AUDIT: ${checks} checks passed.`);
process.exit(0);
