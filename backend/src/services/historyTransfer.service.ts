import { BaseService } from './base.service.js';
import { KeyDirectoryService } from './keyDirectory.service.js';
import crypto from 'crypto';
import { gatewayStore } from '../db/gatewayStore.js';

type TransferParams = (string | number | Buffer | null)[];
function postgresSql(sql: string) {
    let index = 0;
    return sql.replaceAll('?', () => '$' + ++index);
}
const transferDb = {
    async query<T>(sql:string, values:TransferParams):Promise<T[]> {
        if (!gatewayStore) return BaseService.query<T>(sql,values);
        return (await gatewayStore.query(postgresSql(sql),values)).rows;
    },
    async queryOne<T>(sql:string, values:TransferParams):Promise<T | undefined> {
        return (await transferDb.query<T>(sql,values))[0];
    },
    async execute(sql:string, values:TransferParams) {
        if (!gatewayStore) return BaseService.execute(sql,values);
        const result = await gatewayStore.query(postgresSql(sql),values);
        return {changes:result.rowCount ?? 0};
    }
};
async function transferDevice(user:string, device:number) {
    if (!gatewayStore) return KeyDirectoryService.getDevice(user,device);
    const [row] = (await gatewayStore.query(
        'SELECT public_key,is_revoked FROM devices WHERE user_id=$1 AND device_id=$2',[user,device])).rows;
    return row ? {publicKey:row.public_key as string,isRevoked:Number(row.is_revoked)===1} : null;
}

export interface TransferPolicy {
    include_groups?: boolean;
    include_direct?: boolean;
    date_range?: { start?: string; end?: string } | null;
}

export interface TransferAuthRecord {
    transfer_id: string;
    source_user_id: string;
    source_device_id: number;
    dest_user_id: string;
    dest_device_id: number;
    /**
     * The challenge bytes.
     *
     * `node:sqlite` hands a BLOB back as a `Uint8Array`, **not** a `Buffer` —
     * and `Uint8Array.prototype.toString()` ignores its argument and returns a
     * comma-separated list of the byte values. `challenge.toString('base64')`
     * therefore produced "12,34,56,…" instead of base64, and every signature
     * was checked against the wrong bytes and refused. Always go through
     * `Buffer.from(...)` before encoding.
     */
    challenge: Buffer | Uint8Array;
    challenge_signature: Buffer | Uint8Array | null;
    /** The source device's Ed25519 signature over the challenge. */
    source_challenge_signature: Buffer | Uint8Array | null;
    source_ephemeral_pubkey: Buffer | Uint8Array;
    dest_ephemeral_pubkey: Buffer | Uint8Array | null;
    policy: TransferPolicy;
    status: 'pending' | 'approved' | 'expired' | 'revoked' | 'cancelled';
    created_at: string;
    approved_at: string | null;
    expires_at: string;
    cancelled_at: string | null;
}

export interface TransferSessionRecord {
    transfer_id: string;
    session_enc_key: Buffer;
    session_auth_key: Buffer;
    total_batches: number;
    next_batch_seq: number;
    status: 'active' | 'completed' | 'failed' | 'expired';
    created_at: string;
    updated_at: string;
}

export interface TransferBatchRecord {
    id: number;
    transfer_id: string;
    batch_seq: number;
    message_count: number;
    byte_size: number;
    /** The AES-256-GCM envelope, opaque to the server. */
    envelope: Buffer | null;
    status: 'pending' | 'acknowledged' | 'failed';
    sent_at: string | null;
    acked_at: string | null;
}

/**
 * A transfer failure the HTTP layer can turn into a specific answer.
 *
 * The code is part of the wire contract (`TRANSFER_0xx`), so a client can
 * tell "you sent something the server cannot use" apart from "the transfer
 * is gone".
 */
export class TransferError extends Error {
    constructor(message: string, public readonly code: string) {
        super(message);
        this.name = 'TransferError';
    }
}

/** The ephemeral X25519 public key the source device generates for a transfer. */
export function isValidEphemeralPublicKey(value: unknown): value is Buffer {
    return Buffer.isBuffer(value) && value.length === 32;
}

/**
 * The challenge, base64-encoded.
 *
 * `node:sqlite` returns a BLOB as a `Uint8Array`, and `Uint8Array.toString()`
 * takes no encoding argument — it returns the byte values joined with commas.
 * Encoding such a value with `.toString('base64')` yields a string the
 * verifier cannot read, so every challenge signature was refused with
 * "Invalid signature" even when it was perfectly valid.
 */
function challengeBase64(challenge: Buffer | Uint8Array): string {
    return Buffer.from(challenge).toString('base64');
}

/**
 * History Transfer Service
 * 
 * Handles the server-side coordination of device-to-device message history transfer.
 * The server coordinates authorization and relays encrypted batches, but never
 * has access to plaintext messages or session keys.
 */
export class HistoryTransferService {
    /**
     * Create a new transfer authorization request.
     * Called by source device to initiate transfer to a destination device.
     *
     * The source's ephemeral X25519 key pair is generated **by the source**:
     * the server only ever holds the public half, so a server-generated pair
     * would leave the source unable to derive the transfer key (it would be
     * talking to a key whose private half lives on the server). The public
     * half is what travels — to the server, and from there to the destination
     * device inside the pairing payload.
     */
    static async initiateTransfer(
        sourceUserId: string,
        sourceDeviceId: number,
        destUserId: string,
        destDeviceId: number,
        sourceEphemeralPubKey: Buffer,
        policy: TransferPolicy = { include_groups: true, include_direct: true, date_range: null }
    ): Promise<{
        transferId: string;
        challenge: Buffer;
        sourceEphemeralPubKey: Buffer;
        expiresAt: string;
    }> {
        // Validate source device
        const sourceDevice = await transferDevice(sourceUserId, sourceDeviceId);
        if (!sourceDevice || sourceDevice.isRevoked) {
            throw new TransferError('Source device not found or revoked', 'TRANSFER_003');
        }

        // Validate destination device
        const destDevice = await transferDevice(destUserId, destDeviceId);
        if (!destDevice || destDevice.isRevoked) {
            throw new TransferError('Destination device not found or revoked', 'TRANSFER_003');
        }

        // Prevent self-transfer
        if (sourceUserId === destUserId && sourceDeviceId === destDeviceId) {
            throw new TransferError('Cannot transfer to same device', 'TRANSFER_003');
        }

        if (!isValidEphemeralPublicKey(sourceEphemeralPubKey)) {
            throw new TransferError('Invalid sourceEphemeralPubKey', 'TRANSFER_011');
        }

        const transferId = crypto.randomUUID();
        const challenge = crypto.randomBytes(32);

        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);

        await transferDb.execute(
            `INSERT INTO history_transfer_auth
             (transfer_id, source_user_id, source_device_id, dest_user_id, dest_device_id,
              challenge, source_ephemeral_pubkey, policy, status, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
            [transferId, sourceUserId, sourceDeviceId, destUserId, destDeviceId, challenge, sourceEphemeralPubKey, JSON.stringify(policy), expiresAt]
        );

        return { transferId, challenge, sourceEphemeralPubKey, expiresAt };
    }

    /**
     * The source device signs the challenge with its **Ed25519 identity key**.
     *
     * The destination signs the challenge too, so the server authenticates
     * both ends of the transfer. The source's signature is what lets the
     * destination check the source's identity locally — against the identity
     * key the server publishes for that device — instead of trusting a
     * pasted blob.
     */
    static async signTransferChallenge(
        sourceUserId: string,
        transferId: string,
        signatureB64: string
    ): Promise<{ success: boolean }> {
        const authRecord = await transferDb.queryOne(
            'SELECT * FROM history_transfer_auth WHERE transfer_id = ? AND source_user_id = ?',
            [transferId, sourceUserId]
        ) as TransferAuthRecord | null;

        if (!authRecord) {
            throw new TransferError('Transfer not found', 'TRANSFER_404');
        }

        if (authRecord.status !== 'pending') {
            throw new TransferError(`Transfer is not in pending state: ${authRecord.status}`, 'TRANSFER_005');
        }

        const expiresAt = new Date(authRecord.expires_at.replace(' ', 'T') + 'Z');
        if (expiresAt < new Date()) {
            await transferDb.execute('UPDATE history_transfer_auth SET status = ? WHERE transfer_id = ?', ['expired', transferId]);
            throw new TransferError('Transfer authorization has expired', 'TRANSFER_006');
        }

        const signature = Buffer.from(signatureB64, 'base64');
        const sourceDevice = await transferDevice(sourceUserId, authRecord.source_device_id);
        if (!sourceDevice) {
            throw new TransferError('Source device not found', 'TRANSFER_404');
        }

        const isValid = await KeyDirectoryService.verifySignedPreKey(
            sourceDevice.publicKey,
            challengeBase64(authRecord.challenge),
            signature.toString('base64')
        );

        if (!isValid) {
            throw new TransferError('Invalid signature', 'TRANSFER_005');
        }

        await transferDb.execute(
            'UPDATE history_transfer_auth SET source_challenge_signature = ? WHERE transfer_id = ?',
            [signature, transferId]
        );

        return { success: true };
    }

    /**
     * Process destination device's authorization response.
     * Verifies signature and creates transfer session.
     *
     * The destination's ephemeral public key is **required**: both sides
     * derive the transfer key from an ephemeral X25519 exchange, so a
     * server-generated key would leave the destination unable to derive it.
     * The destination signs the challenge with its **Ed25519 identity key** —
     * the server verifies it against the identity key registered for that
     * device, which is what binds the transfer to a real installation.
     *
     * The source has to have signed the challenge as well: a transfer the
     * source never took part in is not a transfer.
     */
    static async authorizeTransfer(
        destUserId: string,
        transferId: string,
        signatureB64: string,
        destEphemeralPubKeyB64?: string
    ): Promise<{ success: boolean }> {
        const authRecord = await transferDb.queryOne(
            'SELECT * FROM history_transfer_auth WHERE transfer_id = ? AND dest_user_id = ?',
            [transferId, destUserId]
        ) as TransferAuthRecord | null;

        if (!authRecord) {
            throw new TransferError('Transfer not found or not authorized for this user', 'TRANSFER_404');
        }

        if (authRecord.status !== 'pending') {
            throw new TransferError(`Transfer is not in pending state: ${authRecord.status}`, 'TRANSFER_005');
        }

        // Check expiration
        const expiresAt = new Date(authRecord.expires_at.replace(' ', 'T') + 'Z');
        if (expiresAt < new Date()) {
            await transferDb.execute('UPDATE history_transfer_auth SET status = ? WHERE transfer_id = ?', ['expired', transferId]);
            throw new TransferError('Transfer authorization has expired', 'TRANSFER_006');
        }

        if (!destEphemeralPubKeyB64) {
            throw new TransferError('Missing required fields: destEphemeralPubKey', 'TRANSFER_012');
        }
        const destEphemeralPubKey = Buffer.from(destEphemeralPubKeyB64, 'base64');
        if (!isValidEphemeralPublicKey(destEphemeralPubKey)) {
            throw new TransferError('Invalid destEphemeralPubKey', 'TRANSFER_012');
        }

        // The source has to have signed the challenge as well. Without that
        // signature the destination would be approving a transfer that the
        // source device never took part in.
        if (!authRecord.source_challenge_signature) {
            throw new TransferError('The source device has not signed this transfer', 'TRANSFER_014');
        }

        // Verify signature
        const challenge = authRecord.challenge;
        const signature = Buffer.from(signatureB64, 'base64');
        const destDevice = await transferDevice(destUserId, authRecord.dest_device_id);
        if (!destDevice) {
            throw new TransferError('Destination device not found', 'TRANSFER_404');
        }

        const isValid = await KeyDirectoryService.verifySignedPreKey(
            destDevice.publicKey,
            challengeBase64(challenge),
            signature.toString('base64')
        );

        if (!isValid) {
            throw new TransferError('Invalid signature', 'TRANSFER_005');
        }

        const approvedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
        if (gatewayStore) {
            // Publish the approval and its session together, including when
            // two destination requests reach different workers concurrently.
            const result = await gatewayStore.query(`WITH approved AS (
                UPDATE history_transfer_auth SET status='approved', approved_at=$1,
                    challenge_signature=$2, dest_ephemeral_pubkey=$3
                WHERE transfer_id=$4 AND status='pending' AND expires_at>$1
                RETURNING transfer_id
            ) INSERT INTO history_transfer_sessions(transfer_id,session_enc_key,session_auth_key,status)
              SELECT transfer_id,$5,$6,'active' FROM approved`,
                [approvedAt,signature,destEphemeralPubKey,transferId,crypto.randomBytes(32),crypto.randomBytes(32)]);
            if (!result.rowCount) throw new TransferError('Transfer is no longer pending','TRANSFER_006');
            return {success:true};
        }
        await transferDb.execute(
            `UPDATE history_transfer_auth
             SET status = 'approved', approved_at = ?, challenge_signature = ?, dest_ephemeral_pubkey = ?
             WHERE transfer_id = ?`,
            [approvedAt, Buffer.from(signatureB64, 'base64'), destEphemeralPubKey, transferId]
        );

        // Create transfer session with placeholder keys (actual keys derived client-side)
        const sessionEncKey = crypto.randomBytes(32);
        const sessionAuthKey = crypto.randomBytes(32);

        await transferDb.execute(
            `INSERT INTO history_transfer_sessions (transfer_id, session_enc_key, session_auth_key, status)
             VALUES (?, ?, ?, 'active')`,
            [transferId, sessionEncKey, sessionAuthKey]
        );

        return { success: true };
    }

    /**
     * Get transfer status for a user (source or destination).
     *
     * The two ephemeral public keys travel with the status: the source needs
     * the destination's key (the destination generated it and only handed the
     * public half to the server) and the destination needs the source's key
     * (it carries it in the pairing payload). With both halves of the
     * ephemeral exchange on each side, the two devices derive the same
     * transfer key without the server ever seeing a private key.
     */
    static async getTransferStatus(userId: string, transferId: string): Promise<{
        transferId: string;
        status: string;
        isSource: boolean;
        isDest: boolean;
        sourceUserId: string;
        sourceDeviceId: number;
        destUserId: string;
        destDeviceId: number;
        createdAt: string;
        approvedAt: string | null;
        expiresAt: string;
        cancelledAt: string | null;
        sourceEphemeralPubKey: string | null;
        destEphemeralPubKey: string | null;
        /**
         * The source device's Ed25519 signature over the challenge.
         *
         * The destination reads it here and checks it against the identity key
         * the directory publishes for the source device — so the destination
         * authenticates the source itself instead of trusting a pasted blob.
         * A signature is public, so handing it to both participants leaks
         * nothing.
         */
        sourceChallengeSignature: string | null;
        session: { status: string; totalBatches: number } | null;
        batches: Array<{
            batchSeq: number;
            status: string;
            messageCount: number;
            byteSize: number;
            sentAt: string | null;
            ackedAt: string | null;
        }>;
    } | null> {
        const authRecord = await transferDb.queryOne(
            'SELECT * FROM history_transfer_auth WHERE transfer_id = ? AND (source_user_id = ? OR dest_user_id = ?)',
            [transferId, userId, userId]
        ) as TransferAuthRecord | null;

        if (!authRecord) {
            return null;
        }

        const isSource = authRecord.source_user_id === userId;
        const isDest = authRecord.dest_user_id === userId;

        const sessionRecord = await transferDb.queryOne(
            'SELECT * FROM history_transfer_sessions WHERE transfer_id = ?',
            [transferId]
        ) as TransferSessionRecord | null;

        return {
            transferId: authRecord.transfer_id,
            status: authRecord.status,
            isSource,
            isDest,
            sourceUserId: authRecord.source_user_id,
            sourceDeviceId: authRecord.source_device_id,
            destUserId: authRecord.dest_user_id,
            destDeviceId: authRecord.dest_device_id,
            createdAt: authRecord.created_at,
            approvedAt: authRecord.approved_at,
            expiresAt: authRecord.expires_at,
            cancelledAt: authRecord.cancelled_at,
            sourceEphemeralPubKey: authRecord.source_ephemeral_pubkey
                ? Buffer.from(authRecord.source_ephemeral_pubkey).toString('base64')
                : null,
            destEphemeralPubKey: authRecord.dest_ephemeral_pubkey
                ? Buffer.from(authRecord.dest_ephemeral_pubkey).toString('base64')
                : null,
            sourceChallengeSignature: authRecord.source_challenge_signature
                ? Buffer.from(authRecord.source_challenge_signature).toString('base64')
                : null,
            session: sessionRecord ? { status: sessionRecord.status, totalBatches: sessionRecord.total_batches } : null,
            batches: await this.listBatches(transferId)
        };
    }

    /**
     * The batches of a transfer, without their envelopes.
     *
     * The list is readable by both participants: the destination uses it to
     * learn what is waiting for it, and the source uses it to see which
     * batches the destination has acknowledged.
     */
    static async listBatches(transferId: string): Promise<Array<{
        batchSeq: number;
        status: string;
        messageCount: number;
        byteSize: number;
        sentAt: string | null;
        ackedAt: string | null;
    }>> {
        const rows = await transferDb.query<TransferBatchRecord>(
            'SELECT * FROM history_transfer_batches WHERE transfer_id = ? ORDER BY batch_seq ASC',
            [transferId]
        );
        return rows.map((row) => ({
            batchSeq: row.batch_seq,
            status: row.status,
            messageCount: row.message_count,
            byteSize: row.byte_size,
            sentAt: row.sent_at,
            ackedAt: row.acked_at
        }));
    }

    /**
     * Read one batch envelope.
     *
     * The envelope is the AES-256-GCM payload the source device encrypted for
     * the destination. It is opaque to the server, and only the destination
     * may read it — the source already holds the plaintext it sealed.
     */
    static async getBatchEnvelope(transferId: string, batchSeq: number): Promise<{
        batchSeq: number;
        envelope: Buffer;
        messageCount: number;
        byteSize: number;
        status: string;
    } | null> {
        const row = await transferDb.queryOne<TransferBatchRecord>(
            'SELECT * FROM history_transfer_batches WHERE transfer_id = ? AND batch_seq = ?',
            [transferId, batchSeq]
        );
        if (!row || !row.envelope) return null;
        return {
            batchSeq: row.batch_seq,
            envelope: Buffer.from(row.envelope),
            messageCount: row.message_count,
            byteSize: row.byte_size,
            status: row.status
        };
    }

    /**
     * List all active transfers for a user (as source or destination).
     */
    static async listActiveTransfers(userId: string): Promise<Array<{
        transferId: string;
        role: 'source' | 'dest';
        status: string;
        partnerUserId: string;
        partnerDeviceId: number;
        createdAt: string;
        progress: { current: number; total: number };
    }>> {
        const rows = await transferDb.query<TransferAuthRecord>(
            `SELECT * FROM history_transfer_auth
             WHERE (source_user_id = ? OR dest_user_id = ?)
               AND status IN ('pending', 'approved')
             ORDER BY created_at DESC`,
            [userId, userId]
        );

        return Promise.all(rows.map(async (row) => {
            const isSource = row.source_user_id === userId;
            const session = await transferDb.queryOne<TransferSessionRecord>(
                'SELECT * FROM history_transfer_sessions WHERE transfer_id = ?',
                [row.transfer_id]
            );
            return {
                transferId: row.transfer_id,
                role: isSource ? 'source' as const : 'dest' as const,
                status: row.status,
                partnerUserId: isSource ? row.dest_user_id : row.source_user_id,
                partnerDeviceId: isSource ? row.dest_device_id : row.source_device_id,
                createdAt: row.created_at,
                progress: {
                    current: session?.next_batch_seq ?? 0,
                    total: session?.total_batches ?? 0,
                },
            };
        }));
    }

    /**
     * Cancel a transfer (by source or destination user).
     */
    static async cancelTransfer(userId: string, transferId: string): Promise<void> {
        const authRecord = await transferDb.queryOne(
            'SELECT * FROM history_transfer_auth WHERE transfer_id = ? AND (source_user_id = ? OR dest_user_id = ?)',
            [transferId, userId, userId]
        );

        if (!authRecord) {
            throw new TransferError('Transfer not found', 'TRANSFER_404');
        }

        const cancelledAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
        if (gatewayStore) {
            await gatewayStore.query(`WITH cancelled AS (
                UPDATE history_transfer_auth SET status='cancelled',cancelled_at=$1
                WHERE transfer_id=$2 RETURNING transfer_id
            ) UPDATE history_transfer_sessions SET status='failed'
              WHERE transfer_id IN (SELECT transfer_id FROM cancelled)`,[cancelledAt,transferId]);
            return;
        }
        await transferDb.execute(
            'UPDATE history_transfer_auth SET status = ?, cancelled_at = ? WHERE transfer_id = ?',
            ['cancelled', new Date().toISOString().replace('T', ' ').slice(0, 19), transferId]
        );

        await transferDb.execute(
            'UPDATE history_transfer_sessions SET status = ? WHERE transfer_id = ?',
            ['failed', transferId]
        );
    }

    /**
     * Record a batch being sent.
     *
     * The envelope is **kept**: it is the encrypted payload the destination
     * device has to read. The row used to record only the batch's size, so
     * the payload was discarded on arrival and the destination could never
     * read a batch — no amount of client work could complete a transfer.
     */
    static async recordBatchSent(
        transferId: string,
        batchSeq: number,
        messageCount: number,
        byteSize: number,
        envelope: Buffer,
        totalBatches?: number
    ): Promise<void> {
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
        if (gatewayStore) {
            const total = Number.isInteger(totalBatches) && totalBatches! >= 0 ? totalBatches! : null;
            const result = await gatewayStore.query(`WITH active AS (
                UPDATE history_transfer_sessions SET updated_at=$6,
                    next_batch_seq=GREATEST(next_batch_seq,$2::integer+1),
                    total_batches=COALESCE($7::integer,total_batches)
                WHERE transfer_id=$1 AND status='active' RETURNING transfer_id
            ) INSERT INTO history_transfer_batches
                (transfer_id,batch_seq,message_count,byte_size,envelope,status,sent_at)
              SELECT transfer_id,$2,$3,$4,$5,'pending',$6 FROM active
              ON CONFLICT(transfer_id,batch_seq) DO UPDATE SET
                message_count=excluded.message_count,byte_size=excluded.byte_size,
                envelope=excluded.envelope,status='pending',sent_at=excluded.sent_at,acked_at=NULL`,
                [transferId,batchSeq,messageCount,byteSize,envelope,now,total]);
            if (!result.rowCount) throw new TransferError('Transfer is not active','TRANSFER_006');
            return;
        }
        await transferDb.execute(
            `INSERT INTO history_transfer_batches (transfer_id, batch_seq, message_count, byte_size, envelope, status, sent_at)
             VALUES (?, ?, ?, ?, ?, 'pending', ?)
             ON CONFLICT(transfer_id, batch_seq) DO UPDATE SET
                message_count = excluded.message_count,
                byte_size = excluded.byte_size,
                envelope = excluded.envelope,
                status = 'pending',
                sent_at = excluded.sent_at,
                acked_at = NULL`,
            [transferId, batchSeq, messageCount, byteSize, envelope, now]
        );

        // Update session next_batch_seq. `total_batches` is the source's own
        // count — the destination needs it to know when the transfer is over.
        if (typeof totalBatches === 'number' && Number.isInteger(totalBatches) && totalBatches >= 0) {
            await transferDb.execute(
                'UPDATE history_transfer_sessions SET total_batches = ?, next_batch_seq = ?, updated_at = ? WHERE transfer_id = ?',
                [totalBatches, batchSeq + 1, now, transferId]
            );
        } else {
            await transferDb.execute(
                'UPDATE history_transfer_sessions SET next_batch_seq = ?, updated_at = ? WHERE transfer_id = ?',
                [batchSeq + 1, now, transferId]
            );
        }
    }

    /**
     * Record batch acknowledgment.
     */
    static async recordBatchAck(transferId: string, batchSeq: number, success: boolean): Promise<void> {
        const status = success ? 'acknowledged' : 'failed';
        const ackedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
        
        await transferDb.execute(
            `UPDATE history_transfer_batches 
             SET status = ?, acked_at = ? 
             WHERE transfer_id = ? AND batch_seq = ?`,
            [status, ackedAt, transferId, batchSeq]
        );
    }

    /**
     * Complete the transfer.
     */
    static async completeTransfer(transferId: string): Promise<void> {
        await transferDb.execute(
            `UPDATE history_transfer_sessions SET status = 'completed', updated_at = ? WHERE transfer_id = ?`,
            [new Date().toISOString().replace('T', ' ').slice(0, 19), transferId]
        );
    }

    /**
     * Check if a transfer is still valid (not expired, cancelled, or revoked).
     */
    static async isTransferValid(transferId: string): Promise<boolean> {
        const authRecord = await transferDb.queryOne<{ status: string; expires_at: string }>(
            'SELECT status, expires_at FROM history_transfer_auth WHERE transfer_id = ?',
            [transferId]
        );

        if (!authRecord) return false;
        if (authRecord.status !== 'approved') return false;
        if (new Date(authRecord.expires_at.replace(' ', 'T') + 'Z') < new Date()) return false;
        return true;
    }

    /**
     * Is the transfer's **session** still open?
     *
     * The authorization and the session are two different records on purpose:
     * the authorization says "these two devices were paired" and stays
     * `approved` after the transfer is closed, while the session says "the
     * history is still moving".
     *
     * A closed session must not accept another batch. The destination has
     * already imported what it was given and has closed the transfer; a late
     * batch would reset that batch's status to `pending` and push the
     * session's counter forward, so the source would sit and wait for an
     * acknowledgement that nobody is going to give any more.
     */
    static async isSessionOpen(transferId: string): Promise<boolean> {
        const session = await transferDb.queryOne<{ status: string }>(
            'SELECT status FROM history_transfer_sessions WHERE transfer_id = ?',
            [transferId]
        );

        // No session yet: the transfer has not been approved, so nothing has
        // been moved. The authorization check is what guards that state.
        if (!session) return true;

        return session.status === 'active';
    }

    /**
     * Clean up expired transfers (called periodically).
     */
    static async cleanupExpiredTransfers(): Promise<number> {
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const result = await transferDb.execute(
            `UPDATE history_transfer_auth SET status = 'expired' WHERE status = 'pending' AND expires_at < ?`,
            [now]
        );
        return result.changes;
    }
}

export default HistoryTransferService;
