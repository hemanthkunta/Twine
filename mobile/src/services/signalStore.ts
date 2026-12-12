import * as SecureStore from 'expo-secure-store';
import type {
  Direction,
  KeyPairType,
  SessionRecordType,
  StorageType,
} from 'libsignal-protocol-typescript';
import { base64ToArrayBuffer, bytesToBase64 } from './crypto';

/**
 * Persistent key material for the mobile client.
 *
 * The Signal Protocol library is storage-agnostic: it asks for an identity key
 * pair, pre-keys, signed pre-keys, session records and trusted identities. The
 * browser client answers from IndexedDB; on mobile the same state lives in
 * `expo-secure-store`, so private keys are held by the platform keystore
 * rather than in the JavaScript heap.
 *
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
 *    - When both users tap "Mark as Verified", we record this explicit trust
 *      decision in the `trust` store with `verified: true`.
 *    - After verification, ANY identity key change is REJECTED (fail-closed)
 *      until the user explicitly re-verifies.
 *
 * 3. KEY CONTINUITY (Post-TOFU, Pre-Verification)
 *    - After TOFU but before explicit verification, if the server presents
 *      a DIFFERENT identity key than what we stored, we REJECT it.
 *    - This means a MITM attacker only gets ONE chance: the very first contact.
 *    - After that, key changes are detected and blocked.
 *
 * The methods below implement this model:
 * - `isTrustedIdentity()`: Returns true for TOFU (first contact) or if keys match.
 *   Returns false if keys mismatch (key change detected).
 * - `isPeerVerified()`: Returns true ONLY if user explicitly tapped "Mark as Verified".
 * - `setPeerVerified()`: Records the user's explicit verification decision.
 * - `pinVerifiedIdentity()`: Adopts the key the user just vouched for.
 * - `saveIdentity()`: Records the identity key (called on first contact).
 *
 * A pin never moves on its own. A peer may rotate its identity key (reinstall,
 * profile reset), and the directory will then publish a key that no longer
 * matches the pin — the client refuses it, because that is precisely the
 * substitution an active man-in-the-middle performs. The way back is the
 * safety number: the user compares it with the peer out of band and taps
 * "Mark as Verified", which adopts the directory's current key as the new pin
 * (`pinVerifiedIdentity()`). Until that happens the client stays strict.
 *
 * See E2EEService.sealForChat() for how this integrates with message sealing:
 * it THROWS if peer is not verified and identity key is not trusted.
 */

const NAMESPACE = 'e2ee';

type StoreKind =
  | 'identity'
  | 'p256identity'
  | 'prekey'
  | 'prekeyindex'
  | 'signedprekey'
  | 'signedprekeysignature'
  | 'session'
  | 'trust'
  | 'groupself'
  | 'grouppeer'
  | 'device'
  | 'install';

export interface P256IdentityRecord {
  publicKeyBase64: string;
  privateKeyHex: string;
}

export interface TrustRecord {
  identityKeyBase64: string;
  verified?: boolean;
}

export interface GroupSelfState {
  chainKeyHex: string;
  iteration: number;
  distributedTo: string[];
  sentKeys: Record<string, string>;
}

export interface GroupPeerState {
  chainKeyHex: string;
  iteration: number;
  skipped: Record<string, string>;
  /** The device that signed the chain this state belongs to. */
  sender_device_id: number | null;
}

export interface DeviceRecord {
  /** Identifier sent in the WebSocket handshake. */
  wsDeviceId: string;
  /** Numeric device id used for the E2EE pre-key bundle. */
  e2eeDeviceId: number;
}

/** The role a pre-key plays in the Signal handshake. */
export type PreKeyKind = 'otk' | 'base';

/**
 * The first pre-key id this client may hand out.
 *
 * Installations created before the pre-key manifest existed picked random ids
 * in `1 .. 0xffff0a` and stored them under the same key namespace. SecureStore
 * cannot enumerate its keys, so those ids cannot be discovered after an
 * upgrade: allocating from 1 could hand out the id of a key a peer already
 * holds, and the peer would then derive a root key from a public half we no
 * longer have the private half for. Starting above the whole legacy range
 * makes that collision impossible.
 */
export const LEGACY_PREKEY_ID_FLOOR = 0x1000000;

/** The largest pre-key id this client hands out. */
export const MAX_PREKEY_ID = 0x7fffffff;

export interface PreKeyIndexRecord {
  /** Ids of the pre-keys this device still owns. */
  ids: number[];
  /** The next id a newly generated pre-key may use. */
  nextPreKeyId: number;
  /** The long-lived base pre-key's id, if this device has one. */
  basePreKeyId?: number;
}

export interface StoredPreKey {
  preKeyId: number;
  kind: PreKeyKind;
  pubKey: ArrayBuffer;
  privKey: ArrayBuffer;
}

function sanitize(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_');
}

function storageKey(kind: StoreKind, id: string): string {
  return `${NAMESPACE}.${kind}.${sanitize(id)}`;
}

/**
 * Canonical form of a peer address: the account name and the device id.
 *
 * Two spellings occur: `name.deviceId` (libsignal's
 * `SignalProtocolAddress.toString()`) and `name:deviceId` (ours). User ids
 * contain neither dots nor colons, so the trailing device id is unambiguous.
 */
function parsePeerAddress(
  identifier: string,
  fallbackDeviceId?: number,
): { name: string; deviceId?: number } {
  const value = String(identifier).trim();
  const colon = value.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(value.slice(colon + 1))) {
    return { name: value.slice(0, colon), deviceId: Number(value.slice(colon + 1)) };
  }
  const dot = value.lastIndexOf('.');
  if (dot > 0 && /^\d+$/.test(value.slice(dot + 1))) {
    return { name: value.slice(0, dot), deviceId: Number(value.slice(dot + 1)) };
  }
  return { name: value, deviceId: fallbackDeviceId };
}

/**
 * The trust record of one peer *device*.
 *
 * The device id is part of the key because the unit of trust is the device
 * link, not the account: two installations of one account hold different
 * identity keys, and a single record for both would make them overwrite each
 * other's pin — the first device would then refuse the second one's key.
 *
 * libsignal hands the trust callback only the peer's *name*
 * (`isTrustedIdentity(remoteAddress.name, ...)`), so the device id comes from
 * the store's scope when the identifier does not carry one.
 */
function trustKey(
  userId: string,
  deviceId: number,
  identifier: string,
  peerDeviceId?: number,
): string {
  const { name, deviceId: parsed } = parsePeerAddress(identifier, peerDeviceId);
  const suffix = parsed !== undefined ? `:${parsed}` : '';
  return storageKey('trust', `${userId}:${deviceId}:${name}${suffix}`);
}

async function writeJson(key: string, value: unknown): Promise<boolean> {
  try {
    await SecureStore.setItemAsync(key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.warn('SecureStore write failed for', key, e);
    return false;
  }
}

async function readJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await SecureStore.getItemAsync(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch (e) {
    console.warn('SecureStore read failed for', key, e);
    return null;
  }
}

async function remove(key: string): Promise<boolean> {
  try {
    await SecureStore.deleteItemAsync(key);
    return true;
  } catch (e) {
    console.warn('SecureStore delete failed for', key, e);
    return false;
  }
}

/**
 * Serialises updates to one device's pre-key index.
 *
 * SecureStore has no key enumeration, so the index is the manifest of the
 * pre-keys this installation owns. libsignal can remove a consumed one-time
 * pre-key while the publisher is adding fresh keys; without this queue those
 * two read-modify-write cycles could lose one another's update.
 */
const preKeyIndexQueues = new Map<string, Promise<unknown>>();

async function runPreKeyIndexTask<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = preKeyIndexQueues.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  preKeyIndexQueues.set(key, tail);
  tail.finally(() => {
    if (preKeyIndexQueues.get(key) === tail) {
      preKeyIndexQueues.delete(key);
    }
  });
  return run;
}

export class SignalStore {
  /* ---------- Signal Protocol identity ---------- */

  static async getIdentityKeyPair(
    userId: string,
    deviceId: number,
  ): Promise<KeyPairType | undefined> {
    const record = await readJson<{ pubKey: string; privKey: string }>(
      storageKey('identity', `${userId}:${deviceId}`),
    );
    if (!record) return undefined;
    return {
      pubKey: base64ToArrayBuffer(record.pubKey),
      privKey: base64ToArrayBuffer(record.privKey),
    };
  }

  static async putIdentityKeyPair(
    userId: string,
    deviceId: number,
    keyPair: KeyPairType,
  ): Promise<void> {
    const key = storageKey('identity', `${userId}:${deviceId}`);
    const existing = await readJson<{
      pubKey: string;
      privKey: string;
      registrationId?: number;
    }>(key);
    await writeJson(key, {
      pubKey: bytesToBase64(new Uint8Array(keyPair.pubKey)),
      privKey: bytesToBase64(new Uint8Array(keyPair.privKey)),
      registrationId: existing?.registrationId,
    });
  }

  static async getLocalRegistrationId(
    userId: string,
    deviceId: number,
  ): Promise<number | undefined> {
    const record = await readJson<{ registrationId: number }>(
      storageKey('identity', `${userId}:${deviceId}`),
    );
    return record?.registrationId;
  }

  static async putLocalRegistrationId(
    userId: string,
    deviceId: number,
    registrationId: number,
  ): Promise<void> {
    const key = storageKey('identity', `${userId}:${deviceId}`);
    const record = (await readJson<{ pubKey: string; privKey: string; registrationId?: number }>(
      key,
    )) ?? { pubKey: '', privKey: '' };
    record.registrationId = registrationId;
    await writeJson(key, record);
  }

  /* ---------- Pre-keys ---------- */

  private static preKeyIndexKey(userId: string, deviceId: number): string {
    return storageKey('prekeyindex', `${userId}:${deviceId}`);
  }

  private static async getPreKeyIndex(
    userId: string,
    deviceId: number,
  ): Promise<PreKeyIndexRecord> {
    const key = SignalStore.preKeyIndexKey(userId, deviceId);
    return runPreKeyIndexTask(key, async () => {
      const record = await readJson<PreKeyIndexRecord>(key);
      const ids = Array.isArray(record?.ids)
        ? Array.from(new Set(record.ids.filter((id) => Number.isInteger(id) && id > 0)))
        : [];
      const nextPreKeyId =
        Number.isInteger(record?.nextPreKeyId) && (record?.nextPreKeyId ?? 0) > 0
          ? (record?.nextPreKeyId ?? 0)
          : LEGACY_PREKEY_ID_FLOOR;
      return {
        ids,
        nextPreKeyId,
        basePreKeyId:
          Number.isInteger(record?.basePreKeyId) && (record?.basePreKeyId ?? 0) > 0
            ? record?.basePreKeyId
            : undefined,
      };
    });
  }

  private static async updatePreKeyIndex(
    userId: string,
    deviceId: number,
    update: (current: PreKeyIndexRecord) => PreKeyIndexRecord,
  ): Promise<PreKeyIndexRecord> {
    const key = SignalStore.preKeyIndexKey(userId, deviceId);
    return runPreKeyIndexTask(key, async () => {
      const record = await readJson<PreKeyIndexRecord>(key);
      const current: PreKeyIndexRecord = {
        ids: Array.isArray(record?.ids)
          ? Array.from(new Set(record.ids.filter((id) => Number.isInteger(id) && id > 0)))
          : [],
        nextPreKeyId:
          Number.isInteger(record?.nextPreKeyId) && (record?.nextPreKeyId ?? 0) > 0
            ? (record?.nextPreKeyId ?? 0)
            : LEGACY_PREKEY_ID_FLOOR,
        basePreKeyId:
          Number.isInteger(record?.basePreKeyId) && (record?.basePreKeyId ?? 0) > 0
            ? record?.basePreKeyId
            : undefined,
      };
      const next = update(current);
      await writeJson(key, next);
      return next;
    });
  }

  static async loadPreKey(
    userId: string,
    deviceId: number,
    keyId: number | string,
  ): Promise<KeyPairType | undefined> {
    const record = await readJson<{ pubKey: string; privKey: string }>(
      storageKey('prekey', `${userId}:${deviceId}:${keyId}`),
    );
    if (!record) return undefined;
    return {
      pubKey: base64ToArrayBuffer(record.pubKey),
      privKey: base64ToArrayBuffer(record.privKey),
    };
  }

  /**
     * Store a pre-key and remember it in this device's manifest.
   *
   * `kind` separates the long-lived base pre-key from genuine one-time
   * pre-keys. Only the latter may be published in the directory's OTK pool.
   */
  static async storePreKey(
    userId: string,
    deviceId: number,
    keyId: number | string,
    keyPair: KeyPairType,
    kind: PreKeyKind = 'otk',
  ): Promise<void> {
    const numericId = Number(keyId);
    await writeJson(storageKey('prekey', `${userId}:${deviceId}:${keyId}`), {
      pubKey: bytesToBase64(new Uint8Array(keyPair.pubKey)),
      privKey: bytesToBase64(new Uint8Array(keyPair.privKey)),
      kind,
    });
    await SignalStore.updatePreKeyIndex(userId, deviceId, (current) => ({
      ...current,
      ids: current.ids.includes(numericId) ? current.ids : [...current.ids, numericId],
      basePreKeyId: kind === 'base' ? numericId : current.basePreKeyId,
    }));
  }

  /** Remove a consumed one-time pre-key and its manifest entry. */
  static async removePreKey(
    userId: string,
    deviceId: number,
    keyId: number | string,
  ): Promise<void> {
    const numericId = Number(keyId);
    const index = await SignalStore.getPreKeyIndex(userId, deviceId);
    if (index.basePreKeyId === numericId) {
      // The base pre-key is reusable. It must not disappear just because a
      // legacy peer used it as if it were an OTK.
      return;
    }
    await remove(storageKey('prekey', `${userId}:${deviceId}:${keyId}`));
    await SignalStore.updatePreKeyIndex(userId, deviceId, (current) => ({
      ...current,
      ids: current.ids.filter((id) => id !== numericId),
    }));
  }

  /** Every pre-key this device owns, base key included. */
  static async listPreKeys(
    userId: string,
    deviceId: number,
  ): Promise<StoredPreKey[]> {
    const index = await SignalStore.getPreKeyIndex(userId, deviceId);
    const preKeys: StoredPreKey[] = [];
    for (const id of index.ids) {
      const record = await readJson<{
        pubKey: string;
        privKey: string;
        kind?: PreKeyKind;
      }>(storageKey('prekey', `${userId}:${deviceId}:${id}`));
      if (!record) continue;
      preKeys.push({
        preKeyId: id,
        kind: record.kind === 'base' ? 'base' : 'otk',
        pubKey: base64ToArrayBuffer(record.pubKey),
        privKey: base64ToArrayBuffer(record.privKey),
      });
    }
    return preKeys;
  }

  /** The next unused pre-key id. The counter only ever moves forward. */
  static async getNextPreKeyId(userId: string, deviceId: number): Promise<number> {
    return (await SignalStore.getPreKeyIndex(userId, deviceId)).nextPreKeyId;
  }

  static async setNextPreKeyId(
    userId: string,
    deviceId: number,
    value: number,
  ): Promise<void> {
    await SignalStore.updatePreKeyIndex(userId, deviceId, (current) => ({
      ...current,
      nextPreKeyId: value,
    }));
  }

  /* ---------- Signed pre-keys ---------- */

  static async loadSignedPreKey(
    userId: string,
    deviceId: number,
    keyId: number | string,
  ): Promise<KeyPairType | undefined> {
    const record = await readJson<{ pubKey: string; privKey: string }>(
      storageKey('signedprekey', `${userId}:${deviceId}:${keyId}`),
    );
    if (!record) return undefined;
    return {
      pubKey: base64ToArrayBuffer(record.pubKey),
      privKey: base64ToArrayBuffer(record.privKey),
    };
  }

  static async storeSignedPreKey(
    userId: string,
    deviceId: number,
    keyId: number | string,
    keyPair: KeyPairType,
  ): Promise<void> {
    await writeJson(storageKey('signedprekey', `${userId}:${deviceId}:${keyId}`), {
      pubKey: bytesToBase64(new Uint8Array(keyPair.pubKey)),
      privKey: bytesToBase64(new Uint8Array(keyPair.privKey)),
    });
  }

  static async removeSignedPreKey(
    userId: string,
    deviceId: number,
    keyId: number | string,
  ): Promise<void> {
    await remove(storageKey('signedprekey', `${userId}:${deviceId}:${keyId}`));
  }

  static async loadSignedPreKeySignature(
    userId: string,
    deviceId: number,
    keyId: number | string,
  ): Promise<ArrayBuffer | undefined> {
    const record = await readJson<{ signature: string }>(
      storageKey('signedprekeysignature', `${userId}:${deviceId}:${keyId}`),
    );
    if (!record) return undefined;
    return base64ToArrayBuffer(record.signature);
  }

  static async storeSignedPreKeySignature(
    userId: string,
    deviceId: number,
    keyId: number | string,
    signature: ArrayBuffer,
  ): Promise<void> {
    await writeJson(storageKey('signedprekeysignature', `${userId}:${deviceId}:${keyId}`), {
      signature: bytesToBase64(new Uint8Array(signature)),
    });
  }

  /* ---------- Sessions ---------- */

  static async loadSession(
    userId: string,
    deviceId: number,
    encodedAddress: string,
  ): Promise<SessionRecordType | undefined> {
    const record = await readJson<{ record: string }>(
      storageKey('session', `${userId}:${deviceId}:${encodedAddress}`),
    );
    return record?.record;
  }

  static async storeSession(
    userId: string,
    deviceId: number,
    encodedAddress: string,
    record: SessionRecordType,
  ): Promise<void> {
    await writeJson(storageKey('session', `${userId}:${deviceId}:${encodedAddress}`), {
      record,
    });
  }

  static async removeSession(
    userId: string,
    deviceId: number,
    encodedAddress: string,
  ): Promise<void> {
    await remove(storageKey('session', `${userId}:${deviceId}:${encodedAddress}`));
  }

  /* ---------- Trust ---------- */

  static async isTrustedIdentity(
    userId: string,
    deviceId: number,
    identifier: string,
    identityKey: ArrayBuffer,
    _direction: Direction | number,
    peerDeviceId?: number,
  ): Promise<boolean> {
    const key = trustKey(userId, deviceId, identifier, peerDeviceId);
    const record = await readJson<TrustRecord>(key);
    const incoming = bytesToBase64(new Uint8Array(identityKey));
    // No pin yet — or a placeholder written before any key was observed:
    // trust on first use. A verification recorded against the placeholder
    // carries over, because the user did vouch for this device link.
    if (!record || !record.identityKeyBase64) {
      await writeJson(key, {
        identityKeyBase64: incoming,
        ...(record?.verified === true ? { verified: true } : {}),
      });
      return true;
    }
    if (record.identityKeyBase64 !== incoming) {
      if (record.verified === true) {
        // The user compared this key out of band and vouched for it. A change
        // now is exactly the attack explicit verification exists to catch.
        console.warn(
          `[E2EE] Identity key changed for ${identifier} after explicit verification — ` +
          'refusing. Re-verify the safety number to accept the new key.',
        );
      } else {
        console.warn('Identity key mismatch for', identifier, '- refusing to trust');
      }
      return false;
    }
    return true;
  }

  static async saveIdentity(
    userId: string,
    deviceId: number,
    encodedAddress: string,
    publicKey: ArrayBuffer,
    peerDeviceId?: number,
  ): Promise<boolean> {
    const key = trustKey(userId, deviceId, encodedAddress, peerDeviceId);
    const incoming = bytesToBase64(new Uint8Array(publicKey));
    const record = await readJson<TrustRecord>(key);
    if (!record || !record.identityKeyBase64) {
      await writeJson(key, {
        identityKeyBase64: incoming,
        ...(record?.verified === true ? { verified: true } : {}),
      });
      return true;
    }
    if (record.identityKeyBase64 !== incoming) {
      console.warn('Identity key mismatch for', encodedAddress, '- rejecting key change');
      return false;
    }
    return true;
  }

  static async isPeerVerified(
    userId: string,
    deviceId: number,
    peerUserId: string,
    peerDeviceId: number,
  ): Promise<boolean> {
    const record = await this.getTrustRecord(userId, deviceId, peerUserId, peerDeviceId);
    return record?.verified === true;
  }

  /** The pin of one peer device: the key it was trusted with, and whether the user vouched for it. */
  static async getTrustRecord(
    userId: string,
    deviceId: number,
    peerUserId: string,
    peerDeviceId: number,
  ): Promise<TrustRecord | null> {
    return readJson<TrustRecord>(
      storageKey('trust', `${userId}:${deviceId}:${peerUserId}:${peerDeviceId}`),
    );
  }

  /**
   * Record the user's explicit verification decision for a peer device.
   *
   * The pin itself is left alone: un-verifying a link does not throw away the
   * key it was trusted with, it only stops claiming that the user vouched for
   * it. A record that does not exist yet gets a placeholder — the key is
   * filled in by the first contact, or by `pinVerifiedIdentity()`.
   */
  static async setPeerVerified(
    userId: string,
    deviceId: number,
    peerUserId: string,
    peerDeviceId: number,
    verified: boolean,
  ): Promise<void> {
    const key = storageKey('trust', `${userId}:${deviceId}:${peerUserId}:${peerDeviceId}`);
    const record = await readJson<TrustRecord>(key);
    await writeJson(key, {
      identityKeyBase64: record?.identityKeyBase64 ?? '',
      verified,
    });
  }

  /**
   * Adopt the identity key the user just vouched for.
   *
   * The safety number a user compares out of band is derived from the key in
   * the directory, so "Mark as Verified" also has to adopt that exact key.
   * Without this, a peer whose key rotated could never be recovered: the pin
   * would keep failing closed even after the user re-verified.
   *
   * When the key really changed, the session for that device is dropped. A
   * Double Ratchet session is bound to the identity key it was negotiated
   * with, so keeping it after the pin changes leaves a record that can never
   * decrypt the peer's new traffic. Removing it lets the next message
   * establish a fresh session from scratch.
   */
  static async pinVerifiedIdentity(
    userId: string,
    deviceId: number,
    peerUserId: string,
    peerDeviceId: number,
    identityKey: ArrayBuffer,
  ): Promise<void> {
    const key = storageKey('trust', `${userId}:${deviceId}:${peerUserId}:${peerDeviceId}`);
    const incoming = bytesToBase64(new Uint8Array(identityKey));
    const record = await readJson<TrustRecord>(key);
    await writeJson(key, { identityKeyBase64: incoming, verified: true });

    if (record?.identityKeyBase64 && record.identityKeyBase64 !== incoming) {
      // libsignal keys sessions by `SignalProtocolAddress.toString()`: name.deviceId.
      await this.removeSession(userId, deviceId, `${peerUserId}.${peerDeviceId}`);
    }
  }

  /** The local device's Ed25519 identity public key — the half a safety number is built from. */
  static async getLocalIdentityKey(
    userId: string,
    deviceId: number,
  ): Promise<ArrayBuffer | null> {
    const pair = await this.getIdentityKeyPair(userId, deviceId);
    return pair?.pubKey ?? null;
  }

  /* ---------- P-256 identity (group sender keys) ---------- */

  static async getP256Identity(userId: string): Promise<P256IdentityRecord | null> {
    return readJson<P256IdentityRecord>(storageKey('p256identity', userId));
  }

  static async putP256Identity(userId: string, record: P256IdentityRecord): Promise<void> {
    await writeJson(storageKey('p256identity', userId), record);
  }

  /* ---------- Group sender-key state ---------- */

  static async getGroupSelfState(chatId: string): Promise<GroupSelfState | null> {
    return readJson<GroupSelfState>(storageKey('groupself', chatId));
  }

  static async putGroupSelfState(chatId: string, state: GroupSelfState): Promise<void> {
    await writeJson(storageKey('groupself', chatId), state);
  }

  static async getGroupPeerState(
    chatId: string,
    senderId: string,
    senderDeviceId: number | null = null,
  ): Promise<GroupPeerState | null> {
    // Chain state is still per sender account (per the current design).
    // senderDeviceId is accepted for call-site clarity but not used in the key.
    return readJson<GroupPeerState>(storageKey('grouppeer', `${chatId}:${senderId}`));
  }

  static async putGroupPeerState(
    chatId: string,
    senderId: string,
    senderDeviceId: number | null,
    state: GroupPeerState,
  ): Promise<void> {
    await writeJson(storageKey('grouppeer', `${chatId}:${senderId}`), state);
  }

  /* ---------- Device identity ---------- */

  /** The stable installation token shared by every account on this device. */
  static async getInstallId(): Promise<string | null> {
    const record = await readJson<{ installId: string }>(storageKey('install', 'current'));
    return record?.installId ?? null;
  }

  static async putInstallId(installId: string): Promise<void> {
    await writeJson(storageKey('install', 'current'), { installId });
  }

  static async getDeviceRecord(userId: string): Promise<DeviceRecord | null> {
    return readJson<DeviceRecord>(storageKey('device', userId));
  }

  static async putDeviceRecord(userId: string, record: DeviceRecord): Promise<void> {
    await writeJson(storageKey('device', userId), record);
  }
}

/**
 * The storage adapter handed to the Signal Protocol library.
 */
export class SignalProtocolStore implements StorageType {
  /**
   * Writes that are held back until the caller releases them.
   *
   * `null` — the normal case: every write goes straight to the keystore.
   *
   * See `deferDurableWrites()` for why a decrypt needs this.
   */
  private deferredWrites: {
    sessions: Map<string, SessionRecordType>;
    removedPreKeys: Set<string>;
  } | null = null;

  constructor(
    private readonly userId: string,
    private readonly deviceId: number,
    /**
     * The peer device this store speaks to, when it is a scoped view.
     *
     * libsignal's trust callback only receives the peer's *name*
     * (`isTrustedIdentity(remoteAddress.name, ...)`) — the device id is dropped
     * on the way in. Trust, however, is a per-device property: an account can
     * link several installations, each with its own identity key. Pinning per
     * user made the first device of an account refuse the second one's key.
     */
    private readonly peerDeviceId?: number,
  ) {}

  /**
   * A view of this store bound to one peer device.
   *
   * The view shares this store's storage; only the trust scope differs.
   */
  withPeerDevice(peerDeviceId: number): SignalProtocolStore {
    return new SignalProtocolStore(this.userId, this.deviceId, peerDeviceId);
  }

  /**
   * Hold back the writes that spend one-time key material.
   *
   * A Signal message key is single-use: the only way to read a body again is
   * to still have the key that unlocked it. libsignal spends the key by
   * persisting the advanced ratchet, and it does so *before* the plaintext
   * reaches the caller — so an app that is killed between the two writes (a
   * restart, a crash) ends up with a ratchet that has moved past a message
   * whose body was never shown. That body is then unrecoverable: every later
   * attempt fails with "Message key not found".
   *
   * Deferring the write closes that window. The caller takes the body first
   * and only then releases the ratchet, so an interrupted decrypt leaves the
   * key unspent and the message can be opened again.
   */
  deferDurableWrites(): void {
    this.deferredWrites = { sessions: new Map(), removedPreKeys: new Set() };
  }

  /** Persist everything that was held back. */
  async commitDeferredWrites(): Promise<void> {
    const pending = this.deferredWrites;
    this.deferredWrites = null;
    if (!pending) return;

    for (const [encodedAddress, record] of pending.sessions) {
      await SignalStore.storeSession(this.userId, this.deviceId, encodedAddress, record);
    }
    for (const keyId of pending.removedPreKeys) {
      await SignalStore.removePreKey(this.userId, this.deviceId, keyId);
    }
  }

  /**
   * Drop everything that was held back.
   *
   * The key material was not spent, so the caller can simply try again.
   */
  discardDeferredWrites(): void {
    this.deferredWrites = null;
  }

  getIdentityKeyPair(): Promise<KeyPairType | undefined> {
    return SignalStore.getIdentityKeyPair(this.userId, this.deviceId);
  }

  putIdentityKeyPair(keyPair: KeyPairType): Promise<void> {
    return SignalStore.putIdentityKeyPair(this.userId, this.deviceId, keyPair);
  }

  getLocalRegistrationId(): Promise<number | undefined> {
    return SignalStore.getLocalRegistrationId(this.userId, this.deviceId);
  }

  putLocalRegistrationId(registrationId: number): Promise<void> {
    return SignalStore.putLocalRegistrationId(this.userId, this.deviceId, registrationId);
  }

  isTrustedIdentity(
    identifier: string,
    identityKey: ArrayBuffer,
    direction: Direction | number,
  ): Promise<boolean> {
    return SignalStore.isTrustedIdentity(
      this.userId,
      this.deviceId,
      identifier,
      identityKey,
      direction,
      this.peerDeviceId,
    );
  }

  saveIdentity(encodedAddress: string, publicKey: ArrayBuffer): Promise<boolean> {
    return SignalStore.saveIdentity(
      this.userId,
      this.deviceId,
      encodedAddress,
      publicKey,
      this.peerDeviceId,
    );
  }

  loadPreKey(keyId: number | string): Promise<KeyPairType | undefined> {
    return SignalStore.loadPreKey(this.userId, this.deviceId, keyId);
  }

  storePreKey(
    keyId: number | string,
    keyPair: KeyPairType,
    kind: PreKeyKind = 'otk',
  ): Promise<void> {
    return SignalStore.storePreKey(this.userId, this.deviceId, keyId, keyPair, kind);
  }

  /**
   * Drop a one-time pre-key.
   *
   * The key is spent by the peer that used it, so our copy has to go too —
   * but only once the message it unlocked has been taken (see
   * `deferDurableWrites`). A copy that is deleted while the body it unlocked
   * is still missing makes that body unreadable for good: the peer has
   * already consumed the key, so the handshake cannot be replayed.
   */
  removePreKey(keyId: number | string): Promise<void> {
    if (this.deferredWrites) {
      this.deferredWrites.removedPreKeys.add(String(keyId));
      return Promise.resolve();
    }
    return SignalStore.removePreKey(this.userId, this.deviceId, keyId);
  }

  listPreKeys(): Promise<StoredPreKey[]> {
    return SignalStore.listPreKeys(this.userId, this.deviceId);
  }

  getNextPreKeyId(): Promise<number> {
    return SignalStore.getNextPreKeyId(this.userId, this.deviceId);
  }

  setNextPreKeyId(value: number): Promise<void> {
    return SignalStore.setNextPreKeyId(this.userId, this.deviceId, value);
  }

  loadSignedPreKey(keyId: number | string): Promise<KeyPairType | undefined> {
    return SignalStore.loadSignedPreKey(this.userId, this.deviceId, keyId);
  }

  storeSignedPreKey(keyId: number | string, keyPair: KeyPairType): Promise<void> {
    return SignalStore.storeSignedPreKey(this.userId, this.deviceId, keyId, keyPair);
  }

  removeSignedPreKey(keyId: number | string): Promise<void> {
    return SignalStore.removeSignedPreKey(this.userId, this.deviceId, keyId);
  }

  storeSession(encodedAddress: string, record: SessionRecordType): Promise<void> {
    if (this.deferredWrites) {
      this.deferredWrites.sessions.set(encodedAddress, record);
      return Promise.resolve();
    }
    return SignalStore.storeSession(this.userId, this.deviceId, encodedAddress, record);
  }

  loadSession(encodedAddress: string): Promise<SessionRecordType | undefined> {
    return SignalStore.loadSession(this.userId, this.deviceId, encodedAddress);
  }

  removeSession(encodedAddress: string): Promise<void> {
    return SignalStore.removeSession(this.userId, this.deviceId, encodedAddress);
  }

  /* ---------- Verification ---------- */

  /** This installation's Ed25519 identity public key — one half of a safety number. */
  getLocalIdentityKey(): Promise<ArrayBuffer | null> {
    return SignalStore.getLocalIdentityKey(this.userId, this.deviceId);
  }

  /** Whether the user has explicitly verified this peer device. */
  isPeerVerified(peerUserId: string, peerDeviceId: number): Promise<boolean> {
    return SignalStore.isPeerVerified(this.userId, this.deviceId, peerUserId, peerDeviceId);
  }

  /** Record (or withdraw) the user's verification decision for a peer device. */
  setPeerVerified(peerUserId: string, peerDeviceId: number, verified: boolean): Promise<void> {
    return SignalStore.setPeerVerified(
      this.userId,
      this.deviceId,
      peerUserId,
      peerDeviceId,
      verified,
    );
  }

  /** Adopt the identity key the user just vouched for. */
  pinVerifiedIdentity(
    peerUserId: string,
    peerDeviceId: number,
    identityKey: ArrayBuffer,
  ): Promise<void> {
    return SignalStore.pinVerifiedIdentity(
      this.userId,
      this.deviceId,
      peerUserId,
      peerDeviceId,
      identityKey,
    );
  }
}

export default SignalStore;
