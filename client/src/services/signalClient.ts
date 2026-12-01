import {
  SignalProtocolAddress,
  SessionBuilder,
  SessionCipher,
  KeyHelper,
  KeyPairType,
  SessionRecordType,
  PreKeyPairType,
  SignedPreKeyPairType,
  DeviceType,
} from 'libsignal-protocol-typescript';
import { SessionRecord } from 'libsignal-protocol-typescript/lib/session-record.js';
import { SessionLock } from 'libsignal-protocol-typescript/lib/session-lock.js';
import { offlineStorage } from './storage';
import type { DurableWrite } from './storage';
import { SignalProtocolStore } from './signalStore';
import { ApiService } from './api';
import { DeviceService } from './device';
import { MessageType } from '../types/index';

/** A device of a peer, as the directory publishes it. */
export interface PeerDevice {
  deviceId: number;
  deviceName: string | null;
  publicKey: string;
  isRevoked: boolean;
  /** The Signal identity key this device publishes. */
  identityKey: string | null;
  /** Whether the device currently holds a live WebSocket. */
  connected: boolean;
  /** When the device was last seen, so the newest one can be picked. */
  lastSeenAt: string | null;
}

/**
 * A peer device that no longer exists.
 *
 * The account links a bounded number of installations; when it links more,
 * the least recently seen ones are dropped. A seal that still targets such a
 * device has to skip it rather than wait for key material that will never
 * arrive.
 */
export class PeerDeviceGoneError extends Error {
    constructor(
        public readonly peerUserId: string,
        public readonly peerDeviceId: number
    ) {
        super(`Peer device ${peerUserId}:${peerDeviceId} is no longer registered`);
        this.name = 'PeerDeviceGoneError';
    }
}

export class SignalClientService {
  private static stores = new Map<string, SignalProtocolStore>();

  /**
   * In-flight X3DH handshakes, keyed by `<localUser>:<localDevice>-><remoteName>.<remoteDevice>`.
   *
   * A burst of sends checks `getSessionRecord` before the first handshake has
   * finished, so every message in the burst would start its own handshake,
   * generate its own pre-key material, and race to overwrite the session record.
   * Sharing one promise means one handshake per peer per burst.
   */
  private static pendingSessions = new Map<string, Promise<boolean>>();

  /**
   * Per-peer-device queue for everything that touches one Signal session.
   *
   * The ratchet record of a peer holds *both* chains — the one we send on and
   * the one we receive on — so an encrypt and a decrypt of the same peer must
   * never overlap: each of them loads the record, advances one chain and
   * writes the whole record back, and the second writer would drop the first
   * writer's advance.
   *
   * libsignal's own lock only covers its own call. The decrypt additionally
   * holds back the write of the advanced ratchet until the body it unlocked
   * is durable (see `SignalProtocolStore.deferDurableWrites`), and that write
   * happens outside the library's lock — so the ordering is enforced here.
   */
  private static pendingSessionOps = new Map<string, Promise<void>>();

  /**
   * Cached peer device lists.
   *
   * A send seals once per device of the recipient, so the list is read on
   * every message. The cache keeps that to one request per peer per TTL; a
   * device that appears in the meantime is picked up on the next send after
   * the TTL, which is what the live presence feed is for anyway.
   */
  private static peerDeviceCache = new Map<string, { devices: PeerDevice[]; expiresAt: number }>();
  private static readonly PEER_DEVICE_CACHE_TTL_MS = 5_000;

  /**
   * Cached peer identity keys.
   *
   * The identity of a device is needed on every seal *and* on every inbound
   * decrypt. It travels with the device list, which is cached separately, so
   * this cache only covers the single-device fallback.
   */
  private static peerIdentityCache = new Map<string, { key: ArrayBuffer; expiresAt: number }>();
  private static readonly PEER_IDENTITY_CACHE_TTL_MS = 10_000;

  private static getStore(userId: string, deviceId: number): SignalProtocolStore {
    const key = `${userId}:${deviceId}`;
    let store = this.stores.get(key);
    if (!store) {
      store = new SignalProtocolStore(userId, deviceId);
      this.stores.set(key, store);
    }
    return store;
  }

  /**
   * The store view libsignal talks to for one peer device.
   *
   * libsignal hands the trust callback only the peer's *name*
   * (`isTrustedIdentity(remoteAddress.name, ...)`), so the device id has to
   * come from here. Trust is per device link — two installations of one
   * account hold different identity keys — so an unscoped view would make one
   * device's pin overwrite the other's.
   */
  private static scopedStore(userId: string, deviceId: number, peerDeviceId: number): SignalProtocolStore {
    return this.getStore(userId, deviceId).withPeerDevice(peerDeviceId);
  }

  /** Drop cached lookups (logout / account switch). */
  static reset(): void {
    this.stores.clear();
    this.peerDeviceCache.clear();
    this.peerIdentityCache.clear();
  }

  /**
   * ========================================================================
   * TRUST MODEL & SAFETY NUMBER VERIFICATION
   * ========================================================================
   *
   * This service implements Signal Protocol's trust model:
   *
   * 1. **Trust-On-First-Use (TOFU)**: On first contact, the client accepts
   *    whatever identity key the server provides and stores it locally.
   *
   * 2. **Key Continuity**: On subsequent contacts, if the identity key differs
   *    from the stored one, the client REJECTS the new key (fail-closed) and
   *    refuses to encrypt/decrypt until the user explicitly verifies the change.
   *
   * 3. **Safety Number Verification**: Users can compare a 60-digit safety number
   *    (derived from both parties' Ed25519 identity keys) via QR code or manual
   *    comparison. When both users mark the peer as "Verified", the client
   *    records this explicit trust decision.
   *
   * 4. **Explicit Verification Required for Active MITM Protection**:
   *    - Without verification: Protected against passive eavesdropping only
   *    - With verification: Protected against active MITM (server substitution)
   *
   * The methods `computeSafetyNumber`, `isPeerVerified`, and `setPeerVerified`
   * implement this flow. See SignalProtocolStore for the storage logic.
   */

  // Generate a unique device ID
  static async generateDeviceId(): Promise<number> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('devices', 'readonly');
      const store = txn.objectStore('devices');
      const req = store.getAll();
      req.onsuccess = () => {
        const devices = req.result || [];
        const maxId = devices.reduce((max, d) => Math.max(max, d.deviceId || 0), 0);
        resolve(maxId + 1);
      };
      req.onerror = () => reject(req.error);
    });
  }

  // Generate identity key pair for this device
  static async generateIdentityKey(): Promise<{ privateKey: CryptoKey; publicKey: CryptoKey }> {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    );
    return { privateKey: keyPair.privateKey, publicKey: keyPair.publicKey };
  }

  // Store identity key in IndexedDB (identity_keys store already exists)
  static async storeIdentityKey(userId: string, deviceId: number, keyPair: { privateKey: ArrayBuffer; publicKey: ArrayBuffer }): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('identity_keys', 'readwrite');
      const store = txn.objectStore('identity_keys');
      store.put({ id: `${userId}:${deviceId}`, userId, deviceId, publicKey: keyPair.publicKey, privateKey: keyPair.privateKey });
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  // Load identity key
  static async loadIdentityKey(userId: string, deviceId: number): Promise<{ privateKey: CryptoKey; publicKey: CryptoKey } | null> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('identity_keys', 'readonly');
      const store = txn.objectStore('identity_keys');
      const req = store.get(`${userId}:${deviceId}`);
      req.onsuccess = async () => {
        const record = req.result;
        if (!record) return resolve(null);
        const privateKey = await crypto.subtle.importKey('pkcs8', record.privateKey, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits']);
        const publicKey = await crypto.subtle.importKey('spki', record.publicKey, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
        resolve({ privateKey, publicKey });
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * The bundle this device publishes.
   *
   * Everything in it is *existing* key material: the identity key, the signed
   * pre-key, the base pre-key and the one-time pre-keys are created once and
   * then reused. The previous implementation generated a fresh base pre-key
   * and 100 fresh one-time pre-keys on **every** publish, which meant every
   * sign-in withdrew the pool the directory was still handing out and
   * replaced it with keys no peer had ever seen.
   *
   * The base pre-key is kept out of the published one-time list on purpose:
   * it is not single-use, and the recipient deletes the pre-key id it sees
   * in the first pre-key message — so serving the base key as the X3DH OPK
   * makes every later handshake derive a different root key (and fail with
   * an opaque `OperationError`).
   */
  private static async ensureKeyMaterial(userId: string, deviceId: number, targetCount: number): Promise<{
    registrationId: number;
    deviceId: number;
    preKeyId: number;
    preKeyPublic: string;
    signedPreKeyId: number;
    signedPreKeyPublic: string;
    signedPreKeySignature: string;
    identityKey: string;
    oneTimePreKeys: Array<{ id: number; publicKey: string }>;
  }> {
    const store = this.getStore(userId, deviceId);
    const registrationId = (await store.getLocalRegistrationId()) || (KeyHelper.generateRegistrationId() || 1);

    const existingPair = await store.getIdentityKeyPair();
    const identityKeyPair = existingPair ?? await KeyHelper.generateIdentityKeyPair();
    await store.putIdentityKeyPair(identityKeyPair);
    await store.putLocalRegistrationId(registrationId);

    const existingSigned = await store.loadSignedPreKey(1);
    const signature = await store.loadSignedPreKeySignature(1);
    const signedPreKeyPair: SignedPreKeyPairType = existingSigned && signature
      ? { keyId: 1, keyPair: existingSigned, signature }
      : await KeyHelper.generateSignedPreKey(identityKeyPair, 1);
    await store.storeSignedPreKey(signedPreKeyPair.keyId, signedPreKeyPair.keyPair);
    await store.storeSignedPreKeySignature(signedPreKeyPair.keyId, signedPreKeyPair.signature);

    const toB64 = (ab: ArrayBuffer) => btoa(String.fromCharCode(...Array.from(new Uint8Array(ab))));

    const preKeys = await store.listPreKeys();
    let base = preKeys.find((preKey) => preKey.kind === 'base');
    let oneTimePreKeys = preKeys.filter((preKey) => preKey.kind === 'otk');

    // The base pre-key is created once and then kept. It is *not* part of the
    // one-time pool: it is not single-use, and the recipient deletes the
    // pre-key id it sees in the first pre-key message.
    if (!base) {
      const [baseId] = await this.allocatePreKeyIds(store, 1, new Set(preKeys.map((preKey) => preKey.preKeyId)));
      const basePair: PreKeyPairType = await KeyHelper.generatePreKey(baseId);
      await store.storePreKey(basePair.keyId, basePair.keyPair, 'base');
      base = {
        preKeyId: basePair.keyId,
        kind: 'base' as const,
        pubKey: basePair.keyPair.pubKey,
        privKey: basePair.keyPair.privKey,
      };
    }

    // Top the one-time pool up. Ids are handed out by a counter that only
    // moves forward, so a fresh key can never reuse the id of a key a peer
    // has already consumed.
    if (oneTimePreKeys.length < targetCount) {
      const taken = new Set(preKeys.map((preKey) => preKey.preKeyId));
      const ids = await this.allocatePreKeyIds(store, targetCount - oneTimePreKeys.length, taken);
      const generated: typeof oneTimePreKeys = [];
      for (const id of ids) {
        const otpk: PreKeyPairType = await KeyHelper.generatePreKey(id);
        await store.storePreKey(otpk.keyId, otpk.keyPair, 'otk');
        generated.push({
          preKeyId: otpk.keyId,
          kind: 'otk' as const,
          pubKey: otpk.keyPair.pubKey,
          privKey: otpk.keyPair.privKey,
        });
      }
      oneTimePreKeys = oneTimePreKeys.concat(generated);
    }

    const result = {
      registrationId,
      deviceId,
      preKeyId: base.preKeyId,
      preKeyPublic: toB64(base.pubKey),
      signedPreKeyId: signedPreKeyPair.keyId,
      signedPreKeyPublic: toB64(signedPreKeyPair.keyPair.pubKey),
      signedPreKeySignature: toB64(signedPreKeyPair.signature),
      identityKey: toB64(identityKeyPair.pubKey),
      oneTimePreKeys: oneTimePreKeys.map((preKey) => ({
        id: preKey.preKeyId,
        publicKey: toB64(preKey.pubKey),
      })),
    };
    return result;
  }

  /**
   * Hand out `count` one-time pre-key ids that are not in use.
   *
   * The counter is persisted and only ever moves forward. Deriving the next
   * id from the keys that happen to be in storage would be wrong: a consumed
   * key is removed from the local store, so the highest surviving id can go
   * *down* and a fresh key could reuse the id of a key a peer has already
   * used — which would then be served with a different public half than the
   * one the peer derived its root key from.
   *
   * The same applies to an installation that predates the counter: its
   * legacy ids (a random base id plus 100 consecutive one-time ids, possibly
   * topped up repeatedly) can reach past the ids that are still in local
   * storage, so the counter starts above the whole legacy range instead of
   * at "highest surviving id + 1".
   */
  private static async allocatePreKeyIds(
    store: SignalProtocolStore,
    count: number,
    taken: Set<number>
  ): Promise<number[]> {
    // Above every id the legacy scheme could issue (a random base id below
    // 0xffff00, plus 100 consecutive one-time ids per replenishment).
    const LEGACY_PREKEY_ID_FLOOR = 0x2000000;
    // libsignal accepts any non-negative integer as a pre-key id; stay
    // inside the signed 32-bit range so the id survives a round trip through
    // SQLite and JSON unchanged.
    const MAX_ID = 0x7fffffff;

    let next = await store.getNextPreKeyId();
    if (!next || next < LEGACY_PREKEY_ID_FLOOR) {
      next = LEGACY_PREKEY_ID_FLOOR;
    }

    const ids: number[] = [];
    while (ids.length < count) {
      if (next <= 0 || next > MAX_ID) next = LEGACY_PREKEY_ID_FLOOR;
      if (!taken.has(next)) {
        taken.add(next);
        ids.push(next);
      }
      next++;
    }

    await store.setNextPreKeyId(next);
    return ids;
  }

  /** Build (or refresh) the pre-key bundle this device publishes. */
  static async generatePreKeyBundle(userId: string, deviceId: number, options: { preKeyCount?: number } = {}): Promise<{
    registrationId: number;
    deviceId: number;
    preKeyId: number;
    preKeyPublic: string;
    signedPreKeyId: number;
    signedPreKeyPublic: string;
    signedPreKeySignature: string;
    identityKey: string;
    oneTimePreKeys: Array<{ id: number; publicKey: string }>;
  }> {
    return this.ensureKeyMaterial(userId, deviceId, options.preKeyCount ?? 100);
  }

  /**
   * Build a pre-key bundle from EXISTING keys in storage (no new key generation).
   * Used by replenishPreKeysIfNeeded and rotateSignedPreKey to avoid duplicating keys.
   *
   * The base pre-key is *not* part of the published one-time list: it is not
   * single-use, and the recipient deletes the pre-key id it sees in the first
   * pre-key message. Publishing it as an OPK would make every later handshake
   * derive a different root key (and fail with an opaque `OperationError`).
   */
  static async buildPreKeyBundleFromExisting(userId: string, deviceId: number): Promise<{
    registrationId: number;
    deviceId: number;
    preKeyId: number;
    preKeyPublic: string;
    signedPreKeyId: number;
    signedPreKeyPublic: string;
    signedPreKeySignature: string;
    identityKey: string;
    oneTimePreKeys: Array<{ id: number; publicKey: string }>;
  }> {
    const store = this.getStore(userId, deviceId);
    const identityKeyPair = await store.getIdentityKeyPair();
    if (!identityKeyPair) {
      throw new Error('Identity key not found');
    }
    const preKeys = await store.listPreKeys();
    const oneTimeCount = preKeys.filter((preKey) => preKey.kind === 'otk').length;
    return this.ensureKeyMaterial(userId, deviceId, oneTimeCount);
  }

  /**
   * Check the number of available one-time pre-keys in local storage.
   * Returns the count of unused pre-keys.
   */
  static async getPreKeyCount(userId: string, deviceId: number): Promise<number> {
    const store = this.getStore(userId, deviceId);
    const preKeys = await store.listPreKeys();
    return preKeys.filter((preKey) => preKey.kind === 'otk').length;
  }

  /**
   * Check if signed pre-key needs rotation (older than 7 days).
   * Returns true if rotation is needed.
   */
  static async needsSignedPreKeyRotation(userId: string, deviceId: number): Promise<boolean> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('signed_pre_keys', 'readonly');
      const store = txn.objectStore('signed_pre_keys');
      const index = store.index('deviceId');
      const range = IDBKeyRange.only(deviceId);
      const req = index.openCursor(range);
      req.onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest).result;
        if (cursor) {
          const record = cursor.value;
          const createdAt = record.createdAt ? new Date(record.createdAt).getTime() : 0;
          const age = Date.now() - createdAt;
          const sevenDays = 7 * 24 * 60 * 60 * 1000;
          resolve(age > sevenDays);
        } else {
          // No signed pre-key exists, needs creation
          resolve(true);
        }
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Replenish one-time pre-keys if count falls below threshold.
   * Generates new pre-keys and publishes updated bundle to server.
   */
  static async replenishPreKeysIfNeeded(
    userId: string,
    deviceId: number,
    threshold: number = 20,
    targetCount: number = 100
  ): Promise<boolean> {
    const currentCount = await this.getPreKeyCount(userId, deviceId);
    if (currentCount >= threshold) {
      return false; // No replenishment needed
    }

    console.log(`[E2EE] Pre-key count (${currentCount}) below threshold (${threshold}), replenishing to ${targetCount}`);

    // Generate new pre-key bundle with additional keys
    const store = this.getStore(userId, deviceId);
    const identityKeyPair = await store.getIdentityKeyPair();
    if (!identityKeyPair) {
      throw new Error('Identity key not found for pre-key replenishment');
    }

    const toB64 = (ab: ArrayBuffer) => btoa(String.fromCharCode(...Array.from(new Uint8Array(ab))));

    // Generate additional pre-keys. The ids come from the monotonic counter,
    // so a fresh key can never reuse the id of a key a peer has consumed.
    const additionalKeys = targetCount - currentCount;
    const existing = await store.listPreKeys();
    const taken = new Set(existing.map((preKey) => preKey.preKeyId));
    const ids = await this.allocatePreKeyIds(store, additionalKeys, taken);
    const oneTimePreKeys = [];
    for (const id of ids) {
      const otpk: PreKeyPairType = await KeyHelper.generatePreKey(id);
      await store.storePreKey(otpk.keyId, otpk.keyPair, 'otk');
      oneTimePreKeys.push({
        id: otpk.keyId,
        publicKey: toB64(otpk.keyPair.pubKey)
      });
    }

    // Build bundle from existing keys (including newly added) and publish
    const bundle = await this.buildPreKeyBundleFromExisting(userId, deviceId);
    await ApiService.publishPreKeyBundle({
      registrationId: bundle.registrationId,
      deviceId: bundle.deviceId,
      preKeyId: bundle.preKeyId,
      preKeyPublic: bundle.preKeyPublic,
      signedPreKeyId: bundle.signedPreKeyId,
      signedPreKeyPublic: bundle.signedPreKeyPublic,
      signedPreKeySignature: bundle.signedPreKeySignature,
      identityKey: bundle.identityKey,
      oneTimePreKeys: bundle.oneTimePreKeys,
    });

    return true;
  }

  /**
   * Rotate the signed pre-key (generate new one, publish updated bundle).
   * Should be called every 7 days.
   */
  static async rotateSignedPreKey(userId: string, deviceId: number): Promise<void> {
    console.log('[E2EE] Rotating signed pre-key');

    const store = this.getStore(userId, deviceId);
    const identityKeyPair = await store.getIdentityKeyPair();
    if (!identityKeyPair) {
      throw new Error('Identity key not found for signed pre-key rotation');
    }

    // Generate new signed pre-key with incremented key ID
    const db = await offlineStorage.getDB();
    let maxSignedPreKeyId = 0;
    await new Promise<void>((resolve, reject) => {
      const txn = db.transaction('signed_pre_keys', 'readonly');
      const store = txn.objectStore('signed_pre_keys');
      const index = store.index('deviceId');
      const range = IDBKeyRange.only(deviceId);
      const req = index.openCursor(range);
      req.onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest).result;
        if (cursor) {
          maxSignedPreKeyId = Math.max(maxSignedPreKeyId, cursor.value.signedPreKeyId);
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => reject(req.error);
    });

    const newSignedPreKeyId = maxSignedPreKeyId + 1;
    const signedPreKeyPair: SignedPreKeyPairType = await KeyHelper.generateSignedPreKey(identityKeyPair, newSignedPreKeyId);
    await store.storeSignedPreKey(signedPreKeyPair.keyId, signedPreKeyPair.keyPair);
    await store.storeSignedPreKeySignature(signedPreKeyPair.keyId, signedPreKeyPair.signature);

    // Remove old signed pre-key to keep only the latest
    if (maxSignedPreKeyId > 0) {
      await store.removeSignedPreKey(maxSignedPreKeyId);
    }

    // Build bundle from existing keys (including new signed pre-key) and publish
    const bundle = await this.buildPreKeyBundleFromExisting(userId, deviceId);
    await ApiService.publishPreKeyBundle({
      registrationId: bundle.registrationId,
      deviceId: bundle.deviceId,
      preKeyId: bundle.preKeyId,
      preKeyPublic: bundle.preKeyPublic,
      signedPreKeyId: bundle.signedPreKeyId,
      signedPreKeyPublic: bundle.signedPreKeyPublic,
      signedPreKeySignature: bundle.signedPreKeySignature,
      identityKey: bundle.identityKey,
      oneTimePreKeys: bundle.oneTimePreKeys,
    });
  }

  /**
   * Schedule automatic signed pre-key rotation every 7 days.
   * Returns a cleanup function to stop the timer.
   */
  static scheduleSignedPreKeyRotation(userId: string, deviceId: number): () => void {
    const intervalMs = 7 * 24 * 60 * 60 * 1000; // 7 days

    const checkAndRotate = async () => {
      try {
        const needsRotation = await this.needsSignedPreKeyRotation(userId, deviceId);
        if (needsRotation) {
          await this.rotateSignedPreKey(userId, deviceId);
        }
      } catch (err) {
        console.error('[E2EE] Failed to rotate signed pre-key:', err);
      }
    };

    // Run initial check
    checkAndRotate();

    // Set up interval
    const intervalId = setInterval(checkAndRotate, intervalMs);

    return () => clearInterval(intervalId);
  }

  /**
   * Schedule automatic pre-key replenishment check every hour.
   * Returns a cleanup function to stop the timer.
   */
  static schedulePreKeyReplenishment(
    userId: string,
    deviceId: number,
    threshold: number = 20,
    targetCount: number = 100
  ): () => void {
    const intervalMs = 60 * 60 * 1000; // 1 hour

    const checkAndReplenish = async () => {
      try {
        await this.replenishPreKeysIfNeeded(userId, deviceId, threshold, targetCount);
      } catch (err) {
        console.error('[E2EE] Failed to replenish pre-keys:', err);
      }
    };

    // Run initial check
    checkAndReplenish();

    // Set up interval
    const intervalId = setInterval(checkAndReplenish, intervalMs);

    return () => clearInterval(intervalId);
  }

  static async getSessionRecord(userId: string, deviceId: number, remoteAddress: SignalProtocolAddress): Promise<string | undefined> {
    const store = this.getStore(userId, deviceId);
    return store.loadSession(remoteAddress.toString());
  }

  static async storeSessionRecord(userId: string, deviceId: number, remoteAddress: SignalProtocolAddress, record: string): Promise<void> {
    const store = this.getStore(userId, deviceId);
    return store.storeSession(remoteAddress.toString(), record);
  }

  /**
   * Clear pendingPreKey from session record after a successful pre-key message encryption.
   * The library sets pendingPreKey during session establishment but doesn't clear it after
   * the first pre-key message is sent. We must clear it to prevent subsequent messages
   * from incorrectly being sent as pre-key messages.
   * Runs within SessionLock to prevent race conditions with concurrent encryptions.
   * Uses the same lock key format as the library: remoteAddress.toString() (name.deviceId).
   */
  static async clearPendingPreKey(userId: string, deviceId: number, remoteAddress: SignalProtocolAddress): Promise<void> {
    const lockKey = remoteAddress.toString(); // library uses name.deviceId format
    const encodedAddress = remoteAddress.toString(); // `storeSession`/`loadSession` key on name.deviceId
    // Use SessionLock to serialize with concurrent encryptions for the same remote address
    await SessionLock.queueJobForNumber(lockKey, async () => {
      const store = this.getStore(userId, deviceId);
      const serialized = await store.loadSession(encodedAddress);
      if (!serialized) return;

      const record = SessionRecord.deserialize(serialized);
      let modified = false;
      for (const key of Object.keys(record.sessions)) {
        const session = record.sessions[key];
        if (session.pendingPreKey !== undefined) {
          delete session.pendingPreKey;
          modified = true;
        }
      }
      if (modified) {
        await store.storeSession(encodedAddress, record.serialize());
      }
    });
  }

  /**
   * Run one session operation after the previous one for the same peer.
   *
   * The queue is per peer *device* and covers both directions, because the
   * ratchet record of a peer holds the sending and the receiving chain.
   */
  private static queueSessionOp<T>(key: string, op: () => Promise<T>): Promise<T> {
    const previous = this.pendingSessionOps.get(key) ?? Promise.resolve();
    const run = previous.then(op, op);
    const tail = run.then(() => undefined, () => undefined);
    this.pendingSessionOps.set(key, tail);
    tail.finally(() => {
      if (this.pendingSessionOps.get(key) === tail) {
        this.pendingSessionOps.delete(key);
      }
    });
    return run;
  }

  static async encrypt(userId: string, deviceId: number, remoteAddress: SignalProtocolAddress, plaintext: string): Promise<string> {
    // Serialize sends to one peer device on our own queue as well as the
    // library's. `encryptOnce` has to clear `pendingPreKey` *before* the next
    // send reads the session record, and the library's own lock cannot express
    // that ordering because the clear has to happen after its job returns.
    const key = `${userId}:${deviceId}->${remoteAddress.toString()}`;
    return this.queueSessionOp(key, () => this.encryptOnce(userId, deviceId, remoteAddress, plaintext));
  }

  private static async encryptOnce(userId: string, deviceId: number, remoteAddress: SignalProtocolAddress, plaintext: string): Promise<string> {
    const store = this.scopedStore(userId, deviceId, remoteAddress.getDeviceId());
    const cipher = new SessionCipher(store, remoteAddress);
    const plaintextBytes = new TextEncoder().encode(plaintext);
    const ciphertext = await cipher.encrypt(plaintextBytes.buffer);

    // libsignal leaves `pendingPreKey` set after the handshake, so without this
    // every subsequent send is another PreKeySignalMessage. Each repeat re-runs
    // X3DH against an OTK the recipient has already consumed, so only the first
    // message of a burst is openable. Clearing the flag turns the next send into
    // a plain Whisper message on the established ratchet.
    if (ciphertext.type === 3) {
      await this.clearPendingPreKey(userId, deviceId, remoteAddress);
    }

    // ciphertext is MessageType { type, body, registrationId }; serialize as base64 JSON.
    const bodyArray = typeof ciphertext.body === 'string'
      ? Array.from(ciphertext.body, c => c.charCodeAt(0))
      : Array.from(new Uint8Array(ciphertext.body as unknown as ArrayBuffer));
    const msgJson = JSON.stringify({ type: ciphertext.type, body: bodyArray, registrationId: ciphertext.registrationId ?? 0 });
    return btoa(msgJson);
  }

  /**
   * Open a sealed message.
   *
   * `persistPlaintext` receives the body and returns the write that stores it.
   * That write is committed in the *same* transaction as the ratchet that
   * spends the message key, so the body and the key that unlocked it become
   * durable together.
   *
   * This is what keeps a page teardown from destroying a message: a Signal
   * message key is single-use, so a ratchet that moved past a message whose
   * body was never stored is a body that can never be read again — and a
   * ratchet that did *not* move past it would leave every later message
   * undecryptable. All or nothing is the only safe outcome.
   *
   * If the transaction fails, the ratchet is *not* advanced: the key stays
   * unspent and the message can be opened again later.
   */
  static async decrypt(
    userId: string, deviceId: number, remoteAddress: SignalProtocolAddress,
    ciphertextB64: string,
    persistPlaintext?: (plaintext: string) => Promise<DurableWrite | void>
  ): Promise<string> {
    const key = `${userId}:${deviceId}->${remoteAddress.toString()}`;
    return this.queueSessionOp(key, () =>
      this.decryptOnce(userId, deviceId, remoteAddress, ciphertextB64, persistPlaintext)
    );
  }

  private static async decryptOnce(
    userId: string, deviceId: number, remoteAddress: SignalProtocolAddress,
    ciphertextB64: string,
    persistPlaintext?: (plaintext: string) => Promise<DurableWrite | void>
  ): Promise<string> {
    const store = this.scopedStore(userId, deviceId, remoteAddress.getDeviceId());
    const cipher = new SessionCipher(store, remoteAddress);
    const msgObj = JSON.parse(atob(ciphertextB64));
    const bodyBytes = new Uint8Array(msgObj.body).buffer;

    // Hold back the write of the advanced ratchet (and of the pre-key the
    // handshake spent) until the body is durable.
    store.deferDurableWrites();

    let plaintext: string;
    try {
      const bytes = msgObj.type === 3
        ? await cipher.decryptPreKeyWhisperMessage(bodyBytes)
        : await cipher.decryptWhisperMessage(bodyBytes);
      plaintext = new TextDecoder().decode(bytes);
    } catch (err) {
      // The open failed, so nothing was spent: drop the held-back writes.
      store.discardDeferredWrites();
      throw err;
    }

    try {
      const extra = persistPlaintext ? await persistPlaintext(plaintext) : undefined;
      // The body and the advanced ratchet become durable together.
      await store.commitDeferredWrites(extra || undefined);
    } catch (err) {
      // Nothing became durable, so the key stays unspent: the message can
      // still be opened later, and the body is returned to the caller either
      // way.
      store.discardDeferredWrites();
      console.warn(
        '[E2EE] could not store the decrypted body; keeping the message key unspent:',
        (err as Error)?.message ?? String(err)
      );
    }

    return plaintext;
  }

  /**
   * The published identity key of one peer device.
   *
   * This must never spend a one-time pre-key. The old implementation read
   * the identity from the *bundle* endpoint, which consumes one of the
   * peer's one-time pre-keys on every call — and it was called once per
   * inbound message and once per peer device per outbound message. A short
   * conversation therefore drained the peer's whole pool, and the handshake
   * that followed had to run without an OPK at all.
   *
   * The identity endpoint is non-consuming, and the device list already
   * carries the key, so the common case costs no request at all.
   */
  static async getRemoteIdentityKey(userId: string, peerUserId: string, deviceId: number): Promise<ArrayBuffer | null> {
    const cacheKey = `${peerUserId}:${deviceId}`;

    try {
      // The device list carries the identity of every device of the peer, so
      // one request answers for all of them. It is read before the single
      // device cache, because a stale identity would make the trust check
      // refuse the key the envelope actually carries.
      const devices = await this.listDevices(peerUserId);
      const device = devices.find((candidate) => candidate.deviceId === deviceId);
      const b64 = device?.identityKey;
      if (!b64) {
        const cached = this.peerIdentityCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return cached.key;
        }
        const response = await ApiService.getDeviceIdentity(peerUserId, deviceId);
        const key = this.b64ToArrayBuffer(response.identity.identityKey);
        this.peerIdentityCache.set(cacheKey, { key, expiresAt: Date.now() + this.PEER_IDENTITY_CACHE_TTL_MS });
        return key;
      }
      const key = this.b64ToArrayBuffer(b64);
      this.peerIdentityCache.set(cacheKey, { key, expiresAt: Date.now() + this.PEER_IDENTITY_CACHE_TTL_MS });
      return key;
    } catch {
      const cached = this.peerIdentityCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.key;
      }
      return null;
    }
  }

  // Helper to publish identity key and prekeys to server
  static async publishPreKeyBundle(userId: string, deviceId: number, options: { preKeyCount?: number } = {}): Promise<void> {
    // The device has to exist before a bundle can be published against it.
    // The device id belongs to *this installation* and is allocated by the
    // server, so the registration happens here rather than in the caller.
    const resolved = await DeviceService.ensureDevice(userId);
    const targetDeviceId = resolved > 0 ? resolved : deviceId;

    const bundle = await this.generatePreKeyBundle(userId, targetDeviceId, options);
    try {
      await ApiService.publishPreKeyBundle({
        registrationId: bundle.registrationId,
        deviceId: bundle.deviceId,
        preKeyId: bundle.preKeyId,
        preKeyPublic: bundle.preKeyPublic,
        signedPreKeyId: bundle.signedPreKeyId,
        signedPreKeyPublic: bundle.signedPreKeyPublic,
        signedPreKeySignature: bundle.signedPreKeySignature,
        identityKey: bundle.identityKey,
        oneTimePreKeys: bundle.oneTimePreKeys,
      });
    } catch (err: any) {
      // The device may have been evicted (the account links more
      // installations than it is allowed to hold). Re-register and retry once:
      // the installation gets a fresh id and its own key material.
      if (err?.status === 404 && err?.code === 'DEVICE_404') {
        DeviceService.reset();
        const fresh = await DeviceService.ensureDevice(userId);
        const retry = await this.generatePreKeyBundle(userId, fresh, options);
        await ApiService.publishPreKeyBundle({
          registrationId: retry.registrationId,
          deviceId: retry.deviceId,
          preKeyId: retry.preKeyId,
          preKeyPublic: retry.preKeyPublic,
          signedPreKeyId: retry.signedPreKeyId,
          signedPreKeyPublic: retry.signedPreKeyPublic,
          signedPreKeySignature: retry.signedPreKeySignature,
          identityKey: retry.identityKey,
          oneTimePreKeys: retry.oneTimePreKeys,
        });
        return;
      }
      throw err;
    }
  }

  static async ensureSession(userId: string, deviceId: number, remoteUserId: string, remoteDeviceId: number = 1): Promise<boolean> {
    const remoteAddr = new SignalProtocolAddress(remoteUserId, remoteDeviceId);
    const flightKey = `${userId}:${deviceId}->${remoteAddr.toString()}`;
    const inFlight = this.pendingSessions.get(flightKey);
    if (inFlight) {
      return inFlight;
    }

    // The handshake writes the *whole* session record, so it must not run
    // while a ratchet operation for the same peer link is in flight. Two
    // writers on one record mean one of them is lost: the peer's first
    // message then arrives against a session whose state does not match the
    // one that was sealed, and the cipher reports it as an opaque error.
    // The queue is the same one the ratchet operations use, so the handshake
    // and the ratchet take turns on one record.
    const run = this.queueSessionOp(
        flightKey,
        () => this.ensureSessionOnce(userId, deviceId, remoteUserId, remoteDeviceId, remoteAddr)
    ).finally(() => this.pendingSessions.delete(flightKey));
    this.pendingSessions.set(flightKey, run);
    return run;
  }

  private static async ensureSessionOnce(
    userId: string,
    deviceId: number,
    remoteUserId: string,
    remoteDeviceId: number,
    remoteAddr: SignalProtocolAddress
  ): Promise<boolean> {
    const store = this.scopedStore(userId, deviceId, remoteAddr.getDeviceId());

    const existingRecord = await this.getSessionRecord(userId, deviceId, remoteAddr);
    if (existingRecord) {
      return false;
    }

    // Note: this deliberately does NOT publish our own pre-key bundle. The
    // bundle is published once at connect (`E2EEService.ensureIdentityPublished`)
    // and topped up by the hourly replenish sweep; X3DH only needs the *peer's*
    // bundle. Republishing here generated 100 fresh curve25519 key pairs and 100
    // IndexedDB writes per send, which serialized a burst of sends behind
    // hundreds of key generations and stalled them for seconds.
    // Fetch remote user's pre-key bundle
    let response;
    try {
      response = await ApiService.getPreKeyBundle(remoteUserId, remoteDeviceId);
    } catch (err: any) {
      // A device that is no longer registered (the account links more
      // installations than it may hold, and this one was evicted) must not
      // wedge the send: the caller skips it and seals for the devices that
      // are still there.
      if (err?.status === 404 && err?.code === 'DEVICE_404') {
        throw new PeerDeviceGoneError(remoteUserId, remoteDeviceId);
      }
      // If peer has no pre-key bundle (404), throw a specific error for queuing
      if (err.message?.includes('404') || err.message?.includes('Not Found') || err.message?.includes('no pre-key bundle')) {
        const { PeerKeysNotPublishedError } = await import('./e2ee');
        throw new PeerKeysNotPublishedError(remoteUserId, remoteDeviceId);
      }
      throw err;
    }
    const bundle = response.bundle;

    const sessionBuilder = new SessionBuilder(store, remoteAddr);

    // X3DH one-time prekey handling.
    //
    // `bundle.preKeyId`/`bundle.preKeyPublic` is the *base* prekey — the
    // client's long-lived published prekey. It is not single-use and must
    // never be used as the X3DH OPK. The recipient deletes whichever prekey id
    // it sees in the first PreKey message (session-cipher.js `removePreKey`),
    // so using the base prekey works exactly once. Every later session that
    // references it makes `processV3` silently skip the OPK DH term, the two
    // sides derive different root keys, and decryption fails with an opaque
    // `OperationError` instead of a MAC error (libsignal's `verifyMAC`
    // computes the check but never throws).
    //
    // The server hands out at most one one-time prekey per bundle request. If
    // its pool is empty we omit `preKey` entirely: X3DH defines OPKb as
    // optional (`processPreKeyJob` makes `device.preKey` optional), so the
    // handshake still completes — it just loses the OPK's forward-secrecy
    // contribution, which is strictly better than a session that cannot
    // decrypt.
    const oneTimePreKey = bundle.oneTimePreKeys?.[0];

    const device: DeviceType = {
      identityKey: this.b64ToArrayBuffer(bundle.identityKey),
      signedPreKey: {
        keyId: bundle.signedPreKeyId,
        publicKey: this.b64ToArrayBuffer(bundle.signedPreKeyPublic),
        signature: this.b64ToArrayBuffer(bundle.signedPreKeySignature),
      },
      registrationId: bundle.registrationId,
    };

    if (oneTimePreKey) {
      device.preKey = {
        keyId: oneTimePreKey.id,
        publicKey: this.b64ToArrayBuffer(oneTimePreKey.publicKey),
      };
    }

    await sessionBuilder.processPreKey(device);

    return true;
  }

  static async processPreKeyMessage(userId: string, deviceId: number, remoteUserId: string, remoteDeviceId: number, message: any): Promise<void> {
    const remoteAddr = new SignalProtocolAddress(remoteUserId, remoteDeviceId);
    const existingRecord = await this.getSessionRecord(userId, deviceId, remoteAddr);
    if (existingRecord) {
      return;
    }

    const sessionBuilder = new SessionBuilder(this.scopedStore(userId, deviceId, remoteAddr.getDeviceId()), remoteAddr);

    await sessionBuilder.processPreKey({
      identityKey: this.b64ToArrayBuffer(message.identityKey),
      signedPreKey: {
        keyId: message.signedPreKeyId,
        publicKey: this.b64ToArrayBuffer(message.signedPreKeyPublic),
        signature: this.b64ToArrayBuffer(message.signedPreKeySignature),
      },
      preKey: {
        keyId: message.preKeyId,
        publicKey: this.b64ToArrayBuffer(message.preKeyPublic),
      },
      registrationId: message.registrationId,
    } as DeviceType);
  }

  private static b64ToArrayBuffer(b64: string): ArrayBuffer {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  /**
   * The peer device a link to that peer is established with.
   *
   * A safety number identifies a *link between two devices*, so it has to be
   * computed for a concrete peer device — "the peer" as a whole is not a thing
   * once an account links more than one installation. The device that is live
   * right now is the one this installation is actually talking to; when none
   * is, the most recently seen one is used.
   *
   * The choice is deterministic (the lowest live device id), so two ends of
   * the same link agree on which device they are comparing whenever one live
   * device per side exists.
   */
  static async resolvePeerDeviceForLink(peerUserId: string): Promise<number | null> {
    let devices: PeerDevice[] = [];
    try {
      // Read the list fresh: this decides which identity key the user is
      // about to trust, so a cached entry that still lists an evicted device
      // would point the safety number at a key nobody published any more.
      const response = await ApiService.listPeerDevices(peerUserId);
      devices = response.devices;
      this.peerDeviceCache.set(peerUserId, {
        devices,
        expiresAt: Date.now() + this.PEER_DEVICE_CACHE_TTL_MS,
      });
    } catch {
      return null;
    }

    const active = devices.filter((device) => !device.isRevoked);
    if (active.length === 0) return null;

    const connected = active.filter((device) => device.connected);
    if (connected.length > 0) {
      return connected.reduce((lowest, device) =>
        device.deviceId < lowest.deviceId ? device : lowest
      ).deviceId;
    }

    const newest = active.reduce((best, device) => {
      const bestAt = best.lastSeenAt ? Date.parse(best.lastSeenAt) : 0;
      const deviceAt = device.lastSeenAt ? Date.parse(device.lastSeenAt) : 0;
      return deviceAt > bestAt ? device : best;
    }, active[0]);
    return newest.deviceId;
  }

  /** Compute the safety number for a peer device using Signal protocol identity keys. */
  static async computeSafetyNumber(myUserId: string, myDeviceId: number, peerUserId: string, peerDeviceId: number): Promise<string | null> {
    const store = this.getStore(myUserId, myDeviceId);
    return store.computeSafetyNumber(peerUserId, peerDeviceId);
  }

  /** Check if a peer device has been explicitly verified by the user. */
  static async isPeerVerified(myUserId: string, myDeviceId: number, peerUserId: string, peerDeviceId: number): Promise<boolean> {
    const store = this.getStore(myUserId, myDeviceId);
    return store.isPeerVerified(peerUserId, peerDeviceId);
  }

  /** Set the verification status for a peer device. */
  static async setPeerVerified(myUserId: string, myDeviceId: number, peerUserId: string, peerDeviceId: number, verified: boolean): Promise<void> {
    const store = this.getStore(myUserId, myDeviceId);
    if (verified) {
      // The safety number the user compared came from the directory, so
      // verifying also adopts that key. Otherwise a rotated key would stay
      // blocked even after the user re-verified.
      const remote = await this.getRemoteIdentityKey(myUserId, peerUserId, peerDeviceId);
      if (remote) await store.pinVerifiedIdentity(peerUserId, peerDeviceId, remote);
    }
    return store.setPeerVerified(peerUserId, peerDeviceId, verified);
  }

  /** Get the local device's Signal identity key (Ed25519 public key). */
  static async getLocalIdentityKey(userId: string, deviceId: number): Promise<ArrayBuffer | null> {
    const store = this.getStore(userId, deviceId);
    return store.getLocalIdentityKey();
  }

  /** Get a peer's Signal identity key. */
  static async getPeerIdentityKey(userId: string, deviceId: number, peerUserId: string, peerDeviceId: number): Promise<ArrayBuffer | null> {
    const store = this.getStore(userId, deviceId);
    return store.getPeerIdentityKey(peerUserId, peerDeviceId);
  }

  /** Compute the safety number for a peer device. */
  static async getSafetyNumber(myUserId: string, myDeviceId: number, peerUserId: string, peerDeviceId: number): Promise<string | null> {
    const store = this.getStore(myUserId, myDeviceId);
    return store.computeSafetyNumber(peerUserId, peerDeviceId);
  }

  /** Get all registered devices for a user. */
  static async getDevices(userId: string): Promise<Array<{deviceId: number; deviceName: string | null; publicKey: string; isRevoked: boolean}>> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('devices', 'readonly');
      const store = txn.objectStore('devices');
      const req = store.getAll();
      req.onsuccess = () => {
        const devices = req.result || [];
        const userDevices = devices.filter(d => d.userId === userId);
        resolve(userDevices.map(d => ({
          deviceId: d.deviceId,
          deviceName: d.deviceName,
          publicKey: d.publicKey,
          isRevoked: d.isRevoked
        })));
      };
      req.onerror = () => reject(req.error);
    });
  }

  /** Register a new device for the current user. */
  static async registerDevice(userId: string, deviceId: number, deviceName: string | null, publicKey: string): Promise<void> {
    await offlineStorage.getDB().then(db => new Promise<void>((resolve, reject) => {
      const txn = db.transaction('devices', 'readwrite');
      const store = txn.objectStore('devices');
      store.put({ id: `${userId}:${deviceId}`, userId, deviceId, deviceName, publicKey, isRevoked: false, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() });
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    }));
  }

  /** Revoke a device. */
  static async revokeDevice(userId: string, deviceId: number): Promise<void> {
    // Clear device-specific data from IndexedDB
    await offlineStorage.clearDeviceData(deviceId);

    // Stop scheduled tasks for this device
    const { E2EEService } = await import('./e2ee');
    E2EEService.stopScheduledTasks(userId, deviceId);

    // Call backend to revoke
    await ApiService.revokeDevice(deviceId);
  }

  /**
   * The devices a peer has linked.
   *
   * The list is read on every outbound message (the seal targets one device
   * per recipient) and on every inbound decrypt (the identity key comes with
   * it), so it is cached for a short while. A device that appears or goes
   * away is picked up on the next read after the TTL.
   *
   * `forceRefresh` skips the cache. The *seal* path uses it: the list
   * carries live presence, and a snapshot that is a few seconds old can name
   * a device that has already gone away while the device the recipient is
   * actually using is missing from it. Sealing to that snapshot produces a
   * message the recipient cannot open ("[No envelope for this device]"), and
   * a message that cannot be opened cannot be recovered — Signal message
   * keys are single-use.
   */
  static async listDevices(userId: string, options?: { forceRefresh?: boolean }): Promise<PeerDevice[]> {
    const now = Date.now();
    const cached = this.peerDeviceCache.get(userId);
    if (!options?.forceRefresh && cached && cached.expiresAt > now) {
      return cached.devices;
    }
    const { devices } = await ApiService.listPeerDevices(userId);
    this.peerDeviceCache.set(userId, { devices, expiresAt: Date.now() + this.PEER_DEVICE_CACHE_TTL_MS });
    return devices;
  }

  /** Forget the cached device list of a peer (or of everyone). */
  static invalidatePeerDevices(userId?: string): void {
    if (userId) {
      this.peerDeviceCache.delete(userId);
      return;
    }
    this.peerDeviceCache.clear();
  }

  /**
   * The devices a message should be sealed for.
   *
   * A seal is produced once per recipient device, so the fan-out has to stay
   * bounded: an account that links several installations would otherwise
   * make every outgoing message grow linearly, and every first contact to a
   * new installation would fetch a bundle for it.
   *
   * The devices that are live right now are the ones that can open the
   * message. The most recently seen device is sealed for as well: it is the
   * one an installation that is about to come online will use, and a message
   * that was not sealed for it cannot be recovered afterwards (Signal
   * message keys are single-use).
   */
  static selectSealTargets(devices: PeerDevice[]): PeerDevice[] {
    const active = devices.filter((device) => !device.isRevoked);
    if (active.length === 0) return [];

    const newest = active.reduce((best, device) => {
      const bestAt = best.lastSeenAt ? Date.parse(best.lastSeenAt) : 0;
      const deviceAt = device.lastSeenAt ? Date.parse(device.lastSeenAt) : 0;
      return deviceAt > bestAt ? device : best;
    }, active[0]);

    const connected = active.filter((device) => device.connected);
    if (connected.length === 0) return [newest];
    if (connected.some((device) => device.deviceId === newest.deviceId)) return connected;

    return [...connected, newest];
  }

  /** Decode a base64 identity key into raw bytes. */
  static decodeIdentityKey(b64: string): ArrayBuffer {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  // =============================================================================
  // History Transfer Methods
  // =============================================================================

  /**
   * Derive the history transfer session key using HKDF.
   * Both devices perform this identically after authorization.
   * 
   * Key derivation:
   *   shared_secret = X25519(source_ephemeral_priv, dest_identity_pub) || X25519(dest_ephemeral_priv, source_identity_pub)
   *   transfer_key = HKDF-SHA256(salt=transfer_id, IKM=shared_secret, info="history-transfer-v1", length=64)
   * Returns { encKey: 32 bytes, authKey: 32 bytes }
   */
  static async deriveTransferKey(
    myUserId: string,
    myDeviceId: number,
    transferId: string,
    sourceEphemeralPubKey: Buffer,
    destEphemeralPubKey: Buffer,
    sourceIdentityPubKey: Buffer,
    destIdentityPubKey: Buffer,
    isSource: boolean
  ): Promise<{ encKey: Uint8Array; authKey: Uint8Array }> {
    const store = this.getStore(myUserId, isSource ? myDeviceId : 0);
    
    // Get our ephemeral private key (generated during authorization)
    // For now, we need to retrieve it from storage
    // In a full implementation, we'd store the ephemeral private key during authorization
    
    // Get the peer's identity public key
    const peerIdentityPubKey = isSource ? destIdentityPubKey : sourceIdentityPubKey;
    
    // Get our ephemeral private key from storage
    const myEphemeralPrivKey = await this.getTransferEphemeralPrivateKey(myUserId, isSource ? myDeviceId : 0, transferId);
    
    // Derive shared secret using X25519
    // shared_secret = X25519(my_ephemeral_priv, peer_ephemeral_pub) || X25519(my_identity_priv, peer_ephemeral_pub)
    // For now, we'll use a simplified approach
    
    // Get our identity private key
    const myIdentityKeyPair = await store.getIdentityKeyPair();
    if (!myIdentityKeyPair) {
      throw new Error('Identity key not found');
    }
    
    // Import peer's ephemeral public key
    const peerEphemeralPubKey = isSource ? destEphemeralPubKey : sourceEphemeralPubKey;
    const peerEphemeralCryptoKey = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(peerEphemeralPubKey),
      { name: 'ECDH', namedCurve: 'X25519' },
      false,
      []
    );
    
    // Import our ephemeral private key
    const myEphemeralPrivCryptoKey = await crypto.subtle.importKey(
      'pkcs8',
      new Uint8Array(myEphemeralPrivKey),
      { name: 'ECDH', namedCurve: 'X25519' },
      true,
      ['deriveBits']
    );
    
    // Derive first shared secret: X25519(my_ephemeral_priv, peer_ephemeral_pub)
    const sharedSecret1 = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: peerEphemeralCryptoKey },
      myEphemeralPrivCryptoKey,
      256
);

// Import our identity private key
    const myIdentityPrivKey = await crypto.subtle.importKey(
      'pkcs8',
      myIdentityKeyPair.privKey,
      { name: 'ECDH', namedCurve: 'X25519' },
      true,
      ['deriveBits']
);
    
    // Import peer's identity public key for second derivation
    const peerIdentityCryptoKey = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(peerIdentityPubKey),
      { name: 'ECDH', namedCurve: 'X25519' },
      false,
      []
    );
    
    // Derive second shared secret: X25519(my_identity_priv, peer_identity_pub)
    const sharedSecret2 = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: peerIdentityCryptoKey },
      myIdentityPrivKey,
      256
    );
    
    // Combine shared secrets
    const combinedSecret = new Uint8Array(sharedSecret1.byteLength + sharedSecret2.byteLength);
    combinedSecret.set(new Uint8Array(sharedSecret1), 0);
    combinedSecret.set(new Uint8Array(sharedSecret2), sharedSecret1.byteLength);
    
    // HKDF-SHA256 to derive encryption and auth keys
    const hkdfKey = await crypto.subtle.importKey(
      'raw',
      combinedSecret,
      { name: 'HKDF' },
      false,
      ['deriveBits']
    );
    
    const derivedKey = await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new TextEncoder().encode(transferId),
        info: new TextEncoder().encode('history-transfer-v1')
      },
      hkdfKey,
      512 // 64 bytes = 32 enc + 32 auth
    );
    
    const derived = new Uint8Array(derivedKey);
    const encKey = derived.slice(0, 32);
    const authKey = derived.slice(32, 64);
    
    // Store transfer key in IndexedDB for later use
    await offlineStorage.saveHistoryTransfer({
      transferId: transferId,
      userId: '', // will be set by caller
      role: 'source', // will be set by caller
      status: 'active',
      partnerUserId: '', // will be set by caller
      partnerDeviceId: 0, // will be set by caller
      myDeviceId: 0, // will be set by caller
      transferKey: Array.from(new Uint8Array(derived)),
      policy: { include_groups: true, include_direct: true, date_range: null },
      totalBatches: 0,
      currentBatch: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    
    return { encKey, authKey };
  }

  /**
   * Get the ephemeral private key for a transfer from storage.
   * This should have been stored during authorization.
   */
  private static async getTransferEphemeralPrivateKey(userId: string, deviceId: number, transferId: string): Promise<ArrayBuffer> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('history_transfers', 'readonly');
      const store = txn.objectStore('history_transfers');
      const req = store.get(transferId);
      req.onsuccess = () => {
        const result = req.result;
        if (!result || !result.sourceEphemeralPrivKey) {
          return reject(new Error('Ephemeral private key not found for transfer'));
        }
        resolve(new Uint8Array(result.sourceEphemeralPrivKey).buffer);
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Encrypt a history batch for transfer.
   * Returns base64-encoded envelope with IV, ciphertext, and auth tag.
   */
  static async encryptHistoryBatch(
    transferId: string,
    batchSeq: number,
    messages: Array<{
      message_id: string;
      chat_id: string;
      sender_id: string;
      type: string;
      content: string;
      timestamp: string;
      reply_to?: string | null;
      forwarded_from?: { message_id: string; sender_id: string } | null;
    }>,
    transferKey: Uint8Array
  ): Promise<string> {
    // Serialize messages
    const plaintextObj = {
      batch_seq: batchSeq,
      messages: messages.map(m => ({
        message_id: m.message_id,
        chat_id: m.chat_id,
        sender_id: m.sender_id,
        type: m.type,
        content: m.content,
        timestamp: m.timestamp,
        reply_to: m.reply_to || null,
        forwarded_from: m.forwarded_from || null
      })),
      total_batches: 0 // will be set by caller
    };
    const plaintext = JSON.stringify(plaintextObj);
    
    // AES-256-GCM encryption
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(transferKey.slice(0, 32)),
      { name: 'AES-GCM' },
      false,
      ['encrypt']
    );
    
    const plaintextBytes = new TextEncoder().encode(plaintext);
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(transferId + ':' + batchSeq) },
      key,
      plaintextBytes
    );
    
    const ciphertextArray = new Uint8Array(ciphertext);
    const tag = ciphertextArray.slice(-16);
    const ct = ciphertextArray.slice(0, -16);
    
    // Encode as base64: IV || ciphertext || tag
    const envelope = new Uint8Array(12 + ct.length + 16);
    envelope.set(iv, 0);
    envelope.set(ct, 12);
    envelope.set(tag, 12 + ct.length);
    
    return btoa(String.fromCharCode(...envelope));
  }

  /**
   * Decrypt a history batch from transfer.
   */
  static async decryptHistoryBatch(
    envelopeB64: string,
    transferId: string,
    expectedBatchSeq: number,
    transferKey: Uint8Array
  ): Promise<{
    batchSeq: number;
    messages: Array<{
      message_id: string;
      chat_id: string;
      sender_id: string;
      type: MessageType;
      content: string;
      timestamp: string;
      reply_to: string | null;
      forwarded_from: { message_id: string; sender_id: string } | null;
    }>;
    totalBatches: number;
  }> {
    const envelope = new Uint8Array(Uint8Array.from(atob(envelopeB64), c => c.charCodeAt(0)));
    
    if (envelope.length < 12 + 16) {
      throw new Error('Invalid envelope: too short');
    }
    
    const iv = envelope.slice(0, 12);
    const tag = envelope.slice(-16);
    const ct = envelope.slice(12, -16);
    
    // Reconstruct ciphertext with tag at end for Web Crypto
    const ciphertext = new Uint8Array(ct.length + 16);
    ciphertext.set(ct, 0);
    ciphertext.set(tag, ct.length);
    
    const key = await crypto.subtle.importKey(
      'raw',
      transferKey.slice(0, 32),
      { name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    
    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(transferId + ':' + expectedBatchSeq) },
        key,
        ciphertext
      );
      
      const plaintextStr = new TextDecoder().decode(plaintext);
      const parsed = JSON.parse(plaintextStr);
      
      if (parsed.batch_seq !== expectedBatchSeq) {
        throw new Error(`Batch sequence mismatch: expected ${expectedBatchSeq}, got ${parsed.batch_seq}`);
      }
      
      return parsed;
    } catch (err) {
      throw new Error(`Failed to decrypt batch: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  }

  /**
   * Store ephemeral private key for a transfer.
   * Called during authorization.
   */
  static async storeTransferEphemeralKeys(
    transferId: string,
    userId: string,
    deviceId: number,
    isSource: boolean,
    sourceEphemeralPrivKey?: ArrayBuffer,
    destEphemeralPubKey?: Uint8Array
  ): Promise<void> {
    await offlineStorage.saveHistoryTransfer({
      transferId,
      userId,
      role: isSource ? 'source' : 'dest',
      status: 'pending',
      partnerUserId: '', // will be filled by caller
      partnerDeviceId: 0, // will be filled by caller
      myDeviceId: deviceId,
      sourceEphemeralPrivKey: sourceEphemeralPrivKey ? Array.from(new Uint8Array(sourceEphemeralPrivKey)) : undefined,
      destEphemeralPubKey: destEphemeralPubKey ? Array.from(destEphemeralPubKey) : undefined,
      transferKey: [],
      policy: { include_groups: true, include_direct: true, date_range: null },
      totalBatches: 0,
      currentBatch: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
  }

  /**
   * Get stored transfer state.
   */
  static async getTransferState(transferId: string): Promise<any | null> {
    return offlineStorage.getHistoryTransfer(transferId);
  }

  /**
   * Update transfer progress.
   */
  static async updateTransferProgress(
    transferId: string,
    updates: { currentBatch?: number; totalBatches?: number; status?: string; transferKey?: Uint8Array }
  ): Promise<void> {
    const existing = await offlineStorage.getHistoryTransfer(transferId);
    if (!existing) return;
    
    await offlineStorage.saveHistoryTransfer({
      ...existing,
      ...updates,
      transferKey: updates.transferKey ? Array.from(updates.transferKey) : existing.transferKey,
      updatedAt: new Date().toISOString()
    });
  }
}