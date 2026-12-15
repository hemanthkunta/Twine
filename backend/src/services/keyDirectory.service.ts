import { BaseService } from './base.service.js';
import crypto from 'node:crypto';
import { crypto as signalCrypto } from 'libsignal-protocol-typescript/lib/internal/index.js';

export interface PreKeyBundle {
    registrationId: number;
    deviceId: number;
    identityKey: string;
    signedPreKeyId: number;
    signedPreKeyPublic: string;
    signedPreKeySignature: string;
    preKeyId: number;
    preKeyPublic: string;
    oneTimePreKeys: Array<{ id: number; publicKey: string }>;
}

export interface DeviceInfo {
    userId: string;
    deviceId: number;
    deviceName: string | null;
    publicKey: string;
    /** The installation token this device belongs to (null for legacy rows). */
    installId: string | null;
    isRevoked: boolean;
    createdAt: string;
    lastSeenAt: string | null;
}

/** Raw `devices` row, shared by the device-directory queries. */
interface DeviceRow {
    user_id: string;
    device_id: number;
    device_name: string | null;
    public_key: string;
    install_id: string | null;
    is_revoked: number;
    created_at: string;
    last_seen_at: string | null;
}

export function toDeviceInfo(row: DeviceRow): DeviceInfo {
    return {
        userId: row.user_id,
        deviceId: row.device_id,
        deviceName: row.device_name,
        publicKey: row.public_key,
        installId: row.install_id,
        isRevoked: row.is_revoked === 1,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
    };
}

/**
 * Raised when a device id is already owned by a different installation.
 *
 * The caller must pick another device id: two installations sharing one id
 * would overwrite each other's signed prekey and one-time prekey pool, and
 * every peer that had already handshaked with the first installation would
 * fail to decrypt with an opaque `OperationError`.
 */
export class DeviceConflictError extends Error {
    constructor(
        public readonly userId: string,
        public readonly deviceId: number,
        message?: string
    ) {
        super(message ?? `Device ${deviceId} of ${userId} belongs to another installation`);
        this.name = 'DeviceConflictError';
    }
}

/**
 * Raised when key material is published for a device that is not registered.
 *
 * This is distinct from revocation: an unknown device never existed, while a
 * revoked device existed and was explicitly disabled. Callers need the same
 * distinction in their HTTP responses.
 */
export class DeviceNotFoundError extends Error {
    constructor(
        public readonly userId: string,
        public readonly deviceId: number
    ) {
        super(`Device ${deviceId} of ${userId} was not found`);
        this.name = 'DeviceNotFoundError';
    }
}

/**
 * Raised when a device tries to register again after it was revoked.
 *
 * A revoked device stays revoked until the user re-links it explicitly —
 * otherwise a revoked installation could simply re-register itself and walk
 * back into the account.
 */
export class DeviceRevokedError extends Error {
    constructor(
        public readonly userId: string,
        public readonly deviceId: number
    ) {
        super(`Device ${deviceId} of ${userId} has been revoked`);
        this.name = 'DeviceRevokedError';
    }
}

export interface StoredIdentityKey {
    user_id: string;
    public_key: string;
    created_at: string;
    updated_at: string;
}

export interface StoredSignedPreKey {
    user_id: string;
    device_id: number;
    pre_key_id: number;
    public_key: string;
    signature: string;
    timestamp: string;
}

export interface StoredOneTimePreKey {
    user_id: string;
    device_id: number;
    pre_key_id: number;
    public_key: string;
    created_at: string;
    consumed_at: string | null;
}

/**
 * The published identity of one device.
 *
 * Returned by the non-consuming identity lookup: a peer needs the identity key
 * of the device it is about to talk to, and fetching it must not spend one of
 * that device's one-time prekeys.
 */
export interface DeviceIdentity {
    userId: string;
    deviceId: number;
    registrationId: number;
    identityKey: string;
}

/**
 * Public-key directory backing client-side E2EE (Signal Protocol).
 *
 * The server stores and hands out **public** keys only. Private keys are
 * generated and stored client-side, never transmitted to the server.
 *
 * Supported key types:
 * - Identity keys (long-term identity)
 * - Signed prekeys (medium-term, rotated periodically)
 * - One-time prekeys (single-use, for preventing replay attacks)
 *
 * Nothing here decrypts anything: message bodies arrive already sealed in
 * `messages.ciphertext_payload`. All encryption/decryption happens client-side.
 */
const MIN_KEY_LENGTH = 40;
const MAX_KEY_LENGTH = 512;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MIN_SIGNATURE_LENGTH = 64; // Approximately 512-bit signature base64
const MAX_SIGNATURE_LENGTH = 512;

export class KeyDirectoryService {
    /**
     * Basic shape check for a base64 SPKI public key.
     * This is not a cryptographic validation — the only thing that can really
     * verify a key is a peer doing ECDH with it.
     */
    static isValidPublicKey(publicKey: unknown): publicKey is string {
        if (typeof publicKey !== 'string') return false;
        if (publicKey.length < MIN_KEY_LENGTH || publicKey.length > MAX_KEY_LENGTH) return false;
        return BASE64_PATTERN.test(publicKey);
    }

    /**
     * Basic shape check for a base64 signature.
     */
    static isValidSignature(signature: unknown): signature is string {
        if (typeof signature !== 'string') return false;
        if (signature.length < MIN_SIGNATURE_LENGTH || signature.length > MAX_SIGNATURE_LENGTH) return false;
        return BASE64_PATTERN.test(signature);
    }

    /**
     * Publish (or rotate) the caller's identity public key.
     * Idempotent: republishing the same key is a no-op update.
     */
    static publish(userId: string, publicKey: string): StoredIdentityKey {
        BaseService.execute(
            `INSERT INTO identity_keys (user_id, public_key)
             VALUES (?, ?)
             ON CONFLICT(user_id) DO UPDATE SET
               public_key = excluded.public_key,
               updated_at = datetime('now')`,
            [userId, publicKey]
        );

        const stored = this.get(userId);
        if (!stored) {
            throw new Error('Failed to persist identity key');
        }
        return stored;
    }

    static get(userId: string): StoredIdentityKey | null {
        return BaseService.queryOne<StoredIdentityKey>(
            'SELECT user_id, public_key, created_at, updated_at FROM identity_keys WHERE user_id = ?',
            [userId]
        );
    }

    /**
     * Public keys are, by definition, public — so any authenticated user may read
     * any other's. Only the public half is returned.
     */
    static getPublicKey(userId: string): string | null {
        const row = this.get(userId);
        return row ? row.public_key : null;
    }

    /**
     * Publish a signed prekey for the user.
     * The server stores the public key and signature; the private key remains client-side.
     *
     * Scoped per device: every installation publishes signed prekey id 1, so a
     * user-scoped row would be overwritten by the next installation and the
     * recipient would be left unable to reproduce the handshake's root key.
     */
    static publishSignedPreKey(
        userId: string,
        preKeyId: number,
        publicKey: string,
        signature: string,
        deviceId: number = 1
    ): StoredSignedPreKey {
        // Validate inputs
        if (!this.isValidPublicKey(publicKey)) {
            throw new Error('Invalid signed prekey public key format');
        }
        if (!this.isValidSignature(signature)) {
            throw new Error('Invalid signature format');
        }

        BaseService.execute(
            `
            INSERT OR REPLACE INTO signed_prekeys
            (user_id, device_id, pre_key_id, public_key, signature, timestamp)
            VALUES (?, ?, ?, ?, ?, datetime('now'))
            `,
            [userId, deviceId, preKeyId, publicKey, signature]
        );

        const stored = this.getSignedPreKey(userId, preKeyId, deviceId);
        if (!stored) {
            throw new Error('Failed to persist signed prekey');
        }
        return stored;
    }

    /**
     * Get a signed prekey by ID for one device.
     */
    static getSignedPreKey(userId: string, preKeyId: number, deviceId: number = 1): StoredSignedPreKey | null {
        return BaseService.queryOne<StoredSignedPreKey>(
            'SELECT user_id, device_id, pre_key_id, public_key, signature, timestamp FROM signed_prekeys WHERE user_id = ? AND device_id = ? AND pre_key_id = ?',
            [userId, deviceId, preKeyId]
        );
    }

    /**
     * Get all signed prekeys for a user (for cleanup/rotation).
     */
    static getSignedPreKeys(userId: string, deviceId?: number): StoredSignedPreKey[] {
        if (deviceId !== undefined) {
            return BaseService.query<StoredSignedPreKey>(
                'SELECT user_id, device_id, pre_key_id, public_key, signature, timestamp FROM signed_prekeys WHERE user_id = ? AND device_id = ? ORDER BY pre_key_id',
                [userId, deviceId]
            );
        }
        return BaseService.query<StoredSignedPreKey>(
            'SELECT user_id, device_id, pre_key_id, public_key, signature, timestamp FROM signed_prekeys WHERE user_id = ? ORDER BY device_id, pre_key_id',
            [userId]
        );
    }

    /**
     * Remove a signed prekey (after use or rotation).
     */
    static removeSignedPreKey(userId: string, preKeyId: number, deviceId: number = 1): boolean {
        const result = BaseService.execute(
            'DELETE FROM signed_prekeys WHERE user_id = ? AND device_id = ? AND pre_key_id = ?',
            [userId, deviceId, preKeyId]
        );
        return result.changes > 0;
    }

    /**
     * Publish a one-time prekey for the user.
     *
     * The server stores the public key; the private key remains client-side.
     * Existing rows are left exactly as they are, including their
     * `consumed_at` stamp. Re-publishing a key that was already handed to a
     * peer would let a second initiator build X3DH against the same private
     * key, and the recipient deletes the key after the first message — so the
     * second handshake silently loses the OPK DH term (see
     * `consumeOneTimePreKey`).
     *
     * Returns true if this was a new prekey, false if it was already published.
     */
    static publishOneTimePreKey(
        userId: string,
        preKeyId: number,
        publicKey: string,
        deviceId: number = 1
    ): boolean {
        if (!this.isValidPublicKey(publicKey)) {
            throw new Error('Invalid one-time prekey public key format');
        }

        if (this.getOneTimePreKey(userId, preKeyId, deviceId)) {
            return false;
        }

        BaseService.execute(
            `
            INSERT INTO one_time_prekeys
            (user_id, device_id, pre_key_id, public_key, created_at)
            VALUES (?, ?, ?, ?, datetime('now'))
            `,
            [userId, deviceId, preKeyId, publicKey]
        );

        return true;
    }

    /**
     * Get a one-time prekey by ID, whether or not it has been consumed.
     */
    static getOneTimePreKey(userId: string, preKeyId: number, deviceId: number = 1): StoredOneTimePreKey | null {
        return BaseService.queryOne<StoredOneTimePreKey>(
            'SELECT user_id, device_id, pre_key_id, public_key, created_at, consumed_at FROM one_time_prekeys WHERE user_id = ? AND device_id = ? AND pre_key_id = ?',
            [userId, deviceId, preKeyId]
        );
    }

    /**
     * Get all still-usable one-time prekeys for one device.
     */
    static getOneTimePreKeys(userId: string, deviceId: number = 1): StoredOneTimePreKey[] {
        return BaseService.query<StoredOneTimePreKey>(
            'SELECT user_id, device_id, pre_key_id, public_key, created_at, consumed_at FROM one_time_prekeys WHERE user_id = ? AND device_id = ? AND consumed_at IS NULL ORDER BY pre_key_id',
            [userId, deviceId]
        );
    }

    /**
     * Mark a one-time prekey as consumed.
     *
     * Rows are stamped rather than deleted so that a later bundle republish
     * cannot put an already-handed-out key back into the pool.
     */
    static markOneTimePreKeyConsumed(userId: string, preKeyId: number, deviceId: number = 1): boolean {
        const result = BaseService.execute(
            'UPDATE one_time_prekeys SET consumed_at = datetime(\'now\') WHERE user_id = ? AND device_id = ? AND pre_key_id = ? AND consumed_at IS NULL',
            [userId, deviceId, preKeyId]
        );
        return result.changes > 0;
    }

    /**
     * Clean up consumed one-time prekey tombstones (call periodically).
     *
     * Only tombstones are removed. Deleting an unconsumed key would strand any
     * peer that already fetched it: the recipient no longer has the private
     * half, so the handshake would decrypt-fail with no useful error.
     */
    static cleanupOldOneTimePreKeys(daysOld: number = 7): number {
        // Compute cutoff in JS to avoid fragile SQL string concatenation.
        const cutoff = new Date(Date.now() - daysOld * 864e5)
            .toISOString()
            .replace('T', ' ')
            .slice(0, 19);
        const result = BaseService.execute(
            'DELETE FROM one_time_prekeys WHERE consumed_at IS NOT NULL AND consumed_at < ?',
            [cutoff]
        );
        return result.changes;
    }

    /**
     * Verify a signed pre-key signature using the identity key.
     * Uses Ed25519 verification as libsignal-protocol-typescript uses Ed25519 for signed pre-keys.
     * The identity key from libsignal is 33 bytes (version byte 5 + 32 bytes raw Ed25519 public key).
     */
    static async verifySignedPreKey(identityKey: string, signedPreKeyPublic: string, signature: string): Promise<boolean> {
        try {
            const bytes = (value: string) => Uint8Array.from(Buffer.from(value, 'base64')).buffer;
            await signalCrypto.Ed25519Verify(bytes(identityKey), bytes(signedPreKeyPublic), bytes(signature));
            return true; // libsignal throws on failure and returns false on success.
        } catch { return false; }
    }

    /**
     * Store a pre-key bundle for a user and device (X3DH).
     *
     * This is also where the server's one-time prekey pool is populated: the
     * bundle carries the client's currently published OTKs, and only the
     * server can hand them out one at a time. Four rules keep the pool honest:
     *
     * - The pool is scoped to the *device*. Two installations of one account
     *   each publish their own key material; a user-scoped pool would hand a
     *   peer the public half of a key whose private half lives in a different
     *   installation, and the two sides would derive different X3DH root keys
     *   (the handshake then fails with an opaque `OperationError`).
     * - A changed identity key starts a new epoch *for that device only*.
     *   Every OTK published under the previous identity lived in a client key
     *   store that no longer exists, so the whole pool is dropped rather than
     *   left to be served. Other devices of the same user are untouched.
     * - Publishing never revives a consumed key (`consumed_at` is preserved).
     * - The pool mirrors the published set: keys that are no longer published
     *   are withdrawn, and a re-published key has its public half refreshed.
     *   A stale entry would be handed out with a public key the device no
     *   longer holds the private half for.
     */
    static storePreKeyBundle(userId: string, bundle: PreKeyBundle): void {
        BaseService.transaction((conn) => {
            // A revoke and a publish must not race. Both operations take the
            // SQLite write lock up front, so either the publish happens first
            // and the revoke removes it, or the revoke happens first and this
            // publish is rejected. Without this check a revoked device could
            // resurrect its bundle between the route's pre-check and this
            // write.
            const device = conn.prepare(
                'SELECT is_revoked FROM devices WHERE user_id = ? AND device_id = ?'
            ).get(userId, bundle.deviceId) as { is_revoked: number } | undefined;
            if (!device) {
                throw new DeviceNotFoundError(userId, bundle.deviceId);
            }
            if (device.is_revoked === 1) {
                throw new DeviceRevokedError(userId, bundle.deviceId);
            }

            const previous = conn.prepare(
                'SELECT identity_key FROM pre_key_bundles WHERE user_id = ? AND device_id = ?'
            ).get(userId, bundle.deviceId) as { identity_key: string } | undefined;

            if (previous && previous.identity_key !== bundle.identityKey) {
                conn.prepare(
                    'DELETE FROM one_time_prekeys WHERE user_id = ? AND device_id = ?'
                ).run(userId, bundle.deviceId);
            }

            conn.prepare(
                `
                INSERT INTO pre_key_bundles
                (user_id, device_id, registration_id, identity_key, signed_pre_key_id, signed_pre_key_public, signed_pre_key_signature, pre_key_id, pre_key_public, one_time_pre_keys, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
                ON CONFLICT(user_id, device_id) DO UPDATE SET
                    registration_id = excluded.registration_id,
                    identity_key = excluded.identity_key,
                    signed_pre_key_id = excluded.signed_pre_key_id,
                    signed_pre_key_public = excluded.signed_pre_key_public,
                    signed_pre_key_signature = excluded.signed_pre_key_signature,
                    pre_key_id = excluded.pre_key_id,
                    pre_key_public = excluded.pre_key_public,
                    one_time_pre_keys = excluded.one_time_pre_keys,
                    updated_at = datetime('now')
                `
            ).run(
                userId,
                bundle.deviceId,
                bundle.registrationId,
                bundle.identityKey,
                bundle.signedPreKeyId,
                bundle.signedPreKeyPublic,
                bundle.signedPreKeySignature,
                bundle.preKeyId,
                bundle.preKeyPublic,
                JSON.stringify(bundle.oneTimePreKeys)
            );

            // Keep the pool in step with what the device actually publishes.
            const publishedIds = bundle.oneTimePreKeys.map((preKey) => preKey.id);
            const published = new Set(publishedIds);

            // Withdraw unconsumed keys the device no longer publishes.
            const stale = conn.prepare(
                'SELECT pre_key_id FROM one_time_prekeys WHERE user_id = ? AND device_id = ? AND consumed_at IS NULL'
            ).all(userId, bundle.deviceId) as Array<{ pre_key_id: number }>;
            const withdraw = conn.prepare(
                'DELETE FROM one_time_prekeys WHERE user_id = ? AND device_id = ? AND pre_key_id = ?'
            );
            for (const row of stale) {
                if (!published.has(row.pre_key_id)) {
                    withdraw.run(userId, bundle.deviceId, row.pre_key_id);
                }
            }

            // Insert or refresh the published keys. A consumed key is never
            // revived: its `consumed_at` stamp is preserved.
            const upsert = conn.prepare(
                `INSERT INTO one_time_prekeys (user_id, device_id, pre_key_id, public_key, created_at)
                 VALUES (?, ?, ?, ?, datetime('now'))
                 ON CONFLICT(user_id, device_id, pre_key_id) DO UPDATE SET
                     public_key = excluded.public_key
                 WHERE one_time_prekeys.consumed_at IS NULL`
            );
            for (const preKey of bundle.oneTimePreKeys) {
                upsert.run(userId, bundle.deviceId, preKey.id, preKey.publicKey);
            }

            // Keep the device row in step with the identity the device
            // actually publishes. This is deliberately part of the same
            // transaction: a concurrent revoke cannot leave a live device row
            // pointing at an identity whose bundle has just been removed.
            conn.prepare(
                `UPDATE devices
                    SET public_key = ?, last_seen_at = ?
                  WHERE user_id = ? AND device_id = ? AND is_revoked = 0`
            ).run(
                bundle.identityKey,
                new Date().toISOString().replace('T', ' ').slice(0, 19),
                userId,
                bundle.deviceId
            );
        }, true);
    }

    /**
     * Get a pre-key bundle for a user and device (X3DH).
     * Returns null if device is revoked or doesn't exist.
     *
     * `oneTimePreKeys` is always empty here. The published list is not a
     * handout: a caller that wants a one-time prekey must consume one from the
     * pool, so keys are never served twice.
     */
    static getPreKeyBundle(userId: string, deviceId?: number): PreKeyBundle | null {
        // The device row is part of the lookup, not merely a pre-filter. The
        // old implementation selected the first active device and then looked
        // for a bundle on that exact device. A newly registered device without
        // published key material therefore hid the bundle of every other
        // device and made the legacy device-less endpoint answer 404.
        const params: (string | number)[] = [userId];
        let deviceFilter = '';
        if (deviceId !== undefined) {
            deviceFilter = ' AND b.device_id = ?';
            params.push(deviceId);
        }

        const row = BaseService.queryOne<{
            registration_id: number;
            device_id: number;
            identity_key: string;
            signed_pre_key_id: number;
            signed_pre_key_public: string;
            signed_pre_key_signature: string;
            pre_key_id: number;
            pre_key_public: string;
            one_time_pre_keys: string;
        }>(
            `SELECT b.registration_id, b.device_id, b.identity_key,
                    b.signed_pre_key_id, b.signed_pre_key_public,
                    b.signed_pre_key_signature, b.pre_key_id,
                    b.pre_key_public, b.one_time_pre_keys
               FROM pre_key_bundles b
               JOIN devices d
                 ON d.user_id = b.user_id
                AND d.device_id = b.device_id
              WHERE b.user_id = ? AND d.is_revoked = 0${deviceFilter}
              ORDER BY d.created_at ASC, b.device_id ASC
              LIMIT 1`,
            params
        );

        if (!row) return null;

        return {
            registrationId: row.registration_id,
            deviceId: row.device_id,
            identityKey: row.identity_key,
            signedPreKeyId: row.signed_pre_key_id,
            signedPreKeyPublic: row.signed_pre_key_public,
            signedPreKeySignature: row.signed_pre_key_signature,
            preKeyId: row.pre_key_id,
            preKeyPublic: row.pre_key_public,
            // Deliberately empty: see the doc comment above. Callers that want a
            // one-time prekey must use `consumeOneTimePreKey`.
            oneTimePreKeys: []
        };
    }

    /**
     * Consume a one-time pre-key (stamp it used and return it).
     *
     * Uses a transaction so two concurrent initiators cannot receive the same
     * key. The pool is device-scoped: the public half in the pool belongs to
     * exactly one installation, so handing out a key from another device's
     * pool would make the recipient derive a different root key than the
     * initiator (the handshake then fails with an opaque `OperationError`).
     *
     * Returns null when the pool is empty. That is a normal, valid X3DH state:
     * the initiator omits the one-time prekey and the handshake still works,
     * it just loses the OPK's contribution to forward secrecy. Serving a
     * *stale* key instead is what breaks: the recipient has already deleted
     * the private half, so `processV3` silently skips the OPK DH term and the
     * two sides derive different root keys.
     */
    static consumeOneTimePreKey(userId: string, deviceId?: number): { id: number; publicKey: string } | null {
        const targetDeviceId = deviceId ?? 1;
        return BaseService.transaction((conn) => {
            const row = conn.prepare(
                `SELECT pre_key_id, public_key FROM one_time_prekeys
                 WHERE user_id = ? AND device_id = ? AND consumed_at IS NULL
                 ORDER BY pre_key_id ASC LIMIT 1`
            ).get(userId, targetDeviceId) as { pre_key_id: number; public_key: string } | undefined;

            if (!row) return null;

            conn.prepare(
                `UPDATE one_time_prekeys SET consumed_at = datetime('now')
                 WHERE user_id = ? AND device_id = ? AND pre_key_id = ? AND consumed_at IS NULL`
            ).run(userId, targetDeviceId, row.pre_key_id);

            return { id: row.pre_key_id, publicKey: row.public_key };
        }, true);
    }

    /**
     * The published identity of one device, without touching the prekey pool.
     *
     * A peer that only wants to check or pin a peer's identity must not spend
     * one of that device's one-time prekeys to get it: the bundle endpoint
     * consumes one on every call, which drained the pool and — worse — let a
     * peer read the identity of whichever device published most recently
     * rather than the device it was actually talking to.
     */
    static getDeviceIdentity(userId: string, deviceId: number): DeviceIdentity | null {
        const row = BaseService.queryOne<{
            registration_id: number;
            device_id: number;
            identity_key: string;
        }>(
            'SELECT registration_id, device_id, identity_key FROM pre_key_bundles WHERE user_id = ? AND device_id = ?',
            [userId, deviceId]
        );

        if (!row) return null;

        return {
            userId,
            deviceId: row.device_id,
            registrationId: row.registration_id,
            identityKey: row.identity_key,
        };
    }

    /**
     * Record the identity key a device publishes.
     *
     * The device row is created before the device has key material (the
     * client needs its device id first), so the bundle publish is where the
     * public key becomes known.
     */
    static updateDevicePublicKey(userId: string, deviceId: number, publicKey: string): void {
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
        BaseService.execute(
            'UPDATE devices SET public_key = ?, last_seen_at = ? WHERE user_id = ? AND device_id = ? AND is_revoked = 0',
            [publicKey, now, userId, deviceId]
        );
    }

    /**
     * Allocate the next free device id for a user.
     *
     * This is only a preview: another registration can take the id before the
     * caller uses it. `registerDevice` allocates and inserts under one write
     * transaction and is the API callers should use.
     */
    static allocateDeviceId(userId: string): number {
        const row = BaseService.queryOne<{ next_id: number | null }>(
            'SELECT MAX(device_id) + 1 AS next_id FROM devices WHERE user_id = ?',
            [userId]
        );
        const candidate = row?.next_id ?? 1;
        return Number.isInteger(candidate) && candidate > 0 ? candidate : 1;
    }

    /**
     * Register (or refresh) a device for a user.
     *
     * `installId` identifies the installation that owns the device. It makes
     * registration safe when two installations of the same account appear at
     * the same time:
     *
     * - An installation that is already known keeps its device id, so a
     *   reconnect (or a reload) never moves the installation to a new id and
     *   never invalidates the sessions its peers hold.
     * - A device id owned by a *different* installation is refused with a
     *   `DeviceConflictError` instead of being overwritten. Overwriting it
     *   would replace that installation's signed prekey and prekey pool, and
     *   the peers that had already handshaked with it would fail to decrypt.
     *   A request without an installation token likewise cannot update a
     *   device that already has an owner.
     * - A revoked device stays revoked (`DeviceRevokedError`); only an
     *   explicit re-link by the user may bring it back.
     *
     * Legacy rows (no `install_id`) are adopted by the first installation that
     * claims them: they predate per-install key material, so there is no
     * other owner to protect.
     *
     * `deviceId` may be omitted. Allocation and insertion then happen under
     * one immediate transaction, so two installations registering at the same
     * time cannot receive the same id. `publicKey` may also be omitted: an
     * empty key leaves the previously published identity untouched until the
     * device publishes its bundle.
     */
    static registerDevice(
        userId: string,
        deviceId: number | undefined,
        deviceName: string | null,
        publicKey: string,
        installId?: string | null
    ): DeviceInfo {
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);

        return BaseService.transaction((conn) => {
            const findById = (id: number): DeviceRow | undefined =>
                conn.prepare(
                    `SELECT user_id, device_id, device_name, public_key, install_id,
                            is_revoked, created_at, last_seen_at
                       FROM devices
                      WHERE user_id = ? AND device_id = ?`
                ).get(userId, id) as DeviceRow | undefined;

            const findByInstall = (id: string): DeviceRow | undefined =>
                conn.prepare(
                    `SELECT user_id, device_id, device_name, public_key, install_id,
                            is_revoked, created_at, last_seen_at
                       FROM devices
                      WHERE user_id = ? AND install_id = ?`
                ).get(userId, id) as DeviceRow | undefined;

            let targetDeviceId = deviceId;
            const existingForInstall = installId ? findByInstall(installId) : undefined;

            if (existingForInstall) {
                if (existingForInstall.is_revoked === 1) {
                    throw new DeviceRevokedError(userId, existingForInstall.device_id);
                }
                // The installation already owns a device id: keep it. A client
                // that asks for a different id (because its cached assignment
                // was stale) must not silently steal a second id for the same
                // installation.
                targetDeviceId = existingForInstall.device_id;
            } else {
                if (targetDeviceId === undefined) {
                    const next = conn.prepare(
                        `SELECT COALESCE(MAX(device_id), 0) + 1 AS next_id
                           FROM devices WHERE user_id = ?`
                    ).get(userId) as { next_id: number };
                    targetDeviceId = Number.isInteger(next.next_id) && next.next_id > 0
                        ? next.next_id
                        : 1;
                }

                const existing = findById(targetDeviceId);
                if (existing) {
                    if (existing.is_revoked === 1) {
                        throw new DeviceRevokedError(userId, targetDeviceId);
                    }
                    // A caller that does not present an installation token
                    // cannot prove that it owns an already-owned device id.
                    // Refuse the update instead of letting a legacy request
                    // overwrite the identity of a newer installation.
                    const claimedInstallId = installId ?? null;
                    if (existing.install_id && existing.install_id !== claimedInstallId) {
                        throw new DeviceConflictError(userId, targetDeviceId);
                    }
                }
            }

            conn.prepare(
                `INSERT INTO devices
                    (user_id, device_id, device_name, public_key, install_id,
                     is_revoked, created_at, last_seen_at)
                 VALUES (?, ?, ?, ?, ?, 0, ?, ?)
                 ON CONFLICT(user_id, device_id) DO UPDATE SET
                    device_name = COALESCE(excluded.device_name, devices.device_name),
                    public_key = CASE
                        WHEN excluded.public_key = '' THEN devices.public_key
                        ELSE excluded.public_key
                    END,
                    install_id = COALESCE(excluded.install_id, devices.install_id),
                    last_seen_at = excluded.last_seen_at`
            ).run(
                userId,
                targetDeviceId,
                deviceName,
                publicKey,
                installId ?? null,
                now,
                now
            );

            const registered = findById(targetDeviceId);
            if (!registered) {
                throw new Error('Failed to register device');
            }
            return toDeviceInfo(registered);
        }, true);
    }

    /**
     * Find the device a given installation owns, if any.
     */
    static findDeviceByInstallId(userId: string, installId: string): DeviceInfo | null {
        const row = BaseService.queryOne<DeviceRow>(
            'SELECT user_id, device_id, device_name, public_key, install_id, is_revoked, created_at, last_seen_at FROM devices WHERE user_id = ? AND install_id = ?',
            [userId, installId]
        );

        return row ? toDeviceInfo(row) : null;
    }

    /**
     * Remove a device and every piece of key material it owns.
     *
     * Used when an account links more installations than it is allowed: the
     * least recently seen one is dropped entirely, so the installation can
     * register again later without inheriting a stale, revoked identity.
     */
    static removeDevice(userId: string, deviceId: number): boolean {
        return BaseService.transaction((conn) => {
            const removed = conn.prepare(
                'DELETE FROM devices WHERE user_id = ? AND device_id = ?'
            ).run(userId, deviceId);
            if (removed.changes === 0) return false;

            conn.prepare(
                'DELETE FROM one_time_prekeys WHERE user_id = ? AND device_id = ?'
            ).run(userId, deviceId);
            conn.prepare(
                'DELETE FROM signed_prekeys WHERE user_id = ? AND device_id = ?'
            ).run(userId, deviceId);
            conn.prepare(
                'DELETE FROM pre_key_bundles WHERE user_id = ? AND device_id = ?'
            ).run(userId, deviceId);

            return true;
        }, true);
    }

    /**
     * Get a specific device for a user.
     */
    static getDevice(userId: string, deviceId: number): DeviceInfo | null {
        const row = BaseService.queryOne<DeviceRow>(
            'SELECT user_id, device_id, device_name, public_key, install_id, is_revoked, created_at, last_seen_at FROM devices WHERE user_id = ? AND device_id = ?',
            [userId, deviceId]
        );

        return row ? toDeviceInfo(row) : null;
    }

    /**
     * List all devices for a user.
     */
    static listDevices(userId: string): DeviceInfo[] {
        const rows = BaseService.query<DeviceRow>(
            'SELECT user_id, device_id, device_name, public_key, install_id, is_revoked, created_at, last_seen_at FROM devices WHERE user_id = ? ORDER BY device_id',
            [userId]
        );

        return rows.map(toDeviceInfo);
    }

    /**
     * Revoke a device for a user.
     * This marks the device as revoked and removes its pre-key bundle.
     * Uses a transaction to ensure atomicity.
     */
    static revokeDevice(userId: string, deviceId: number): boolean {
        // Use a transaction to ensure atomicity. The write lock is taken up
        // front so a concurrent bundle publish cannot slip between the revoke
        // and the key-material cleanup.
        const result = BaseService.transaction((conn) => {
            const result = conn.prepare(
                'UPDATE devices SET is_revoked = 1 WHERE user_id = ? AND device_id = ? AND is_revoked = 0'
            ).run(userId, deviceId);
            if (result.changes === 0) return false;

            // Remove every one-time prekey owned by this device.
            conn.prepare(
                'DELETE FROM one_time_prekeys WHERE user_id = ? AND device_id = ?'
            ).run(userId, deviceId);

            // Remove every signed prekey owned by this device. Looking only at
            // the id in the current bundle left rotated signed prekeys behind.
            conn.prepare(
                'DELETE FROM signed_prekeys WHERE user_id = ? AND device_id = ?'
            ).run(userId, deviceId);

            // Remove the device's pre-key bundle.
            conn.prepare(
                'DELETE FROM pre_key_bundles WHERE user_id = ? AND device_id = ?'
            ).run(userId, deviceId);

            return true;
        }, true);

        return result;
    }

    /**
     * List the devices of a user that are still usable, least recently seen
     * first.
     *
     * "Least recently seen first" is what makes device eviction safe: a device
     * that is currently connected keeps a fresh `last_seen_at`, so it is never
     * the one that gets dropped when the account exceeds its device limit.
     */
    static listActiveDevices(userId: string): DeviceInfo[] {
        return this.listDevices(userId)
            .filter((device) => !device.isRevoked)
            .sort((a, b) => (a.lastSeenAt ?? '').localeCompare(b.lastSeenAt ?? ''));
    }

    /**
     * Update device last seen timestamp.
     */
    static updateDeviceLastSeen(userId: string, deviceId: number): void {
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
        BaseService.execute(
            'UPDATE devices SET last_seen_at = ? WHERE user_id = ? AND device_id = ?',
            [now, userId, deviceId]
        );
    }

    /**
     * Check if a device is revoked.
     * An unregistered device is unknown rather than revoked.
     */
    static isDeviceRevoked(userId: string, deviceId: number): boolean {
        const device = this.getDevice(userId, deviceId);
        return device?.isRevoked ?? false;
    }
}
