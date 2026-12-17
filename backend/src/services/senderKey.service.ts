import crypto from 'node:crypto';
import {db} from '../db/index.js';
import { BaseService } from './base.service.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { ChatService } from './chat.service.js';

/**
 * Opaque per-recipient storage for group E2EE sender keys.
 *
 * Group chats cannot share one secret key: any member could then impersonate any
 * other. Instead every member mints their own *sender key* and distributes one
 * sealed copy to each other member. The sealing (ECDH + AES-256-GCM) happens in
 * the browser, so everything in this table is a ciphertext the recipient — and
 * only the recipient — can open.
 *
 * The consequence, and the reason this service never inspects a value: the server
 * cannot read a single group message. It stores `wrapped_key` as an opaque string
 * and routes it. There is deliberately no column holding a chain key in the clear
 * (an earlier design had one, which would have handed the server every group).
 *
 * ## What the server can and cannot do with a wrap
 *
 * A wrap is sealed to the **recipient's** key (ECDH + AES-256-GCM) and the
 * plaintext inside carries the chat and the sender, so:
 *
 *  - the server cannot **read** a wrap — it holds no key that opens it;
 *  - the server cannot **re-target** a wrap — the AEAD key is derived from the
 *    recipient's own key, so another member's copy does not open here;
 *  - the server cannot **edit** a wrap — the AEAD tag covers the plaintext.
 *
 * What the server *could* do without more work is **mint** one: it knows the
 * recipient's public identity key, so it can seal a chain key of its own
 * choosing and file it under somebody else's `sender_id`. The recipient would
 * open it, see a valid AEAD, and believe the message came from that member.
 * That is the hole this table's signature closes.
 *
 * ## The signature
 *
 * The sending **device** signs the canonical bytes
 * `(chat_id, sender_id, sender_device_id, recipient_id, wrapped_key)` with its
 * own Ed25519 identity key, and the recipient checks that signature against
 * the key the directory publishes for that device **before** accepting the
 * chain. A wrap the server minted cannot carry a valid signature for a device
 * the recipient already trusts, so a forged wrap is refused instead of opened.
 *
 * The signature is stored, not checked: the server has no reason to be the
 * judge of it, and a server that checked it could still route a forged one to
 * a client that does not check it. The **client** is the authority here.
 *
 * ## What this does not cover
 *
 *  - A **brand-new** device link is trusted on first use (TOFU), exactly as a
 *    direct message is. A server that invents a new device id can mint a wrap
 *    for it. Comparing safety numbers out of band is what catches that.
 *  - The group chain is per **account**, not per device: two installations of
 *    one account still share one group identity key and one chain, and the
 *    server now rejects a conflicting second publisher. That is tracked as
 *    open work (`docs/CAPABILITY_MATRIX.md`).
 */

export interface SenderKeyUpload {
    recipientId: string;
    wrappedKey: string;
    /**
     * The device that produced the wrap.
     *
     * It travels with the signature and never alone: a wrap that names a
     * device but carries no signature is not signed, and a recipient refuses
     * it.
     */
    senderDeviceId?: number | null;
    /** The device's Ed25519 signature over the canonical wrap bytes. */
    signature?: string | null;
}

export interface StoredSenderKey {
    sender_id: string;
    /** The device that signed the wrap, or `null` for a legacy unsigned row. */
    sender_device_id: number | null;
    wrapped_key: string;
    /** The signature over the canonical wrap bytes, or `null` when unsigned. */
    signature: string | null;
    updated_at: string;
}

/**
 * A sealed blob is `{v,n,c}` JSON. P-256 keys are small (a chain key is 32 bytes,
 * so a few hundred characters sealed), and the cap keeps a hostile client from
 * pushing megabytes into the table.
 */
const MAX_WRAPPED_KEY_LENGTH = 4096;
const MAX_RECIPIENTS_PER_REQUEST = 512;

export class SenderKeyService {
    /**
     * Shape check for an uploaded wrap. This is not a cryptographic check — the
     * only thing that can really validate a wrap is the recipient opening it.
     */
    static isValidWrappedKey(value: unknown): value is string {
        if (typeof value !== 'string') return false;
        if (value.length < 16 || value.length > MAX_WRAPPED_KEY_LENGTH) return false;
        try {
            const parsed = JSON.parse(value) as { v?: unknown; n?: unknown; c?: unknown };
            return typeof parsed.n === 'string' && typeof parsed.c === 'string';
        } catch {
            return false;
        }
    }

    /**
     * Validate a base64 Ed25519 signature (64 bytes = 88 chars base64).
     */
    static isValidSignature(value: unknown): value is string {
        if (typeof value !== 'string') return false;
        // 64 bytes = 88 base64 chars (no padding)
        if (value.length !== 88) return false;
        try {
            const buf = Buffer.from(value, 'base64');
            return buf.length === 64;
        } catch {
            return false;
        }
    }

    /**
     * Store one wrapped copy of the caller's sender key per recipient.
     *
     * Both the sender and every recipient must currently be members: without that
     * check any authenticated user could write arbitrary rows into a group's key
     * set, and a non-member could be handed group keys.
     *
     * Idempotent — republishing a recipient's wrap replaces it, which is also how
     * a rotated sender key replaces the previous distribution.
     */
    static publish(
        chatId: string,
        senderId: string,
        uploads: SenderKeyUpload[]
    ): { stored: number } {
        return db.transaction(conn=>{
            this.validateBatch(uploads,id=>!!conn.prepare('SELECT 1 FROM chat_members WHERE chat_id=? AND user_id=?').get(chatId,id),senderId);
            const prior = conn.prepare('SELECT sender_device_id FROM group_sender_keys WHERE chat_id=? AND sender_id=?')
                .all(chatId,senderId) as {sender_device_id:number|null}[];
            this.checkPublisher(prior,uploads);
            return this.storeLocal(chatId,senderId,uploads,(sql,args)=>conn.prepare(sql).run(...args));
        },true);
    }

    // Until device-addressed chains are supported, never overwrite another
    // installation's active chain. Re-keying on the same installation is valid.
    private static checkPublisher(prior:{sender_device_id:number|null}[], uploads:SenderKeyUpload[]) {
        const device = uploads[0].senderDeviceId;
        if (!device || uploads.some(entry=>entry.senderDeviceId!==device || !entry.signature))
            throw new BadRequestError('A signed batch from one device is required');
        if (prior.some(row=>row.sender_device_id!=null && Number(row.sender_device_id)!==device))
            throw new BadRequestError('Group sending is active on a different device');
    }

    private static validateBatch(uploads: SenderKeyUpload[], member: (id:string)=>boolean, senderId:string) {
        if (!member(senderId)) {
            throw new ForbiddenError('You are not a member of this chat');
        }

        if (!Array.isArray(uploads) || uploads.length === 0) {
            throw new BadRequestError('At least one wrapped key is required');
        }
        if (uploads.length > MAX_RECIPIENTS_PER_REQUEST) {
            throw new BadRequestError(`At most ${MAX_RECIPIENTS_PER_REQUEST} keys per request`);
        }

        // Validate everything before writing anything, so a malformed entry midway
        // through cannot leave a group half-keyed.
        for (const entry of uploads) {
            if (!entry || typeof entry.recipientId !== 'string' || !entry.recipientId) {
                throw new BadRequestError('Each key needs a recipientId');
            }
            if (!SenderKeyService.isValidWrappedKey(entry.wrappedKey)) {
                throw new BadRequestError('Each wrapped key must be a sealed {n,c} payload');
            }
            if (!member(entry.recipientId)) {
                throw new BadRequestError('A recipient is not a member of this chat');
            }
            // New: validate senderDeviceId and signature if present
            if (entry.senderDeviceId !== undefined && entry.senderDeviceId !== null) {
                if (!Number.isInteger(entry.senderDeviceId) || entry.senderDeviceId <= 0) {
                    throw new BadRequestError('senderDeviceId must be a positive integer');
                }
            }
            if (entry.signature !== undefined && entry.signature !== null) {
                if (!SenderKeyService.isValidSignature(entry.signature)) {
                    throw new BadRequestError('signature must be a valid base64 Ed25519 signature (64 bytes)');
                }
            }
        }

    }

    static async publishBatch(chat:string, sender:string, uploads:SenderKeyUpload[]) {
        if (!gatewayStore) return this.publish(chat,sender,uploads);
        return gatewayStore.adminTransaction(async query=>{
            await query('SELECT id FROM chats WHERE id=$1 FOR UPDATE',[chat]);
            const members = new Set((await query('SELECT user_id FROM chat_members WHERE chat_id=$1',[chat]))
                .map(row=>row.user_id));
            this.validateBatch(uploads,id=>members.has(id),sender);
            this.checkPublisher(await query('SELECT sender_device_id FROM group_sender_keys WHERE chat_id=$1 AND sender_id=$2',
                [chat,sender]),uploads);
            for (const entry of uploads) {
                if (!entry.senderDeviceId || !entry.signature) throw new BadRequestError('Signed sender key required');
                await query(`INSERT INTO group_sender_keys
                    (id,chat_id,sender_id,recipient_id,wrapped_key,sender_device_id,signature)
                    VALUES ($1,$2,$3,$4,$5,$6,$7)
                    ON CONFLICT(chat_id,sender_id,recipient_id) DO UPDATE SET
                    wrapped_key=excluded.wrapped_key,sender_device_id=excluded.sender_device_id,
                    signature=excluded.signature,updated_at=excluded.updated_at`,
                    ['gsk_'+crypto.randomUUID(),chat,sender,entry.recipientId,entry.wrappedKey,
                        String(entry.senderDeviceId),entry.signature]);
            }
            return {stored:uploads.length};
        });
    }

    static async directory(chat:string, user:string) {
        if (!gatewayStore) return {keys:this.getForRecipient(chat,user),my_recipients:this.getMyRecipients(chat,user)};
        return gatewayStore.adminTransaction(async query=>{
            await query('SELECT id FROM chats WHERE id=$1 FOR SHARE',[chat]);
            if (!(await query('SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2',[chat,user])).length)
                throw new ForbiddenError('You are not a member of this chat');
            const keys = await query(`SELECT sender_id,sender_device_id,wrapped_key,signature,updated_at
                FROM group_sender_keys WHERE chat_id=$1 AND recipient_id=$2`,[chat,user]);
            const sent = await query('SELECT recipient_id FROM group_sender_keys WHERE chat_id=$1 AND sender_id=$2',[chat,user]);
            return {keys,my_recipients:sent.map(row=>row.recipient_id)};
        });
    }

    private static storeLocal(chatId:string,senderId:string,uploads:SenderKeyUpload[],execute:(sql:string,args:(number|string|null)[])=>unknown) {
        let stored = 0;
        for (const entry of uploads) {
            const id = `gsk_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
            execute(
                `INSERT INTO group_sender_keys (id, chat_id, sender_id, recipient_id, wrapped_key, sender_device_id, signature)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(chat_id, sender_id, recipient_id) DO UPDATE SET
                   wrapped_key = excluded.wrapped_key,
                   sender_device_id = excluded.sender_device_id,
                   signature = excluded.signature,
                   updated_at = datetime('now')`,
                [id, chatId, senderId, entry.recipientId, entry.wrappedKey, entry.senderDeviceId ?? null, entry.signature ?? null]
            );
            stored += 1;
        }

        return { stored };
    }

    /**
     * Wraps addressed to the caller. Only rows where `recipient_id` is the caller
     * are returned, so a member can never read another member's copy, and the
     * returned `sender_id` tells the client whose ratchet each chain key belongs to.
     */
    static getForRecipient(chatId: string, recipientId: string): StoredSenderKey[] {
        if (!ChatService.isChatMember(chatId, recipientId)) {
            throw new ForbiddenError('You are not a member of this chat');
        }

        return BaseService.query<StoredSenderKey>(
            `SELECT sender_id, sender_device_id, wrapped_key, signature, updated_at
             FROM group_sender_keys
             WHERE chat_id = ? AND recipient_id = ?`,
            [chatId, recipientId]
        );
    }

    /**
     * Which recipients the caller has already distributed a key to.
     *
     * The client uses this to decide whether it still needs to upload: if the set
     * of members it has covered no longer matches the current membership, the chat
     * membership has changed and the sender key must be rotated.
     */
    static getMyRecipients(chatId: string, senderId: string): string[] {
        const rows = BaseService.query<{ recipient_id: string }>(
            `SELECT recipient_id FROM group_sender_keys WHERE chat_id = ? AND sender_id = ?`,
            [chatId, senderId]
        );
        return rows.map((r) => r.recipient_id);
    }
}

export class BadRequestError extends Error {}
export class ForbiddenError extends Error {}
