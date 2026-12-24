import { db } from '../db/index.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { PushNotificationService } from './push.service.js';
import { PresenceService } from './presence.service.js';

type Job = {
    id:string; attempts:number; status:string; recipient_user_id:string;
    message_id:string; chat_id:string;
};

async function rows(sql:string, values:(string|number)[] = []):Promise<Job[]> {
    if (gatewayStore) {
        let position = 0;
        return (await gatewayStore.query(sql.replaceAll('?',()=>'$'+ ++position),values)).rows as Job[];
    }
    return db.prepare(sql).all(...values) as Job[];
}

const stamp = (ms:number) => new Date(ms).toISOString().slice(0,19).replace('T',' ');
const kinds = "status IN ('PUSH_WEB','PUSH_MOBILE')";
const clock = () => gatewayStore
    ? "to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')"
    : "datetime('now')";

async function deliver(job:Job) {
    const user = job.recipient_user_id;
    const [allowed] = await rows(`SELECT q.id FROM outbox_queue q
        JOIN messages m ON m.id=q.message_id AND m.chat_id=q.chat_id
        JOIN chat_members c ON c.id=q.temp_id AND c.user_id=q.recipient_user_id AND c.chat_id=q.chat_id
        WHERE q.id=? AND q.attempts=? AND ${kinds} AND c.is_muted=0 AND m.is_deleted=0
        AND m.created_at>COALESCE(c.cleared_at,'')
        AND (m.expires_at IS NULL OR m.expires_at>${clock()})
        AND NOT EXISTS (SELECT 1 FROM message_receipts r WHERE r.message_id=m.id
          AND r.user_id=c.user_id AND r.status='READ')
        AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE
          (b.user_id=c.user_id AND b.blocked_user_id=m.sender_id) OR
          (b.user_id=m.sender_id AND b.blocked_user_id=c.user_id))`,[job.id,job.attempts]);
    if (!allowed || await PresenceService.onlineAcrossGateways(user)) return;
    if (job.status === 'PUSH_MOBILE') {
        await PushNotificationService.notifyMobile(user);
    } else {
        const result = await PushNotificationService.sendPush(user,'Twine','You have a new message',
            {chatId:job.chat_id,messageId:job.message_id});
        if (!result.sent && result.reason !== 'no_subscription') throw Error('Push unavailable');
    }
}

// Each claim is a single conditional write. A dead worker's lease expires.
// External acceptance followed by a crash can still cause a duplicate alert.
export async function drainPushQueue() {
    if (process.env.TWINE_DURABLE_PUSH !== '1') return;
    const now = Date.now();
    await rows(`DELETE FROM outbox_queue WHERE ${kinds} AND
        (message_id IS NULL OR created_at<=? OR (attempts>=max_attempts AND next_attempt_at<=?)) RETURNING id`,
        [stamp(now-3600000),stamp(now)]);
    // Rank before filtering leases. Otherwise a competing worker can overtake
    // the in-flight notification, including during crash recovery.
    let remaining = 64;
    while (remaining > 0) {
        const claimed = await drainHeads(remaining);
        if (!claimed) break;
        remaining -= claimed;
    }
}

async function drainHeads(limit:number) {
    const ready = await rows(`SELECT id,attempts FROM (
        SELECT q.id,q.attempts,q.max_attempts,q.next_attempt_at,q.created_at,
            ROW_NUMBER() OVER (PARTITION BY q.recipient_user_id,q.chat_id,q.status
                               ORDER BY m.rowid,q.id) AS position_in_chat
        FROM outbox_queue q JOIN messages m ON m.id=q.message_id WHERE q.${kinds}
    ) ranked WHERE position_in_chat=1 AND attempts<max_attempts AND next_attempt_at<=?
        ORDER BY created_at,id LIMIT ?`,[stamp(Date.now()),limit]);
    let claimed = 0;
    let next = 0;
    async function worker() {
        while (next<ready.length) {
            const candidate = ready[next++];
            const [job] = await rows(`UPDATE outbox_queue SET attempts=attempts+1,next_attempt_at=?
                WHERE id=? AND attempts=? AND next_attempt_at<=? AND ${kinds}
                RETURNING id,attempts,status,recipient_user_id,message_id,chat_id`,
                [stamp(Date.now()+120000),candidate.id,candidate.attempts,stamp(Date.now())]);
            if (!job) continue;
            claimed++;
            try {
                await deliver(job);
            } catch {
                await rows(`UPDATE outbox_queue SET next_attempt_at=?,last_error='dispatch_failed'
                    WHERE id=? AND attempts=? RETURNING id`,
                    [stamp(Date.now()+15000*2**(job.attempts-1)),job.id,job.attempts]);
                continue;
            }
            await rows('DELETE FROM outbox_queue WHERE id=? AND attempts=? RETURNING id',[job.id,job.attempts]);
        }
    }
    await Promise.all(Array.from({length:Math.min(4,ready.length)},worker));
    return claimed;
}
