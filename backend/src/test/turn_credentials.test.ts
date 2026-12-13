/**
 * The TURN credentials.
 *
 * A call needs two things from the server: a short-lived credential and a
 * RELAY to use it with. The relay is the half that is easy to lose —
 *
 *   - `TURN_URLS` may hold only STUN URLs. STUN discovers the public
 *     address of a candidate but cannot carry media through a symmetric NAT
 *     or a firewall that blocks the direct path, so a call on such a
 *     deployment dies for some users and works for others. The answer now
 *     says so (`relay_available`), and the client shows it.
 *
 *   - The managed provider (Metered) answers with an ARRAY of ICE servers:
 *     the STUN entry FIRST (no credentials) and the TURN entries after it
 *     (with the username and the credential). The old code read `data[0]` —
 *     the STUN entry — so the managed path handed out a relay configuration
 *     with no username and no credential, and the client (which requires
 *     both) silently fell back to STUN only. The whole array is read now.
 *
 * Run: npm run test:turn
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-turn-credentials-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { db, initDatabase } = await import('../db/index.js');
const { router } = await import('../http/routes.js');
const { config } = await import('../config/index.js');
const { TurnService, parseProviderIceServers, isRelayUrl } = await import(
    '../services/turn.service.js'
);

initDatabase();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', router);
const server = http.createServer(app);
server.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const port = (server.address() as any).port;
const base = `http://127.0.0.1:${port}/api`;

let checks = 0;
let failed = 0;
function check(name: string, value: unknown): void {
    checks++;
    try {
        assert.ok(value, name);
        console.log(`PASS ${name}`);
    } catch (err: any) {
        failed++;
        console.log(`FAIL ${name}: ${err?.message ?? err}`);
    }
}

/* ------------------------------------------------------------------ *
 * 1. The provider answer is read as a whole, not as its first entry.
 * ------------------------------------------------------------------ */

const meteredAnswer = [
    { urls: 'stun:global.stun.metered.live:80' },
    {
        urls: [
            'turn:global.turn.metered.live:80?transport=udp',
            'turn:global.turn.metered.live:80?transport=tcp',
        ],
        username: '1797000000',
        credential: 'provider-secret',
    },
];

const parsed = parseProviderIceServers(meteredAnswer);
check('the provider STUN url is kept', parsed.urls.includes('stun:global.stun.metered.live:80'));
check(
    'the provider TURN urls are kept',
    parsed.urls.some((u) => u.startsWith('turn:global.turn.metered.live:80'))
);
check('the username comes from the credentialed entry', parsed.username === '1797000000');
check('the credential comes from the credentialed entry', parsed.credential === 'provider-secret');

const passwordAnswer = [
    { urls: 'stun:stun.example.test:3478' },
    { urls: 'turn:turn.example.test:3478', username: 'u1', password: 'p1' },
];
const parsedPassword = parseProviderIceServers(passwordAnswer);
check('a provider that spells it "password" is understood', parsedPassword.credential === 'p1');

const objectAnswer = {
    urls: 'turn:turn.example.test:3478',
    username: 'u2',
    credential: 'p2',
};
const parsedObject = parseProviderIceServers(objectAnswer);
check('a single-object answer is understood', parsedObject.username === 'u2' && parsedObject.credential === 'p2');

const nestedAnswer = {
    iceServers: [
        { urls: 'stun:stun.example.test:3478' },
        { urls: 'turn:turn.example.test:3478', username: 'u3', credential: 'p3' },
    ],
};
const parsedNested = parseProviderIceServers(nestedAnswer);
check(
    'an answer that wraps the servers in "iceServers" is understood',
    parsedNested.username === 'u3' && parsedNested.credential === 'p3'
);

const emptyParsed = parseProviderIceServers(null);
check('an empty answer yields nothing', emptyParsed.urls.length === 0 && !emptyParsed.username);

check('a relay url is recognised', isRelayUrl('turn:turn.example.test:3478'));
check('a turns url is recognised', isRelayUrl('turns:turn.example.test:5349'));
check('a stun url is not a relay', !isRelayUrl('stun:stun.example.test:3478'));

/* ------------------------------------------------------------------ *
 * 2. The coturn path (Mode A) still mints the HMAC-SHA1 credential.
 * ------------------------------------------------------------------ */

const originalUrls = config.turnUrls;
const originalKey = config.meteredApiKey;
const originalApp = config.meteredAppName;
const originalSecret = config.turnSharedSecret;
const originalTtl = config.turnTtl;

config.meteredApiKey = undefined;
config.meteredAppName = undefined;
config.turnSharedSecret = 'test-shared-secret-0123456789';
config.turnTtl = 3600;
config.turnUrls = ['stun:stun.example.test:3478', 'turn:turn.example.test:3478'];

const coturn = await TurnService.generateCredentials('usr_alice_001');
const [expiryPart, userPart] = coturn.username.split(':');
check('the coturn username carries the expiry', Number(expiryPart) > Math.floor(Date.now() / 1000));
check('the coturn username carries the user id', userPart === 'usr_alice_001');
const expectedCredential = crypto
    .createHmac('sha1', config.turnSharedSecret)
    .update(coturn.username)
    .digest('base64');
check('the coturn credential is the HMAC-SHA1 of the username', coturn.credential === expectedCredential);
check('the coturn ttl is handed out', coturn.ttl === 3600);
check('a relay in TURN_URLS is reported as available', coturn.relay_available === true);
check('the coturn urls are handed out unchanged', coturn.urls.includes('turn:turn.example.test:3478'));

config.turnUrls = ['stun:stun.example.test:3478'];
const stunOnly = await TurnService.generateCredentials('usr_alice_001');
check('a STUN-only configuration reports NO relay', stunOnly.relay_available === false);
check('the STUN-only answer still hands out its urls', stunOnly.urls.includes('stun:stun.example.test:3478'));

/* ------------------------------------------------------------------ *
 * 3. The managed path (Mode B) returns the RELAY, not the STUN entry.
 * ------------------------------------------------------------------ */

const realFetch = globalThis.fetch;
config.meteredApiKey = 'provider-key';
config.meteredAppName = 'twine-test';
config.turnUrls = ['stun:stun.example.test:3478'];

let requestedUrl = '';
globalThis.fetch = (async (url: any) => {
    requestedUrl = String(url);
    return {
        ok: true,
        status: 200,
        json: async () => meteredAnswer,
    } as any;
}) as any;

const managed = await TurnService.generateCredentials('usr_alice_001');
check('the managed provider is called with the app name and the key', requestedUrl.includes('twine-test.metered.live'));
check('the managed provider is called with the api key', requestedUrl.includes('apiKey=provider-key'));
check(
    'the managed answer carries the TURN url (the old code took the STUN entry)',
    managed.urls.some((u) => u.startsWith('turn:global.turn.metered.live:80'))
);
check('the managed answer carries the username', managed.username === '1797000000');
check('the managed answer carries the credential', managed.credential === 'provider-secret');
check('the managed answer reports a relay', managed.relay_available === true);

// A provider that answers with a STUN-only entry must NOT be handed out as
// a credentialed relay: the client needs the username and the credential.
globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => [{ urls: 'stun:global.stun.metered.live:80' }],
})) as any;

const managedStunOnly = await TurnService.generateCredentials('usr_alice_001');
check(
    'a STUN-only provider answer falls back to the coturn scheme',
    managedStunOnly.username.includes('usr_alice_001')
);
check(
    'a STUN-only provider answer reports no relay',
    managedStunOnly.relay_available === false
);

// A provider that is down must not take the whole call feature down.
globalThis.fetch = (async () => {
    throw new Error('provider unreachable');
}) as any;

const managedDown = await TurnService.generateCredentials('usr_alice_001');
check('an unreachable provider falls back to the coturn scheme', managedDown.credential.length > 0);
check('an unreachable provider reports no relay', managedDown.relay_available === false);

globalThis.fetch = realFetch;
config.meteredApiKey = originalKey;
config.meteredAppName = originalApp;
config.turnSharedSecret = originalSecret;
config.turnTtl = originalTtl;
config.turnUrls = originalUrls;

/* ------------------------------------------------------------------ *
 * 4. The route tells the client whether a relay is available.
 * ------------------------------------------------------------------ */

const loginResponse = await fetch(`${base}/auth/demo-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: 'usr_alice_001' }),
});
const loginBody = (await loginResponse.json()) as any;
const token = loginBody?.accessToken ?? loginBody?.token;
check('the demo login works', Boolean(token));

const turnResponse = await fetch(`${base}/turn-credentials`, {
    headers: { Authorization: `Bearer ${token}` },
});
const turnBody = (await turnResponse.json()) as any;
check('the turn-credentials route answers 200', turnResponse.status === 200);
check('the route hands out urls', Array.isArray(turnBody?.urls));
check('the route hands out a username', typeof turnBody?.username === 'string' && turnBody.username.length > 0);
check('the route hands out a credential', typeof turnBody?.credential === 'string' && turnBody.credential.length > 0);
check('the route hands out a ttl', typeof turnBody?.ttl === 'number');
check(
    'the route says whether a relay is available',
    typeof turnBody?.relay_available === 'boolean'
);

const unauth = await fetch(`${base}/turn-credentials`);
check('the turn-credentials route still needs a session', unauth.status === 419);

server.close();
db.close();

console.log(`TURN CREDENTIAL AUDIT: ${checks} checks passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
