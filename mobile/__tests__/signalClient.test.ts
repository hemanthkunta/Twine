import { beforeEach, describe, expect, it } from '@jest/globals';
import { base64ToArrayBuffer, loadLibsignal } from '../src/services/crypto';
import { SignalClientService } from '../src/services/signalClient';
import { SignalStore } from '../src/services/signalStore';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/**
 * The mobile client speaks the same Signal protocol as the browser client.
 * These checks exercise the real library against the real mobile store, so a
 * parity break between the two clients shows up here instead of on a phone.
 */
describe('mobile Signal client', () => {
  let server: FakeServer;

  beforeEach(() => {
    resetSecureStore();
    SignalClientService.reset();
    server = new FakeServer();
    server.install();
  });

  async function publishBundles() {
    const alice = await SignalClientService.generatePreKeyBundle(ALICE, 1, { preKeyCount: 3 });
    const bob = await SignalClientService.generatePreKeyBundle(BOB, 1, { preKeyCount: 3 });
    server.reply('GET', `/keys/bundle/${ALICE}/1`, 200, { bundle: alice });
    server.reply('GET', `/keys/bundle/${BOB}/1`, 200, { bundle: bob });
    return { alice, bob };
  }

  it('publishes only genuine one-time pre-keys', async () => {
    const { alice } = await publishBundles();

    expect(alice.oneTimePreKeys).toHaveLength(3);
    const ids = alice.oneTimePreKeys.map((key) => key.id);
    expect(new Set(ids).size).toBe(ids.length);
    // The long-lived base pre-key must never be served as a one-time key:
    // the peer deletes the id it sees, so a later handshake would derive a
    // different root key.
    expect(ids).not.toContain(alice.preKeyId);
  });

  it('reuses the key material instead of regenerating it', async () => {
    const { alice } = await publishBundles();

    const again = await SignalClientService.generatePreKeyBundle(ALICE, 1, { preKeyCount: 3 });

    expect(again.identityKey).toBe(alice.identityKey);
    expect(again.signedPreKeyId).toBe(alice.signedPreKeyId);
  });

  it('opens a message that was sealed for it', async () => {
    await publishBundles();
    expect(await SignalClientService.ensureSession(BOB, 1, ALICE, 1)).toBe(true);
    expect(await SignalClientService.ensureSession(ALICE, 1, BOB, 1)).toBe(true);

    const libsignal = await loadLibsignal();
    const bobAddress = new libsignal.SignalProtocolAddress(BOB, 1);
    const ciphertext = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'hello from alice');

    const aliceAddress = new libsignal.SignalProtocolAddress(ALICE, 1);
    const persisted: string[] = [];
    const plaintext = await SignalClientService.decrypt(
      BOB,
      1,
      aliceAddress,
      ciphertext,
      async (body) => {
        persisted.push(body);
      },
    );

    expect(plaintext).toBe('hello from alice');
    expect(persisted).toEqual(['hello from alice']);
  });

  it('keeps the message key unspent when the body could not be persisted', async () => {
    await publishBundles();
    await SignalClientService.ensureSession(BOB, 1, ALICE, 1);
    await SignalClientService.ensureSession(ALICE, 1, BOB, 1);

    const libsignal = await loadLibsignal();
    const bobAddress = new libsignal.SignalProtocolAddress(BOB, 1);
    const aliceAddress = new libsignal.SignalProtocolAddress(ALICE, 1);

    const ciphertext = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'second message');
    const before = await SignalStore.loadSession(BOB, 1, aliceAddress.toString());

    // The body cannot be stored (a full disk, a revoked key, ...).
    const plaintext = await SignalClientService.decrypt(
      BOB,
      1,
      aliceAddress,
      ciphertext,
      async () => {
        throw new Error('storage is full');
      },
    );
    expect(plaintext).toBe('second message');

    // The ratchet did not move, so the message can still be opened.
    const after = await SignalStore.loadSession(BOB, 1, aliceAddress.toString());
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));

    const persisted: string[] = [];
    const reopened = await SignalClientService.decrypt(
      BOB,
      1,
      aliceAddress,
      ciphertext,
      async (body) => {
        persisted.push(body);
      },
    );
    expect(reopened).toBe('second message');
    expect(persisted).toEqual(['second message']);
  });

  it('advances the ratchet once the body has been persisted', async () => {
    await publishBundles();
    await SignalClientService.ensureSession(BOB, 1, ALICE, 1);
    await SignalClientService.ensureSession(ALICE, 1, BOB, 1);

    const libsignal = await loadLibsignal();
    const bobAddress = new libsignal.SignalProtocolAddress(BOB, 1);
    const aliceAddress = new libsignal.SignalProtocolAddress(ALICE, 1);

    const before = await SignalStore.loadSession(BOB, 1, aliceAddress.toString());
    const ciphertext = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'ratchet me');
    await SignalClientService.decrypt(BOB, 1, aliceAddress, ciphertext, async () => {});
    const after = await SignalStore.loadSession(BOB, 1, aliceAddress.toString());

    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
  });

  it('trusts two installations of the same account separately', async () => {
    const { alice } = await publishBundles();
    const secondPhone = await SignalClientService.generatePreKeyBundle(ALICE, 2, {
      preKeyCount: 2,
    });
    server.reply('GET', `/keys/bundle/${ALICE}/2`, 200, { bundle: secondPhone });

    expect(await SignalClientService.ensureSession(BOB, 1, ALICE, 2)).toBe(true);
    expect(await SignalClientService.ensureSession(ALICE, 2, BOB, 1)).toBe(true);

    const libsignal = await loadLibsignal();
    const bobAddress = new libsignal.SignalProtocolAddress(BOB, 1);
    const ciphertext = await SignalClientService.encrypt(ALICE, 2, bobAddress, 'from the second phone');

    const alicePhone2 = new libsignal.SignalProtocolAddress(ALICE, 2);
    const plaintext = await SignalClientService.decrypt(
      BOB,
      1,
      alicePhone2,
      ciphertext,
      async () => {},
    );
    expect(plaintext).toBe('from the second phone');

    // Both installations have their own pin: the first phone's pin still
    // holds the first phone's key ...
    expect(
      await SignalStore.isTrustedIdentity(
        BOB,
        1,
        ALICE,
        base64ToArrayBuffer(alice.identityKey),
        0,
        1,
      ),
    ).toBe(true);
    // ... the second phone's pin holds the second phone's key ...
    expect(
      await SignalStore.isTrustedIdentity(
        BOB,
        1,
        ALICE,
        base64ToArrayBuffer(secondPhone.identityKey),
        0,
        2,
      ),
    ).toBe(true);
    // ... and the first phone's pin refuses the second phone's key. When both
    // installations shared one pin, they replaced each other and every send
    // failed closed.
    expect(
      await SignalStore.isTrustedIdentity(
        BOB,
        1,
        ALICE,
        base64ToArrayBuffer(secondPhone.identityKey),
        0,
        1,
      ),
    ).toBe(false);
  });

  it('opens the first message of a peer that had no session yet', async () => {
    // The phone publishes its bundle (device 2) ...
    const phone = await SignalClientService.generatePreKeyBundle(ALICE, 2, {
      preKeyCount: 3,
    });
    server.reply('GET', `/keys/bundle/${ALICE}/2`, 200, { bundle: phone });

    // ... and the peer publishes its own (every sender does).
    const peer = await SignalClientService.generatePreKeyBundle(BOB, 2, {
      preKeyCount: 3,
    });
    server.reply('GET', `/keys/bundle/${BOB}/2`, 200, { bundle: peer });

    // The peer builds the session from the published bundle — this is the
    // X3DH handshake, so the message that follows is a pre-key message.
    expect(await SignalClientService.ensureSession(BOB, 2, ALICE, 2)).toBe(true);

    const libsignal = await loadLibsignal();
    const phoneAddress = new libsignal.SignalProtocolAddress(ALICE, 2);
    const bobAddress = new libsignal.SignalProtocolAddress(BOB, 2);
    const ciphertext = await SignalClientService.encrypt(
      BOB,
      2,
      phoneAddress,
      'first contact',
    );

    const envelope = JSON.parse(
      Buffer.from(ciphertext, 'base64').toString('utf8'),
    );
    // A first message must be a pre-key message, otherwise the recipient
    // never learns the session.
    expect(envelope.type).toBe(3);

    // The phone has never talked to this peer: it has no session and never
    // fetched the peer's bundle.
    expect(
      await SignalStore.loadSession(ALICE, 2, bobAddress.toString()),
    ).toBeUndefined();

    const plaintext = await SignalClientService.decrypt(
      ALICE,
      2,
      bobAddress,
      ciphertext,
      async () => {},
    );

    expect(plaintext).toBe('first contact');
  });
});
