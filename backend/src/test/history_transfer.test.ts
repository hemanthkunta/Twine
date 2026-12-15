/**
 * A history transfer has to be able to happen.
 *
 * The feature was wired end to end on paper — the routes existed, the tables
 * existed, the browser had a modal — but the relay threw the payload away:
 *
 * - `POST /history-transfer/batch/:transferId` recorded the batch's *size* and
 *   dropped the envelope, and there was no route that could read an envelope
 *   back. The destination could therefore never read a single batch, and no
 *   amount of client work could complete a transfer.
 * - The server generated the ephemeral key pair and kept only the public half,
 *   so the **source** could never derive the transfer key (it would be talking
 *   to a key whose private half lives on the server).
 * - The destination's signature was checked against the **Ed25519 identity
 *   key** of its device, while the browser signed the challenge with ECDSA
 *   P-256. Every approval was refused with "Invalid signature".
 * - The destination never sent an ephemeral key of its own, so even a working
 *   signature left the two sides without a shared secret.
 *
 * These checks pin down the repaired relay: the envelope is **kept** and is
 * readable by the destination alone, both ends generate their own ephemeral
 * key, both ends sign the server's challenge with their Ed25519 identity key,
 * and neither end can act alone.
 *
 * Run: npm run test:history-transfer
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import nodeCrypto from 'node:crypto';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-transfer-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const database = await import('../db/index.js');
const { gatewayStore } = await import('../db/gatewayStore.js');
const { router } = await import('../http/routes.js');

const {db,postgresOnlyTest} = database;
if (postgresOnlyTest) assert.ok(gatewayStore);
else database.initDatabase();

// libsignal is the library the clients use, so the test signs with exactly
// what the clients sign with: the Ed25519 identity key and an X25519
// ephemeral pair.
const libsignalModule: any = await import('libsignal-protocol-typescript');
const initLibsignal: () => Promise<any> =
    typeof libsignalModule.default === 'function'
        ? libsignalModule.default
        : libsignalModule.default.default;
const { Curve } = await initLibsignal();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', router);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;

let checks = 0;
function check(name: string, value: unknown): void {
    assert.ok(value, name);
    checks++;
    console.log(`PASS ${name}`);
}

/** A byte string as an ArrayBuffer — libsignal only accepts ArrayBuffers. */
function ab(bytes: Uint8Array): ArrayBuffer {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function login(userId: string): Promise<string> {
    const response = await fetch(base + '/auth/demo-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
    });
    const body = (await response.json()) as any;
    const token = body?.accessToken ?? body?.token;
    assert.ok(token, `demo login failed for ${userId}`);
    return token;
}

async function post(
    url: string,
    token: string,
    body?: unknown
): Promise<{ status: number; body: any }> {
    const response = await fetch(base + url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as any };
}

async function get(
    url: string,
    token: string
): Promise<{ status: number; body: any }> {
    const response = await fetch(base + url, {
        headers: { Authorization: `Bearer ${token}` },
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as any };
}

/**
 * Register a device with a **real** Ed25519 identity key, so the challenge
 * signatures in this suite are the ones a real device produces.
 */
async function registerDevice(
    token: string,
    installId: string
): Promise<{ deviceId: number; privKey: ArrayBuffer; pubKeyB64: string }> {
    const identity = await libsignalModule.KeyHelper.generateIdentityKeyPair();
    const pubKeyB64 = Buffer.from(new Uint8Array(identity.pubKey)).toString('base64');
    const response = await post('/devices', token, {
        deviceName: `transfer-test-${installId}`,
        publicKey: pubKeyB64,
        installId,
    });
    assert.equal(response.status, 200, `device registration failed: ${JSON.stringify(response.body)}`);
    return {
        deviceId: response.body.device.deviceId,
        privKey: identity.privKey,
        pubKeyB64,
    };
}

/** An X25519 ephemeral pair, exactly as the clients generate it. */
function ephemeralPair(): { pubKey: Buffer; privKey: ArrayBuffer } {
    const seed = nodeCrypto.randomBytes(32);
    const pair = Curve.createKeyPair(ab(new Uint8Array(seed)));
    // libsignal publishes the key with a version byte in front; the raw
    // Montgomery u-coordinate is the 32 bytes behind it.
    const pubKey = Buffer.from(new Uint8Array(pair.pubKey).slice(1));
    return { pubKey, privKey: pair.privKey };
}

function sign(privKey: ArrayBuffer, message: Buffer): string {
    return Buffer.from(new Uint8Array(Curve.calculateSignature(privKey, ab(new Uint8Array(message))))).toString('base64');
}

try {
    const alice = await login('usr_alice_001');
    const bob = await login('usr_bob_002');
    const charlie = await login('usr_charlie_003');

    const source = await registerDevice(alice, 'transfer-install-source');
    const dest = await registerDevice(bob, 'transfer-install-dest');

    check('the source device got an id', typeof source.deviceId === 'number' && source.deviceId > 0);
    check('the destination device got an id', typeof dest.deviceId === 'number' && dest.deviceId > 0);

    // --- the source's ephemeral key has to travel ----------------------------
    const missingKey = await post('/history-transfer/initiate', alice, {
        sourceDeviceId: source.deviceId,
        destDeviceId: dest.deviceId,
        destUserId: 'usr_bob_002',
    });
    check('a transfer without a source ephemeral key is refused', missingKey.status === 400);
    check('the refusal names the missing field', missingKey.body?.code === 'TRANSFER_011');

    const shortKey = await post('/history-transfer/initiate', alice, {
        sourceDeviceId: source.deviceId,
        destDeviceId: dest.deviceId,
        destUserId: 'usr_bob_002',
        sourceEphemeralPubKey: Buffer.alloc(31).toString('base64'),
    });
    check('a source ephemeral key of the wrong length is refused', shortKey.status === 400);
    check('the short key is refused as TRANSFER_011', shortKey.body?.code === 'TRANSFER_011');

    const sourceEphemeral = ephemeralPair();
    const initiated = await post('/history-transfer/initiate', alice, {
        sourceDeviceId: source.deviceId,
        destDeviceId: dest.deviceId,
        destUserId: 'usr_bob_002',
        sourceEphemeralPubKey: sourceEphemeral.pubKey.toString('base64'),
        policy: { include_groups: true, include_direct: true, date_range: null },
    });
    check('the transfer is initiated', initiated.status === 200);
    const transferId: string = initiated.body?.transferId;
    check('the transfer has an id', typeof transferId === 'string' && transferId.length > 0);
    const challenge: Buffer = Buffer.from(initiated.body?.challenge ?? '', 'base64');
    check('the server issued a 32-byte challenge', challenge.length === 32);
    check(
        'the server kept the source ephemeral public key',
        Buffer.from(initiated.body?.sourceEphemeralPubKey ?? '', 'base64').equals(sourceEphemeral.pubKey)
    );

    // --- neither end may act alone ------------------------------------------
    const destEphemeral = ephemeralPair();
    const destSignature = sign(dest.privKey, challenge);

    const approveTooEarly = await post('/history-transfer/authorize', bob, {
        transferId,
        signature: destSignature,
        destEphemeralPubKey: destEphemeral.pubKey.toString('base64'),
    });
    check('the destination cannot approve before the source signed', approveTooEarly.status === 400);
    check('the refusal names the missing source signature', approveTooEarly.body?.code === 'TRANSFER_014');

    const strangerSign = await post('/history-transfer/sign', charlie, {
        transferId,
        signature: sign(source.privKey, challenge),
    });
    check('a stranger cannot sign the transfer', strangerSign.status === 404);
    check('the stranger is told the transfer is gone', strangerSign.body?.code === 'TRANSFER_404');

    const wrongSignature = await post('/history-transfer/sign', alice, {
        transferId,
        signature: Buffer.alloc(64, 7).toString('base64'),
    });
    check('a forged source signature is refused', wrongSignature.status === 400);
    check('the forged signature is refused as TRANSFER_005', wrongSignature.body?.code === 'TRANSFER_005');

    const signed = await post('/history-transfer/sign', alice, {
        transferId,
        signature: sign(source.privKey, challenge),
    });
    check('the source signs the challenge with its identity key', signed.status === 200);
    check('the source signature is accepted', signed.body?.success === true);

    // --- the destination's own key is required ------------------------------
    const noDestKey = await post('/history-transfer/authorize', bob, {
        transferId,
        signature: destSignature,
    });
    check('an approval without a destination ephemeral key is refused', noDestKey.status === 400);
    check('the refusal names the missing field', noDestKey.body?.code === 'TRANSFER_012');

    const wrongDestSignature = await post('/history-transfer/authorize', bob, {
        transferId,
        signature: Buffer.alloc(64, 9).toString('base64'),
        destEphemeralPubKey: destEphemeral.pubKey.toString('base64'),
    });
    check('a forged destination signature is refused', wrongDestSignature.status === 400);
    check('the forged destination signature is refused as TRANSFER_005', wrongDestSignature.body?.code === 'TRANSFER_005');

    const approved = await post('/history-transfer/authorize', bob, {
        transferId,
        signature: destSignature,
        destEphemeralPubKey: destEphemeral.pubKey.toString('base64'),
    });
    check('the destination approves the transfer', approved.status === 200);
    check('the approval is recorded', approved.body?.success === true);

    // --- both ends can read the ephemeral exchange ---------------------------
    const status = await get(`/history-transfer/status/${transferId}`, bob);
    check('the destination can read the transfer status', status.status === 200);
    check('the transfer is approved', status.body?.status === 'approved');
    check('the destination is the destination', status.body?.isDest === true);
    check('the source is not the destination', status.body?.isSource === false);
    check(
        'the status carries the source ephemeral public key',
        Buffer.from(status.body?.sourceEphemeralPubKey ?? '', 'base64').equals(sourceEphemeral.pubKey)
    );
    check(
        'the status carries the destination ephemeral public key',
        Buffer.from(status.body?.destEphemeralPubKey ?? '', 'base64').equals(destEphemeral.pubKey)
    );
    check('a fresh transfer has no batches', Array.isArray(status.body?.batches) && status.body.batches.length === 0);

    const strangerStatus = await get(`/history-transfer/status/${transferId}`, charlie);
    check('a stranger cannot read the transfer status', strangerStatus.status === 404);

    // --- the two ephemeral keys derive the same secret -----------------------
    const sharedBySource = new Uint8Array(
        Curve.calculateAgreement(ab(destEphemeral.pubKey), sourceEphemeral.privKey)
    );
    const sharedByDest = new Uint8Array(
        Curve.calculateAgreement(ab(sourceEphemeral.pubKey), destEphemeral.privKey)
    );
    check('the ephemeral exchange is symmetric', Buffer.from(sharedBySource).equals(Buffer.from(sharedByDest)));
    check('the shared secret is 32 bytes', sharedBySource.length === 32);

    // --- the envelope has to survive the relay ------------------------------
    const envelope = nodeCrypto.randomBytes(96);
    const destSends = await post(`/history-transfer/batch/${transferId}`, bob, {
        batchSeq: 0,
        envelope: envelope.toString('base64'),
    });
    check('the destination cannot send a batch', destSends.status === 403);
    check('the refusal names the source-only rule', destSends.body?.code === 'TRANSFER_009');

    const sent = await post(`/history-transfer/batch/${transferId}`, alice, {
        batchSeq: 0,
        envelope: envelope.toString('base64'),
        messageCount: 3,
        totalBatches: 1,
    });
    check('the source sends a batch', sent.status === 200);

    const list = await get(`/history-transfer/batches/${transferId}`, bob);
    check('the destination lists the batches', list.status === 200);
    check('the list holds the batch', list.body?.batches?.length === 1);
    check('the list does not carry the envelope', list.body?.batches?.[0]?.envelope === undefined);
    check('the batch knows its message count', list.body?.batches?.[0]?.messageCount === 3);
    check('the batch is pending until it is acknowledged', list.body?.batches?.[0]?.status === 'pending');
    check('the transfer knows how many batches to expect', list.body?.totalBatches === 1);

    const sourceReads = await get(`/history-transfer/batch/${transferId}/0`, alice);
    check('the source cannot read the envelope back', sourceReads.status === 403);
    check('the refusal names the destination-only rule', sourceReads.body?.code === 'TRANSFER_013');

    const read = await get(`/history-transfer/batch/${transferId}/0`, bob);
    check('the destination reads the envelope', read.status === 200);
    check(
        'the envelope survived the relay byte for byte',
        Buffer.from(read.body?.envelope ?? '', 'base64').equals(envelope)
    );
    check('the batch reports its message count', read.body?.messageCount === 3);

    const missingBatch = await get(`/history-transfer/batch/${transferId}/99`, bob);
    check('an unknown batch is a 404', missingBatch.status === 404);

    // --- the acknowledgement closes the loop ---------------------------------
    const sourceAcks = await post(`/history-transfer/ack/${transferId}`, alice, {
        batchSeq: 0,
        success: true,
    });
    check('the source cannot acknowledge a batch', sourceAcks.status === 403);
    check('the refusal names the destination-only rule', sourceAcks.body?.code === 'TRANSFER_010');

    const acked = await post(`/history-transfer/ack/${transferId}`, bob, {
        batchSeq: 0,
        success: true,
    });
    check('the destination acknowledges the batch', acked.status === 200);

    const afterAck = await get(`/history-transfer/batches/${transferId}`, alice);
    check('the source sees the acknowledgement', afterAck.body?.batches?.[0]?.status === 'acknowledged');

    // --- and the transfer completes ------------------------------------------
    const completed = await post(`/history-transfer/complete/${transferId}`, bob);
    check('the transfer completes', completed.status === 200);

    const finalStatus = await get(`/history-transfer/status/${transferId}`, alice);
    check('the session is completed', finalStatus.body?.session?.status === 'completed');

    // A closed transfer must not take another batch. The authorization stays
    // `approved` (the pairing was granted), so the session is what refuses
    // it: a late batch would reset the batch's status to `pending` and leave
    // the source waiting for an acknowledgement that will never come.
    const lateBatch = await post(`/history-transfer/batch/${transferId}`, alice, {
        batchSeq: 1,
        envelope: envelope.toString('base64'),
        messageCount: 1,
        totalBatches: 2,
    });
    check('a completed transfer refuses another batch', lateBatch.status === 400);
    check('the refusal names the closed transfer', lateBatch.body?.code === 'TRANSFER_006');

    const afterLateBatch = await get(`/history-transfer/batches/${transferId}`, alice);
    check(
        'the late batch did not reopen the acknowledged one',
        afterLateBatch.body?.batches?.[0]?.status === 'acknowledged'
    );
    check('the late batch was not stored', afterLateBatch.body?.batches?.length === 1);

    // The other participant may still close the transfer — the completion is
    // a fact about the session, not a one-shot permission.
    const completedBySource = await post(`/history-transfer/complete/${transferId}`, alice);
    check('the source can close the transfer too', completedBySource.status === 200);

    // --- the rows are really in the database --------------------------------
    const storedBatch = gatewayStore ? (await gatewayStore.query(
        'SELECT envelope FROM history_transfer_batches WHERE transfer_id=$1 AND batch_seq=0',[transferId])).rows[0] : db
        .prepare('SELECT envelope FROM history_transfer_batches WHERE transfer_id = ? AND batch_seq = 0')
        .get(transferId) as { envelope: Buffer } | undefined;
    check('the envelope is stored, not just indexed', !!storedBatch?.envelope);
    check(
        'the stored envelope is the one that was sent',
        Buffer.from(storedBatch!.envelope).equals(envelope)
    );

    if (gatewayStore) check('transfer did not write a SQLite shadow copy',
        postgresOnlyTest ? database.sqliteAttempts===0 && !fs.existsSync(process.env.DB_PATH!) : !db.prepare('SELECT 1 FROM history_transfer_auth WHERE transfer_id=?').get(transferId));
    const storedAuth = gatewayStore ? (await gatewayStore.query(
        'SELECT source_challenge_signature FROM history_transfer_auth WHERE transfer_id=$1',[transferId])).rows[0] : db
        .prepare('SELECT source_challenge_signature FROM history_transfer_auth WHERE transfer_id = ?')
        .get(transferId) as { source_challenge_signature: Buffer | null } | undefined;
    check('the source signature is stored', !!storedAuth?.source_challenge_signature);
    check('the stored source signature is 64 bytes', storedAuth!.source_challenge_signature!.length === 64);

    console.log(`\nHISTORY TRANSFER AUDIT: ${checks} checks passed.`);
    server.close();
    process.exit(0);
} catch (error) {
    console.error('Fatal history-transfer failure:', error);
    server.close();
    process.exit(1);
}
