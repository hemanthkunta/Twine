import { db } from '../db/index.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { MessageService } from '../services/message.service.js';
import { PresenceService } from '../services/presence.service.js';
import { BlockService } from '../services/block.service.js';
import { clusterBroker } from '../services/cluster.service.js';
import { randomUUID } from 'node:crypto';

function clustered() {
    return Boolean(process.env.GATEWAY_CLUSTER_NAMESPACE) && process.env.WS_CLUSTER_REPLAY==='1';
}

export function replayEnabled() {
    return process.env.WS_OFFLINE_REPLAY === '1' && (!process.env.GATEWAY_CLUSTER_NAMESPACE || clustered());
}

const running = new Set<string>();

export function supportsReplayAcks() {
    return clustered() && replayEnabled();
}

// Only the named account can advance its half of the delivery. The same
// opaque queue ID survives retries. Repeated acknowledgements are harmless.
export async function acknowledgeReplay(user:string,id:string,phase:'message'|'receipt') {
    if (!supportsReplayAcks() || !/^replay_[a-f0-9-]{36}$/.test(id)) return;
    if (phase==='receipt') {
        if (gatewayStore) await gatewayStore.query(
            "DELETE FROM outbox_queue WHERE id=$1 AND sender_id=$2 AND status='RECEIPT'",[id,user]);
        else db.prepare("DELETE FROM outbox_queue WHERE id=? AND sender_id=? AND status='RECEIPT'").run(id,user);
        return;
    }
    const row=gatewayStore ? (await gatewayStore.query(
        "SELECT message_id FROM outbox_queue WHERE id=$1 AND recipient_user_id=$2 AND status='PENDING'",[id,user])).rows[0]
        : db.prepare("SELECT message_id FROM outbox_queue WHERE id=? AND recipient_user_id=? AND status='PENDING'")
            .get(id,user) as {message_id:string}|undefined;
    if (!row?.message_id) return;
    await queueReceipt(id,row.message_id,user);
    requestReplay(user);
}

export async function pruneReplay() {
    if (!replayEnabled()) return;
    if (gatewayStore) {
        await gatewayStore.query(`DELETE FROM outbox_queue WHERE left(id,7)='replay_'
            AND (message_id IS NULL OR created_at::timestamp <=
              (statement_timestamp() AT TIME ZONE 'UTC') - interval '7 days')`,[]);
        return;
    }
    db.exec(`DELETE FROM outbox_queue WHERE id GLOB 'replay_*'
        AND (message_id IS NULL OR created_at <= datetime('now','-7 days'))`);
}

// Claim only the queue head. Other workers wait for its removal or lease
// expiry instead of overtaking it. A crashed worker cannot hold it forever.
async function claim(id:string,status:'PENDING'|'RECEIPT'='PENDING') {
    if (gatewayStore) return (await gatewayStore.query(`UPDATE outbox_queue
        SET next_attempt_at=((clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds')::text
        WHERE id=$1 AND status=$2 AND next_attempt_at::timestamp<=clock_timestamp() AT TIME ZONE 'UTC'`,
        [id,status])).rowCount===1;
    return Number(db.prepare(`UPDATE outbox_queue SET next_attempt_at=datetime('now','+30 seconds')
        WHERE id=? AND status=? AND next_attempt_at<=datetime('now')`).run(id,status).changes)===1;
}

// Retain the queue reference for the sender. Commit the receipt and change
// of direction together so a worker loss cannot strand one without the other.
async function queueReceipt(id:string,message:string,user:string) {
    const receipt='rcpt_'+randomUUID();
    if (gatewayStore) {
        await gatewayStore.query(`WITH moved AS (
            UPDATE outbox_queue SET status='RECEIPT',next_attempt_at=(clock_timestamp() AT TIME ZONE 'UTC')::text
            WHERE id=$1 AND status='PENDING' RETURNING message_id,recipient_user_id
        ) INSERT INTO message_receipts(id,message_id,user_id,status)
            SELECT $2,message_id,recipient_user_id,'DELIVERED' FROM moved ON CONFLICT DO NOTHING`,[id,receipt]);
    } else {
        db.transaction(conn=>{
            const moved=conn.prepare(`UPDATE outbox_queue SET status='RECEIPT',next_attempt_at=datetime('now')
                WHERE id=? AND status='PENDING'`).run(id);
            if (Number(moved.changes)) conn.prepare(`INSERT OR IGNORE INTO message_receipts
                (id,message_id,user_id,status) VALUES (?,?,?,'DELIVERED')`).run(receipt,message,user);
        },true);
    }
}

async function replayReceipts(users:string[]) {
    type Row={id:string;sender_id:string;recipient_user_id:string;chat_id:string;message_id:string};
    const sql=`SELECT q.id,q.sender_id,q.recipient_user_id,q.chat_id,q.message_id
        FROM outbox_queue q JOIN messages m ON m.id=q.message_id
        JOIN chat_members cm ON cm.chat_id=q.chat_id AND cm.user_id=q.sender_id
        WHERE q.status='RECEIPT' AND q.sender_id IN ({{IN}}) AND m.is_deleted=0
        AND substr(q.id,1,7)='replay_' AND m.created_at>COALESCE(cm.cleared_at,'')`;
    const rows=gatewayStore ? await gatewayStore.queryIn<Row>(sql+`
        AND q.created_at::timestamp>(clock_timestamp() AT TIME ZONE 'UTC')-interval '7 days'
        AND (m.expires_at IS NULL OR m.expires_at::timestamp>clock_timestamp() AT TIME ZONE 'UTC')
        ORDER BY m.rowid LIMIT 400`,users)
        : db.prepare(sql.replace('{{IN}}',users.map(()=>'?').join(','))+`
        AND q.created_at>datetime('now','-7 days') AND (m.expires_at IS NULL OR m.expires_at>datetime('now'))
        ORDER BY m.rowid LIMIT 400`).all(...users) as Row[];
    for (const row of rows) {
        if (!await claim(row.id,'RECEIPT')) continue;
        const needsAck=PresenceService.requiresReplayAck(row.sender_id);
        const frame={type:'chat:receipt_update',timestamp:Date.now(),payload:{
            ...(needsAck ? {replay_id:row.id} : {}),
            chat_id:row.chat_id,message_id:row.message_id,user_id:row.recipient_user_id,
            status:'DELIVERED',timestamp:new Date().toISOString(),
        }};
        if (!await PresenceService.deliverLocal([row.sender_id],frame)) continue;
        clusterBroker.publish('delivery','frame',{userIds:[row.sender_id],frame});
        if (needsAck) continue;
        if (gatewayStore) await gatewayStore.remove(row.id);
        else db.prepare('DELETE FROM outbox_queue WHERE id=?').run(row.id);
    }
}

export function notifyRemoteReplay(users:Set<string>) {
    if (clustered() && replayEnabled() && users.size)
        clusterBroker.publish('delivery','replay',{users:[...users]});
}

export function startClusterReplay() {
    if (!clustered() || !replayEnabled()) return;
    const stop=clusterBroker.subscribe<{users:string[]}>('delivery',event=>{
        if (event.type!=='replay' || event.senderNodeId===clusterBroker.getNodeId()) return;
        for (const user of event.payload.users) if (PresenceService.isUserOnline(user)) requestReplay(user);
    });
    // Pub/Sub is a wake-up hint. A missed event is recovered without a
    // client reconnect, including after the broker loses all of its data.
    let scanning=false;
    const timer=setInterval(async ()=>{
        if (scanning || !clusterBroker.readyForDelivery) return;
        scanning=true;
        try {
            const users=PresenceService.getOnlineUserIds();
            for (let offset=0;offset<users.length;offset+=400) {
                const batch=users.slice(offset,offset+400);
                const sql="SELECT DISTINCT recipient_user_id FROM outbox_queue WHERE status='PENDING' AND recipient_user_id IN ({{IN}})";
                const rows= gatewayStore
                    ? await gatewayStore.queryIn<{recipient_user_id:string}>(sql+" AND left(id,7)='replay_'",batch)
                    : db.prepare(sql.replace('{{IN}}',batch.map(()=>'?').join(','))+" AND id GLOB 'replay_*'")
                        .all(...batch) as {recipient_user_id:string}[];
                for (const row of rows) requestReplay(row.recipient_user_id);
                await replayReceipts(batch);
            }
        } catch (error) { console.error('Cluster replay scan failed',error); }
        finally { scanning=false; }
    },2000);
    timer.unref();
    return ()=>{ clearInterval(timer); stop(); };
}

// Socket acceptance does not prove client receipt. History remains authoritative.
export async function replayPending(user: string) {
    if (!replayEnabled() || running.has(user)) return;
    running.add(user);
    try {
        while (PresenceService.isUserOnline(user)) {
            if (clustered() && !clusterBroker.readyForDelivery) break;
            const row = gatewayStore ? await gatewayStore.next(user) : db.prepare(`SELECT id,message_id FROM outbox_queue
                WHERE recipient_user_id=? AND status='PENDING' AND id GLOB 'replay_*'
                ORDER BY rowid LIMIT 1`).get(user) as {id:string;message_id:string|null} | undefined;
            // The PostgreSQL lookup yields. Another gateway may now be the
            // only one with a local recipient. Do not lease its row for 30s.
            if (!row || !PresenceService.isUserOnline(user)) break;
            if (clustered() && !await claim(row.id)) break;
            const message = row.message_id && await MessageService.getMessageById(row.message_id);
            // Recheck after the asynchronous formatter and before handing anything to a socket.
            const eligible = gatewayStore ? message && await gatewayStore.eligible(row.id,user)
            : message && db.prepare(`SELECT 1 FROM outbox_queue q
                JOIN messages m ON m.id=q.message_id AND m.chat_id=q.chat_id
                JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=q.recipient_user_id
                WHERE q.id=? AND q.status='PENDING' AND cm.id=json_extract(q.payload_json,'$.membership')
                AND q.created_at>datetime('now','-7 days')
                AND m.is_deleted=0 AND (m.expires_at IS NULL OR m.expires_at>datetime('now'))
                AND m.created_at>COALESCE(cm.cleared_at,'')
                AND NOT EXISTS (SELECT 1 FROM message_receipts r WHERE r.message_id=m.id
                    AND r.user_id=cm.user_id AND r.status IN ('DELIVERED','READ'))`).get(row.id);
            // PostgreSQL checks both block directions inside eligible().
            if (message && eligible && (gatewayStore || !BlockService.isBlocked(user,message.sender_id))) {
                const needsAck=supportsReplayAcks() && PresenceService.requiresReplayAck(user);
                const frame = {
                    type:'chat:new_message', timestamp:Date.now(),
                    payload:{chat_id:message.chat_id,...(needsAck ? {replay_id:row.id} : {}),
                        message:{...message,status:needsAck?'SENT':'DELIVERED'}},
                };
                if (!await PresenceService.deliverLocal([user],frame)) break;
                if (clustered()) {
                    clusterBroker.publish('delivery','frame',{userIds:[user],frame});
                    if (needsAck) break;
                    await queueReceipt(row.id,message.id,user);
                    continue;
                }
                if (gatewayStore) await gatewayStore.delivered(message.id,user);
                else MessageService.updateReceipt(message.id,user,'DELIVERED');
                PresenceService.broadcastToUsers([message.sender_id], {
                    type:'chat:receipt_update', timestamp:Date.now(),
                    payload:{chat_id:message.chat_id,message_id:message.id,user_id:user,
                        status:'DELIVERED',timestamp:new Date().toISOString()},
                });
            }
            if (gatewayStore) await gatewayStore.remove(row.id);
            else db.prepare('DELETE FROM outbox_queue WHERE id=?').run(row.id);
        }
    } finally {
        running.delete(user);
    }
}

export function requestReplay(user: string) {
    void replayPending(user).catch(error => console.error('Offline replay failed', error));
}
