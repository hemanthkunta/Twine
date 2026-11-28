import { beforeEach, describe, expect, it } from '@jest/globals';
import { loadLibsignal } from '../src/services/crypto';
import { SignalProtocolStore, SignalStore } from '../src/services/signalStore';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

const USER = 'usr_alice_001';
const PEER = 'usr_bob_002';

/**
 * The mobile store is the phone's counterpart of the browser's IndexedDB
 * store. These checks pin the properties the E2EE fixes depend on:
 * per-installation key material, per-device-link trust, and the rule that a
 * message key is only spent once its body has been taken.
 */
describe('mobile Signal store', () => {
  beforeEach(() => {
    resetSecureStore();
  });

  it('keeps the identity key pair per installation', async () => {
    const libsignal = await loadLibsignal();
    const pair = await libsignal.KeyHelper.generateIdentityKeyPair();

    await SignalStore.putIdentityKeyPair(USER, 1, pair);

    expect(await SignalStore.getIdentityKeyPair(USER, 1)).toBeDefined();
    // A second installation of the same account has its own identity.
    expect(await SignalStore.getIdentityKeyPair(USER, 2)).toBeUndefined();
  });

  it('pins trust per device link, not per account', async () => {
    const store = new SignalProtocolStore(USER, 1);
    const firstPhone = new Uint8Array([1, 2, 3]).buffer;
    const secondPhone = new Uint8Array([4, 5, 6]).buffer;

    // First contact with the peer's first device: trust on first use.
    expect(await store.withPeerDevice(1).isTrustedIdentity(PEER, firstPhone, 0)).toBe(true);
    // A changed key on that device is refused.
    expect(await store.withPeerDevice(1).isTrustedIdentity(PEER, secondPhone, 0)).toBe(false);
    // The peer's *other* device has its own pin, so its key is accepted.
    expect(await store.withPeerDevice(2).isTrustedIdentity(PEER, secondPhone, 0)).toBe(true);
    // ... and the first device's pin is untouched by that.
    expect(await store.withPeerDevice(1).isTrustedIdentity(PEER, firstPhone, 0)).toBe(true);
  });

  it('does not mistake trust on first use for an explicit verification', async () => {
    const key = new Uint8Array([7, 7, 7]).buffer;
    await SignalStore.isTrustedIdentity(USER, 1, PEER, key, 0, 3);

    // Trust on first use is enough to read the peer, but it is not the user
    // comparing safety numbers — that decision is a separate, explicit act.
    expect(await SignalStore.isPeerVerified(USER, 1, PEER, 3)).toBe(false);
  });

  it('holds the ratchet write back until the body has been taken', async () => {
    const store = new SignalProtocolStore(USER, 1);
    const record = { serialized: 'ratchet-state' } as any;

    store.deferDurableWrites();
    await store.storeSession(`${PEER}.1`, record);

    // Nothing has been written yet: the message key is still unspent.
    expect(await SignalStore.loadSession(USER, 1, `${PEER}.1`)).toBeUndefined();

    await store.commitDeferredWrites();
    expect(await SignalStore.loadSession(USER, 1, `${PEER}.1`)).toBeDefined();
  });

  it('drops the held-back write when the body could not be persisted', async () => {
    const store = new SignalProtocolStore(USER, 1);

    store.deferDurableWrites();
    await store.storeSession(`${PEER}.1`, { serialized: 'ratchet-state' } as any);
    store.discardDeferredWrites();

    // The ratchet did not move, so the message can be opened again.
    expect(await SignalStore.loadSession(USER, 1, `${PEER}.1`)).toBeUndefined();
  });

  it('keeps a consumed one-time pre-key until the body has been taken', async () => {
    const libsignal = await loadLibsignal();
    const pair = await libsignal.KeyHelper.generatePreKey(4242);
    await SignalStore.storePreKey(USER, 1, 4242, pair, 'otk');
    const store = new SignalProtocolStore(USER, 1);

    store.deferDurableWrites();
    await store.removePreKey(4242);

    const during = await SignalStore.listPreKeys(USER, 1);
    expect(during.map((key) => key.preKeyId)).toContain(4242);

    await store.commitDeferredWrites();
    const after = await SignalStore.listPreKeys(USER, 1);
    expect(after.map((key) => key.preKeyId)).not.toContain(4242);
  });

  it('keeps a consumed one-time pre-key when the body could not be persisted', async () => {
    const libsignal = await loadLibsignal();
    const pair = await libsignal.KeyHelper.generatePreKey(4243);
    await SignalStore.storePreKey(USER, 1, 4243, pair, 'otk');
    const store = new SignalProtocolStore(USER, 1);

    store.deferDurableWrites();
    await store.removePreKey(4243);
    store.discardDeferredWrites();

    // The pre-key was not spent, so the same handshake can be replayed.
    const keys = await SignalStore.listPreKeys(USER, 1);
    expect(keys.map((key) => key.preKeyId)).toContain(4243);
  });

  it('never lets a one-time removal take the long-lived base pre-key', async () => {
    const libsignal = await loadLibsignal();
    const pair = await libsignal.KeyHelper.generatePreKey(77);
    await SignalStore.storePreKey(USER, 1, 77, pair, 'base');

    await SignalStore.removePreKey(USER, 1, 77);

    const keys = await SignalStore.listPreKeys(USER, 1);
    expect(keys.map((key) => key.preKeyId)).toContain(77);
  });

  it('never hands out a pre-key id twice', async () => {
    const libsignal = await loadLibsignal();
    const first = await libsignal.KeyHelper.generatePreKey(1);
    await SignalStore.storePreKey(USER, 1, 1, first, 'otk');
    await SignalStore.removePreKey(USER, 1, 1);

    // The counter only moves forward, even though the key is gone.
    const next = await SignalStore.getNextPreKeyId(USER, 1);
    expect(next).toBeGreaterThan(1);
  });

  it('remembers one install id for the app and one device record per account', async () => {
    expect(await SignalStore.getInstallId()).toBeNull();

    await SignalStore.putInstallId('mobile_abc123');
    expect(await SignalStore.getInstallId()).toBe('mobile_abc123');

    await SignalStore.putDeviceRecord(USER, { wsDeviceId: 'ws-1', e2eeDeviceId: 3 });
    expect(await SignalStore.getDeviceRecord(USER)).toEqual({
      wsDeviceId: 'ws-1',
      e2eeDeviceId: 3,
    });
    expect(await SignalStore.getDeviceRecord(PEER)).toBeNull();
  });

  it('keeps the group sender-key state per chat', async () => {
    await SignalStore.putGroupSelfState('chat-1', {
      chainKeyHex: 'aa',
      iteration: 2,
      deviceId: 1,
    } as any);

    expect(await SignalStore.getGroupSelfState('chat-1')).toMatchObject({ iteration: 2 });
    expect(await SignalStore.getGroupSelfState('chat-2')).toBeNull();
  });
});
