import { crypto as signalCrypto } from 'libsignal-protocol-typescript/lib/internal/index.js';

/**
 * The cryptography of a device-to-device history transfer.
 *
 * A history transfer moves decrypted message history from one installation to
 * another. The server coordinates it — it issues the challenge, keeps the
 * authorization state and relays the encrypted batches — but it never holds a
 * key that can open a batch. The two devices derive the transfer key between
 * themselves:
 *
 *   shared   = X25519(my_ephemeral_private, peer_ephemeral_public)
 *   transfer = HKDF-SHA256(salt = transfer_id, IKM = shared,
 *                          info = "history-transfer-v1", length = 64)
 *
 * The 64 bytes split into an AES-256-GCM key (the first 32) and an
 * authentication key (the last 32). The identity keys are **not** part of the
 * key agreement: an Ed25519 identity key cannot be used for X25519, and the
 * browser's WebCrypto refuses the import outright. The identity keys are used
 * to *authenticate* the exchange instead — both devices sign the server's
 * challenge with their Ed25519 identity key.
 *
 * The primitives come from libsignal's curve, which the browser already uses
 * for X3DH and for the signed pre-keys. It is the same implementation the
 * server verifies against, so a signature made here is accepted there.
 */

/** The HKDF label of the history-transfer key. */
export const TRANSFER_KEY_INFO = 'history-transfer-v1';

/** An ephemeral X25519 key pair, in raw (unprefixed) form. */
export interface TransferEphemeralKeyPair {
    /** The 32-byte Montgomery u-coordinate. */
    publicKey: Uint8Array;
    /** The 32-byte private scalar. */
    privateKey: Uint8Array;
}

/** One message as it travels inside a transfer batch. */
export interface TransferMessage {
    message_id: string;
    chat_id: string;
    sender_id: string;
    type: string;
    content: string;
    timestamp: string;
    reply_to: string | null;
    forwarded_from: { message_id: string; sender_id: string } | null;
}

/** The plaintext of one transfer batch. */
export interface TransferBatchPayload {
    batch_seq: number;
    total_batches: number;
    messages: TransferMessage[];
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
}

/**
 * Base64 without the argument-stack explosion.
 *
 * `btoa(String.fromCharCode(...bytes))` throws on a payload above ~64 kB, and
 * a batch of a hundred messages is bigger than that.
 */
export function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

/**
 * Generate the ephemeral X25519 key pair of a transfer.
 *
 * libsignal returns the public key with libsignal's version byte (0x05) in
 * front; the transfer protocol carries the raw 32 bytes, so the prefix is
 * stripped here.
 */
export async function generateTransferEphemeralKeyPair(): Promise<TransferEphemeralKeyPair> {
    const pair = await signalCrypto.createKeyPair();
    const published = new Uint8Array(pair.pubKey);
    const publicKey = published.length === 33 && published[0] === 5 ? published.slice(1) : published;
    if (publicKey.length !== 32) {
        throw new Error('Unexpected ephemeral public key length');
    }
    return { publicKey, privateKey: new Uint8Array(pair.privKey) };
}

/**
 * The raw X25519 shared secret of an ephemeral key pair and its peer.
 *
 * libsignal's key validator accepts the raw 32-byte Montgomery u-coordinate,
 * but it logs a warning for it, so the version byte is put back in front for
 * the call. The bytes it strips are exactly the ones we handed it.
 *
 * The private scalar is **clamped** first, as RFC 7748 requires. libsignal
 * clamps when it generates a key pair, so in practice the scalar is already
 * clamped and this changes nothing — but libsignal's curve does *not* clamp
 * for us, and an agreement that only holds for clamped inputs is a trap for
 * the next caller. Node's X25519 (OpenSSL) clamps, so clamping here is also
 * what makes this client agree with every other implementation of the RFC.
 */
export async function computeTransferSharedSecret(
    myPrivateKey: Uint8Array,
    peerPublicKey: Uint8Array,
): Promise<Uint8Array> {
    const privateKey = new Uint8Array(myPrivateKey);
    if (privateKey.length !== 32) {
        throw new Error('Unexpected ephemeral private key length');
    }
    privateKey[0] &= 248;
    privateKey[31] &= 127;
    privateKey[31] |= 64;

    const prefixed = new Uint8Array(33);
    prefixed[0] = 5;
    prefixed.set(peerPublicKey, 1);
    const secret = await signalCrypto.ECDHE(toArrayBuffer(prefixed), toArrayBuffer(privateKey));
    return new Uint8Array(secret);
}

/**
 * The 64-byte transfer key: 32 bytes of AES key followed by 32 bytes of
 * authentication key.
 */
export async function deriveTransferKey(transferId: string, sharedSecret: Uint8Array): Promise<Uint8Array> {
    const material = await crypto.subtle.importKey(
        'raw',
        toArrayBuffer(sharedSecret),
        { name: 'HKDF' },
        false,
        ['deriveBits'],
    );
    const bits = await crypto.subtle.deriveBits(
        {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: new TextEncoder().encode(transferId),
            info: new TextEncoder().encode(TRANSFER_KEY_INFO),
        },
        material,
        512,
    );
    return new Uint8Array(bits);
}

/**
 * Sign the server's challenge with an Ed25519 identity key.
 */
export async function signTransferChallenge(
    identityPrivateKey: ArrayBuffer,
    challenge: Uint8Array,
): Promise<Uint8Array> {
    const signature = await signalCrypto.Ed25519Sign(
        toArrayBuffer(new Uint8Array(identityPrivateKey)),
        toArrayBuffer(challenge),
    );
    return new Uint8Array(signature);
}

/**
 * Check a signature over the challenge against a published identity key.
 *
 * libsignal's verifier throws when the signature does not hold; a signature
 * that verifies is a `false` return from the curve, which the wrapper turns
 * into a thrown error. Either way the answer here is a plain boolean.
 */
export async function verifyTransferChallengeSignature(
    identityPublicKey: ArrayBuffer | Uint8Array,
    challenge: Uint8Array,
    signature: Uint8Array,
): Promise<boolean> {
    try {
        await signalCrypto.Ed25519Verify(
            toArrayBuffer(new Uint8Array(identityPublicKey)),
            toArrayBuffer(challenge),
            toArrayBuffer(signature),
        );
        return true;
    } catch {
        return false;
    }
}

/**
 * Seal one batch.
 *
 * The envelope is `IV || ciphertext || tag` (base64), the additional data is
 * `transferId:batchSeq`, and the payload — including `total_batches` — is
 * encrypted **as it is**. Mutating the envelope after the encryption would
 * change bytes the receiver cannot authenticate, and the batch sequence is
 * bound to the additional data anyway.
 */
export async function encryptTransferBatch(
    transferId: string,
    batchSeq: number,
    payload: TransferBatchPayload,
    transferKey: Uint8Array,
): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.importKey(
        'raw',
        toArrayBuffer(transferKey.slice(0, 32)),
        { name: 'AES-GCM' },
        false,
        ['encrypt'],
    );
    const sealed = new Uint8Array(await crypto.subtle.encrypt(
        {
            name: 'AES-GCM',
            iv,
            additionalData: new TextEncoder().encode(`${transferId}:${batchSeq}`),
        },
        key,
        new TextEncoder().encode(JSON.stringify(payload)),
    ));

    const ciphertext = sealed.slice(0, sealed.length - 16);
    const tag = sealed.slice(sealed.length - 16);
    const envelope = new Uint8Array(12 + ciphertext.length + 16);
    envelope.set(iv, 0);
    envelope.set(ciphertext, 12);
    envelope.set(tag, 12 + ciphertext.length);
    return bytesToBase64(envelope);
}

/**
 * Open one batch and check that it is the batch that was asked for.
 */
export async function decryptTransferBatch(
    envelopeB64: string,
    transferId: string,
    expectedBatchSeq: number,
    transferKey: Uint8Array,
): Promise<TransferBatchPayload> {
    const envelope = base64ToBytes(envelopeB64);
    if (envelope.length < 12 + 16) {
        throw new Error('Invalid envelope: too short');
    }

    const iv = envelope.slice(0, 12);
    const ciphertext = envelope.slice(12, -16);
    const tag = envelope.slice(-16);

    // WebCrypto expects the authentication tag appended to the ciphertext.
    const sealed = new Uint8Array(ciphertext.length + tag.length);
    sealed.set(ciphertext, 0);
    sealed.set(tag, ciphertext.length);

    const key = await crypto.subtle.importKey(
        'raw',
        toArrayBuffer(transferKey.slice(0, 32)),
        { name: 'AES-GCM' },
        false,
        ['decrypt'],
    );

    let plaintext: ArrayBuffer;
    try {
        plaintext = await crypto.subtle.decrypt(
            {
                name: 'AES-GCM',
                iv,
                additionalData: new TextEncoder().encode(`${transferId}:${expectedBatchSeq}`),
            },
            key,
            sealed,
        );
    } catch (err) {
        throw new Error(`Failed to decrypt batch: ${err instanceof Error ? err.message : 'unknown error'}`);
    }

    const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as TransferBatchPayload;
    if (parsed.batch_seq !== expectedBatchSeq) {
        throw new Error(`Batch sequence mismatch: expected ${expectedBatchSeq}, got ${parsed.batch_seq}`);
    }
    return parsed;
}
