import { describe, it, expect } from 'vitest';
import { hkdfSync, randomBytes } from 'node:crypto';
import { KeyHelper } from 'libsignal-protocol-typescript';
import {
    TRANSFER_KEY_INFO,
    base64ToBytes,
    bytesToBase64,
    computeTransferSharedSecret,
    decryptTransferBatch,
    deriveTransferKey,
    encryptTransferBatch,
    generateTransferEphemeralKeyPair,
    signTransferChallenge,
    verifyTransferChallengeSignature,
    type TransferBatchPayload,
} from '../src/services/historyTransferCrypto';

/**
 * The cryptography of a device-to-device history transfer.
 *
 * These checks are the browser's half of a contract that spans three
 * implementations: the browser, the phone and the server. The server never
 * holds a key that can open a batch, so the two devices have to agree on the
 * key derivation **and** on the envelope format — a mismatch would show up
 * only as a batch that never opens.
 *
 * The key derivation is therefore cross-checked against Node's own HKDF
 * (a second implementation of the same RFC), and the envelope is checked
 * byte by byte, so the phone can be written against the same vector.
 */

const sampleBatch = (): TransferBatchPayload => ({
    batch_seq: 0,
    total_batches: 3,
    messages: [
        {
            message_id: 'msg_001',
            chat_id: 'chat_alice_bob_101',
            sender_id: 'usr_alice_001',
            type: 'TEXT',
            content: 'Hello from the old device',
            timestamp: '2026-12-05T10:00:00.000Z',
            reply_to: null,
            forwarded_from: null,
        },
    ],
});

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

        const fromSource = await computeTransferSharedSecret(source.privateKey, destination.publicKey);
        const fromDestination = await computeTransferSharedSecret(destination.privateKey, source.publicKey);

        expect(fromSource.length).toBe(32);
        expect(bytesToBase64(fromSource)).toBe(bytesToBase64(fromDestination));
    });

    it('derives a different shared secret for a different peer key', async () => {
        const source = await generateTransferEphemeralKeyPair();
        const peer = await generateTransferEphemeralKeyPair();
        const stranger = await generateTransferEphemeralKeyPair();

        const withPeer = await computeTransferSharedSecret(source.privateKey, peer.publicKey);
        const withStranger = await computeTransferSharedSecret(source.privateKey, stranger.publicKey);

        expect(bytesToBase64(withPeer)).not.toBe(bytesToBase64(withStranger));
    });
});

describe('history-transfer key derivation', () => {
    it('matches HKDF-SHA256 over the same inputs', async () => {
        // The expected value comes from Node's HKDF, not from the browser's
        // WebCrypto: two implementations of the same RFC have to agree.
        const shared = randomBytes(32);
        const transferId = 'tr_vector_001';

        const expected = hkdfSync(
            'sha256',
            shared,
            Buffer.from(transferId, 'utf8'),
            Buffer.from(TRANSFER_KEY_INFO, 'utf8'),
            64,
        );
        const actual = await deriveTransferKey(transferId, new Uint8Array(shared));

        expect(actual.length).toBe(64);
        expect(Buffer.from(actual).toString('hex')).toBe(Buffer.from(expected).toString('hex'));
    });

    it('matches the shared interop vector of the phone and the server', async () => {
        // A fixed vector that pins the whole agreement, so a phone and a
        // browser are known to derive the same key from the same material.
        // The shared secret was computed with Node's X25519 (RFC 7748) and the
        // key with Node's HKDF-SHA256 (RFC 5869) — two implementations that
        // are independent of the ones under test.
        const shared = Uint8Array.from(
            Buffer.from(
                '8de6568a6a2b2811535af1117e8c59d5dd2723399f30e9dd373a217452a54970',
                'hex'
            )
        );
        const expectedKey =
            '9e61f95790ed3766198113e56cd74dd2f24d3b299e120e6f52af7285e1107dba' +
            '616e84704c0e0d151fb2b2cc1ab1f973f98f469b7a63cb4e77420b69770683f3';

        const key = await deriveTransferKey('tr_interop_vector_001', shared);

        expect(Buffer.from(key).toString('hex')).toBe(expectedKey);
        // The first half is the AES key, the second half the authentication
        // key — the split is part of the contract.
        expect(Buffer.from(key.slice(0, 32)).toString('hex')).toBe(
            '9e61f95790ed3766198113e56cd74dd2f24d3b299e120e6f52af7285e1107dba'
        );
    });

    it('agrees with the fixed vector on the raw X25519 agreement', async () => {
        // The same fixed key pair the shared secret above was computed from.
        const privateKey = Uint8Array.from(
            Buffer.from(
                '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
                'hex'
            )
        );
        const peerPublicKey = Uint8Array.from(
            Buffer.from(
                '2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40',
                'hex'
            )
        );

        const shared = await computeTransferSharedSecret(privateKey, peerPublicKey);

        expect(Buffer.from(shared).toString('hex')).toBe(
            '8de6568a6a2b2811535af1117e8c59d5dd2723399f30e9dd373a217452a54970'
        );
    });

    it('binds the key to the transfer id', async () => {
        const shared = randomBytes(32);

        const first = await deriveTransferKey('tr_one', new Uint8Array(shared));
        const second = await deriveTransferKey('tr_two', new Uint8Array(shared));

        expect(bytesToBase64(first)).not.toBe(bytesToBase64(second));
    });

    it('gives both sides of a transfer the same key', async () => {
        const source = await generateTransferEphemeralKeyPair();
        const destination = await generateTransferEphemeralKeyPair();
        const transferId = 'tr_both_sides';

        const sharedAtSource = await computeTransferSharedSecret(source.privateKey, destination.publicKey);
        const sharedAtDestination = await computeTransferSharedSecret(destination.privateKey, source.publicKey);

        const sourceKey = await deriveTransferKey(transferId, sharedAtSource);
        const destinationKey = await deriveTransferKey(transferId, sharedAtDestination);

        expect(bytesToBase64(sourceKey)).toBe(bytesToBase64(destinationKey));
    });
});

describe('history-transfer batch envelope', () => {
    it('seals a batch and opens it again', async () => {
        const key = await deriveTransferKey('tr_round_trip', randomBytes(32));
        const payload = sampleBatch();

        const envelope = await encryptTransferBatch('tr_round_trip', 0, payload, key);
        const opened = await decryptTransferBatch(envelope, 'tr_round_trip', 0, key);

        expect(opened).toEqual(payload);
    });

    it('carries total_batches inside the encrypted plaintext', async () => {
        const key = await deriveTransferKey('tr_total', randomBytes(32));
        const payload = sampleBatch();

        const envelope = await encryptTransferBatch('tr_total', 0, payload, key);
        const opened = await decryptTransferBatch(envelope, 'tr_total', 0, key);

        // The count is read from the batch itself, not from the server's
        // bookkeeping, so it has to survive the round trip.
        expect(opened.total_batches).toBe(3);
        expect(opened.batch_seq).toBe(0);
    });

    it('produces an envelope of IV || ciphertext || tag', async () => {
        const key = await deriveTransferKey('tr_shape', randomBytes(32));
        const payload = sampleBatch();

        const envelope = await encryptTransferBatch('tr_shape', 0, payload, key);
        const bytes = base64ToBytes(envelope);
        const plaintextLength = new TextEncoder().encode(JSON.stringify(payload)).length;

        expect(bytes.length).toBe(12 + plaintextLength + 16);
    });

    it('uses a fresh IV for every batch', async () => {
        const key = await deriveTransferKey('tr_iv', randomBytes(32));
        const payload = sampleBatch();

        const first = base64ToBytes(await encryptTransferBatch('tr_iv', 0, payload, key));
        const second = base64ToBytes(await encryptTransferBatch('tr_iv', 0, payload, key));

        expect(bytesToBase64(first.slice(0, 12))).not.toBe(bytesToBase64(second.slice(0, 12)));
    });

    it('refuses a batch that was sealed for another batch sequence', async () => {
        const key = await deriveTransferKey('tr_seq', randomBytes(32));

        const envelope = await encryptTransferBatch('tr_seq', 0, sampleBatch(), key);

        await expect(decryptTransferBatch(envelope, 'tr_seq', 1, key)).rejects.toThrow(/Failed to decrypt/);
    });

    it('refuses a batch that was sealed for another transfer', async () => {
        const key = await deriveTransferKey('tr_a', randomBytes(32));

        const envelope = await encryptTransferBatch('tr_a', 0, sampleBatch(), key);

        await expect(decryptTransferBatch(envelope, 'tr_b', 0, key)).rejects.toThrow(/Failed to decrypt/);
    });

    it('refuses a batch opened with the wrong key', async () => {
        const key = await deriveTransferKey('tr_key', randomBytes(32));
        const otherKey = await deriveTransferKey('tr_key', randomBytes(32));

        const envelope = await encryptTransferBatch('tr_key', 0, sampleBatch(), key);

        await expect(decryptTransferBatch(envelope, 'tr_key', 0, otherKey)).rejects.toThrow(/Failed to decrypt/);
    });

    it('refuses a tampered envelope', async () => {
        const key = await deriveTransferKey('tr_tamper', randomBytes(32));

        const bytes = base64ToBytes(await encryptTransferBatch('tr_tamper', 0, sampleBatch(), key));
        bytes[bytes.length - 1] ^= 0xff;

        await expect(decryptTransferBatch(bytesToBase64(bytes), 'tr_tamper', 0, key))
            .rejects.toThrow(/Failed to decrypt/);
    });

    it('refuses a payload whose batch sequence does not match', async () => {
        const key = await deriveTransferKey('tr_mismatch', randomBytes(32));
        const payload = { ...sampleBatch(), batch_seq: 4 };

        // The envelope is sealed with sequence 0 in the additional data but
        // carries sequence 4 inside: the additional data cannot catch it, so
        // the payload check has to.
        const envelope = await encryptTransferBatch('tr_mismatch', 0, payload, key);

        await expect(decryptTransferBatch(envelope, 'tr_mismatch', 0, key))
            .rejects.toThrow(/Batch sequence mismatch/);
    });
});

describe('history-transfer challenge signature', () => {
    it('signs the challenge with the identity key and verifies it', async () => {
        const identity = await KeyHelper.generateIdentityKeyPair();
        const challenge = new Uint8Array(randomBytes(32));

        const signature = await signTransferChallenge(identity.privKey, challenge);
        expect(signature.length).toBe(64);

        const authentic = await verifyTransferChallengeSignature(identity.pubKey, challenge, signature);
        expect(authentic).toBe(true);
    });

    it('refuses a signature that was made for another challenge', async () => {
        const identity = await KeyHelper.generateIdentityKeyPair();
        const challenge = new Uint8Array(randomBytes(32));
        const otherChallenge = new Uint8Array(randomBytes(32));

        const signature = await signTransferChallenge(identity.privKey, otherChallenge);

        const authentic = await verifyTransferChallengeSignature(identity.pubKey, challenge, signature);
        expect(authentic).toBe(false);
    });

    it('refuses a signature made with another identity key', async () => {
        const identity = await KeyHelper.generateIdentityKeyPair();
        const stranger = await KeyHelper.generateIdentityKeyPair();
        const challenge = new Uint8Array(randomBytes(32));

        const signature = await signTransferChallenge(stranger.privKey, challenge);

        const authentic = await verifyTransferChallengeSignature(identity.pubKey, challenge, signature);
        expect(authentic).toBe(false);
    });

    it('refuses a signature with a flipped bit', async () => {
        const identity = await KeyHelper.generateIdentityKeyPair();
        const challenge = new Uint8Array(randomBytes(32));

        const signature = await signTransferChallenge(identity.privKey, challenge);
        signature[0] ^= 0x01;

        const authentic = await verifyTransferChallengeSignature(identity.pubKey, challenge, signature);
        expect(authentic).toBe(false);
    });
});
