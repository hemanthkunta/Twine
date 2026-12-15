import api, { ApiError } from './api';
import {
  base64ToArrayBuffer,
  base64ToBytes,
  bytesToBase64,
  computeSafetyNumber,
  loadLibsignal,
  utf8Decode,
  utf8Encode,
} from './crypto';
import { DeviceService } from './device';
import {
  LEGACY_PREKEY_ID_FLOOR,
  MAX_PREKEY_ID,
  SignalProtocolStore,
  SignalStore,
  StoredPreKey,
} from './signalStore';
import { SessionRecord } from 'libsignal-protocol-typescript/lib/session-record.js';
import { isolateSessionCandidates } from './sessionCandidates';
import { SessionLock } from 'libsignal-protocol-typescript/lib/session-lock.js';

/**
 * Signal Protocol operations for the mobile client.
 *
 * This mirrors the browser client's `client/src/services/signalClient.ts`: the
 * same library, the same pre-key bundle format and the same envelope encoding,
 * so a mobile device and a browser device can open a session with each other.
 */

export interface PreKeyBundlePayload {
  registrationId: number;
  deviceId: number;
  preKeyId: number;
  preKeyPublic: string;
  signedPreKeyId: number;
  signedPreKeyPublic: string;
  signedPreKeySignature: string;
  identityKey: string;
  oneTimePreKeys: Array<{ id: number; publicKey: string }>;
}

export interface PeerDevice {
  deviceId: number;
  deviceName: string | null;
  publicKey: string;
  isRevoked: boolean;
  /** The Signal identity key this device publishes. */
  identityKey: string | null;
  registrationId: number | null;
  /** Whether this device currently holds a live WebSocket. */
  connected: boolean;
  /** When the device was last seen, so the newest one can be picked. */
  lastSeenAt: string | null;
}

/** A peer installation that was removed while a message was being sealed. */
export class PeerDeviceGoneError extends Error {
  constructor(
    public readonly peerUserId: string,
    public readonly peerDeviceId: number,
  ) {
    super(`Peer device ${peerUserId}:${peerDeviceId} is no longer registered`);
    this.name = 'PeerDeviceGoneError';
  }
}

export class SignalClientService {
  private static stores = new Map<string, SignalProtocolStore>();

  /** In-flight bundle construction, keyed by local user and device. */
  private static pendingBundles = new Map<string, Promise<PreKeyBundlePayload>>();

  /** In-flight X3DH handshakes, keyed by local and remote device addresses. */
  private static pendingSessions = new Map<string, Promise<boolean>>();

  /**
   * Per-peer-device queue for everything that touches one Signal session.
   *
   * The ratchet record of a peer holds *both* chains — the one we send on and
   * the one we receive on — so an encrypt and a decrypt of the same peer must
   * never overlap: each of them loads the record, advances one chain and
   * writes the whole record back, and the second writer would drop the first
   * writer's advance.
   */
  private static pendingSessionOps = new Map<string, Promise<void>>();

  /** Cached peer device lists for a short period. */
  private static peerDeviceCache = new Map<
    string,
    { devices: PeerDevice[]; expiresAt: number }
  >();
  private static readonly PEER_DEVICE_CACHE_TTL_MS = 5_000;

  /** Cached peer identity keys for the single-device fallback. */
  private static peerIdentityCache = new Map<
    string,
    { key: ArrayBuffer; expiresAt: number }
  >();
  private static readonly PEER_IDENTITY_CACHE_TTL_MS = 10_000;

  static getStore(userId: string, deviceId: number): SignalProtocolStore {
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
   * device's pin refuse the other's key.
   */
  static scopedStore(userId: string, deviceId: number, peerDeviceId: number): SignalProtocolStore {
    return this.getStore(userId, deviceId).withPeerDevice(peerDeviceId);
  }

  static reset(): void {
    this.stores.clear();
    this.pendingBundles.clear();
    this.pendingSessions.clear();
    this.pendingSessionOps.clear();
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
   *    (derived from both parties' Ed25519 identity keys) via manual
   *    comparison. When the user marks the peer as "Verified", the client
   *    records this explicit trust decision and adopts the key the number was
   *    derived from.
   *
   * 4. **Explicit Verification Required for Active MITM Protection**:
   *    - Without verification: Protected against passive eavesdropping only
   *    - With verification: Protected against active MITM (server substitution)
   *
   * The methods `computeSafetyNumber`, `isPeerVerified`, and `setPeerVerified`
   * implement this flow. See SignalStore for the storage logic.
   */

  /**
   * Build the bundle this device publishes from existing key material.
   *
   * The identity key, signed pre-key, base pre-key and one-time pre-keys are
   * created once and then reused. The base pre-key is deliberately excluded
   * from the published one-time list: it is not single-use, and a recipient
   * deletes the pre-key id it sees in the first pre-key message.
   */
  private static async ensureKeyMaterial(
    userId: string,
    deviceId: number,
    targetCount: number,
  ): Promise<PreKeyBundlePayload> {
    const libsignal = await loadLibsignal();
    const store = SignalClientService.getStore(userId, deviceId);

    const registrationId =
      (await store.getLocalRegistrationId()) || libsignal.KeyHelper.generateRegistrationId() || 1;

    const existingIdentity = await store.getIdentityKeyPair();
    const identityKeyPair =
      existingIdentity ?? (await libsignal.KeyHelper.generateIdentityKeyPair());
    await store.putIdentityKeyPair(identityKeyPair);
    await store.putLocalRegistrationId(registrationId);

    const existingSigned = await store.loadSignedPreKey(1);
    const existingSignature = await SignalClientService.getSignedPreKeySignature(
      userId,
      deviceId,
      1,
    );
    const signedPreKeyPair =
      existingSigned && existingSignature
        ? { keyId: 1, keyPair: existingSigned, signature: existingSignature }
        : await libsignal.KeyHelper.generateSignedPreKey(identityKeyPair, 1);
    await store.storeSignedPreKey(signedPreKeyPair.keyId, signedPreKeyPair.keyPair);
    await SignalClientService.storeSignedPreKeySignature(
      userId,
      deviceId,
      signedPreKeyPair.keyId,
      signedPreKeyPair.signature,
    );

    const preKeys = await store.listPreKeys();
    let base = preKeys.find((preKey) => preKey.kind === 'base');
    let oneTimePreKeys = preKeys.filter((preKey) => preKey.kind === 'otk');

    if (!base) {
      const [baseId] = await SignalClientService.allocatePreKeyIds(
        store,
        1,
        new Set(preKeys.map((preKey) => preKey.preKeyId)),
      );
      const basePair = await libsignal.KeyHelper.generatePreKey(baseId);
      await store.storePreKey(basePair.keyId, basePair.keyPair, 'base');
      base = {
        preKeyId: basePair.keyId,
        kind: 'base',
        pubKey: basePair.keyPair.pubKey,
        privKey: basePair.keyPair.privKey,
      };
    }

    if (oneTimePreKeys.length < targetCount) {
      const taken = new Set(preKeys.map((preKey) => preKey.preKeyId));
      taken.add(base.preKeyId);
      const ids = await SignalClientService.allocatePreKeyIds(
        store,
        targetCount - oneTimePreKeys.length,
        taken,
      );
      const generated: StoredPreKey[] = [];
      for (const id of ids) {
        const otpk = await libsignal.KeyHelper.generatePreKey(id);
        await store.storePreKey(otpk.keyId, otpk.keyPair, 'otk');
        generated.push({
          preKeyId: otpk.keyId,
          kind: 'otk',
          pubKey: otpk.keyPair.pubKey,
          privKey: otpk.keyPair.privKey,
        });
      }
      oneTimePreKeys = oneTimePreKeys.concat(generated);
    }

    return {
      registrationId,
      deviceId,
      preKeyId: base.preKeyId,
      preKeyPublic: bytesToBase64(new Uint8Array(base.pubKey)),
      signedPreKeyId: signedPreKeyPair.keyId,
      signedPreKeyPublic: bytesToBase64(new Uint8Array(signedPreKeyPair.keyPair.pubKey)),
      signedPreKeySignature: bytesToBase64(new Uint8Array(signedPreKeyPair.signature)),
      identityKey: bytesToBase64(new Uint8Array(identityKeyPair.pubKey)),
      oneTimePreKeys: oneTimePreKeys.map((preKey) => ({
        id: preKey.preKeyId,
        publicKey: bytesToBase64(new Uint8Array(preKey.pubKey)),
      })),
    };
  }

  /**
   * Hand out ids that are not in use.
   *
   * The counter is persisted and only moves forward. Deriving the next id
   * from the keys currently in storage would be wrong: a consumed key is
   * removed locally, so the highest surviving id can go down and a fresh key
   * could reuse the id of a key a peer already used.
   *
   * The counter also starts above the id range used by installations that
   * predate the manifest, because SecureStore cannot enumerate its keys and
   * those legacy ids therefore cannot be discovered after an upgrade.
   */
  private static async allocatePreKeyIds(
    store: SignalProtocolStore,
    count: number,
    taken: Set<number>,
  ): Promise<number[]> {
    let next = await store.getNextPreKeyId();
    if (!next || next < LEGACY_PREKEY_ID_FLOOR) next = LEGACY_PREKEY_ID_FLOOR;

    const ids: number[] = [];
    while (ids.length < count) {
      if (next <= 0 || next > MAX_PREKEY_ID) next = LEGACY_PREKEY_ID_FLOOR;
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
  static async generatePreKeyBundle(
    userId: string,
    deviceId: number,
    options: { preKeyCount?: number } = {},
  ): Promise<PreKeyBundlePayload> {
    const key = `${userId}:${deviceId}`;
    const pending = this.pendingBundles.get(key);
    if (pending) return pending;

    const run = this.ensureKeyMaterial(
      userId,
      deviceId,
      options.preKeyCount ?? 100,
    ).finally(() => this.pendingBundles.delete(key));
    this.pendingBundles.set(key, run);
    return run;
  }

  /** Publish this device's bundle so peers can start a session with it. */
  static async publishPreKeyBundle(
    userId: string,
    deviceId: number,
    options: { preKeyCount?: number } = {},
  ): Promise<boolean> {
    const resolved = await DeviceService.ensureE2eeDeviceId(userId);
    const targetDeviceId = resolved > 0 ? resolved : deviceId;
    const bundle = await SignalClientService.generatePreKeyBundle(
      userId,
      targetDeviceId,
      options,
    );

    try {
      return await api.publishPreKeyBundle(bundle);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404 && err.code === 'DEVICE_404') {
        // The account linked more installations than it may hold and this one
        // was evicted. Register again and publish the same device-scoped key
        // material under the id the server now owns.
        DeviceService.reset();
        const fresh = await DeviceService.ensureE2eeDeviceId(userId);
        const retry = await SignalClientService.generatePreKeyBundle(
          userId,
          fresh,
          options,
        );
        return api.publishPreKeyBundle(retry);
      }
      throw err;
    }
  }

  /**
   * Make sure a session exists for the peer device.
   *
   * Returns `true` when a session was created, `false` when one already
   * existed. Concurrent callers share one handshake.
   */
  static async ensureSession(
    userId: string,
    deviceId: number,
    remoteUserId: string,
    remoteDeviceId: number,
  ): Promise<boolean> {
    const libsignal = await loadLibsignal();
    const remoteAddress = new libsignal.SignalProtocolAddress(remoteUserId, remoteDeviceId);
    const flightKey = `${userId}:${deviceId}->${remoteAddress.toString()}`;

    const pending = this.pendingSessions.get(flightKey);
    if (pending) return pending;

    // The handshake writes the *whole* session record, so it must not run
    // while a ratchet operation for the same peer link is in flight. Two
    // writers on one record mean one of them is lost: the peer's first
    // message then arrives against a session whose state does not match the
    // one that was sealed, and the cipher reports it as an opaque error.
    // The queue is the same one the ratchet operations use, so the handshake
    // and the ratchet take turns on one record.
    const run = this.queueSessionOp(
      flightKey,
      () =>
        this.ensureSessionOnce(
          userId,
          deviceId,
          remoteUserId,
          remoteDeviceId,
          remoteAddress,
        ),
    ).finally(() => this.pendingSessions.delete(flightKey));
    this.pendingSessions.set(flightKey, run);
    return run;
  }

  private static async ensureSessionOnce(
    userId: string,
    deviceId: number,
    remoteUserId: string,
    remoteDeviceId: number,
    remoteAddress: any,
  ): Promise<boolean> {
    const libsignal = await loadLibsignal();
    const store = SignalClientService.getStore(userId, deviceId);

    const existing = await store.loadSession(remoteAddress.toString());
    if (existing) return false;

    // This deliberately does not republish our own bundle. Publication happens
    // once when the installation comes online; X3DH only needs the peer's
    // bundle, and republishing here generated hundreds of key pairs per send.
    let response;
    try {
      response = await api.getPreKeyBundle(remoteUserId, remoteDeviceId);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404 && err.code === 'DEVICE_404') {
        throw new PeerDeviceGoneError(remoteUserId, remoteDeviceId);
      }
      throw err;
    }

    const bundle = response?.bundle;
    if (!bundle?.identityKey) {
      throw new Error(`No pre-key bundle available for ${remoteUserId}`);
    }

    // The server hands out at most one genuine OTK. The bundle's base pre-key
    // is long-lived and must never be used as the X3DH OPK: the recipient
    // deletes that id after the first handshake, so every later handshake
    // would derive a different root key. If the OTK pool is empty, X3DH
    // simply omits the optional OPK.
    const oneTimePreKey = bundle.oneTimePreKeys?.[0];
    const device: any = {
      identityKey: base64ToArrayBuffer(bundle.identityKey),
      signedPreKey: {
        keyId: bundle.signedPreKeyId,
        publicKey: base64ToArrayBuffer(bundle.signedPreKeyPublic),
        signature: base64ToArrayBuffer(bundle.signedPreKeySignature),
      },
      registrationId: bundle.registrationId,
    };
    if (oneTimePreKey) {
      device.preKey = {
        keyId: oneTimePreKey.id,
        publicKey: base64ToArrayBuffer(oneTimePreKey.publicKey),
      };
    }

    const sessionBuilder = new libsignal.SessionBuilder(
      SignalClientService.scopedStore(userId, deviceId, remoteAddress.getDeviceId()),
      remoteAddress,
    );
    await sessionBuilder.processPreKey(device);
    return true;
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
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.pendingSessionOps.set(key, tail);
    tail.finally(() => {
      if (this.pendingSessionOps.get(key) === tail) {
        this.pendingSessionOps.delete(key);
      }
    });
    return run;
  }

  /** Encrypt one message for one peer device. */
  static async encrypt(
    userId: string,
    deviceId: number,
    remoteAddress: any,
    plaintext: string,
  ): Promise<string> {
    const key = `${userId}:${deviceId}->${remoteAddress.toString()}`;
    return this.queueSessionOp(key, () =>
      this.encryptOnce(userId, deviceId, remoteAddress, plaintext),
    );
  }

  private static async encryptOnce(
    userId: string,
    deviceId: number,
    remoteAddress: any,
    plaintext: string,
  ): Promise<string> {
    const libsignal = await loadLibsignal();
    const store = SignalClientService.scopedStore(
      userId,
      deviceId,
      remoteAddress.getDeviceId(),
    );
    const cipher = new libsignal.SessionCipher(store, remoteAddress);
    const ciphertext = await cipher.encrypt(utf8Encode(plaintext).buffer as ArrayBuffer);

    // libsignal leaves `pendingPreKey` set after the handshake. Without this,
    // every later send is another pre-key message and reuses an OTK the peer
    // already consumed.
    if (ciphertext.type === 3) {
      await this.clearPendingPreKey(userId, deviceId, remoteAddress);
    }

    const bodyArray =
      typeof ciphertext.body === 'string'
        ? Array.from(ciphertext.body as string, (c: string) => c.charCodeAt(0))
        : Array.from(new Uint8Array(ciphertext.body as ArrayBuffer));
    const payload = JSON.stringify({
      type: ciphertext.type,
      body: bodyArray,
      registrationId: ciphertext.registrationId ?? 0,
    });
    return bytesToBase64(utf8Encode(payload));
  }

  /** Clear libsignal's pending pre-key marker after the first message. */
  private static async clearPendingPreKey(
    userId: string,
    deviceId: number,
    remoteAddress: any,
  ): Promise<void> {
    const lockKey = remoteAddress.toString();
    const encodedAddress = remoteAddress.toString();
    await SessionLock.queueJobForNumber(lockKey, async () => {
      const store = SignalClientService.getStore(userId, deviceId);
      const serialized = await store.loadSession(encodedAddress);
      if (!serialized) return;

      const record = SessionRecord.deserialize(serialized);
      let modified = false;
      for (const session of Object.values(record.sessions)) {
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
   * Open a sealed message.
   *
   * `persistPlaintext` receives the body *before* the ratchet that spends the
   * message key becomes durable, and it has to take the body first. A Signal
   * message key is single-use, so a ratchet that moved past a message whose
   * body was never taken is a body that can never be read again — and a
   * ratchet that did not move past it would leave every later message
   * undecryptable.
   *
   * If the body cannot be taken, the ratchet is *not* advanced: the key stays
   * unspent and the message can be opened again later.
   */
  static async decrypt(
    userId: string,
    deviceId: number,
    remoteAddress: any,
    ciphertextBase64: string,
    persistPlaintext?: (plaintext: string) => Promise<void>,
  ): Promise<string> {
    const key = `${userId}:${deviceId}->${remoteAddress.toString()}`;
    return this.queueSessionOp(key, () =>
      this.decryptOnce(
        userId,
        deviceId,
        remoteAddress,
        ciphertextBase64,
        persistPlaintext,
      ),
    );
  }

  private static async decryptOnce(
    userId: string,
    deviceId: number,
    remoteAddress: any,
    ciphertextBase64: string,
    persistPlaintext?: (plaintext: string) => Promise<void>,
  ): Promise<string> {
    const libsignal = await loadLibsignal();
    const store = SignalClientService.scopedStore(
      userId,
      deviceId,
      remoteAddress.getDeviceId(),
    );
    const cipher = new libsignal.SessionCipher(store, remoteAddress);
    const parsed = JSON.parse(utf8Decode(base64ToBytes(ciphertextBase64)));
    const bodyBytes = new Uint8Array(parsed.body).buffer;

    // Hold back the write of the advanced ratchet (and of the pre-key the
    // handshake spent) until the body has been taken.
    store.deferDurableWrites();
    isolateSessionCandidates(cipher);

    let plaintext: string;
    try {
      const bytes =
        parsed.type === 3
          ? await cipher.decryptPreKeyWhisperMessage(bodyBytes)
          : await cipher.decryptWhisperMessage(bodyBytes);
      plaintext = utf8Decode(new Uint8Array(bytes));
    } catch (err) {
      // The open failed, so nothing was spent: drop the held-back writes.
      store.discardDeferredWrites();
      throw err;
    }

    try {
      if (persistPlaintext) await persistPlaintext(plaintext);
      // The body has been taken — now the key may be spent.
      await store.commitDeferredWrites();
    } catch (err) {
      // The body did not make it, so the key stays unspent: the message can
      // still be opened later, and the body is returned to the caller either
      // way.
      store.discardDeferredWrites();
      console.warn(
        '[E2EE] could not keep the decrypted body; keeping the message key unspent:',
        (err as Error)?.message ?? String(err),
      );
    }

    return plaintext;
  }

  /**
   * The peer's published identity key for one of their devices.
   *
   * This must never spend a one-time pre-key. The device list already carries
   * the identity in the common case; the single-device identity endpoint is
   * the non-consuming fallback.
   */
  static async getRemoteIdentityKey(
    peerUserId: string,
    peerDeviceId: number,
  ): Promise<ArrayBuffer | null> {
    const cacheKey = `${peerUserId}:${peerDeviceId}`;

    try {
      const devices = await this.listDevices(peerUserId);
      const device = devices.find((candidate) => candidate.deviceId === peerDeviceId);
      const identity = device?.identityKey;
      if (!identity) {
        const cached = this.peerIdentityCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) return cached.key;

        const response = await api.getDeviceIdentity(peerUserId, peerDeviceId);
        const key = base64ToArrayBuffer(response.identity.identityKey);
        this.peerIdentityCache.set(cacheKey, {
          key,
          expiresAt: Date.now() + this.PEER_IDENTITY_CACHE_TTL_MS,
        });
        return key;
      }

      const key = base64ToArrayBuffer(identity);
      this.peerIdentityCache.set(cacheKey, {
        key,
        expiresAt: Date.now() + this.PEER_IDENTITY_CACHE_TTL_MS,
      });
      return key;
    } catch (err: any) {
      // The reason is worth keeping: without it a transient failure (a
      // rate-limited or offline directory read) is reported to the user as
      // "no public key", which names a key problem where the directory was
      // simply not reachable.
      console.warn(
        `[E2EE] could not read the identity of ${cacheKey}: ${err?.message ?? err}`,
      );
      const cached = this.peerIdentityCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) return cached.key;
      return null;
    }
  }

  /**
   * Every non-revoked device a user has registered.
   *
   * The list is read on every outbound message (the seal targets one device
   * per recipient) and on every inbound decrypt (the identity key comes with
   * it), so it is cached for a short while. A device that appears or goes
   * away is picked up on the next read after the TTL.
   *
   * A failed read is *not* turned into an empty list: an empty list would
   * look like "this user has no devices" and hide the real problem behind a
   * misleading error.
   *
   * `forceRefresh` skips the cache. The *seal* path uses it: the list
   * carries live presence, and a snapshot that is a few seconds old can name
   * a device that has already gone away while the device the recipient is
   * actually using is missing from it. Sealing to that snapshot produces a
   * message the recipient cannot open ("[No envelope for this device]"), and
   * a message that cannot be opened cannot be recovered — Signal message
   * keys are single-use.
   */
  static async listDevices(
    userId: string,
    options?: { forceRefresh?: boolean },
  ): Promise<PeerDevice[]> {
    const now = Date.now();
    const cached = this.peerDeviceCache.get(userId);
    if (!options?.forceRefresh && cached && cached.expiresAt > now) {
      return cached.devices;
    }

    const response = await api.listPeerDevices(userId);
    const devices = (response?.devices ?? []).filter(
      (device: PeerDevice) => !device.isRevoked,
    );
    this.peerDeviceCache.set(userId, {
      devices,
      expiresAt: Date.now() + this.PEER_DEVICE_CACHE_TTL_MS,
    });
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
    if (connected.some((device) => device.deviceId === newest.deviceId)) {
      return connected;
    }

    return [...connected, newest];
  }

  /**
   * The peer device a safety number belongs to.
   *
   * A safety number identifies a *link between two devices*, so it has to be
   * computed for one concrete installation. The peer may have several: the
   * live ones come first (lowest id, so the answer is stable while several are
   * connected), and the most recently seen one is the fallback when the peer
   * is offline.
   *
   * The list is read fresh: it carries live presence, and a snapshot that is a
   * few seconds old can name a device that has already gone away.
   */
  static async resolvePeerDeviceForLink(peerUserId: string): Promise<number | null> {
    const devices = await this.listDevices(peerUserId, { forceRefresh: true });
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

  /**
   * The 60-digit safety number of a peer device.
   *
   * Both halves come from the directory: our own identity key and the key the
   * peer publishes right now. The peer's key is read through the
   * non-consuming identity endpoint — the pre-key bundle endpoint hands out one
   * of the device's one-time pre-keys on every call, and it may also answer
   * for a different device than the one being asked about.
   */
  static async computeSafetyNumber(
    myUserId: string,
    myDeviceId: number,
    peerUserId: string,
    peerDeviceId: number,
  ): Promise<string | null> {
    const localKey = await SignalStore.getLocalIdentityKey(myUserId, myDeviceId);
    if (!localKey) return null;

    const peerKey = await this.getRemoteIdentityKey(peerUserId, peerDeviceId);
    if (!peerKey) return null;

    return computeSafetyNumber(new Uint8Array(localKey), new Uint8Array(peerKey));
  }

  /** Whether the user has explicitly verified this peer device. */
  static async isPeerVerified(
    myUserId: string,
    myDeviceId: number,
    peerUserId: string,
    peerDeviceId: number,
  ): Promise<boolean> {
    return SignalStore.isPeerVerified(myUserId, myDeviceId, peerUserId, peerDeviceId);
  }

  /**
   * Record the user's verification decision for a peer device.
   *
   * Verifying also adopts the key the directory publishes right now: the
   * safety number the user compared was derived from exactly that key, and it
   * is the only way a pin that no longer matches can be recovered — the client
   * refuses a changed key until the user has vouched for the new one.
   */
  static async setPeerVerified(
    myUserId: string,
    myDeviceId: number,
    peerUserId: string,
    peerDeviceId: number,
    verified: boolean,
  ): Promise<void> {
    if (verified) {
      const remote = await this.getRemoteIdentityKey(peerUserId, peerDeviceId);
      if (!remote) {
        throw new Error('The peer device has not published an identity key yet');
      }
      await SignalStore.pinVerifiedIdentity(
        myUserId,
        myDeviceId,
        peerUserId,
        peerDeviceId,
        remote,
      );
      return;
    }
    await SignalStore.setPeerVerified(myUserId, myDeviceId, peerUserId, peerDeviceId, false);
  }

  /**
   * Check if a peer device's identity key is trusted (TOFU or explicit verification).
   *
   * This mirrors the trust logic used by the Signal protocol for direct messages,
   * but applied to group sender-key wrap verification. Returns true if the key
   * is trusted (first use or matches pinned key), false if the key changed and
   * the pin was explicitly verified.
   */
  static async isTrustedIdentity(
    myUserId: string,
    myDeviceId: number,
    peerUserId: string,
    peerDeviceId: number,
    identityKey: ArrayBuffer,
  ): Promise<boolean> {
    return SignalStore.isTrustedIdentity(myUserId, myDeviceId, peerUserId, identityKey, 0, peerDeviceId);
  }

  /** Decode a base64 identity key into raw bytes. */
  static decodeIdentityKey(value: string): ArrayBuffer {
    return base64ToArrayBuffer(value);
  }

  private static async getSignedPreKeySignature(
    userId: string,
    deviceId: number,
    keyId: number,
  ): Promise<ArrayBuffer | undefined> {
    return SignalStore.loadSignedPreKeySignature(userId, deviceId, keyId);
  }

  private static async storeSignedPreKeySignature(
    userId: string,
    deviceId: number,
    keyId: number,
    signature: ArrayBuffer,
  ): Promise<void> {
    await SignalStore.storeSignedPreKeySignature(userId, deviceId, keyId, signature);
  }
}

export default SignalClientService;
