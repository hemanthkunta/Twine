import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'twine-scheduled-'));
process.env.DB_PATH = join(dir, 'test.db');
process.env.NODE_ENV = 'test';
const { db, initDatabase } = await import('../db/index.js');
const { BaseService } = await import('../services/base.service.js');
const { AuthService } = await import('../services/auth.service.js');
const { ChatService } = await import('../services/chat.service.js');
const { ScheduledMessageService } = await import('../services/scheduledMessage.service.js');
initDatabase();

let passed = 0, failed = 0;
function check(name: string, fn: () => void | Promise<void>) {
    return Promise.resolve()
        .then(fn)
        .then(() => { passed++; console.log(`  PASS  ${name}`); })
        .catch((e) => { failed++; console.log(`  FAIL  ${name}: ${e.message}`); });
}

async function main() {
    console.log('SCHEDULED MESSAGES SUITE');
    const users = AuthService.getAllDemoUsers();
    const alice = users.find((u) => u.username === 'alice');
    const bob = users.find((u) => u.username === 'bob');
    if (!alice || !bob) throw new Error('Seed users missing');
    const chat = await ChatService.getOrCreateDirectChat(alice.id, bob.id);

    db.run('UPDATE chats SET is_e2ee = 0 WHERE id = ?', [chat.id]);
    let schedId = '';
    const now = Date.now();

    await check('create scheduled message in the future', async () => {
        const s = ScheduledMessageService.create({
            chatId: chat.id, senderId: alice.id,
            contentText: 'future hello', scheduledAt: new Date(now + 60000),
        });
        schedId = s.id;
        if (!s.id) throw new Error('no id');
    });

    await check('listPending shows it', async () => {
        const list = ScheduledMessageService.listPending(chat.id, alice.id);
        if (!list.find((r) => r.id === schedId)) throw new Error('not listed');
    });

    await check('non-member cannot list', async () => {
        const strangerId = 'usr_nobody_000';
        try { ScheduledMessageService.listPending(chat.id, strangerId); throw new Error('allowed'); }
        catch (e) { if (e instanceof Error && e.message === 'allowed') throw e; }
    });

    await check('rejects past date', async () => {
        try {
            ScheduledMessageService.create({ chatId: chat.id, senderId: alice.id, contentText: 'x', scheduledAt: new Date(now - 1000) });
            throw new Error('allowed');
        } catch (e) { if (e instanceof Error && e.message === 'allowed') throw e; }
    });

    await check('rejects > 1 year horizon', async () => {
        try {
            ScheduledMessageService.create({ chatId: chat.id, senderId: alice.id, contentText: 'x', scheduledAt: new Date(now + 400 * 86400000) });
            throw new Error('allowed');
        } catch (e) { if (e instanceof Error && e.message === 'allowed') throw e; }
    });

    await check('cancel works, then gone from pending', async () => {
        ScheduledMessageService.cancel(schedId, alice.id);
        const list = ScheduledMessageService.listPending(chat.id, alice.id);
        if (list.find((r) => r.id === schedId)) throw new Error('still pending');
    });

    await check('due message dispatched through normal send path', async () => {
        const past = ScheduledMessageService.create({
            chatId: chat.id, senderId: alice.id,
            contentText: 'due now', scheduledAt: new Date(now + 60000),
        });
        BaseService.execute("UPDATE scheduled_messages SET scheduled_at = datetime('now', '-1 minute') WHERE id = ?", [past.id]);
        const n = await ScheduledMessageService.dispatchDue();
        if (n < 1) throw new Error('nothing dispatched');
        const row = BaseService.queryOne<{ sent_message_id: string }>(
            'SELECT sent_message_id FROM scheduled_messages WHERE id = ?', [past.id]);
        if (!row?.sent_message_id) throw new Error('sent_message_id not stamped');
        const msgRow = BaseService.queryOne<Record<string, unknown>>(
            'SELECT * FROM messages WHERE id = ?', [row.sent_message_id]);
        if (!msgRow) throw new Error('dispatched message missing from messages table');
        if (msgRow.sender_id !== alice.id || msgRow.chat_id !== chat.id)
            throw new Error('dispatched message has wrong sender/chat');
    });

    await check('cancel after dispatch is rejected', async () => {
        const s = ScheduledMessageService.create({
            chatId: chat.id, senderId: alice.id,
            contentText: 'send me', scheduledAt: new Date(now + 60000),
        });
        BaseService.execute("UPDATE scheduled_messages SET scheduled_at = datetime('now', '-1 minute') WHERE id = ?", [s.id]);
        await ScheduledMessageService.dispatchDue();
        try { ScheduledMessageService.cancel(s.id, alice.id); throw new Error('allowed'); }
        catch (e) { if (e instanceof Error && e.message === 'allowed') throw e; }
    });

    await check('other user cannot cancel', async () => {
        const s = ScheduledMessageService.create({
            chatId: chat.id, senderId: alice.id,
            contentText: 'mine', scheduledAt: new Date(now + 60000),
        });
        try { ScheduledMessageService.cancel(s.id, bob.id); throw new Error('allowed'); }
        catch (e) { if (e instanceof Error && e.message === 'allowed') throw e; }
        ScheduledMessageService.cancel(s.id, alice.id);
    });

    function makeDue(text: string) {
        const { id } = ScheduledMessageService.create({
            chatId: chat.id, senderId: alice!.id, contentText: text,
            scheduledAt: new Date(Date.now() + 60000),
        });
        db.run("UPDATE scheduled_messages SET scheduled_at = datetime('now', '-1 minute') WHERE id = ?", [id]);
        return id;
    }

    for (const mode of ['expiry', 'deletion']) {
        await check(mode + ' cannot requeue a delivered message', async () => {
            const id = makeDue(mode);
            assert.equal(await ScheduledMessageService.dispatchDue(), 1);
            const row = db.prepare('SELECT sent_message_id FROM scheduled_messages WHERE id = ?').get(id) as { sent_message_id: string } | undefined;
            assert.ok(row?.sent_message_id);
            if (mode === 'expiry') {
                db.run("UPDATE messages SET expires_at = datetime('now', '-1 minute') WHERE id = ?", [row.sent_message_id]);
                assert.equal(ScheduledMessageService.deleteExpiredMessages(), 1);
            } else {
                db.run('DELETE FROM messages WHERE id = ?', [row.sent_message_id]);
            }
            assert.equal(db.prepare('SELECT id FROM scheduled_messages WHERE id = ?').get(id), undefined);
            assert.equal(await ScheduledMessageService.dispatchDue(), 0);
        });
    }

    await check('cancellation during dispatch prevents the insert', async () => {
        const id = makeDue('cancel during send');
        const sweep = ScheduledMessageService.dispatchDue();
        ScheduledMessageService.cancel(id, alice.id);
        assert.equal(await sweep, 0);
        assert.equal(db.prepare("SELECT id FROM messages WHERE content_text = 'cancel during send'").get(), undefined);
    });

    await check('overlapping sweeps create one message', async () => {
        makeDue('overlap');
        const counts = await Promise.all([ScheduledMessageService.dispatchDue(), ScheduledMessageService.dispatchDue()]);
        assert.equal(counts[0] + counts[1], 1);
        assert.equal(db.prepare("SELECT id FROM messages WHERE content_text = 'overlap'").all().length, 1);
    });

    await check('a failed delivery stamp rolls back the message and allows one retry', async () => {
        const id = makeDue('retry');
        db.exec("CREATE TRIGGER fail_stamp BEFORE UPDATE OF sent_message_id ON scheduled_messages BEGIN SELECT RAISE(ABORT, 'test failure'); END");
        try {
            assert.equal(await ScheduledMessageService.dispatchDue(), 0);
            assert.equal(db.prepare("SELECT id FROM messages WHERE content_text = 'retry'").all().length, 0);
        } finally {
            db.exec('DROP TRIGGER fail_stamp');
        }
        assert.equal(await ScheduledMessageService.dispatchDue(), 0);
        db.run("UPDATE scheduled_retries SET retry_at = datetime('now') WHERE schedule_id = ?", [id]);
        assert.equal(await ScheduledMessageService.dispatchDue(), 1);
        assert.equal(await ScheduledMessageService.dispatchDue(), 0);
    });

    await check('a full batch of failed jobs yields to a later message', async () => {
        const ids = Array.from({ length: 50 }, () => makeDue('blocked'));
        db.run("UPDATE scheduled_messages SET media_metadata = 'invalid' WHERE content_text = 'blocked'");
        makeDue('later');
        assert.equal(await ScheduledMessageService.dispatchDue(), 0);
        assert.equal(await ScheduledMessageService.dispatchDue(), 1);
        assert.equal(db.prepare("SELECT id FROM messages WHERE content_text = 'later'").all().length, 1);
        db.run("UPDATE scheduled_retries SET retry_at = datetime('now') WHERE schedule_id = ?", [ids[0]]);
        assert.equal(await ScheduledMessageService.dispatchDue(), 0);
        assert.ok(db.prepare('SELECT 1 FROM scheduled_retries WHERE schedule_id = ? AND delay_seconds = 60').get(ids[0]));
        for (const id of ids) ScheduledMessageService.cancel(id, alice.id);
        assert.equal(db.prepare('SELECT * FROM scheduled_retries').all().length, 0);
    });

    console.log(`\nTotal: ${passed} passed, ${failed} failed`);

}
try {
    await main();
} finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
