import { beforeEach, describe, expect, it } from '@jest/globals';
import { createHash } from 'node:crypto';
import { computeSafetyNumber, bytesToHex, loadLibsignal } from '../src/services/crypto';
import { SignalClientService } from '../src/services/signalClient';
import { SignalStore } from '../src/services/signalStore';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/**
 * An independent implementation of the Signal safety number.
 *
 * It uses Node's SHA-256 instead of the `@noble/hashes` one the app uses, so
 * comparing the two catches a mistake in the digest *and* in the ordering and
 * the grouping — the browser client has to produce the very same number, and
 * it is built on top of the WebCrypto digest.
 */
function referenceSafetyNumber(local: Uint8Array, peer: Uint8Array): string {
  const localHex = bytesToHex(local);
  const peerHex = bytesToHex(peer);
  const [first, second] =
    localHex < peerHex ? [local, peer] : [peer, local];
  const hash = createHash('sha256')
    .update(Buffer.concat([Buffer.from(first), Buffer.from(second)]))
    .digest();
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    const b1 = hash[(i * 2) % hash.length];
    const b2 = hash[(i * 2 + 1) % hash.length];
    groups.push((((b1 << 8) | b2) % 100000).toString().padStart(5, '0'));
  }
  return groups.join(' ');
}

describe('mobile safety number', () => {
  beforeEach(() => {
    resetSecureStore();
    SignalClientService.reset();
  });

  it('derives the same number on both ends', () => {
    const local = new Uint8Array(32).fill(0x11);
    const peer = new Uint8Array(32).fill(0x22);

    // Both sides hash the same pair of keys, so both see the same number.
    expect(computeSafetyNumber(local, peer)).toBe(computeSafetyNumber(peer, local));
  });

  it('renders twelve groups of five digits', () => {
    const number = computeSafetyNumber(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));

    const groups = number.split(' ');
    expect(groups).toHaveLength(12);
    for (const group of groups) {
      expect(group).toMatch(/^\d{5}$/);
    }
    expect(number.replace(/\s/g, '')).toHaveLength(60);
  });

  it('agrees with an independent implementation', () => {
    const local = new Uint8Array(32).map((_, index) => index * 7 + 1);
    const peer = new Uint8Array(32).map((_, index) => 255 - index * 3);

    expect(computeSafetyNumber(local, peer)).toBe(referenceSafetyNumber(local, peer));
    expect(computeSafetyNumber(peer, local)).toBe(referenceSafetyNumber(local, peer));
  });

  it('changes when either key changes', () => {
    const local = new Uint8Array(32).fill(3);
    const peer = new Uint8Array(32).fill(4);
    const rotated = new Uint8Array(32).fill(5);

    const before = computeSafetyNumber(local, peer);
    expect(computeSafetyNumber(local, rotated)).not.toBe(before);
    expect(computeSafetyNumber(rotated, peer)).not.toBe(before);
  });
});

describe('mobile verification record', () => {
  beforeEach(() => {
    resetSecureStore();
    SignalClientService.reset();
  });

  it('records the decision per device link', async () => {
    await SignalStore.setPeerVerified(ALICE, 1, BOB, 1, true);

    expect(await SignalStore.isPeerVerified(ALICE, 1, BOB, 1)).toBe(true);
    // The peer's *other* installation is a different link and stays unverified.
    expect(await SignalStore.isPeerVerified(ALICE, 1, BOB, 2)).toBe(false);
    // And so is the same peer seen from another of our own installations.
    expect(await SignalStore.isPeerVerified(ALICE, 2, BOB, 1)).toBe(false);
  });

  it('keeps the pinned key when the verification is withdrawn', async () => {
    const key = new Uint8Array([1, 2, 3]).buffer;
    await SignalStore.isTrustedIdentity(ALICE, 1, BOB, key, 0, 1);
    await SignalStore.setPeerVerified(ALICE, 1, BOB, 1, true);

    await SignalStore.setPeerVerified(ALICE, 1, BOB, 1, false);

    expect(await SignalStore.isPeerVerified(ALICE, 1, BOB, 1)).toBe(false);
    // Withdrawing the claim does not throw away the key it was made about.
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, key, 0, 1)).toBe(true);
  });

  it('refuses a rotated key until the user re-verifies it', async () => {
    const original = new Uint8Array([9, 9, 9]).buffer;
    const rotated = new Uint8Array([8, 8, 8]).buffer;

    // First contact pins the key the directory published.
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, original, 0, 1)).toBe(true);
    await SignalStore.setPeerVerified(ALICE, 1, BOB, 1, true);

    // The peer reinstalls and the directory publishes a new key. That is
    // exactly what a server substituting its own key looks like, so the
    // client keeps refusing it — the verification is what makes the refusal
    // meaningful, and only the user can lift it.
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, rotated, 0, 1)).toBe(false);

    // The user compares the safety number again and vouches for the new key.
    await SignalStore.pinVerifiedIdentity(ALICE, 1, BOB, 1, rotated);

    // Now the new key is the pin ...
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, rotated, 0, 1)).toBe(true);
    expect(await SignalStore.isPeerVerified(ALICE, 1, BOB, 1)).toBe(true);
    // ... and the key it replaced is refused: the pin moved, it did not widen.
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, original, 0, 1)).toBe(false);
  });

  it('drops the session of a device whose key was re-pinned', async () => {
    const original = new Uint8Array([1, 1, 1]).buffer;
    const rotated = new Uint8Array([2, 2, 2]).buffer;

    // First contact pins the key the directory published.
    await SignalStore.isTrustedIdentity(ALICE, 1, BOB, original, 0, 1);
    await SignalStore.storeSession(ALICE, 1, `${BOB}.1`, { serialized: 'old-ratchet' } as any);

    await SignalStore.pinVerifiedIdentity(ALICE, 1, BOB, 1, rotated);

    // A Double Ratchet session is bound to the identity key it was negotiated
    // with; keeping it would leave a record that can never decrypt the peer's
    // new traffic.
    expect(await SignalStore.loadSession(ALICE, 1, `${BOB}.1`)).toBeUndefined();
  });
});

describe('mobile safety number service', () => {
  let server: FakeServer;

  beforeEach(() => {
    resetSecureStore();
    SignalClientService.reset();
    server = new FakeServer();
    server.install();
  });

  async function publishIdentities() {
    const alice = await SignalClientService.generatePreKeyBundle(ALICE, 1, { preKeyCount: 1 });
    const bob = await SignalClientService.generatePreKeyBundle(BOB, 1, { preKeyCount: 1 });
    server.reply('GET', `/keys/devices/${BOB}`, 200, {
      devices: [
        {
          deviceId: 1,
          deviceName: 'Bob phone',
          publicKey: bob.signedPreKeyPublic,
          isRevoked: false,
          identityKey: bob.identityKey,
          registrationId: bob.registrationId,
          connected: true,
          lastSeenAt: '2026-11-28T10:00:00.000Z',
        },
      ],
    });
    server.reply('GET', `/keys/identity/${BOB}/1`, 200, {
      identity: {
        userId: BOB,
        deviceId: 1,
        registrationId: bob.registrationId,
        identityKey: bob.identityKey,
      },
    });
    return { alice, bob };
  }

  it('computes the number from the published identity keys', async () => {
    const { alice, bob } = await publishIdentities();

    const number = await SignalClientService.computeSafetyNumber(ALICE, 1, BOB, 1);

    expect(number).toBeTruthy();
    const expected = referenceSafetyNumber(
      new Uint8Array(
        (await SignalStore.getIdentityKeyPair(ALICE, 1))!.pubKey,
      ),
      new Uint8Array(
        (await SignalStore.getIdentityKeyPair(BOB, 1))!.pubKey,
      ),
    );
    expect(number).toBe(expected);
    expect(alice.identityKey).not.toBe(bob.identityKey);
  });

  it('reads the peer identity without spending a pre-key', async () => {
    await publishIdentities();

    await SignalClientService.computeSafetyNumber(ALICE, 1, BOB, 1);

    // The bundle endpoint hands out one of the device's one-time pre-keys on
    // every call, so it must not be used to read an identity.
    expect(server.requestsFor('GET', `/keys/bundle/${BOB}/1`)).toHaveLength(0);
  });

  it('resolves the live peer device, and the newest one when the peer is offline', async () => {
    server.reply('GET', `/keys/devices/${BOB}`, 200, {
      devices: [
        {
          deviceId: 1,
          deviceName: 'old laptop',
          publicKey: 'x',
          isRevoked: false,
          identityKey: 'a',
          registrationId: 1,
          connected: false,
          lastSeenAt: '2026-01-01T00:00:00.000Z',
        },
        {
          deviceId: 2,
          deviceName: 'live phone',
          publicKey: 'x',
          isRevoked: false,
          identityKey: 'b',
          registrationId: 2,
          connected: true,
          lastSeenAt: '2026-02-01T00:00:00.000Z',
        },
        {
          deviceId: 3,
          deviceName: 'revoked',
          publicKey: 'x',
          isRevoked: true,
          identityKey: 'c',
          registrationId: 3,
          connected: true,
          lastSeenAt: '2026-03-01T00:00:00.000Z',
        },
      ],
    });

    expect(await SignalClientService.resolvePeerDeviceForLink(BOB)).toBe(2);

    server.reply('GET', `/keys/devices/${BOB}`, 200, {
      devices: [
        {
          deviceId: 1,
          deviceName: 'old laptop',
          publicKey: 'x',
          isRevoked: false,
          identityKey: 'a',
          registrationId: 1,
          connected: false,
          lastSeenAt: '2026-01-01T00:00:00.000Z',
        },
        {
          deviceId: 2,
          deviceName: 'newer laptop',
          publicKey: 'x',
          isRevoked: false,
          identityKey: 'b',
          registrationId: 2,
          connected: false,
          lastSeenAt: '2026-05-01T00:00:00.000Z',
        },
      ],
    });

    expect(await SignalClientService.resolvePeerDeviceForLink(BOB)).toBe(2);
  });

  it('adopts the published key when the user verifies the peer', async () => {
    const { bob } = await publishIdentities();
    const bobKey = new Uint8Array(Buffer.from(bob.identityKey, 'base64'));

    // First contact pins the published key.
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, bobKey.buffer, 0, 1)).toBe(true);

    // The peer reinstalls: the directory publishes a new identity key.
    const libsignal = await loadLibsignal();
    const reinstalled = await libsignal.KeyHelper.generateIdentityKeyPair();
    const rotatedIdentityKey = Buffer.from(
      new Uint8Array(reinstalled.pubKey),
    ).toString('base64');
    server.reply('GET', `/keys/devices/${BOB}`, 200, {
      devices: [
        {
          deviceId: 1,
          deviceName: 'Bob phone',
          publicKey: bob.signedPreKeyPublic,
          isRevoked: false,
          identityKey: rotatedIdentityKey,
          registrationId: bob.registrationId,
          connected: true,
          lastSeenAt: '2026-11-28T10:00:00.000Z',
        },
      ],
    });
    server.reply('GET', `/keys/identity/${BOB}/1`, 200, {
      identity: {
        userId: BOB,
        deviceId: 1,
        registrationId: bob.registrationId,
        identityKey: rotatedIdentityKey,
      },
    });
    SignalClientService.invalidatePeerDevices(BOB);

    const rotatedKey = new Uint8Array(Buffer.from(rotatedIdentityKey, 'base64'));
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, rotatedKey.buffer, 0, 1)).toBe(false);

    await SignalClientService.setPeerVerified(ALICE, 1, BOB, 1, true);

    // The pin moved to the key the user vouched for ...
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, rotatedKey.buffer, 0, 1)).toBe(true);
    expect(await SignalStore.isPeerVerified(ALICE, 1, BOB, 1)).toBe(true);
    // ... and the key it replaced is no longer accepted.
    expect(await SignalStore.isTrustedIdentity(ALICE, 1, BOB, bobKey.buffer, 0, 1)).toBe(false);
  });
});
