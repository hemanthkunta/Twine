import type { OutboxFrame } from '../types/outbox.js';

// Store references only. Each transport has its own retry and completion state.
export function pushWrites(engine:'sqlite'|'postgres', id:string) {
    const pg = engine === 'postgres';
    const jobs = [
        ['PUSH_WEB','EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id=c.user_id)'],
        ['PUSH_MOBILE',`EXISTS (SELECT 1 FROM user_sessions s WHERE s.user_id=c.user_id AND s.is_revoked=0
            AND (s.push_token LIKE 'ExpoPushToken[%' OR s.push_token LIKE 'ExponentPushToken[%'))`],
    ];
    return jobs.map(([kind, subscribed]) => ({
        sql:`INSERT INTO outbox_queue
            (id,chat_id,sender_id,recipient_user_id,message_id,temp_id,payload_json,status)
            SELECT '${kind}_' || m.id || '_' || c.id,m.chat_id,m.sender_id,c.user_id,m.id,c.id,'{}','${kind}'
            FROM messages m JOIN chat_members c ON c.chat_id=m.chat_id
            WHERE m.id=${pg?'$1':'?'} AND c.user_id<>m.sender_id AND c.is_muted=0 AND ${subscribed}`,
        values:[id],
    }));
}
import { createHash } from 'node:crypto';

// Persistence only. The caller performs membership, encryption and TTL checks.
export interface MessageWrite {
    poll?: import('../types/protocol.js').Poll;
    id: string;
    chatId: string;
    senderId: string;
    receiptId: string;
    type: string;
    content: string | null;
    ciphertext: string | null;
    replyTo?: string | null;
    mediaUrl?: string | null;
    metadata?: string | null;
    forwardedMessage?: string | null;
    forwardedSender?: string | null;
    expiresAt?: string | null;
}

type Values = (string | null)[];

// Stable across database engines and session renewal. The request never
// supplies the persisted ID directly, and the message body isn't part of it.
export function submissionId(sender:string, chat:string, temp:string, request:string) {
    if (typeof chat !== 'string' || !chat || typeof temp !== 'string' || !temp || temp.length > 256 ||
        typeof request !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request)) {
        throw Error('Invalid send reference');
    }
    return 'msg_' + createHash('sha256').update(JSON.stringify([sender,chat,temp,request])).digest('hex').slice(0,32);
}

export function messageWrites(engine: 'sqlite' | 'postgres', m: MessageWrite) {
    function statement(sql: string, values: Values) {
        let position = 0;
        if (engine === 'postgres') sql = sql.replaceAll('?', () => '$' + ++position);
        return { sql, values };
    }
    const now = engine === 'sqlite' ? "datetime('now')" :
        "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')";
    // A clear and the next arrival can share a UTC second. Advance just
    // beyond the most recent clear in that second, preserving rowid ties.
    const afterClear = engine === 'sqlite'
        ? "strftime('%Y-%m-%d %H:%M:%f',MAX(cleared_at),'+0.001 seconds')"
        : "to_char(MAX(cleared_at)::timestamp + interval '1 millisecond','YYYY-MM-DD HH24:MI:SS.MS')";
    // PostgreSQL retries hash the bound values. Reuse the chat parameter
    // so a pre-upgrade committed write retains its original fingerprint.
    const chatParam = engine === 'postgres' ? '$2' : '?';
    const created = `(SELECT COALESCE(${afterClear},${now}) FROM chat_members
        WHERE chat_id=${chatParam} AND cleared_at>=${now})`;
    const poll = m.poll;
    return [
        statement(`INSERT INTO messages
            (id, chat_id, sender_id, reply_to_message_id, type, content_text, ciphertext_payload,
             media_url, media_metadata, forwarded_from_message_id, forwarded_from_sender_id, expires_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${created})`, [
            m.id, m.chatId, m.senderId, m.replyTo ?? null, m.type, m.content, m.ciphertext,
            m.mediaUrl ?? null, m.metadata ?? null, m.forwardedMessage ?? null,
            m.forwardedSender ?? null, m.expiresAt ?? null,
            ...(engine === 'sqlite' ? [m.chatId] : []),
        ]),
        statement("INSERT INTO message_receipts (id,message_id,user_id,status) VALUES (?,?,?,'SENT')",
            [m.receiptId, m.id, m.senderId]),
        statement(`UPDATE chats SET updated_at = ${now} WHERE id = ?`, [m.chatId]),
        ...(poll ? [
            statement(`INSERT INTO polls(id,question,is_anonymous,is_quiz,correct_option_id,explanation,total_votes,closed)
                VALUES (?,?,?,?,?,?,0,0)`, [poll.id,poll.question,poll.is_anonymous?'1':'0',poll.is_quiz?'1':'0',
                    poll.correct_option_id ?? null,poll.explanation ?? null]),
            ...poll.options.map((option,index) => statement(
                'INSERT INTO poll_options(id,poll_id,position,text) VALUES (?,?,?,?)',
                [option.id,poll.id,String(index),option.text])),
        ] : []),
    ];
}

export interface Pool {
    query(sql: string, values: Values): Promise<{ rowCount: number | null }>;
    connect(): Promise<{
        query(sql: string, values?: Values): Promise<{ rowCount: number | null }>;
        release(discard?: boolean): void;
    }>;
}

interface Delivery {
    id: string;
    recipientId: string;
    tempId: string;
    frame: OutboxFrame;
}

function prepareWrite(message: MessageWrite, deliveries: readonly Delivery[]) {
    const recipients = new Set<string>();
    for (const delivery of deliveries) {
        if (!delivery.id || !delivery.tempId || !delivery.recipientId || !delivery.frame?.type ||
            recipients.has(delivery.recipientId)) {
            throw new Error('Invalid or duplicate outbox delivery');
        }
        recipients.add(delivery.recipientId);
    }
    // Capture the exact persisted values before any await. Retries must retain
    // the original IDs and serialized frames, including their timestamps.
    const writes = messageWrites('postgres', message);
    const frames = deliveries.map(d => [d.id, message.senderId, message.id, d.tempId,
        JSON.stringify(d.frame), message.chatId, d.recipientId]);
    const fingerprint = createHash('sha256')
        .update(JSON.stringify([writes.map(w => w.values), frames])).digest('hex');
    const key = [message.id, fingerprint];
    return { writes, frames, key };
}

// After a rollback, only a fingerprint from the original committed transaction
// proves the result. Unknown writes must be reconciled, never blindly resent.
export function reconcileSqliteRetry(
    db: {prepare(sql:string): {get(...args:string[]): unknown}},
    message: MessageWrite, deliveries: readonly Delivery[] = []
): 'duplicate' | 'unresolved' {
    const {key: [id, fingerprint]} = prepareWrite(message,deliveries);
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='message_write_keys'").get()) {
        return 'unresolved';
    }
    const prior = db.prepare(`SELECT k.fingerprint FROM message_write_keys k
        JOIN messages m ON m.id=k.message_id WHERE k.message_id=?`).get(id) as {fingerprint:string}|undefined;
    if (!prior) return 'unresolved';
    if (prior.fingerprint !== fingerprint) throw new Error('Message ID already used for a different write');
    return 'duplicate';
}

export async function writePostgresMessage(
    pool: Pool, message: MessageWrite, deliveries: readonly Delivery[] = [], scheduleId?: string
) {
    const {writes,frames,key} = prepareWrite(message,deliveries);
    const lookup = 'SELECT 1 FROM message_write_keys WHERE message_id=$1 AND fingerprint=$2';
    const client = await pool.connect();
    let discard = false;
    let committing = false;
    let uncertain: unknown;
    try {
        await client.query('BEGIN');
        if (scheduleId) {
            const pending = await client.query(`SELECT s.id FROM scheduled_messages s
                JOIN chat_members cm ON cm.chat_id=s.chat_id AND cm.user_id=s.sender_id
                WHERE s.id=$1 AND s.chat_id=$2 AND s.sender_id=$3 AND s.sent_message_id IS NULL
                FOR UPDATE OF s FOR KEY SHARE OF cm`,[scheduleId,message.chatId,message.senderId]);
            if (pending.rowCount !== 1) throw Error('Schedule no longer pending');
        }
        const reservation = await client.query(`INSERT INTO message_write_keys(message_id,fingerprint)
            VALUES ($1,$2) ON CONFLICT (message_id) DO NOTHING`, key);
        if (reservation.rowCount === 0) {
            if ((await client.query(lookup, key)).rowCount !== 1) {
                throw new Error('Message ID already used for a different write');
            }
            await client.query('ROLLBACK');
            return 'duplicate';
        }
        for (const { sql, values } of writes) {
            await client.query(sql, values);
        }
        if (process.env.TWINE_DURABLE_PUSH === '1') {
            for (const job of pushWrites('postgres',message.id)) await client.query(job.sql,job.values);
        }
        for (const values of frames) {
            const result = await client.query(`
                INSERT INTO outbox_queue
                    (id, chat_id, sender_id, recipient_user_id, message_id, temp_id, payload_json,membership_id)
                SELECT $1, cm.chat_id, $2, cm.user_id, $3, $4, $5,cm.id
                FROM chat_members cm WHERE cm.chat_id = $6 AND cm.user_id = $7
                FOR KEY SHARE OF cm`, values);
            if (result.rowCount !== 1) throw new Error('Outbox recipient is not a chat member');
        }
        if (scheduleId) await client.query('UPDATE scheduled_messages SET sent_message_id=$1 WHERE id=$2',
            [message.id,scheduleId]);
        committing = true;
        await client.query('COMMIT');
        return 'committed';
    } catch (error) {
        if (!committing) {
            try {
                await client.query('ROLLBACK');
            } catch {
                discard = true;
            }
            throw error;
        }
        discard = true;
        uncertain = error;
    } finally {
        client.release(discard);
    }
    // Release first so reconciliation also works with a single-connection pool.
    // Absence is not proof of rollback. Never generate a new ID and resend.
    if ((await pool.query(lookup, key)).rowCount === 1) return 'reconciled';
    throw uncertain;
}
