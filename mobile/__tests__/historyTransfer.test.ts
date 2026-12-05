import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { hkdfSync } from 'node:crypto';
import api from '../src/services/api';
import {
  HISTORY_TRANSFER_ERROR_CODES,
  HistoryTransferService,
  buildTransferAuthPayload,
  computeTransferFingerprint,
  parseTransferAuthPayload,
} from '../src/services/historyTransfer.service';
import {
  TRANSFER_KEY_INFO,
  computeTransferSharedSecret,
  decryptTransferBatch,
  deriveTransferKey,
  encryptTransferBatch,
  generateTransferEphemeralKeyPair,
  signTransferChallenge,
  verifyTransferChallengeSignature,
  type TransferBatchPayload,
} from '../src/services/historyTransferCrypto';
import { base64ToBytes, bytesToBase64, bytesToHex, loadLibsignal } from '../src/services/crypto';
import { OfflineStorageService } from '../src/services/offlineStorage';
import { SignalStore } from '../src/services/signalStore';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import { resetAsyncStorage } from '../test/mocks/async-storage';

/**
 * The phone's device-to-device history transfer.
 *
 * A history transfer moves **decrypted** history from one installation to
 * another. The server coordinates it — it issues the challenge, keeps the
 * authorization state and relays the sealed batches — but it never holds a
 * key that can open a batch. The two devices derive the transfer key between
 * themselves.
 *
 * These checks are the phone's half of a contract that spans three
 * implementations: the browser, the phone and the server. The browser's own
 * suites (`client/tests/historyTransferCrypto.test.ts` and
 * `client/tests/historyTransferFlow.test.ts`) are the reference; the phone
 * has to agree with them byte for byte, or a batch sealed by one opens on
 * neither.
 *
 * The checks are in four groups:
 *
 *  - **The cryptography.** The cross-implementation vector is the important
 *    one: it pins the shared secret and the derived key to fixed bytes, so a
 *    phone and a browser are known to agree. HKDF is cross-checked against
 *    Node's own implementation, the envelope is checked byte by byte, and
 *    the tamper checks prove the envelope is authenticated.
 *  - **The wire contract.** Every route is driven against the fake server,
 *    so the request building, the error mapping (`ApiError` with status and
 *    code) and the response parsing are all exercised for real. A `2xx` that
 *    is not the promised shape is a **failure**, not an empty transfer.
 *  - **The flows.** The source and the destination halves run end to end
 *    against the fake server, with the real crypto in between.
 *  - **The export and the import.** The policy really filters, a body that
 *    could not be opened is left out and counted, and an imported message
 *    really lands in the local cache.
 */

// ── The fixed interop vector ─────────────────────────────────────────────────
//
// The private scalar is deliberately **not** clamped: RFC 7748 requires the
// clamp, libsignal's curve does not do it, and the vector is what proves the
// phone applies it. Without the clamp the shared secret is a different
// value (`f825d3bc…`) and the phone would disagree with every other
// implementation.
const VECTOR_PRIVATE = hexToBytes(
  '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
);
const VECTOR_PEER = hexToBytes(
  '2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40',
);
const VECTOR_SHARED =
  '8de6568a6a2b2811535af1117e8c59d5dd2723399f30e9dd373a217452a54970';
const VECTOR_TRANSFER_ID = 'tr_interop_vector_001';
const VECTOR_AES_KEY =
  '9e61f95790ed3766198113e56cd74dd2f24d3b299e120e6f52af7285e1107dba';
const VECTOR_AUTH_KEY =
  '616e84704c0e0d151fb2b2cc1ab1f973f98f469b7a63cb4e77420b69770683f3';

function hexToBytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';
const ALICE_DEVICE = 7;
const BOB_DEVICE = 9;

const hex = (value: Uint8Array) => bytesToHex(value);
const b64 = (value: Uint8Array) => bytesToBase64(value);

/** A batch payload with one readable message. */
function samplePayload(batchSeq = 0, totalBatches = 1): TransferBatchPayload {
  return {
    batch_seq: batchSeq,
    total_batches: totalBatches,
    messages: [
      {
        message_id: 'msg_1',
        chat_id: 'chat_direct_1',
        sender_id: ALICE,
        type: 'TEXT',
        content: 'Hello from the old phone',
        timestamp: '2026-12-05T09:00:00.000Z',
        reply_to: null,
        forwarded_from: null,
      },
    ],
  };
}

/** A server row for one message of a chat's history. */
function serverMessage(
  id: string,
  chatId: string,
  content: string,
  createdAt = '2026-12-05T09:00:00.000Z',
) {
  return {
    id,
    chat_id: chatId,
    sender_id: ALICE,
    type: 'TEXT',
    content_text: content,
    is_deleted: false,
    is_edited: false,
    is_pinned: false,
    status: 'READ',
    created_at: createdAt,
    updated_at: createdAt,
    reply_to_message_id: null,
    forwardedFrom: null,
    ciphertext_payload: null,
  };
}

/** The status object the server answers a status route with. */
function statusObject(overrides: Record<string, unknown> = {}) {
  return {
    transferId: 'tr_1',
    status: 'approved',
    isSource: true,
    isDest: false,
    sourceUserId: ALICE,
    sourceDeviceId: ALICE_DEVICE,
    destUserId: BOB,
    destDeviceId: BOB_DEVICE,
    createdAt: '2026-12-05 09:00:00',
    approvedAt: '2026-12-05 09:01:00',
    expiresAt: '2099-12-05 10:00:00',
    cancelledAt: null,
    sourceEphemeralPubKey: 'cHVi',
    destEphemeralPubKey: null,
    sourceChallengeSignature: 'c2ln',
    session: { status: 'active', totalBatches: 1 },
    batches: [],
    ...overrides,
  };
}

// ── The cryptography ─────────────────────────────────────────────────────────

describe('history-transfer ephemeral key agreement', () => {
  it('generates a raw 32-byte public key and a 32-byte private key', async () => {
    const pair = await generateTransferEphemeralKeyPair();

    expect(pair.publicKey).toBeInstanceOf(Uint8Array);
    expect(pair.publicKey.length).toBe(32);
    expect(pair.privateKey.length).toBe(32);
  });

  it('derives the same shared secret on both sides', async () => {
    const source = await generateTransferEphemeralKeyPair();
    const destination = await generateTransferEphemeralKeyPair();

    const fromSource = await computeTransferSharedSecret(
      source.privateKey,
      destination.publicKey,
    );
    const fromDestination = await computeTransferSharedSecret(
      destination.privateKey,
      source.publicKey,
    );

    expect(fromSource.length).toBe(32);
    expect(b64(fromSource)).toBe(b64(fromDestination));
  });

  it('derives a different shared secret for a different peer key', async () => {
    const source = await generateTransferEphemeralKeyPair();
    const peer = await generateTransferEphemeralKeyPair();
    const stranger = await generateTransferEphemeralKeyPair();

    const withPeer = await computeTransferSharedSecret(source.privateKey, peer.publicKey);
    const withStranger = await computeTransferSharedSecret(
      source.privateKey,
      stranger.publicKey,
    );

    expect(b64(withPeer)).not.toBe(b64(withStranger));
  });

  it('agrees with the fixed vector on the raw X25519 agreement', async () => {
    const shared = await computeTransferSharedSecret(VECTOR_PRIVATE, VECTOR_PEER);

    expect(hex(shared)).toBe(VECTOR_SHARED);
  });

  it('clamps the private scalar, as RFC 7748 requires', async () => {
    // The same secret, whether the caller hands in a clamped scalar or not:
    // the agreement must not depend on the caller remembering to do it.
    const clamped = new Uint8Array(VECTOR_PRIVATE);
    clamped[0] &= 248;
    clamped[31] &= 127;
    clamped[31] |= 64;

    const fromRaw = await computeTransferSharedSecret(VECTOR_PRIVATE, VECTOR_PEER);
    const fromClamped = await computeTransferSharedSecret(clamped, VECTOR_PEER);

    expect(hex(fromRaw)).toBe(VECTOR_SHARED);
    expect(hex(fromClamped)).toBe(VECTOR_SHARED);
  });

  it('refuses a private scalar that is not 32 bytes', async () => {
    await expect(
      computeTransferSharedSecret(new Uint8Array(31), VECTOR_PEER),
    ).rejects.toThrow(/Unexpected ephemeral private key length/);
  });
});

describe('history-transfer key derivation', () => {
  it('matches HKDF-SHA256 over the same inputs', async () => {
    // The expected value comes from Node's HKDF, not from the phone's
    // `@noble` implementation: two implementations of the same RFC have to
    // agree.
    const shared = hexToBytes(
      'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    );
    const transferId = 'tr_vector_001';

    const expected = hkdfSync(
      'sha256',
      Buffer.from(shared),
      Buffer.from(transferId, 'utf8'),
      Buffer.from(TRANSFER_KEY_INFO, 'utf8'),
      64,
    );
    const actual = await deriveTransferKey(transferId, shared);

    expect(actual.length).toBe(64);
    expect(hex(actual)).toBe(Buffer.from(expected).toString('hex'));
  });

  it('matches the shared interop vector of the phone, the browser and the server', async () => {
    // A fixed vector that pins the whole agreement, so a phone and a browser
    // are known to derive the same key from the same material.
    const shared = hexToBytes(VECTOR_SHARED);
    const expectedKey = VECTOR_AES_KEY + VECTOR_AUTH_KEY;

    const key = await deriveTransferKey(VECTOR_TRANSFER_ID, shared);

    expect(hex(key)).toBe(expectedKey);
    // The first half is the AES key, the second half the authentication
    // key — the split is part of the contract.
    expect(hex(key.slice(0, 32))).toBe(VECTOR_AES_KEY);
    expect(hex(key.slice(32))).toBe(VECTOR_AUTH_KEY);
    // The two halves are pinned at both ends, so a transposition cannot
    // slip through.
    expect(hex(key.slice(0, 32)).startsWith('9e61f957')).toBe(true);
    expect(hex(key.slice(0, 32)).endsWith('07dba')).toBe(true);
    expect(hex(key.slice(32)).startsWith('616e8470')).toBe(true);
    expect(hex(key.slice(32)).endsWith('83f3')).toBe(true);
  });

  it('binds the key to the transfer id', async () => {
    const shared = hexToBytes(VECTOR_SHARED);

    const first = await deriveTransferKey('tr_one', shared);
    const second = await deriveTransferKey('tr_two', shared);

    expect(b64(first)).not.toBe(b64(second));
  });

  it('gives both sides of a transfer the same key', async () => {
    const source = await generateTransferEphemeralKeyPair();
    const destination = await generateTransferEphemeralKeyPair();
    const transferId = 'tr_both_sides';

    const sourceKey = await deriveTransferKey(
      transferId,
      await computeTransferSharedSecret(source.privateKey, destination.publicKey),
    );
    const destinationKey = await deriveTransferKey(
      transferId,
      await computeTransferSharedSecret(destination.privateKey, source.publicKey),
    );

    expect(b64(sourceKey)).toBe(b64(destinationKey));
  });
});

describe('history-transfer batch envelope', () => {
  it('seals a batch and opens it again', async () => {
    const key = await deriveTransferKey('tr_round_trip', hexToBytes(VECTOR_SHARED));
    const payload = samplePayload();

    const envelope = await encryptTransferBatch('tr_round_trip', 0, payload, key);
    const opened = await decryptTransferBatch(envelope, 'tr_round_trip', 0, key);

    expect(opened).toEqual(payload);
  });

  it('carries total_batches inside the encrypted plaintext', async () => {
    const key = await deriveTransferKey('tr_total', hexToBytes(VECTOR_SHARED));
    const payload = samplePayload(0, 3);

    const envelope = await encryptTransferBatch('tr_total', 0, payload, key);
    const opened = await decryptTransferBatch(envelope, 'tr_total', 0, key);

    // The count is read from the batch itself, not from the server's
    // bookkeeping, so it has to survive the round trip.
    expect(opened.total_batches).toBe(3);
    expect(opened.batch_seq).toBe(0);
  });

  it('produces an envelope of IV || ciphertext || tag', async () => {
    const key = await deriveTransferKey('tr_shape', hexToBytes(VECTOR_SHARED));
    const payload = samplePayload();

    const envelope = await encryptTransferBatch('tr_shape', 0, payload, key);
    const bytes = base64ToBytes(envelope);
    const plaintextLength = new TextEncoder().encode(JSON.stringify(payload)).length;

    expect(bytes.length).toBe(12 + plaintextLength + 16);
  });

  it('uses a fresh IV for every batch', async () => {
    const key = await deriveTransferKey('tr_iv', hexToBytes(VECTOR_SHARED));
    const payload = samplePayload();

    const first = base64ToBytes(await encryptTransferBatch('tr_iv', 0, payload, key));
    const second = base64ToBytes(await encryptTransferBatch('tr_iv', 0, payload, key));

    expect(b64(first.slice(0, 12))).not.toBe(b64(second.slice(0, 12)));
  });

  it('refuses a batch that was sealed for another batch sequence', async () => {
    const key = await deriveTransferKey('tr_seq', hexToBytes(VECTOR_SHARED));

    const envelope = await encryptTransferBatch('tr_seq', 0, samplePayload(), key);

    await expect(decryptTransferBatch(envelope, 'tr_seq', 1, key)).rejects.toThrow(
      /Failed to decrypt/,
    );
  });

  it('refuses a batch that was sealed for another transfer', async () => {
    const key = await deriveTransferKey('tr_a', hexToBytes(VECTOR_SHARED));

    const envelope = await encryptTransferBatch('tr_a', 0, samplePayload(), key);

    await expect(decryptTransferBatch(envelope, 'tr_b', 0, key)).rejects.toThrow(
      /Failed to decrypt/,
    );
  });

  it('refuses a batch opened with the wrong key', async () => {
    const key = await deriveTransferKey('tr_key', hexToBytes(VECTOR_SHARED));
    const otherKey = await deriveTransferKey(
      'tr_key',
      hexToBytes('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'),
    );

    const envelope = await encryptTransferBatch('tr_key', 0, samplePayload(), key);

    await expect(decryptTransferBatch(envelope, 'tr_key', 0, otherKey)).rejects.toThrow(
      /Failed to decrypt/,
    );
  });

  it('refuses a tampered envelope', async () => {
    const key = await deriveTransferKey('tr_tamper', hexToBytes(VECTOR_SHARED));

    const bytes = base64ToBytes(
      await encryptTransferBatch('tr_tamper', 0, samplePayload(), key),
    );
    bytes[bytes.length - 1] ^= 0xff;

    await expect(
      decryptTransferBatch(b64(bytes), 'tr_tamper', 0, key),
    ).rejects.toThrow(/Failed to decrypt/);
  });

  it('refuses a payload whose batch sequence does not match', async () => {
    const key = await deriveTransferKey('tr_mismatch', hexToBytes(VECTOR_SHARED));
    const payload = { ...samplePayload(), batch_seq: 4 };

    // The envelope is sealed with sequence 0 in the additional data but
    // carries sequence 4 inside: the additional data cannot catch it, so the
    // payload check has to.
    const envelope = await encryptTransferBatch('tr_mismatch', 0, payload, key);

    await expect(decryptTransferBatch(envelope, 'tr_mismatch', 0, key)).rejects.toThrow(
      /Batch sequence mismatch/,
    );
  });
});

describe('history-transfer challenge signature', () => {
  it('signs the challenge with the identity key and verifies it', async () => {
    const libsignal = await loadLibsignal();
    const identity = await libsignal.KeyHelper.generateIdentityKeyPair();
    const challenge = new Uint8Array(32).fill(0x42);

    const signature = await signTransferChallenge(identity.privKey, challenge);
    expect(signature.length).toBe(64);

    await expect(
      verifyTransferChallengeSignature(identity.pubKey, challenge, signature),
    ).resolves.toBe(true);
  });

  it('refuses a signature that was made for another challenge', async () => {
    const libsignal = await loadLibsignal();
    const identity = await libsignal.KeyHelper.generateIdentityKeyPair();
    const challenge = new Uint8Array(32).fill(0x42);
    const otherChallenge = new Uint8Array(32).fill(0x99);

    const signature = await signTransferChallenge(identity.privKey, otherChallenge);

    await expect(
      verifyTransferChallengeSignature(identity.pubKey, challenge, signature),
    ).resolves.toBe(false);
  });

  it('refuses a signature made with another identity key', async () => {
    const libsignal = await loadLibsignal();
    const identity = await libsignal.KeyHelper.generateIdentityKeyPair();
    const stranger = await libsignal.KeyHelper.generateIdentityKeyPair();
    const challenge = new Uint8Array(32).fill(0x42);

    const signature = await signTransferChallenge(stranger.privKey, challenge);

    await expect(
      verifyTransferChallengeSignature(identity.pubKey, challenge, signature),
    ).resolves.toBe(false);
  });

  it('refuses a signature with a flipped bit', async () => {
    const libsignal = await loadLibsignal();
    const identity = await libsignal.KeyHelper.generateIdentityKeyPair();
    const challenge = new Uint8Array(32).fill(0x42);

    const signature = await signTransferChallenge(identity.privKey, challenge);
    signature[0] ^= 0x01;

    await expect(
      verifyTransferChallengeSignature(identity.pubKey, challenge, signature),
    ).resolves.toBe(false);
  });
});

// ── The wire contract ────────────────────────────────────────────────────────

describe('history-transfer routes', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    resetAsyncStorage();
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  it('opens a transfer with the source\'s ephemeral public key', async () => {
    server.reply('POST', '/history-transfer/initiate', 200, {
      transferId: 'tr_1',
      challenge: 'Y2hhbGxlbmdl',
      sourceEphemeralPubKey: 'cHVi',
      expiresAt: '2026-12-05T10:00:00.000Z',
    });

    const result = await HistoryTransferService.initiate({
      sourceDeviceId: ALICE_DEVICE,
      destDeviceId: BOB_DEVICE,
      destUserId: BOB,
      policy: { include_groups: true, include_direct: true, date_range: null },
      sourceEphemeralPubKey: 'cHVi',
    });

    expect(result.transferId).toBe('tr_1');
    expect(result.challenge).toBe('Y2hhbGxlbmdl');
    expect(result.sourceEphemeralPubKey).toBe('cHVi');
    expect(result.expiresAt).toBe('2026-12-05T10:00:00.000Z');

    const request = server.requestsFor('POST', '/history-transfer/initiate')[0];
    expect(request.body.sourceDeviceId).toBe(ALICE_DEVICE);
    expect(request.body.destDeviceId).toBe(BOB_DEVICE);
    expect(request.body.destUserId).toBe(BOB);
    expect(request.body.sourceEphemeralPubKey).toBe('cHVi');
    expect(request.body.policy).toEqual({
      include_groups: true,
      include_direct: true,
      date_range: null,
    });
  });

  it('refuses an initiation answer that is not the promised shape', async () => {
    server.reply('POST', '/history-transfer/initiate', 200, {
      transferId: 'tr_1',
      challenge: 'Y2hhbGxlbmdl',
      // `sourceEphemeralPubKey` is missing — the source could not derive
      // the transfer key without it.
    });

    await expect(
      HistoryTransferService.initiate({
        sourceDeviceId: ALICE_DEVICE,
        destDeviceId: BOB_DEVICE,
        destUserId: BOB,
        policy: { include_groups: true, include_direct: true, date_range: null },
        sourceEphemeralPubKey: 'cHVi',
      }),
    ).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('signs the challenge', async () => {
    server.reply('POST', '/history-transfer/sign', 200, { success: true });

    await HistoryTransferService.signChallenge('tr_1', 'c2ln');

    const request = server.requestsFor('POST', '/history-transfer/sign')[0];
    expect(request.body).toEqual({ transferId: 'tr_1', signature: 'c2ln' });
  });

  it('approves a transfer with the destination\'s ephemeral public key', async () => {
    server.reply('POST', '/history-transfer/authorize', 200, { success: true });

    await HistoryTransferService.authorize('tr_1', 'c2ln', 'ZGVzdA==');

    const request = server.requestsFor('POST', '/history-transfer/authorize')[0];
    expect(request.body).toEqual({
      transferId: 'tr_1',
      signature: 'c2ln',
      destEphemeralPubKey: 'ZGVzdA==',
    });
  });

  it('refuses a success answer that is not a success', async () => {
    server.reply('POST', '/history-transfer/sign', 200, { success: false });

    await expect(
      HistoryTransferService.signChallenge('tr_1', 'c2ln'),
    ).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('reads the status of a transfer', async () => {
    server.reply(
      'GET',
      '/history-transfer/status/tr_1',
      200,
      statusObject({
        sourceChallengeSignature: 'c2ln',
        session: { status: 'active', totalBatches: 2 },
        batches: [
          {
            batchSeq: 0,
            status: 'acknowledged',
            messageCount: 100,
            byteSize: 4096,
            sentAt: '2026-12-05 09:02:00',
            ackedAt: '2026-12-05 09:03:00',
          },
        ],
      }),
    );

    const status = await HistoryTransferService.getStatus('tr_1');

    expect(status.status).toBe('approved');
    expect(status.isSource).toBe(true);
    expect(status.isDest).toBe(false);
    expect(status.sourceChallengeSignature).toBe('c2ln');
    expect(status.session).toEqual({ status: 'active', totalBatches: 2 });
    expect(status.batches).toHaveLength(1);
    expect(status.batches[0].status).toBe('acknowledged');
  });

  it('refuses a status answer whose batch list is not a list', async () => {
    server.reply(
      'GET',
      '/history-transfer/status/tr_1',
      200,
      statusObject({ batches: 'none' }),
    );

    await expect(HistoryTransferService.getStatus('tr_1')).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('lists the batches of a transfer', async () => {
    server.reply('GET', '/history-transfer/batches/tr_1', 200, {
      batches: [
        {
          batchSeq: 0,
          status: 'pending',
          messageCount: 100,
          byteSize: 4096,
          sentAt: '2026-12-05 09:02:00',
          ackedAt: null,
        },
      ],
      totalBatches: 3,
    });

    const result = await HistoryTransferService.getBatches('tr_1');

    expect(result.totalBatches).toBe(3);
    expect(result.batches[0].batchSeq).toBe(0);
    expect(result.batches[0].status).toBe('pending');
  });

  it('reads one sealed batch', async () => {
    server.reply('GET', '/history-transfer/batch/tr_1/0', 200, {
      batchSeq: 0,
      envelope: 'ZW52ZWxvcGU=',
      messageCount: 100,
      byteSize: 4096,
      status: 'pending',
    });

    const batch = await HistoryTransferService.getBatch('tr_1', 0);

    expect(batch.envelope).toBe('ZW52ZWxvcGU=');
    expect(batch.messageCount).toBe(100);
    expect(batch.byteSize).toBe(4096);
  });

  it('refuses a batch answer that is not the promised shape', async () => {
    server.reply('GET', '/history-transfer/batch/tr_1/0', 200, {
      batchSeq: 0,
      // The envelope is missing — there is nothing to open.
      messageCount: 100,
      byteSize: 4096,
      status: 'pending',
    });

    await expect(HistoryTransferService.getBatch('tr_1', 0)).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('relays a sealed batch', async () => {
    server.reply('POST', '/history-transfer/batch/tr_1', 200, { success: true });

    await HistoryTransferService.sendBatch('tr_1', 0, 'ZW52ZWxvcGU=', 100, 2);

    const request = server.requestsFor('POST', '/history-transfer/batch/tr_1')[0];
    expect(request.body).toEqual({
      batchSeq: 0,
      envelope: 'ZW52ZWxvcGU=',
      messageCount: 100,
      totalBatches: 2,
    });
  });

  it('acknowledges a batch', async () => {
    server.reply('POST', '/history-transfer/ack/tr_1', 200, { success: true });

    await HistoryTransferService.acknowledgeBatch('tr_1', 0, true);

    const request = server.requestsFor('POST', '/history-transfer/ack/tr_1')[0];
    expect(request.body).toEqual({ batchSeq: 0, success: true });
  });

  it('cancels and completes a transfer', async () => {
    server.reply('POST', '/history-transfer/cancel/tr_1', 200, { success: true });
    server.reply('POST', '/history-transfer/complete/tr_1', 200, { success: true });

    await HistoryTransferService.cancel('tr_1');
    await HistoryTransferService.complete('tr_1');

    expect(server.requestsFor('POST', '/history-transfer/cancel/tr_1')).toHaveLength(1);
    expect(server.requestsFor('POST', '/history-transfer/complete/tr_1')).toHaveLength(1);
  });

  it('lists the transfers of the account', async () => {
    server.reply('GET', '/history-transfer/list', 200, {
      transfers: [
        {
          transferId: 'tr_1',
          role: 'source',
          status: 'pending',
          partnerUserId: BOB,
          partnerDeviceId: BOB_DEVICE,
          createdAt: '2026-12-05 09:00:00',
          progress: { current: 1, total: 3 },
        },
      ],
    });

    const transfers = await HistoryTransferService.list();

    expect(transfers).toHaveLength(1);
    expect(transfers[0].transferId).toBe('tr_1');
    expect(transfers[0].role).toBe('source');
    expect(transfers[0].partnerUserId).toBe(BOB);
    expect(transfers[0].progress).toEqual({ current: 1, total: 3 });
  });

  it('shows the server\'s own refusal, verbatim', async () => {
    server.reply('POST', '/history-transfer/batch/tr_1', 400, {
      error: 'Only the source device can send batches',
      code: 'TRANSFER_009',
    });

    await expect(
      HistoryTransferService.sendBatch('tr_1', 0, 'ZW52ZWxvcGU=', 100, 1),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Only the source device can send batches',
      code: 'TRANSFER_009',
    });
  });
});

// ── The pairing code ─────────────────────────────────────────────────────────

describe('the history-transfer pairing code', () => {
  it('is written in camelCase', () => {
    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: 'Y2hhbGxlbmdl',
      sourceEphemeralPubKey: 'cHVi',
      sourceUserId: ALICE,
      sourceDeviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      expiresAt: '2026-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: false, date_range: null },
    });

    const parsed = JSON.parse(code);
    expect(parsed.type).toBe('history_transfer_auth');
    expect(parsed.version).toBe(1);
    expect(parsed.transferId).toBe('tr_1');
    expect(parsed.sourceEphemeralPubKey).toBe('cHVi');
    expect(parsed.sourceUserId).toBe(ALICE);
    expect(parsed.sourceDeviceId).toBe(ALICE_DEVICE);
    expect(parsed.destUserId).toBe(BOB);
    expect(parsed.destDeviceId).toBe(BOB_DEVICE);
    expect(parsed.policy.include_direct).toBe(false);
  });

  it('round-trips through the parser unchanged', () => {
    const fields = {
      transferId: 'tr_1',
      challenge: 'Y2hhbGxlbmdl',
      sourceEphemeralPubKey: 'cHVi',
      sourceUserId: ALICE,
      sourceDeviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      expiresAt: '2026-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    } as const;

    const parsed = parseTransferAuthPayload(buildTransferAuthPayload(fields));

    expect(parsed.type).toBe('history_transfer_auth');
    expect(parsed.version).toBe(1);
    expect(parsed.transferId).toBe(fields.transferId);
    expect(parsed.challenge).toBe(fields.challenge);
    expect(parsed.sourceEphemeralPubKey).toBe(fields.sourceEphemeralPubKey);
    expect(parsed.sourceUserId).toBe(fields.sourceUserId);
    expect(parsed.sourceDeviceId).toBe(fields.sourceDeviceId);
    expect(parsed.destUserId).toBe(fields.destUserId);
    expect(parsed.destDeviceId).toBe(fields.destDeviceId);
    expect(parsed.expiresAt).toBe(fields.expiresAt);
    expect(parsed.policy).toEqual(fields.policy);
  });

  it('reads the legacy snake_case code back', () => {
    const parsed = parseTransferAuthPayload(
      JSON.stringify({
        type: 'history_transfer_auth',
        version: 1,
        transfer_id: 'tr_legacy',
        challenge: 'Y2hhbGxlbmdl',
        source_ephemeral_pubkey: 'cHVi',
        source_user_id: ALICE,
        source_device_id: ALICE_DEVICE,
        dest_user_id: BOB,
        dest_device_id: BOB_DEVICE,
        expires_at: '2026-12-05T10:00:00.000Z',
      }),
    );

    expect(parsed.transferId).toBe('tr_legacy');
    expect(parsed.sourceEphemeralPubKey).toBe('cHVi');
    expect(parsed.sourceUserId).toBe(ALICE);
    expect(parsed.sourceDeviceId).toBe(ALICE_DEVICE);
    expect(parsed.destUserId).toBe(BOB);
    expect(parsed.destDeviceId).toBe(BOB_DEVICE);
  });

  it('refuses a blob that is not a transfer code', () => {
    expect(() => parseTransferAuthPayload('not json at all')).toThrow(
      /could not be read/,
    );
    expect(() => parseTransferAuthPayload('{"type":"something_else"}')).toThrow(
      /could not be read/,
    );
  });

  it('refuses an incomplete code', () => {
    expect(() =>
      parseTransferAuthPayload(
        JSON.stringify({ type: 'history_transfer_auth', transferId: 'tr_1' }),
      ),
    ).toThrow(/incomplete/);
  });

  it('shows the same fingerprint on both devices', async () => {
    const fingerprint = await computeTransferFingerprint('tr_1', 'Y2hhbGxlbmdl');

    expect(fingerprint.split(' ')).toHaveLength(10);
    for (const group of fingerprint.split(' ')) {
      expect(group).toMatch(/^\d{5}$/);
    }
    expect(await computeTransferFingerprint('tr_1', 'Y2hhbGxlbmdl')).toBe(
      fingerprint,
    );
  });
});

// ── The source half ──────────────────────────────────────────────────────────

describe('the history-transfer source flow', () => {
  let server: FakeServer;

  beforeEach(async () => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    resetAsyncStorage();

    // The source needs an Ed25519 identity key to sign the challenge with.
    const libsignal = await loadLibsignal();
    const identity = await libsignal.KeyHelper.generateIdentityKeyPair();
    await SignalStore.putIdentityKeyPair(ALICE, ALICE_DEVICE, identity);
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  /** The routes a source run needs; the caller may override them. */
  function serveSourceRoutes(
    overrides: {
      challenge?: Uint8Array;
      destEphemeralPubKey?: string;
      transferId?: string;
    } = {},
  ) {
    const transferId = overrides.transferId ?? 'tr_1';
    const challenge = overrides.challenge ?? new Uint8Array(32).fill(3);
    const destination = new Uint8Array(32).fill(4);

    server.on('POST', '/history-transfer/initiate', (request) => ({
      status: 200,
      body: {
        transferId,
        challenge: b64(challenge),
        sourceEphemeralPubKey: request.body.sourceEphemeralPubKey,
        expiresAt: '2099-12-05T10:00:00.000Z',
      },
    }));
    server.reply('POST', '/history-transfer/sign', 200, { success: true });
    server.on('GET', `/history-transfer/status/${transferId}`, () => ({
      status: 200,
      body: statusObject({
        transferId,
        status: 'approved',
        destEphemeralPubKey:
          overrides.destEphemeralPubKey ?? b64(destination),
      }),
    }));
    server.reply('POST', `/history-transfer/batch/${transferId}`, 200, {
      success: true,
    });
    server.reply('GET', `/history-transfer/batches/${transferId}`, 200, {
      batches: [
        {
          batchSeq: 0,
          status: 'acknowledged',
          messageCount: 1,
          byteSize: 128,
          sentAt: '2026-12-05 09:02:00',
          ackedAt: '2026-12-05 09:03:00',
        },
      ],
      totalBatches: 1,
    });
    server.reply('POST', `/history-transfer/complete/${transferId}`, 200, {
      success: true,
    });

    return { challenge, destination, transferId };
  }

  /** One chat with one readable message. */
  function serveOneChat(chatId = 'chat_direct_1') {
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats: [
        {
          id: chatId,
          type: 'DIRECT',
          is_e2ee: true,
          created_at: '2026-12-01 00:00:00',
          updated_at: '2026-12-01 00:00:00',
          peer_user: { id: BOB, username: 'bob', display_name: 'Bob' },
        },
      ],
    });
    server.reply(`GET`, `/chats/${chatId}/messages?limit=50`, 200, {
      messages: [serverMessage('msg_1', chatId, 'Hello from the old phone')],
      has_more: false,
      next_cursor: null,
    });
  }

  it('publishes the ephemeral key the client generated', async () => {
    serveSourceRoutes();
    serveOneChat();

    await HistoryTransferService.runAsSource({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      pollIntervalMs: 1,
    });

    const request = server.requestsFor('POST', '/history-transfer/initiate')[0];
    // The published key is the raw 32-byte public half — libsignal's version
    // byte is not part of the protocol.
    expect(base64ToBytes(request.body.sourceEphemeralPubKey).length).toBe(32);
  });

  it('keeps the private half of the ephemeral key off the wire', async () => {
    serveSourceRoutes();
    serveOneChat();

    await HistoryTransferService.runAsSource({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      pollIntervalMs: 1,
    });

    // The initiate request carries exactly the fields the protocol defines —
    // there is nowhere for a private key to hide.
    const request = server.requestsFor('POST', '/history-transfer/initiate')[0];
    expect(Object.keys(request.body).sort()).toEqual([
      'destDeviceId',
      'destUserId',
      'policy',
      'sourceDeviceId',
      'sourceEphemeralPubKey',
    ]);

    // And no request of the whole run carries a private key under any name.
    for (const sent of server.requests) {
      const text = JSON.stringify(sent.body ?? {});
      expect(text).not.toMatch(/private/i);
      expect(text).not.toMatch(/priv_key|privKey/i);
    }
  });

  it('stores the transfer under the id the server chose', async () => {
    serveSourceRoutes({ transferId: 'tr_server_chosen' });
    serveOneChat();

    const summary = await HistoryTransferService.runAsSource({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      pollIntervalMs: 1,
    });

    expect(summary.transferId).toBe('tr_server_chosen');
    const record = await OfflineStorageService.getHistoryTransfer('tr_server_chosen');
    expect(record).toBeTruthy();
    expect(record?.role).toBe('source');
    expect(record?.partnerUserId).toBe(BOB);
  });

  it('signs the server\'s challenge with the identity key', async () => {
    const { challenge } = serveSourceRoutes();
    serveOneChat();

    await HistoryTransferService.runAsSource({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      pollIntervalMs: 1,
    });

    const signRequest = server.requestsFor('POST', '/history-transfer/sign')[0];
    expect(signRequest.body.transferId).toBe('tr_1');
    expect(signRequest.body.signature).toBeTruthy();

    const identity = await SignalStore.getIdentityKeyPair(ALICE, ALICE_DEVICE);
    await expect(
      verifyTransferChallengeSignature(
        identity!.pubKey,
        challenge,
        base64ToBytes(signRequest.body.signature),
      ),
    ).resolves.toBe(true);
  });

  it('opens the transfer, seals the history and closes it', async () => {
    const { challenge } = serveSourceRoutes();
    serveOneChat();

    const sealed: string[] = [];
    server.on('POST', '/history-transfer/batch/tr_1', (request) => {
      sealed.push(request.body.envelope);
      return { status: 200, body: { success: true } };
    });
    server.reply('GET', '/history-transfer/batches/tr_1', 200, {
      batches: [
        {
          batchSeq: 0,
          status: 'acknowledged',
          messageCount: 1,
          byteSize: 128,
          sentAt: '2026-12-05 09:02:00',
          ackedAt: '2026-12-05 09:03:00',
        },
      ],
      totalBatches: 1,
    });

    const codes: string[] = [];
    const summary = await HistoryTransferService.runAsSource({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      onCode: (code) => codes.push(code),
      pollIntervalMs: 1,
    });

    expect(summary.transferId).toBe('tr_1');
    expect(summary.totalBatches).toBe(1);
    expect(summary.messageCount).toBe(1);
    expect(summary.skipped).toBe(0);
    expect(summary.completed).toBe(true);

    // The pairing code was handed over and carries what the destination
    // needs.
    expect(codes).toHaveLength(1);
    const payload = parseTransferAuthPayload(codes[0]);
    expect(payload.transferId).toBe('tr_1');
    expect(payload.challenge).toBe(b64(challenge));
    expect(payload.sourceUserId).toBe(ALICE);
    expect(payload.destUserId).toBe(BOB);
    expect(payload.destDeviceId).toBe(BOB_DEVICE);

    // The history really was sealed — the envelope is not the plaintext.
    expect(sealed).toHaveLength(1);
    expect(sealed[0]).not.toContain('Hello from the old phone');
    expect(base64ToBytes(sealed[0]).length).toBeGreaterThan(12 + 16);

    // And the transfer was closed on the server.
    expect(server.requestsFor('POST', '/history-transfer/complete/tr_1')).toHaveLength(1);
  });

  it('waits for the destination\'s acknowledgement before it closes', async () => {
    serveSourceRoutes();
    serveOneChat();
    server.reply('POST', '/history-transfer/batch/tr_1', 200, { success: true });

    // The batch is pending on the first poll and acknowledged on the second:
    // the source must not close the transfer before the acknowledgement.
    let polls = 0;
    server.on('GET', '/history-transfer/batches/tr_1', () => {
      polls += 1;
      return {
        status: 200,
        body: {
          batches: [
            {
              batchSeq: 0,
              status: polls >= 2 ? 'acknowledged' : 'pending',
              messageCount: 1,
              byteSize: 128,
              sentAt: '2026-12-05 09:02:00',
              ackedAt: polls >= 2 ? '2026-12-05 09:03:00' : null,
            },
          ],
          totalBatches: 1,
        },
      };
    });

    const summary = await HistoryTransferService.runAsSource({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      pollIntervalMs: 1,
    });

    expect(summary.completed).toBe(true);
    expect(polls).toBeGreaterThanOrEqual(2);
  });

  it('leaves a body it cannot open out of the transfer and counts it', async () => {
    serveSourceRoutes();
    serveOneChat();
    server.reply('POST', '/history-transfer/batch/tr_1', 200, { success: true });
    server.reply('GET', '/history-transfer/batches/tr_1', 200, {
      batches: [
        {
          batchSeq: 0,
          status: 'acknowledged',
          messageCount: 1,
          byteSize: 128,
          sentAt: '2026-12-05 09:02:00',
          ackedAt: '2026-12-05 09:03:00',
        },
      ],
      totalBatches: 1,
    });

    // The second body is still a placeholder — it must not travel as if it
    // were a real one.
    server.reply('GET', '/chats/chat_direct_1/messages?limit=50', 200, {
      messages: [
        serverMessage('msg_1', 'chat_direct_1', 'Readable'),
        serverMessage(
          'msg_2',
          'chat_direct_1',
          '[Encrypted message — key unavailable]',
          '2026-12-05T09:01:00.000Z',
        ),
      ],
      has_more: false,
      next_cursor: null,
    });

    const summary = await HistoryTransferService.runAsSource({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      destUserId: BOB,
      destDeviceId: BOB_DEVICE,
      pollIntervalMs: 1,
    });

    expect(summary.messageCount).toBe(1);
    expect(summary.skipped).toBe(1);
  });
});

// ── The export ───────────────────────────────────────────────────────────────

describe('the history-transfer export', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    resetAsyncStorage();
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  const directChat = {
    id: 'chat_direct_1',
    type: 'DIRECT',
    is_e2ee: true,
    created_at: '2026-12-01 00:00:00',
    updated_at: '2026-12-01 00:00:00',
    peer_user: { id: BOB, username: 'bob', display_name: 'Bob' },
  };
  const groupChat = {
    id: 'chat_group_1',
    type: 'GROUP',
    is_e2ee: true,
    created_at: '2026-12-01 00:00:00',
    updated_at: '2026-12-01 00:00:00',
    peer_user: null,
  };

  function serveChats(chats: unknown[]) {
    server.reply('GET', '/chats?limit=100&offset=0', 200, { chats });
  }

  function serveMessages(chatId: string, messages: unknown[]) {
    server.reply(`GET`, `/chats/${chatId}/messages?limit=50`, 200, {
      messages,
      has_more: false,
      next_cursor: null,
    });
  }

  it('exports the conversations the policy asks for', async () => {
    serveChats([directChat, groupChat]);
    serveMessages('chat_direct_1', [
      serverMessage('m1', 'chat_direct_1', 'first direct message'),
      serverMessage('m2', 'chat_direct_1', 'second direct message'),
    ]);
    serveMessages('chat_group_1', [
      serverMessage('m3', 'chat_group_1', 'a group message this device can read'),
    ]);

    const directOnly = await HistoryTransferService.exportHistory(ALICE, ALICE_DEVICE, {
      include_groups: false,
      include_direct: true,
      date_range: null,
    });

    expect(directOnly.batches.length).toBe(1);
    expect(directOnly.batches[0].messages.length).toBe(2);
    expect(directOnly.batches[0].messages.map((m) => m.content)).toEqual([
      'first direct message',
      'second direct message',
    ]);
  });

  it('leaves a conversation out when the policy excludes it', async () => {
    serveChats([directChat, groupChat]);
    serveMessages('chat_direct_1', [
      serverMessage('m1', 'chat_direct_1', 'first direct message'),
    ]);
    serveMessages('chat_group_1', [
      serverMessage('m3', 'chat_group_1', 'a group message this device can read'),
    ]);

    const groupsOnly = await HistoryTransferService.exportHistory(ALICE, ALICE_DEVICE, {
      include_groups: true,
      include_direct: false,
      date_range: null,
    });

    const chatIds = groupsOnly.batches.flatMap((b) => b.messages.map((m) => m.chat_id));
    expect(chatIds).not.toContain('chat_direct_1');
    expect(chatIds).toContain('chat_group_1');
  });

  it('leaves out a message whose body is still a placeholder, and counts it', async () => {
    serveChats([directChat, groupChat]);
    serveMessages('chat_direct_1', [
      serverMessage('m1', 'chat_direct_1', 'first direct message'),
    ]);
    serveMessages('chat_group_1', [
      serverMessage('m3', 'chat_group_1', 'a group message this device can read'),
      serverMessage('m4', 'chat_group_1', '[Encrypted message — key unavailable]'),
      serverMessage('m5', 'chat_group_1', '[Unable to decrypt this message]'),
      serverMessage('m6', 'chat_group_1', '[Untrusted identity — no public key]'),
      serverMessage('m7', 'chat_group_1', '[No envelope for this device]'),
    ]);

    const all = await HistoryTransferService.exportHistory(ALICE, ALICE_DEVICE, {
      include_groups: true,
      include_direct: true,
      date_range: null,
    });

    const contents = all.batches.flatMap((b) => b.messages.map((m) => m.content));
    expect(contents).toContain('a group message this device can read');
    expect(contents).not.toContain('[Encrypted message — key unavailable]');
    expect(contents).not.toContain('[Unable to decrypt this message]');
    expect(contents).not.toContain('[Untrusted identity — no public key]');
    expect(contents).not.toContain('[No envelope for this device]');
    // The placeholders are counted, so the person is told what was left out.
    expect(all.skipped).toBe(4);
  });

  it('honours the date range', async () => {
    serveChats([directChat]);
    serveMessages('chat_direct_1', [
      serverMessage(
        'm1',
        'chat_direct_1',
        'old message',
        '2026-01-01T10:00:00.000Z',
      ),
      serverMessage(
        'm2',
        'chat_direct_1',
        'new message',
        '2026-12-01T10:00:00.000Z',
      ),
    ]);

    const ranged = await HistoryTransferService.exportHistory(ALICE, ALICE_DEVICE, {
      include_groups: true,
      include_direct: true,
      date_range: { start: '2026-06-01T00:00:00.000Z' },
    });

    const contents = ranged.batches.flatMap((b) => b.messages.map((m) => m.content));
    expect(contents).toContain('new message');
    expect(contents).not.toContain('old message');
  });

  it('splits the export into batches of at most a hundred messages', async () => {
    const many = Array.from({ length: 250 }, (_, i) =>
      serverMessage(
        `m${i}`,
        'chat_direct_1',
        `message ${i}`,
        `2026-12-05T09:${String(i % 60).padStart(2, '0')}:00.000Z`,
      ),
    );
    serveChats([directChat]);

    // The history is served page by page, the way the server serves it: the
    // cursor is the server's own opaque token and is handed back verbatim.
    const pages = 5;
    for (let page = 0; page < pages; page++) {
      const slice = many.slice(page * 50, page * 50 + 50);
      const path =
        page === 0
          ? '/chats/chat_direct_1/messages?limit=50'
          : `/chats/chat_direct_1/messages?limit=50&cursor=c${page}`;
      server.reply('GET', path, 200, {
        messages: slice,
        has_more: page < pages - 1,
        next_cursor: page < pages - 1 ? `c${page + 1}` : null,
      });
    }

    const exported = await HistoryTransferService.exportHistory(ALICE, ALICE_DEVICE, {
      include_groups: true,
      include_direct: true,
      date_range: null,
    });

    expect(exported.batches.length).toBe(3);
    expect(exported.batches.map((b) => b.messages.length)).toEqual([100, 100, 50]);
    // The count travels inside the payload, so the receiver knows how many
    // batches to expect without trusting the server's bookkeeping.
    for (const batch of exported.batches) {
      expect(batch.total_batches).toBe(3);
    }
    expect(exported.batches.map((b) => b.batch_seq)).toEqual([0, 1, 2]);
  });
});

// ── The destination half ─────────────────────────────────────────────────────

describe('the history-transfer destination flow', () => {
  let server: FakeServer;

  beforeEach(async () => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    resetAsyncStorage();

    // The destination approves the transfer with **its own** Ed25519
    // identity key, so this installation needs one.
    const libsignal = await loadLibsignal();
    const identity = await libsignal.KeyHelper.generateIdentityKeyPair();
    await SignalStore.putIdentityKeyPair(ALICE, ALICE_DEVICE, identity);
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  /** The source's Ed25519 identity key and its ephemeral key pair. */
  async function serveSource() {
    const libsignal = await loadLibsignal();
    const sourceIdentity = await libsignal.KeyHelper.generateIdentityKeyPair();
    const source = await generateTransferEphemeralKeyPair();
    const challenge = new Uint8Array(32).fill(11);
    const signature = await signTransferChallenge(sourceIdentity.privKey, challenge);

    server.reply('GET', '/keys/identity/usr_bob_002/9', 200, {
      identity: {
        userId: BOB,
        deviceId: BOB_DEVICE,
        registrationId: 1,
        identityKey: b64(new Uint8Array(sourceIdentity.pubKey)),
      },
    });

    return { sourceIdentity, source, challenge, signature };
  }

  /** The status the destination reads, as the destination sees it. */
  function serveStatus(
    overrides: Record<string, unknown> = {},
    acknowledged = false,
  ) {
    server.on('GET', '/history-transfer/status/tr_1', () => ({
      status: 200,
      body: statusObject({
        isSource: false,
        isDest: true,
        sourceUserId: BOB,
        sourceDeviceId: BOB_DEVICE,
        destUserId: ALICE,
        destDeviceId: ALICE_DEVICE,
        ...overrides,
        batches: [
          {
            batchSeq: 0,
            status: acknowledged ? 'acknowledged' : 'pending',
            messageCount: 1,
            byteSize: 128,
            sentAt: '2026-12-05 09:02:00',
            ackedAt: acknowledged ? '2026-12-05 09:03:00' : null,
          },
        ],
      }),
    }));
  }

  it('authenticates the source locally, approves and receives the batches', async () => {
    const { source, challenge, signature } = await serveSource();

    let envelope = '';
    let acknowledged = false;

    serveStatus({
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceChallengeSignature: b64(signature),
    });
    // The server seals the batch with the key it derives from the source's
    // private half and the destination's public half — which arrives with
    // the approval.
    server.on('POST', '/history-transfer/authorize', async (request) => {
      const shared = await computeTransferSharedSecret(
        source.privateKey,
        base64ToBytes(request.body.destEphemeralPubKey),
      );
      const key = await deriveTransferKey('tr_1', shared);
      envelope = await encryptTransferBatch('tr_1', 0, samplePayload(), key);
      return { status: 200, body: { success: true } };
    });
    server.on('GET', '/history-transfer/batch/tr_1/0', () => ({
      status: 200,
      body: {
        batchSeq: 0,
        envelope,
        messageCount: 1,
        byteSize: 128,
        status: 'pending',
      },
    }));
    server.on('POST', '/history-transfer/ack/tr_1', () => {
      acknowledged = true;
      return { status: 200, body: { success: true } };
    });
    server.reply('POST', '/history-transfer/complete/tr_1', 200, { success: true });

    // The pasted code carries a **wrong** source ephemeral key: the
    // destination must take the server's copy, not the pasted one.
    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: b64(challenge),
      sourceEphemeralPubKey: b64(new Uint8Array(32).fill(0xff)),
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: ALICE,
      destDeviceId: ALICE_DEVICE,
      expiresAt: '2099-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });

    const verified: string[] = [];
    const summary = await HistoryTransferService.runAsDestination({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      code,
      onVerified: (fingerprint) => verified.push(fingerprint),
      pollIntervalMs: 1,
    });

    expect(summary.transferId).toBe('tr_1');
    expect(summary.totalBatches).toBe(1);
    expect(summary.messageCount).toBe(1);
    expect(summary.completed).toBe(true);
    expect(verified).toHaveLength(1);

    // The conversation the messages belong to is reported. The chat list and
    // an open conversation are **server-driven**, so the app has to be told
    // which ones changed — without this the recovered bodies stay invisible
    // behind the placeholder they replaced.
    expect(summary.importedChatIds).toEqual(['chat_direct_1']);

    // The approval carried the destination's ephemeral public key.
    const authorize = server.requestsFor('POST', '/history-transfer/authorize')[0];
    expect(authorize.body.transferId).toBe('tr_1');
    expect(authorize.body.signature).toBeTruthy();
    expect(base64ToBytes(authorize.body.destEphemeralPubKey).length).toBe(32);

    // The batch was acknowledged and the transfer closed.
    expect(acknowledged).toBe(true);
    expect(server.requestsFor('POST', '/history-transfer/ack/tr_1')).toHaveLength(1);
    expect(server.requestsFor('POST', '/history-transfer/complete/tr_1')).toHaveLength(1);

    // The message arrived in the local cache, with its body.
    const cached = await OfflineStorageService.getLocalMessages(
      ALICE,
      'chat_direct_1',
    );
    const bodies = cached.map((row) => row.content_text);
    expect(bodies).toContain('Hello from the old phone');
  });

  /**
   * A transfer with one batch, sealed by the source for the key the
   * destination derives.
   *
   * The pasted code carries a **wrong** source ephemeral key on purpose: the
   * destination must take the server's copy, not the pasted one.
   */
  async function serveOneBatch() {
    const { source, challenge, signature } = await serveSource();

    let envelope = '';

    serveStatus({
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceChallengeSignature: b64(signature),
    });
    // The server seals the batch with the key it derives from the source's
    // private half and the destination's public half — which arrives with
    // the approval.
    server.on('POST', '/history-transfer/authorize', async (request) => {
      const shared = await computeTransferSharedSecret(
        source.privateKey,
        base64ToBytes(request.body.destEphemeralPubKey),
      );
      const key = await deriveTransferKey('tr_1', shared);
      envelope = await encryptTransferBatch('tr_1', 0, samplePayload(), key);
      return { status: 200, body: { success: true } };
    });
    server.on('GET', '/history-transfer/batch/tr_1/0', () => ({
      status: 200,
      body: {
        batchSeq: 0,
        envelope,
        messageCount: 1,
        byteSize: 128,
        status: 'pending',
      },
    }));
    server.on('POST', '/history-transfer/ack/tr_1', () => ({
      status: 200,
      body: { success: true },
    }));
    server.reply('POST', '/history-transfer/complete/tr_1', 200, { success: true });

    return buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: b64(challenge),
      sourceEphemeralPubKey: b64(new Uint8Array(32).fill(0xff)),
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: ALICE,
      destDeviceId: ALICE_DEVICE,
      expiresAt: '2099-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });
  }

  it('imports into a chat that was read before the last sign-out', async () => {
    // The cache refuses a write to a chat that was read before the last
    // sign-out and has not been read since: the body of a message that was
    // being decrypted when the user left must not come back. A **transfer**
    // is a deliberate action in the session that is running now — the user
    // asked for these bodies to land on this device — so the recovered
    // bodies have to be kept anyway.
    OfflineStorageService.markChatRead(ALICE, 'chat_direct_1');
    await OfflineStorageService.clearAll();

    const code = await serveOneBatch();

    const summary = await HistoryTransferService.runAsDestination({
      userId: ALICE,
      deviceId: ALICE_DEVICE,
      code,
      onVerified: () => {},
      pollIntervalMs: 1,
    });

    expect(summary.messageCount).toBe(1);

    const cached = await OfflineStorageService.getLocalMessages(
      ALICE,
      'chat_direct_1',
    );
    expect(cached.map((row) => row.content_text)).toContain(
      'Hello from the old phone',
    );
  });

  it('refuses a source whose signature does not hold', async () => {
    const libsignal = await loadLibsignal();
    const sourceIdentity = await libsignal.KeyHelper.generateIdentityKeyPair();
    const otherIdentity = await libsignal.KeyHelper.generateIdentityKeyPair();

    const source = await generateTransferEphemeralKeyPair();
    const challenge = new Uint8Array(32).fill(13);
    // The signature was made with a key the directory does not publish.
    const signature = await signTransferChallenge(otherIdentity.privKey, challenge);

    serveStatus({
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceChallengeSignature: b64(signature),
    });
    server.reply('GET', '/keys/identity/usr_bob_002/9', 200, {
      identity: {
        userId: BOB,
        deviceId: BOB_DEVICE,
        registrationId: 1,
        identityKey: b64(new Uint8Array(sourceIdentity.pubKey)),
      },
    });

    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: b64(challenge),
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: ALICE,
      destDeviceId: ALICE_DEVICE,
      expiresAt: '2099-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });

    await expect(
      HistoryTransferService.runAsDestination({
        userId: ALICE,
        deviceId: ALICE_DEVICE,
        code,
        pollIntervalMs: 1,
      }),
    ).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.SOURCE_NOT_AUTHENTIC,
    });

    // The transfer was never approved.
    expect(server.requestsFor('POST', '/history-transfer/authorize')).toHaveLength(0);
  });

  it('refuses a transfer the source has not signed yet', async () => {
    const { source, challenge } = await serveSource();

    serveStatus({
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceChallengeSignature: null,
    });

    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: b64(challenge),
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: ALICE,
      destDeviceId: ALICE_DEVICE,
      expiresAt: '2099-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });

    await expect(
      HistoryTransferService.runAsDestination({
        userId: ALICE,
        deviceId: ALICE_DEVICE,
        code,
        pollIntervalMs: 1,
      }),
    ).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
    });
    expect(server.requestsFor('POST', '/history-transfer/authorize')).toHaveLength(0);
  });

  it('refuses a transfer whose source published no ephemeral key', async () => {
    const { source, challenge, signature } = await serveSource();

    serveStatus({
      sourceEphemeralPubKey: null,
      sourceChallengeSignature: b64(signature),
    });

    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: b64(challenge),
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: ALICE,
      destDeviceId: ALICE_DEVICE,
      expiresAt: '2099-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });

    await expect(
      HistoryTransferService.runAsDestination({
        userId: ALICE,
        deviceId: ALICE_DEVICE,
        code,
        pollIntervalMs: 1,
      }),
    ).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.RESPONSE_INVALID,
    });
    expect(server.requestsFor('POST', '/history-transfer/authorize')).toHaveLength(0);
  });

  it('refuses a transfer that is addressed to another account', async () => {
    const { source, challenge, signature } = await serveSource();

    serveStatus({
      destUserId: 'usr_someone_else',
      destDeviceId: 3,
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceChallengeSignature: b64(signature),
    });

    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: b64(challenge),
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: ALICE,
      destDeviceId: ALICE_DEVICE,
      expiresAt: '2099-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });

    await expect(
      HistoryTransferService.runAsDestination({
        userId: ALICE,
        deviceId: ALICE_DEVICE,
        code,
        pollIntervalMs: 1,
      }),
    ).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
    });
    expect(server.requestsFor('POST', '/history-transfer/authorize')).toHaveLength(0);
  });

  it('refuses a code that was issued for another account', async () => {
    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: 'Y2hhbGxlbmdl',
      sourceEphemeralPubKey: 'cHVi',
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: 'usr_someone_else',
      destDeviceId: 3,
      expiresAt: '2099-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });

    await expect(
      HistoryTransferService.runAsDestination({
        userId: ALICE,
        deviceId: ALICE_DEVICE,
        code,
        pollIntervalMs: 1,
      }),
    ).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
    });
  });

  it('refuses a code that has expired', async () => {
    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: 'Y2hhbGxlbmdl',
      sourceEphemeralPubKey: 'cHVi',
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: ALICE,
      destDeviceId: ALICE_DEVICE,
      expiresAt: '2020-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });

    await expect(
      HistoryTransferService.runAsDestination({
        userId: ALICE,
        deviceId: ALICE_DEVICE,
        code,
        pollIntervalMs: 1,
      }),
    ).rejects.toMatchObject({
      code: HISTORY_TRANSFER_ERROR_CODES.PAYLOAD_INVALID,
    });
  });

  it('refuses a batch that was sealed with another key', async () => {
    const { source, challenge, signature } = await serveSource();

    serveStatus({
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceChallengeSignature: b64(signature),
    });
    server.reply('POST', '/history-transfer/authorize', 200, { success: true });

    // The batch was sealed with a key the destination does not hold: the
    // envelope is authenticated, so it cannot be opened.
    const stranger = await generateTransferEphemeralKeyPair();
    const wrongKey = await deriveTransferKey(
      'tr_1',
      await computeTransferSharedSecret(stranger.privateKey, source.publicKey),
    );
    const envelope = await encryptTransferBatch('tr_1', 0, samplePayload(), wrongKey);
    server.reply('GET', '/history-transfer/batch/tr_1/0', 200, {
      batchSeq: 0,
      envelope,
      messageCount: 1,
      byteSize: 128,
      status: 'pending',
    });
    server.reply('POST', '/history-transfer/ack/tr_1', 200, { success: true });
    server.reply('POST', '/history-transfer/complete/tr_1', 200, { success: true });

    const code = buildTransferAuthPayload({
      transferId: 'tr_1',
      challenge: b64(challenge),
      sourceEphemeralPubKey: b64(source.publicKey),
      sourceUserId: BOB,
      sourceDeviceId: BOB_DEVICE,
      destUserId: ALICE,
      destDeviceId: ALICE_DEVICE,
      expiresAt: '2099-12-05T10:00:00.000Z',
      policy: { include_groups: true, include_direct: true, date_range: null },
    });

    await expect(
      HistoryTransferService.runAsDestination({
        userId: ALICE,
        deviceId: ALICE_DEVICE,
        code,
        pollIntervalMs: 1,
      }),
    ).rejects.toThrow(/Failed to decrypt batch/);

    // A batch that could not be opened is never acknowledged.
    expect(server.requestsFor('POST', '/history-transfer/ack/tr_1')).toHaveLength(0);
  });
});
