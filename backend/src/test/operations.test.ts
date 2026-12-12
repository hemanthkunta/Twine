import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const dir = mkdtempSync(join(tmpdir(), 'twine-ops-'));
process.env.DB_PATH = join(dir, 'ops.db');
process.env.NODE_ENV = 'test';
const { db, initDatabase } = await import('../db/index.js');
const { MetricsService } = await import('../services/metrics.service.js');
const { startJob } = await import('../services/maintenance.js');
initDatabase();
try {
    const { PeerPresence } = await import('../services/peerPresence.js');
    const transitions: [string, boolean][] = [];
    const peers = new PeerPresence((id, online) => transitions.push([id, online]));
    peers.replace('one', ['alice', 'bob', 'bob'], 0);
    peers.replace('two', ['bob'], 15000);
    peers.update('one', 'alice', true);
    peers.expire(29999);
    assert.ok(peers.online('alice'));
    peers.expire(30000);
    assert.ok(!peers.online('alice') && peers.online('bob'));
    peers.replace('two', ['bob'], 40000);
    peers.expire(45000);
    assert.ok(peers.online('bob'));
    peers.expire(70000);
    assert.deepEqual(transitions, [['alice', true], ['bob', true], ['alice', false], ['bob', false]]);
    peers.replace('two', ['alice'], 71000);
    peers.replace('two', [], 72000);
    assert.equal(peers.online('alice'), false);
    console.log('Peer expiry, duplicate announcements, multi-device and snapshot reconciliation passed');

    MetricsService.recordHttpRequest('GET', '/chats/:id/messages', 200);
    assert.ok(MetricsService.getMetricsText().includes('path="/chats/:id/messages",status="200"'));
    let calls = 0;
    let release!: () => void;
    const stop = startJob('dispatch', 100, async () => {
        calls++;
        await new Promise<void>(done => { release = done; });
        return 4;
    });
    await wait(150);
    assert.equal(calls, 1);
    const drained = stop();
    release();
    await drained;
    await wait(150);
    assert.equal(calls, 1);
    assert.match(MetricsService.getMetricsText(), /aerogram_job_items_total\{task="dispatch"\} 4/);

    const { MessageService } = await import('../services/message.service.js');
    db.exec(`
        INSERT INTO chats(id,type) VALUES ('batch','GROUP');
        INSERT INTO chat_members(id,chat_id,user_id,cleared_at)
            VALUES ('member','batch','usr_alice_001','2026-01-01');
        INSERT INTO messages(id,chat_id,sender_id,created_at) VALUES
            ('old','batch','usr_bob_002','2025-12-31'),
            ('own','batch','usr_alice_001','2026-01-02'),
            ('delivered','batch','usr_bob_002','2026-01-03'),
            ('fresh','batch','usr_bob_002','2026-01-04');
        INSERT INTO message_receipts(id,message_id,user_id,status)
            VALUES ('prior','delivered','usr_alice_001','DELIVERED');
        CREATE TRIGGER fail_read BEFORE INSERT ON message_receipts
            WHEN NEW.message_id = 'delivered'
            BEGIN SELECT RAISE(ABORT, 'unexpected insert'); END;
        CREATE TRIGGER fail_update BEFORE UPDATE ON message_receipts
            WHEN NEW.id = 'prior' BEGIN SELECT RAISE(ABORT, 'rollback test'); END;
    `);
    const read = () => MessageService.markChatMessagesAsRead('batch', 'usr_alice_001');
    assert.throws(read, /rollback test/);
    assert.equal(db.prepare("SELECT id FROM message_receipts WHERE message_id='fresh'").get(), undefined);
    db.exec('DROP TRIGGER fail_update');
    assert.deepEqual(read().sort(), ['delivered', 'fresh']);
    assert.deepEqual(read(), []);
    assert.ok(db.prepare("SELECT id FROM message_receipts WHERE id='prior' AND status='READ'").get());
    console.log('Batch read rollback, clear boundary, sender exclusion and retry checks passed');

    const deletion = db.prepare('EXPLAIN QUERY PLAN DELETE FROM messages WHERE id = ?').all('fresh');
    assert.doesNotMatch(JSON.stringify(deletion), /SCAN /);
    db.run("UPDATE messages SET reply_to_message_id='fresh', forwarded_from_message_id='fresh' WHERE id='own'");
    db.run("DELETE FROM messages WHERE id='fresh'");
    assert.ok(db.prepare("SELECT id FROM messages WHERE id='own' AND reply_to_message_id IS NULL AND forwarded_from_message_id IS NULL").get());
    console.log('Indexed deletion and reference cleanup passed');

    const { RelayJournal } = await import('../services/relayJournal.js');
    const arrivals: string[] = [];
    const recipients = new Set<string>();
    let ready = false;
    const reader = new RelayJournal('test', 'receiver', () => ready, (users, frame) => {
        for (const user of users) recipients.add(user);
        arrivals.push(frame.payload.message.id);
        return true;
    });
    const writer = new RelayJournal('test', 'sender', () => false, () => false);
    db.transaction(conn => {
        conn.exec(`
            UPDATE chat_members SET cleared_at=NULL WHERE id='member';
            INSERT INTO chat_members(id,chat_id,user_id) VALUES ('removed','batch','usr_charlie_003');
        `);
        for (let i = 0; i < 72; i++) {
            const id = 'replay_' + i;
            conn.prepare("INSERT INTO messages(id,chat_id,sender_id,content_text) VALUES (?,'batch','usr_bob_002','test')").run(id);
            writer.record(conn, id, 'batch');
        }
        conn.exec(`
            DELETE FROM chat_members WHERE id='removed';
            INSERT INTO chat_members(id,chat_id,user_id) VALUES ('late','batch','usr_diana_004');
            UPDATE messages SET expires_at=datetime('now','-1 minute') WHERE id='replay_70';
            DELETE FROM messages WHERE id='replay_71';
        `);
    }, true);
    await reader.wake();
    assert.equal(arrivals.length, 0);
    ready = true;
    await Promise.all([reader.wake(), reader.wake()]);
    await reader.wake();
    await Promise.all([reader.close(), writer.close()]);
    assert.deepEqual(arrivals, Array.from({length: 70}, (_, i) => 'replay_' + i));
    assert.deepEqual([...recipients], ['usr_alice_001']);
    console.log('Multi-page recovery, deduplication, expiry and roster changes passed');

    const query = `SELECT * FROM scheduled_messages
        WHERE chat_id = ? AND sender_id = ? AND sent_message_id IS NULL ORDER BY scheduled_at ASC`;
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + query).all('c','u');
    assert.match(JSON.stringify(plan), /idx_scheduled_owner/);
    assert.doesNotMatch(JSON.stringify(plan), /TEMP B-TREE/);
    console.log('Metrics, single-flight dispatch, shutdown drain and schedule index checks passed');
} finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
