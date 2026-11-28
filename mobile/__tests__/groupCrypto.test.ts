import { describe, expect, it } from '@jest/globals';
import {
  deriveSharedKey,
  generateP256KeyPair,
  openGroupMessage,
  openSenderKey,
  parseGroupEnvelope,
  ratchetStep,
  sealGroupMessage,
  sealSenderKey,
} from '../src/services/crypto';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

/**
 * Group messages do not use the Signal session ratchet; they use a sender-key
 * chain that every member receives wrapped under a P-256 shared key. These
 * checks cover the primitives the mobile group service builds on.
 */
describe('mobile group crypto', () => {
  it('derives the same shared key on both sides', () => {
    const alice = generateP256KeyPair();
    const bob = generateP256KeyPair();

    const aliceKey = deriveSharedKey(alice.privateKey, bob.publicPoint);
    const bobKey = deriveSharedKey(bob.privateKey, alice.publicPoint);

    expect(hex(aliceKey)).toBe(hex(bobKey));
  });

  it('wraps a sender key that only the member can open', () => {
    const alice = generateP256KeyPair();
    const bob = generateP256KeyPair();
    const bobKey = deriveSharedKey(bob.privateKey, alice.publicPoint);
    const aliceKey = deriveSharedKey(alice.privateKey, bob.publicPoint);

    const chainKeyHex = 'a'.repeat(64);
    const wrapped = sealSenderKey(
      { chatId: 'chat-1', senderId: 'alice', chainKeyHex, iteration: 0 },
      bobKey,
    );

    expect(openSenderKey(wrapped, aliceKey)).toEqual({
      chatId: 'chat-1',
      senderId: 'alice',
      chainKeyHex,
      iteration: 0,
    });

    const eve = generateP256KeyPair();
    const eveKey = deriveSharedKey(eve.privateKey, alice.publicPoint);
    expect(openSenderKey(wrapped, eveKey)).toBeNull();
  });

  it('ratchets the group message key', () => {
    const chainKey = new Uint8Array(32).fill(7);
    const { messageKey, nextChainKey } = ratchetStep(chainKey);

    const envelope = sealGroupMessage({
      plaintext: 'hello group',
      senderId: 'alice',
      iteration: 0,
      messageKey,
    });

    const parsed = parseGroupEnvelope(envelope);
    expect(parsed).not.toBeNull();
    expect(openGroupMessage(parsed!, messageKey)).toBe('hello group');

    // The next message in the chain uses a different key, and the old one
    // does not open it.
    const next = ratchetStep(nextChainKey);
    expect(hex(next.messageKey)).not.toBe(hex(messageKey));
    expect(() => openGroupMessage(parsed!, next.messageKey)).toThrow();
  });

  it('rejects a payload that is not a group envelope', () => {
    expect(parseGroupEnvelope('not json')).toBeNull();
    expect(parseGroupEnvelope(JSON.stringify({ v: 1, g: 1 }))).toBeNull();
  });
});
