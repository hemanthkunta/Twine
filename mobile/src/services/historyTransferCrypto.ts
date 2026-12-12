import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import {
  base64ToBytes,
  bytesToBase64,
  loadLibsignal,
  toArrayBuffer,
  utf8Decode,
  utf8Encode,
} from './crypto';
import { randomBytes } from './cryptoPolyfill';

/**
 * The cryptography of a device-to-device history transfer.
 *
 * A history transfer moves **decrypted** message history from one
 * installation to another. The server coordinates it — it issues the
 * challenge, keeps the authorization state and relays the encrypted batches —
 * but it never holds a key that can open a batch. The two devices derive the
 * transfer key between themselves:
 *
 *   shared   = X25519(my_ephemeral_private, peer_ephemeral_public)
 *   transfer = HKDF-SHA256(salt = transfer_id, IKM = shared,
 *                          info = "history-transfer-v1", length = 64)
 *
 * The 64 bytes split into an AES-256-GCM key (the first 32) and an
 * authentication key (the last 32). The identity keys are **not** part of the
 * key agreement: an Ed25519 identity key cannot be used for X25519. They are
 * used to *authenticate* the exchange instead — both devices sign the
 * server's challenge with their Ed25519 identity key.
 *
 * The browser's counterpart (`client/src/services/historyTransferCrypto.ts`)
 * does the same thing with WebCrypto. Hermes has no WebCrypto, so the
 * primitives here come from `@noble/*` (pure JavaScript, already part of the
 * mobile dependency tree) and from libsignal's curve:
 *
 *  - **HKDF-SHA256** — `@noble/hashes/hkdf`, byte-identical to WebCrypto's
 *    `deriveBits` for the same salt, info and length.
 *  - **AES-256-GCM** — `@noble/ciphers/aes`. Its output is
 *    `ciphertext || tag`, exactly like WebCrypto's, so the envelope layout is
 *    the same on both clients.
 *  - **X25519 and Ed25519** — libsignal's internal curve, which is the same
 *    implementation the server verifies the signatures against.
 *
 * The result is that a phone and a browser can transfer history between them:
 * the envelope one seals opens on the other, byte for byte.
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

/**
 * The slice of libsignal's internal crypto this module needs.
 *
 * The library has no public export for the raw curve primitives, so the
 * internal module is used — the same way the server verifies a signature.
 */
export interface SignalCrypto {
  createKeyPair(privKey?: ArrayBuffer): Promise<{
    pubKey: ArrayBuffer;
    privKey: ArrayBuffer;
  }>;
  ECDHE(pubKey: ArrayBuffer, privKey: ArrayBuffer): Promise<ArrayBuffer>;
  Ed25519Sign(
    privKey: ArrayBuffer,
    message: ArrayBuffer,
  ): Promise<ArrayBuffer>;
  Ed25519Verify(
    pubKey: ArrayBuffer,
    message: ArrayBuffer,
    signature: ArrayBuffer,
  ): Promise<boolean>;
}

/**
 * The internal crypto module, loaded once.
 *
 * It is loaded **lazily** and only after `loadLibsignal()` has run: that call
 * installs the UTF-16 decoder polyfill (`curve25519-ts` decodes a utf-16le
 * table while its module body runs) and the WebCrypto shim. Evaluating the
 * internal module earlier would evaluate the curve before the polyfill is in
 * place, which is exactly the defect the polyfill exists to prevent.
 *
 * The module is reached with a **synchronous** `require`, on purpose:
 *
 *  - The library's **root** module already requires the internal one
 *    (`const internal_1 = require("./internal")` in `lib/index.js`), so the
 *    module is in the bundle and has already been evaluated by the time the
 *    root is loaded. The `require` below returns that very same instance —
 *    there is no second copy and nothing is evaluated late.
 *  - A **dynamic** `import()` of the deep path asks Metro for an **async
 *    chunk**. When that chunk cannot be fetched, the development runtime
 *    falls back to a reload — which in Expo Go is broken (`DevSettings` is
 *    undefined, so the app dies with "Cannot read property 'reload' of
 *    undefined"). That is exactly how the phone's first transfer attempt
 *    died, so the deep path is required synchronously and never imported.
 */
let signalCryptoPromise: Promise<SignalCrypto> | null = null;

async function getSignalCrypto(): Promise<SignalCrypto> {
  if (!signalCryptoPromise) {
    signalCryptoPromise = (async () => {
      // The root module first: it installs the polyfill and the shim, and it
      // evaluates the curve (and with it the internal module).
      await loadLibsignal();
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const internal = require('libsignal-protocol-typescript/lib/internal/index.js') as {
        crypto?: unknown;
      };
      const crypto = internal?.crypto;
      if (!crypto) {
        throw new Error('The Signal library did not expose its crypto primitives');
      }
      return crypto as SignalCrypto;
    })().catch((err) => {
      // A failed load must not poison every later attempt.
      signalCryptoPromise = null;
      throw err;
    });
  }
  return signalCryptoPromise;
}

/**
 * Generate the ephemeral X25519 key pair of a transfer.
 *
 * libsignal returns the public key with libsignal's version byte (0x05) in
 * front; the transfer protocol carries the raw 32 bytes, so the prefix is
 * stripped here.
 */
export async function generateTransferEphemeralKeyPair(): Promise<TransferEphemeralKeyPair> {
  const signalCrypto = await getSignalCrypto();
  const pair = await signalCrypto.createKeyPair();
  const published = new Uint8Array(pair.pubKey);
  const publicKey =
    published.length === 33 && published[0] === 5 ? published.slice(1) : published;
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
 */
export async function computeTransferSharedSecret(
  myPrivateKey: Uint8Array,
  peerPublicKey: Uint8Array,
): Promise<Uint8Array> {
  // RFC 7748 requires the private scalar to be clamped before the Montgomery
  // ladder; libsignal's curve does not clamp for us. libsignal's key
  // generator already clamps, so this changes nothing in practice — but the
  // agreement must not depend on the caller remembering to do it.
  const privateKey = new Uint8Array(myPrivateKey);
  if (privateKey.length !== 32) {
    throw new Error('Unexpected ephemeral private key length');
  }
  privateKey[0] &= 248;
  privateKey[31] &= 127;
  privateKey[31] |= 64;

  const signalCrypto = await getSignalCrypto();
  const prefixed = new Uint8Array(33);
  prefixed[0] = 5;
  prefixed.set(peerPublicKey, 1);
  const secret = await signalCrypto.ECDHE(
    toArrayBuffer(prefixed),
    toArrayBuffer(privateKey),
  );
  return new Uint8Array(secret);
}

/**
 * The 64-byte transfer key: 32 bytes of AES key followed by 32 bytes of
 * authentication key.
 *
 * The salt is the transfer id and the info is the fixed label — the same two
 * values the browser uses, so the two clients derive the same key.
 */
export async function deriveTransferKey(
  transferId: string,
  sharedSecret: Uint8Array,
): Promise<Uint8Array> {
  return hkdf(
    sha256,
    sharedSecret,
    utf8Encode(transferId),
    utf8Encode(TRANSFER_KEY_INFO),
    64,
  );
}

/**
 * Sign the server's challenge with an Ed25519 identity key.
 */
export async function signTransferChallenge(
  identityPrivateKey: ArrayBuffer | Uint8Array,
  challenge: Uint8Array,
): Promise<Uint8Array> {
  const signalCrypto = await getSignalCrypto();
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
 * that verifies is a `false` return from the curve. Either way the answer
 * here is a plain boolean.
 */
export async function verifyTransferChallengeSignature(
  identityPublicKey: ArrayBuffer | Uint8Array,
  challenge: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  try {
    const signalCrypto = await getSignalCrypto();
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
  const iv = randomBytes(12);
  const key = transferKey.slice(0, 32);
  const aad = utf8Encode(`${transferId}:${batchSeq}`);

  // `@noble/ciphers` appends the 16-byte tag to the ciphertext, exactly like
  // WebCrypto does.
  const sealed = gcm(key, iv, aad).encrypt(utf8Encode(JSON.stringify(payload)));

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

  // The tag travels appended to the ciphertext.
  const sealed = new Uint8Array(ciphertext.length + tag.length);
  sealed.set(ciphertext, 0);
  sealed.set(tag, ciphertext.length);

  const key = transferKey.slice(0, 32);
  const aad = utf8Encode(`${transferId}:${expectedBatchSeq}`);

  let plaintext: Uint8Array;
  try {
    plaintext = gcm(key, iv, aad).decrypt(sealed);
  } catch (err) {
    throw new Error(
      `Failed to decrypt batch: ${
        err instanceof Error ? err.message : 'unknown error'
      }`,
    );
  }

  const parsed = JSON.parse(utf8Decode(plaintext)) as TransferBatchPayload;
  if (parsed.batch_seq !== expectedBatchSeq) {
    throw new Error(
      `Batch sequence mismatch: expected ${expectedBatchSeq}, got ${parsed.batch_seq}`,
    );
  }
  return parsed;
}
