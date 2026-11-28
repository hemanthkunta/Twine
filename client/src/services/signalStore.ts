import {
  StorageType,
  KeyPairType,
  SessionRecordType,
  Direction,
  SignalProtocolAddress,
} from 'libsignal-protocol-typescript';
import { offlineStorage } from './storage';
import type { DurableWrite } from './storage';

function arrayBufferToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function arrayBufferEquals(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const viewA = new Uint8Array(a);
  const viewB = new Uint8Array(b);
  for (let i = 0; i < a.byteLength; i++) {
    if (viewA[i] !== viewB[i]) return false;
  }
  return true;
}

export class SignalProtocolStore {
  private readonly userId: string;
  private readonly deviceId: number;
  /**
   * The peer device this store instance speaks to, when it is a scoped view.
   *
   * libsignal's trust callback only receives the peer's *name*
   * (`isTrustedIdentity(remoteAddress.name, ...)`) — the device id is dropped
   * on the way in. Trust, however, is a per-device property: an account can
   * link several installations, each with its own identity key. Pinning per
   * user made two devices of one account overwrite each other's pin, which
   * showed up as an endless "identity rotated" ping-pong between the two
   * devices followed by a refusal to encrypt.
   *
   * So the peer device travels with the store instead: the caller takes a
   * scoped view for the device it is talking to, and every trust lookup in
   * that view resolves to that device's pin.
   */
  private readonly peerDeviceId?: number;
  private trustStoreName = 'trusted_identities';
  /** Record ids already reported as refusing a stale envelope key (log once). */
  private warnedEnvelopeMismatch = new Set<string>();

  /**
   * Writes that are held back until the caller releases them.
   *
   * `null` — the normal case: every write goes straight to IndexedDB.
   *
   * See `deferDurableWrites()` for why a decrypt needs this.
   */
  private deferredWrites: {
    sessions: Map<string, string>;
    removedPreKeys: Set<string>;
  } | null = null;

  constructor(userId: string, deviceId: number, peerDeviceId?: number) {
    this.userId = userId;
    this.deviceId = deviceId;
    this.peerDeviceId = peerDeviceId;
  }

  /**
   * A view of this store bound to one peer device.
   *
   * The view shares this store's database and its "warn once" bookkeeping; only
   * the trust scope differs.
   */
  withPeerDevice(peerDeviceId: number): SignalProtocolStore {
    const scoped = new SignalProtocolStore(this.userId, this.deviceId, peerDeviceId);
    scoped.warnedEnvelopeMismatch = this.warnedEnvelopeMismatch;
    return scoped;
  }

  /**
   * Get a singleton instance of SignalProtocolStore for a given user and device.
   * This is used by E2EEService to access trust methods.
   */
  static getInstance(userId: string, deviceId: number): SignalProtocolStore {
    return new SignalProtocolStore(userId, deviceId);
  }

  /**
   * ========================================================================
   * TRUST MODEL: TOFU + EXPLICIT VERIFICATION
   * ========================================================================
   *
   * This store implements Signal Protocol's trust model with two layers:
   *
   * 1. TRUST-ON-FIRST-USE (TOFU) — Passive Eavesdropping Protection
   *    - On first contact with a peer device, we accept whatever identity key
   *      the server provides and store it locally.
   *    - This protects against PASSIVE eavesdropping (the server cannot read
   *      messages without being detected on subsequent connections).
   *    - Does NOT protect against ACTIVE MITM (server substitutes key on first contact).
   *
   * 2. EXPLICIT SAFETY NUMBER VERIFICATION — Active MITM Protection
   *    - Users compare a 60-digit safety number derived from BOTH parties'
   *      Ed25519 identity keys (SHA-256 of sorted concatenated keys).
   *    - When a user taps "Mark as Verified", we record this explicit trust
   *      decision in the `trusted_identities` store with `verified: true`,
   *      pinned to the exact key the displayed safety number was derived from.
   *    - After verification, ANY identity key change is REJECTED (fail-closed)
   *      until the user explicitly re-verifies.
   *
   * 3. UNVERIFIED PIN ROTATION (Post-TOFU, Pre-Verification)
   *    - A pin the user never vouched for belongs to *us*, not to them: it was
   *      learned from whichever directory read happened first, possibly a stale
   *      one. Peers rotate identity keys legitimately (reinstall, profile reset).
   *    - So for an unverified pin, the key the directory publishes *now* is
   *      adopted, and `identityChangedAt` records that we saw a rotation.
   *    - Rotation is only ever driven by the published key
   *      (`acceptPublishedIdentity`). `isTrustedIdentity` — which libsignal calls
   *      with the key embedded in each envelope — stays fail-closed, so replaying
   *      historical ciphertext cannot rewind a pin.
   *    - This deliberately trades away "one-shot MITM detection after first
   *      contact" for recoverability: without it, a stale TOFU pin would block
   *      the conversation forever with no way out.
   *    - Security therefore rests on explicit verification. Until the safety
   *      number is compared out-of-band, treat the channel as eavesdrop-
   *      resistant but not MITM-proof.
   *
   * The methods below implement this model:
   * - `isTrustedIdentity()`: TOFU on first contact, passing on a match, and
   *   otherwise false. Used by libsignal; never adopts a rotation.
   * - `acceptPublishedIdentity()`: TOFU, adopt the directory's key for an
   *   unverified pin (discarding the stale session for that device), refuse any
   *   change to a verified pin.
   * - `isPeerVerified()`: Returns true ONLY if user explicitly tapped "Mark as Verified".
   * - `setPeerVerified()`: Records the user's explicit verification decision.
   * - `pinVerifiedIdentity()`: Re-pins the directory key on verification, which
   *   is how a peer recovers after a legitimate key rotation.
   * - `computeSafetyNumber()`: Computes the 60-digit number for user comparison.
   *
   * See E2EEService.sealForChat() for how this integrates with message sealing:
   * it THROWS if the peer's identity key is not trusted.
   */

  private encodedAddr(addr: SignalProtocolAddress): string {
    return `${addr.getName()}:${addr.getDeviceId()}`;
  }

  /**
   * Split an address into the peer account and the peer device.
   *
   * Two spellings occur: `name.deviceId` (libsignal's
   * `SignalProtocolAddress.toString()`) and `name:deviceId` (ours). User ids
   * contain neither dots nor colons, so the trailing device id is unambiguous.
   */
  private parseIdentifier(identifier: string): { name: string; deviceId?: number } {
    const value = String(identifier).trim();
    const colon = value.lastIndexOf(':');
    if (colon > 0 && /^\d+$/.test(value.slice(colon + 1))) {
      return { name: value.slice(0, colon), deviceId: Number(value.slice(colon + 1)) };
    }
    const dot = value.lastIndexOf('.');
    if (dot > 0 && /^\d+$/.test(value.slice(dot + 1))) {
      return { name: value.slice(0, dot), deviceId: Number(value.slice(dot + 1)) };
    }
    return { name: value };
  }

  /**
   * The trust record of one peer *device*.
   *
   * The device id is part of the key because the unit of trust is the device
   * link, not the account: two installations of one account hold different
   * identity keys, and a single record for both would make them overwrite each
   * other's pin. The device id comes from the identifier when it carries one,
   * and from the store's scope otherwise (libsignal hands us the bare peer
   * name).
   */
  private trustStoreKey(identifier: string): string {
    const { name, deviceId } = this.parseIdentifier(identifier);
    const peerDeviceId = deviceId ?? this.peerDeviceId;
    const suffix = peerDeviceId !== undefined ? `:${peerDeviceId}` : '';
    return `${this.userId}:${this.deviceId}:${name}${suffix}`;
  }

  /**
   * The record id used before trust was per-device: one pin for the account.
   *
   * It is read only as a *hint* — a pin whose key still matches the key at
   * hand may carry its verification over to the per-device record. It can
   * never be attributed to a device we do not know, so it is never a pin in
   * its own right.
   */
  private legacyTrustStoreKey(name: string): string {
    return `${this.userId}:${this.deviceId}:${name}`;
  }

  /** Human-readable peer label for log lines: `account` or `account:device`. */
  private peerLabel(identifier: string): string {
    const { name, deviceId } = this.parseIdentifier(identifier);
    const peerDeviceId = deviceId ?? this.peerDeviceId;
    return peerDeviceId !== undefined ? `${name}:${peerDeviceId}` : name;
  }

  /**
   * Read the pre-per-device pin, but only as a hint.
   *
   * The old record described the whole account, so it cannot be attributed to
   * a device. It may still carry the user's explicit verification forward when
   * the key it holds is exactly the key at hand — that is the same install
   * keeping its identity key across an upgrade, and the verification the user
   * gave for that key still holds. A different key means a different device,
   * and a different device has to earn its own verification.
   */
  private async readLegacyTrustHint(
    name: string,
    identityKey: ArrayBuffer,
    perDeviceRecordId: string,
  ): Promise<{ verified: boolean } | null> {
    const legacyId = this.legacyTrustStoreKey(name);
    // Without a device scope the per-device form *is* the legacy form.
    if (legacyId === perDeviceRecordId) return null;
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction(this.trustStoreName, 'readonly');
      const req = txn.objectStore(this.trustStoreName).get(legacyId);
      req.onsuccess = () => {
        const r = req.result;
        if (!r || !r.identityKey || r.identityKey.byteLength === 0) {
          resolve(null);
          return;
        }
        if (!arrayBufferEquals(r.identityKey, identityKey)) {
          resolve(null);
          return;
        }
        resolve({ verified: r.verified === true });
      };
      req.onerror = () => reject(req.error);
    });
  }

  /* ---------- Identity ---------- */
  async getIdentityKeyPair(): Promise<KeyPairType | undefined> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('identity_keys', 'readonly');
      const store = txn.objectStore('identity_keys');
      const req = store.get(`${this.userId}:${this.deviceId}`);
      req.onsuccess = () => {
        const r = req.result;
        if (!r) return resolve(undefined);
        resolve({ privKey: r.privKey, pubKey: r.pubKey });
      };
      req.onerror = () => reject(req.error);
    });
  }

  async putIdentityKeyPair(keyPair: KeyPairType): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('identity_keys', 'readwrite');
      const store = txn.objectStore('identity_keys');
      const id = `${this.userId}:${this.deviceId}`;
      // Read-modify-write: the record also carries the pre-key id counter and
      // the registration id, and a blind `put` would silently reset them.
      const req = store.get(id);
      req.onsuccess = () => {
        const existing = req.result;
        store.put({
          id,
          userId: this.userId,
          deviceId: this.deviceId,
          privKey: keyPair.privKey,
          pubKey: keyPair.pubKey,
          registrationId: existing?.registrationId ?? 0,
          nextPreKeyId: existing?.nextPreKeyId ?? 0,
        });
      };
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  /**
   * The next unused one-time pre-key id.
   *
   * The counter only ever moves forward. Deriving the next id from the keys
   * that happen to be in storage would be wrong: a consumed key is removed
   * from the local store, so the highest surviving id can go *down* and a
   * freshly generated key could reuse the id of a key a peer has already
   * used — which would then be served with a different public half than the
   * one the peer derived its root key from.
   */
  async getNextPreKeyId(): Promise<number> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('identity_keys', 'readonly');
      const store = txn.objectStore('identity_keys');
      const req = store.get(`${this.userId}:${this.deviceId}`);
      req.onsuccess = () => {
        const value = req.result?.nextPreKeyId;
        resolve(Number.isInteger(value) && value > 0 ? value : 0);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async setNextPreKeyId(value: number): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('identity_keys', 'readwrite');
      const store = txn.objectStore('identity_keys');
      const id = `${this.userId}:${this.deviceId}`;
      const req = store.get(id);
      req.onsuccess = () => {
        const existing = req.result;
        if (!existing) return;
        existing.nextPreKeyId = value;
        store.put(existing);
      };
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  async getLocalRegistrationId(): Promise<number | undefined> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('identity_keys', 'readonly');
      const store = txn.objectStore('identity_keys');
      const req = store.get(`${this.userId}:${this.deviceId}`);
      req.onsuccess = () => resolve(req.result?.registrationId ?? 0);
      req.onerror = () => reject(req.error);
    });
  }

  async putLocalRegistrationId(regId: number): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('identity_keys', 'readwrite');
      const store = txn.objectStore('identity_keys');
      const req = store.get(`${this.userId}:${this.deviceId}`);
      req.onsuccess = () => {
        const rec = req.result;
        if (rec) {
          rec.registrationId = regId;
          store.put(rec);
        }
      };
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  /* ---------- Pre‑keys ---------- */
  async loadPreKey(keyId: number | string): Promise<KeyPairType | undefined> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('pre_keys', 'readonly');
      const store = txn.objectStore('pre_keys');
      const req = store.get(`${this.userId}:${this.deviceId}:${keyId}`);
      req.onsuccess = () => {
        const r = req.result;
        if (!r) return resolve(undefined);
        resolve({ privKey: r.privKey, pubKey: r.pubKey });
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Store a pre-key.
   *
   * `kind` separates the two roles a pre-key can have:
   *
   * - `'otk'` — a genuine one-time pre-key. These are the keys X3DH uses as
   *   the optional OPK, and the only ones that may be published to the
   *   directory's pool.
   * - `'base'` — the long-lived pre-key of the device. It is *not* single
   *   use: the recipient deletes the pre-key id it sees in the first
   *   pre-key message, so serving the base key as an OPK makes every later
   *   handshake derive a different root key (and fail with an opaque
   *   `OperationError`).
   *
   * Records written before this distinction existed have no `kind`; they are
   * treated as one-time pre-keys, which is what they were published as.
   */
  async storePreKey(keyId: number | string, keyPair: KeyPairType, kind: 'otk' | 'base' = 'otk'): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('pre_keys', 'readwrite');
      const store = txn.objectStore('pre_keys');
      store.put({ id: `${this.userId}:${this.deviceId}:${keyId}`, userId: this.userId, deviceId: this.deviceId, preKeyId: Number(keyId), kind, privKey: keyPair.privKey, pubKey: keyPair.pubKey });
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  /** Every pre-key this device owns, base key included. */
  async listPreKeys(): Promise<Array<{ preKeyId: number; kind: 'otk' | 'base'; pubKey: ArrayBuffer; privKey: ArrayBuffer }>> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('pre_keys', 'readonly');
      const store = txn.objectStore('pre_keys');
      const index = store.index('deviceId');
      const req = index.openCursor(IDBKeyRange.only(this.deviceId));
      const rows: Array<{ preKeyId: number; kind: 'otk' | 'base'; pubKey: ArrayBuffer; privKey: ArrayBuffer }> = [];
      req.onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest).result;
        if (!cursor) return resolve(rows);
        const record = cursor.value;
        if (record.userId === this.userId) {
          rows.push({
            preKeyId: record.preKeyId,
            kind: record.kind === 'base' ? 'base' : 'otk',
            pubKey: record.pubKey,
            privKey: record.privKey,
          });
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Drop a one-time pre-key.
   *
   * The key is spent by the peer that used it, so our copy has to go too —
   * but only once the message it unlocked is safely stored (see
   * `deferDurableWrites`). A copy that is deleted while the body it unlocked
   * is still missing makes that body unreadable for good: the peer has
   * already consumed the key, so the handshake cannot be replayed.
   */
  async removePreKey(keyId: number | string): Promise<void> {
    if (this.deferredWrites) {
      this.deferredWrites.removedPreKeys.add(String(keyId));
      return;
    }
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('pre_keys', 'readwrite');
      const store = txn.objectStore('pre_keys');
      store.delete(`${this.userId}:${this.deviceId}:${keyId}`);
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  /* ---------- Signed pre‑keys ---------- */
  async loadSignedPreKey(keyId: number | string): Promise<{ privKey: ArrayBuffer; pubKey: ArrayBuffer; signature: ArrayBuffer } | undefined> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('signed_pre_keys', 'readonly');
      const store = txn.objectStore('signed_pre_keys');
      const req = store.get(`${this.userId}:${this.deviceId}:${keyId}`);
      req.onsuccess = () => {
        const r = req.result;
        if (!r) return resolve(undefined);
        resolve({ privKey: r.privKey, pubKey: r.pubKey, signature: r.signature });
      };
      req.onerror = () => reject(req.error);
    });
  }

  async storeSignedPreKey(keyId: number | string, keyPair: KeyPairType & { signature?: ArrayBuffer }): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('signed_pre_keys', 'readwrite');
      const store = txn.objectStore('signed_pre_keys');
      store.put({
        id: `${this.userId}:${this.deviceId}:${keyId}`,
        userId: this.userId,
        deviceId: this.deviceId,
        signedPreKeyId: Number(keyId),
        privKey: keyPair.privKey,
        pubKey: keyPair.pubKey,
        signature: keyPair.signature,
        createdAt: new Date().toISOString()
      });
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  async removeSignedPreKey(keyId: number | string): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('signed_pre_keys', 'readwrite');
      const store = txn.objectStore('signed_pre_keys');
      store.delete(`${this.userId}:${this.deviceId}:${keyId}`);
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  async storeSignedPreKeySignature(keyId: number | string, signature: ArrayBuffer): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('signed_pre_keys', 'readwrite');
      const store = txn.objectStore('signed_pre_keys');
      const req = store.get(`${this.userId}:${this.deviceId}:${keyId}`);
      req.onsuccess = () => {
        const rec = req.result;
        if (rec) {
          rec.signature = signature;
          store.put(rec);
        }
      };
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  async loadSignedPreKeySignature(keyId: number | string): Promise<ArrayBuffer | undefined> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('signed_pre_keys', 'readonly');
      const store = txn.objectStore('signed_pre_keys');
      const req = store.get(`${this.userId}:${this.deviceId}:${keyId}`);
      req.onsuccess = () => resolve(req.result?.signature);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Hold back the writes that spend one-time key material.
   *
   * A Signal message key is single-use: the only way to read a body again is
   * to still have the key that unlocked it. libsignal spends the key by
   * persisting the advanced ratchet, and it does so *before* the plaintext
   * reaches the caller — so a page that is torn down between the two writes
   * (a reload, a crash, a closed tab) ends up with a ratchet that has moved
   * past a message whose body was never stored. That body is then
   * unrecoverable: every later attempt fails with "Message key not found".
   *
   * Holding the write back closes that window: the ratchet only becomes
   * durable together with the body it unlocked (see `commitDeferredWrites`),
   * so an interrupted decrypt leaves the key unspent and the message can be
   * opened again.
   *
   * The buffer lives on the store instance, and the decrypt path uses a
   * scoped view of its own, so one call never holds back another's writes.
   */
  deferDurableWrites(): void {
    this.deferredWrites = { sessions: new Map(), removedPreKeys: new Set() };
  }

  /**
   * Persist everything that was held back.
   *
   * The session records, the consumed pre-keys and the body the session
   * unlocked go out in one transaction: a ratchet that moved past a message
   * must not survive without the body it unlocked, and vice versa. A page
   * that dies mid-transaction leaves neither — the message stays openable.
   *
   * `extra` adds the caller's own write (the decrypted body) to the same
   * transaction.
   */
  async commitDeferredWrites(extra?: DurableWrite): Promise<void> {
    const pending = this.deferredWrites;
    this.deferredWrites = null;
    if (!pending) {
      if (!extra) return;
      await offlineStorage.commitTogether(['messages'], (txn) => extra(txn));
      return;
    }
    if (pending.sessions.size === 0 && pending.removedPreKeys.size === 0 && !extra) return;

    const stores = ['signal_sessions', 'pre_keys'];
    if (extra) stores.push('messages');

    await offlineStorage.commitTogether(stores, (txn) => {
      const sessionStore = txn.objectStore('signal_sessions');
      for (const [encodedAddress, record] of pending.sessions) {
        sessionStore.put({
          key: `${this.userId}:${this.deviceId}:${encodedAddress}`,
          userId: this.userId,
          deviceId: this.deviceId,
          data: record,
        });
      }
      const preKeyStore = txn.objectStore('pre_keys');
      for (const keyId of pending.removedPreKeys) {
        preKeyStore.delete(`${this.userId}:${this.deviceId}:${keyId}`);
      }
      if (extra) extra(txn);
    });
  }

  /**
   * Drop everything that was held back.
   *
   * The key material was not spent, so the caller can simply try again.
   */
  discardDeferredWrites(): void {
    this.deferredWrites = null;
  }

  /* ---------- Sessions ---------- */
  async storeSession(encodedAddress: string, record: string): Promise<void> {
    if (this.deferredWrites) {
      this.deferredWrites.sessions.set(encodedAddress, record);
      return;
    }
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('signal_sessions', 'readwrite');
      const store = txn.objectStore('signal_sessions');
      store.put({ key: `${this.userId}:${this.deviceId}:${encodedAddress}`, userId: this.userId, deviceId: this.deviceId, data: record });
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  async loadSession(encodedAddress: string): Promise<string | undefined> {
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction('signal_sessions', 'readonly');
      const store = txn.objectStore('signal_sessions');
      const req = store.get(`${this.userId}:${this.deviceId}:${encodedAddress}`);
      req.onsuccess = () => resolve(req.result?.data);
      req.onerror = () => reject(req.error);
    });
  }

  async removeSession(encodedAddress: string): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('signal_sessions', 'readwrite');
      const store = txn.objectStore('signal_sessions');
      store.delete(`${this.userId}:${this.deviceId}:${encodedAddress}`);
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  async removeAllSessions(): Promise<void> {
    const db = await offlineStorage.getDB();
    return new Promise<void>((resolve, reject) => {
      const txn = db.transaction('signal_sessions', 'readwrite');
      const store = txn.objectStore('signal_sessions');
      const index = store.index('userId');
      const range = IDBKeyRange.only(this.userId);
      const req = index.openCursor(range);
      req.onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest).result;
        if (cursor) { cursor.delete(); cursor.continue(); }
        else resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }

  /* ---------- Trust ---------- */

  /**
   * Trust check used by libsignal itself, on every session it builds or opens.
   *
   * This is deliberately strict: first contact is TOFU, a matching key passes,
   * and anything else fails closed. libsignal feeds it the identity key found in
   * the *message envelope*, and envelopes outlive key rotations — replaying
   * history must never be able to rewind a pin. Adopting a rotated key is a
   * separate, explicit act (`acceptPublishedIdentity`), performed only against
   * the key the directory publishes right now.
   */
  async isTrustedIdentity(identifier: string, identityKey: ArrayBuffer, direction: number): Promise<boolean> {
    const db = await offlineStorage.getDB();
    const { name } = this.parseIdentifier(identifier);
    const recordId = this.trustStoreKey(identifier);
    const peer = this.peerLabel(identifier);
    // A pin from before trust was per-device can only speak for the key it
    // holds, and only when that key is the one at hand.
    const legacy = await this.readLegacyTrustHint(name, identityKey, recordId);
    return new Promise<boolean>((resolve, reject) => {
      const txn = db.transaction(this.trustStoreName, 'readwrite');
      const store = txn.objectStore(this.trustStoreName);
      let trusted = true;
      const req = store.get(recordId);

      req.onsuccess = () => {
        const r = req.result;

        // No pin yet, or a placeholder written by setPeerVerified() before any
        // key was observed: trust on first use.
        if (!r || !r.identityKey || r.identityKey.byteLength === 0) {
          store.put({
            id: recordId,
            userId: this.userId,
            deviceId: this.deviceId,
            identityKey,
            savedAt: Date.now(),
            ...(r?.verified === true || legacy?.verified ? { verified: true } : {}),
          });
          return;
        }

        if (arrayBufferEquals(r.identityKey, identityKey)) return;

        if (r.verified === true) {
          // The user compared this key out-of-band and vouched for it. A change
          // now is exactly the attack explicit verification exists to catch.
          console.warn(
            `[E2EE] Identity key changed for ${peer} after explicit verification: ` +
            `expected ${arrayBufferToHex(r.identityKey).slice(0, 12)}, got ${arrayBufferToHex(identityKey).slice(0, 12)}. ` +
            `Refusing — re-verify the safety number to accept the new key.`
          );
        } else if (!this.warnedEnvelopeMismatch.has(recordId)) {
          // History replay means one of these per stale envelope. Say it once per
          // peer device: the condition is structural, not per-message news.
          this.warnedEnvelopeMismatch.add(recordId);
          console.warn(
            `[E2EE] Identity key for ${peer} does not match the pinned key ` +
            `(${arrayBufferToHex(r.identityKey).slice(0, 12)} -> ${arrayBufferToHex(identityKey).slice(0, 12)}). ` +
            `Refusing envelopes sealed under the old key; the directory key stays pinned.`
          );
        }
        trusted = false;
      };

      req.onerror = () => reject(req.error);
      txn.oncomplete = () => resolve(trusted);
      txn.onerror = () => reject(txn.error);
    });
  }

  /**
   * Adopt the identity key a peer currently publishes in the directory.
   *
   * The only place a key rotation may be accepted. A pin learned on first
   * contact belongs to us, not to the peer: it came from whatever directory read
   * happened first, which may have been stale. Peers rotate identity keys
   * legitimately (reinstall, profile reset), so an unverified pin is refreshed
   * and `identityChangedAt` records that we saw the change.
   *
   * A pin the user explicitly verified is never refreshed here: that is the one
   * change verification exists to catch.
   *
   * When the pin does rotate, the stored session for that device is dropped in
   * the same transaction. A Double Ratchet session is bound to the identity key
   * it was negotiated with, so keeping it after the pin changes leaves us with a
   * record that can never decrypt the peer's new traffic. Removing it lets the
   * next inbound PreKey message establish a fresh session from scratch (and the
   * next outbound send re-run `ensureSession` against the new bundle).
   *
   * Returns false when the pin was verified and the published key differs.
   */
  async acceptPublishedIdentity(peerUserId: string, deviceId: number, identityKey: ArrayBuffer): Promise<boolean> {
    const db = await offlineStorage.getDB();
    const recordId = this.trustStoreKey(`${peerUserId}:${deviceId}`);
    // libsignal keys sessions by `SignalProtocolAddress.toString()`: name.deviceId.
    const sessionId = `${this.userId}:${this.deviceId}:${peerUserId}.${deviceId}`;
    // A verification recorded before trust was per-device only carries over
    // while it still describes this exact key.
    const legacy = await this.readLegacyTrustHint(peerUserId, identityKey, recordId);
    return new Promise<boolean>((resolve, reject) => {
      const txn = db.transaction([this.trustStoreName, 'signal_sessions'], 'readwrite');
      const store = txn.objectStore(this.trustStoreName);
      const sessions = txn.objectStore('signal_sessions');
      let accepted = true;
      const req = store.get(recordId);

      req.onsuccess = () => {
        const r = req.result;

        if (!r || !r.identityKey || r.identityKey.byteLength === 0) {
          store.put({
            id: recordId,
            userId: this.userId,
            deviceId: this.deviceId,
            identityKey,
            savedAt: Date.now(),
            ...(r?.verified === true || legacy?.verified ? { verified: true } : {}),
          });
          return;
        }

        if (arrayBufferEquals(r.identityKey, identityKey)) {
          store.put({
            ...r,
            savedAt: Date.now(),
            ...(legacy?.verified && r.verified !== true ? { verified: true } : {}),
          });
          return;
        }

        if (r.verified === true) {
          console.warn(
            `[E2EE] Identity key changed for ${peerUserId}:${deviceId} after explicit verification: ` +
            `expected ${arrayBufferToHex(r.identityKey).slice(0, 12)}, got ${arrayBufferToHex(identityKey).slice(0, 12)}. ` +
            `Refusing — re-verify the safety number to accept the new key.`
          );
          accepted = false;
          return;
        }

        console.warn(
          `[E2EE] Peer identity rotated for ${peerUserId}:${deviceId} (unverified pin): ` +
          `${arrayBufferToHex(r.identityKey).slice(0, 12)} -> ${arrayBufferToHex(identityKey).slice(0, 12)}. ` +
          `Adopting the key currently published in the directory and discarding the stale session.`
        );
        store.put({ ...r, identityKey, savedAt: Date.now(), identityChangedAt: Date.now() });
        sessions.delete(sessionId);
      };

      req.onerror = () => reject(req.error);
      txn.oncomplete = () => resolve(accepted);
      txn.onerror = () => reject(txn.error);
    });
  }

  /**
   * Record a peer's identity key.
   *
   * libsignal calls this with two arguments and expects fail-closed behaviour, so
   * a key change is never adopted here. Rotation is decided in
   * `isTrustedIdentity`, which sees the rotation and knows whether the pin was
   * verified; this method only records keys it can accept.
   */
  async saveIdentity(encodedAddress: string, identityKey: ArrayBuffer): Promise<boolean> {
    const db = await offlineStorage.getDB();
    return new Promise<boolean>((resolve, reject) => {
      const txn = db.transaction(this.trustStoreName, 'readwrite');
      const store = txn.objectStore(this.trustStoreName);
      const recordId = this.trustStoreKey(encodedAddress);
      const req = store.get(recordId);
      req.onsuccess = () => {
        const r = req.result;

        if (!r) {
          // First time - store the identity key
          store.put({ id: recordId, userId: this.userId, deviceId: this.deviceId, identityKey, savedAt: Date.now() });
          txn.oncomplete = () => resolve(true);
          txn.onerror = () => reject(txn.error);
          return;
        }

        if (!r.identityKey || r.identityKey.byteLength === 0) {
          // Placeholder record created by setPeerVerified() before any key was seen.
          store.put({ ...r, identityKey, savedAt: Date.now() });
          txn.oncomplete = () => resolve(true);
          txn.onerror = () => reject(txn.error);
          return;
        }

        if (arrayBufferEquals(r.identityKey, identityKey)) {
          store.put({ ...r, identityKey, savedAt: Date.now() });
          txn.oncomplete = () => resolve(true);
          txn.onerror = () => reject(txn.error);
          return;
        }

        // Key mismatch - fail closed, do not update. Rotation is handled by
        // isTrustedIdentity(), which knows whether the pin was verified.
        console.warn(`Identity key mismatch for ${encodedAddress}: rejecting key change`);
        resolve(false);
      };
      req.onerror = () => reject(req.error);
    });
  }

  /* ---------- Identity Keys for Safety Number ---------- */

  /**
   * Get the local device's Ed25519 identity public key (33 bytes with 0x05 prefix).
   * This is the Signal protocol identity key used for X3DH and safety numbers.
   */
  async getLocalIdentityKey(): Promise<ArrayBuffer | null> {
    const keyPair = await this.getIdentityKeyPair();
    return keyPair?.pubKey ?? null;
  }

  /**
   * Get a peer's Ed25519 identity public key.
   *
   * The read is **non-consuming**: it uses the identity endpoint, not the
   * pre-key bundle endpoint. The bundle endpoint hands out one of the device's
   * one-time prekeys on every call, so reading an identity through it drained
   * the peer's pool — and, under the per-installation device model, it could
   * also return the identity of a *different* device than the one being asked
   * about, which made the safety numbers of the two ends disagree.
   */
  async getPeerIdentityKey(peerUserId: string, deviceId: number): Promise<ArrayBuffer | null> {
    try {
      const { ApiService } = await import('./api');
      const response = await ApiService.getDeviceIdentity(peerUserId, deviceId);
      const identityKey = response?.identity?.identityKey;
      if (!identityKey) return null;

      const binary = atob(identityKey);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes.buffer;
    } catch {
      return null;
    }
  }

  /**
   * Compute the safety number for a peer device.
   *
   * Uses the same algorithm as libsignal: SHA-256 of the two Ed25519 identity
   * keys (sorted lexicographically), then formatted as 12 groups of 5 digits.
   * This matches the Signal protocol's safety number format.
   *
   * A safety number identifies a *link between two devices*, so it has to be
   * computed for a concrete peer device. The device id is therefore required —
   * a default of `1` would silently compare against a different installation's
   * identity key once an account links more than one device.
   */
  async computeSafetyNumber(peerUserId: string, deviceId: number): Promise<string | null> {
    const localKey = await this.getLocalIdentityKey();
    const peerKey = await this.getPeerIdentityKey(peerUserId, deviceId);
    if (!localKey || !peerKey) return null;

    // Sort keys lexicographically for consistent ordering
    const localHex = arrayBufferToHex(localKey);
    const peerHex = arrayBufferToHex(peerKey);
    const [first, second] = localHex < peerHex ? [localKey, peerKey] : [peerKey, localKey];

    // Concatenate and hash
    const combined = new Uint8Array(first.byteLength + second.byteLength);
    combined.set(new Uint8Array(first), 0);
    combined.set(new Uint8Array(second), first.byteLength);

    const hashBuffer = await crypto.subtle.digest('SHA-256', combined);
    const hashArray = Array.from(new Uint8Array(hashBuffer));

    // Format as 12 groups of 5 digits (Signal protocol safety number format)
    const numbers: string[] = [];
    for (let i = 0; i < 12; i++) {
      const b1 = hashArray[(i * 2) % hashArray.length];
      const b2 = hashArray[(i * 2 + 1) % hashArray.length];
      const num = ((b1 << 8) | b2) % 100000;
      numbers.push(num.toString().padStart(5, '0'));
    }

    return numbers.join(' ');
  }

  /**
   * Check if a peer device has been explicitly verified by the user.
   * Returns true if the user has marked this peer device as verified.
   *
   * The verification is recorded per *device*, because that is the unit the
   * trust check operates on: `acceptPublishedIdentity()` is asked about the
   * exact device a seal is produced for. A device id of `1` would therefore
   * record the decision against an installation the user never compared.
   */
  async isPeerVerified(peerUserId: string, deviceId: number): Promise<boolean> {
    const identifier = `${peerUserId}:${deviceId}`;
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction(this.trustStoreName, 'readonly');
      const store = txn.objectStore(this.trustStoreName);
      const req = store.get(this.trustStoreKey(identifier));
      req.onsuccess = () => {
        const r = req.result;
        resolve(r?.verified === true);
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Set the verification status for a peer device.
   * This persists the user's explicit verification decision.
   */
  async setPeerVerified(peerUserId: string, deviceId: number, verified: boolean): Promise<void> {
    const identifier = `${peerUserId}:${deviceId}`;
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction(this.trustStoreName, 'readwrite');
      const store = txn.objectStore(this.trustStoreName);
      const recordId = this.trustStoreKey(identifier);
      const req = store.get(recordId);
      req.onsuccess = () => {
        const r = req.result;
        if (!r) {
          store.put({ id: recordId, userId: this.userId, deviceId: this.deviceId, identityKey: new ArrayBuffer(0), verified, savedAt: Date.now() });
        } else {
          r.verified = verified;
          r.savedAt = Date.now();
          store.put(r);
        }
        txn.oncomplete = () => resolve();
        txn.onerror = () => reject(txn.error);
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Pin the identity key the user just vouched for.
   *
   * The safety number a user compares out-of-band is derived from the key in
   * the directory, so "Mark as Verified" also has to adopt that exact key.
   * Without this, a peer whose key rotated could never be recovered: the pin
   * would keep failing closed even after the user re-verified.
   */
  async pinVerifiedIdentity(peerUserId: string, deviceId: number, identityKey: ArrayBuffer): Promise<void> {
    const recordId = this.trustStoreKey(`${peerUserId}:${deviceId}`);
    const db = await offlineStorage.getDB();
    return new Promise((resolve, reject) => {
      const txn = db.transaction(this.trustStoreName, 'readwrite');
      const store = txn.objectStore(this.trustStoreName);
      store.put({
        id: recordId,
        userId: this.userId,
        deviceId: this.deviceId,
        identityKey,
        verified: true,
        savedAt: Date.now(),
      });
      txn.oncomplete = () => resolve();
      txn.onerror = () => reject(txn.error);
    });
  }

  private arrayBufferEquals(a: ArrayBuffer, b: ArrayBuffer): boolean {
    if (a.byteLength !== b.byteLength) return false;
    const viewA = new Uint8Array(a);
    const viewB = new Uint8Array(b);
    for (let i = 0; i < a.byteLength; i++) {
      if (viewA[i] !== viewB[i]) return false;
    }
    return true;
  }

  private arrayBufferToHex(buf: ArrayBuffer): string {
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
}