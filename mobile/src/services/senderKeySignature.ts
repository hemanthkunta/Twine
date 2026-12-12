import { base64ToBytes, bytesToBase64, loadLibsignal, toArrayBuffer } from './crypto';
import { SignalCrypto } from './historyTransferCrypto';

/**
 * Canonical signing bytes for a group sender-key wrap.
 *
 * The server stores the wrap but cannot verify it (it has no identity key).
 * The recipient verifies the signature against the sender's Ed25519 identity
 * key published in the directory. The canonical bytes are:
 *   length-prefixed(chat_id) ||
 *   length-prefixed(sender_id) ||
 *   length-prefixed(sender_device_id as varint) ||
 *   length-prefixed(recipient_id) ||
 *   wrapped_key (base64 string)
 *
 * This encoding is unambiguous (no reliance on JSON field order) and binds
 * the signature to all identity fields so a wrap cannot be replayed across
 * a different chat, sender, recipient, or device.
 */
export function canonicalWrapBytes(
    chatId: string,
    senderId: string,
    senderDeviceId: number,
    recipientId: string,
    wrappedKeyBase64: string
): Uint8Array {
    const parts: Uint8Array[] = [];

    function pushLengthPrefixed(str: string) {
        const bytes = new TextEncoder().encode(str);
        const len = new Uint8Array(4);
        new DataView(len.buffer).setUint32(0, bytes.length, false);
        parts.push(len, bytes);
    }

    function pushVarint(n: number) {
        const bytes = [];
        while (n >= 0x80) {
            bytes.push((n & 0x7f) | 0x80);
            n >>>= 7;
        }
        bytes.push(n);
        parts.push(new Uint8Array(bytes));
    }

    pushLengthPrefixed(chatId);
    pushLengthPrefixed(senderId);
    pushVarint(senderDeviceId);
    pushLengthPrefixed(recipientId);
    parts.push(new TextEncoder().encode(wrappedKeyBase64));

    const total = parts.reduce((sum, p) => sum + p.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

/**
 * Get the libsignal internal crypto module.
 */
async function getSignalCrypto(): Promise<SignalCrypto> {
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
}

/**
 * Sign the canonical wrap bytes with the sender device's Ed25519 identity key.
 */
export async function signWrap(
    identityPrivateKey: ArrayBuffer | Uint8Array,
    chatId: string,
    senderId: string,
    senderDeviceId: number,
    recipientId: string,
    wrappedKeyBase64: string
): Promise<string> {
    const signalCrypto = await getSignalCrypto();
    const message = canonicalWrapBytes(chatId, senderId, senderDeviceId, recipientId, wrappedKeyBase64);
    const signature = await signalCrypto.Ed25519Sign(
        toArrayBuffer(new Uint8Array(identityPrivateKey)),
        toArrayBuffer(message)
    );
    return bytesToBase64(new Uint8Array(signature));
}

/**
 * Verify a wrap signature against the sender device's published Ed25519 identity key.
 *
 * IMPORTANT: libsignal's Ed25519Verify returns `false` when the signature is VALID
 * and throws `Invalid signature` when it is invalid. We invert accordingly.
 */
export async function verifyWrapSignature(
    identityPublicKey: ArrayBuffer | Uint8Array,
    chatId: string,
    senderId: string,
    senderDeviceId: number,
    recipientId: string,
    wrappedKeyBase64: string,
    signatureBase64: string
): Promise<boolean> {
    const signalCrypto = await getSignalCrypto();
    const message = canonicalWrapBytes(chatId, senderId, senderDeviceId, recipientId, wrappedKeyBase64);
    const signature = base64ToBytes(signatureBase64);
    try {
        await signalCrypto.Ed25519Verify(
            toArrayBuffer(new Uint8Array(identityPublicKey)),
            toArrayBuffer(message),
            toArrayBuffer(signature)
        );
        // No throw => valid signature
        return true;
    } catch {
        // Throw => invalid signature
        return false;
    }
}