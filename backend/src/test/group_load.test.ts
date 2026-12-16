import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'twine-members-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = join(root, 'members.db');
delete process.env.DB_BACKUP_DIR;
delete process.env.TWINE_ENCRYPTED_BACKUPS;
const size = 5000;
const chats = ['GROUP', 'CHANNEL'];

async function exercise() {
    const { db, initDatabase } = await import('../db/index.js');
    try {
        initDatabase();
        const { ChatService } = await import('../services/chat.service.js');
        const users = Array.from({ length: size }, (_, i) => 'fixture-' + i);
        db.transaction(() => {
            const user = db.prepare('INSERT INTO users(id,display_name) VALUES(?,?)');
            const chat = db.prepare('INSERT INTO chats(id,type,creator_id) VALUES(?,?,?)');
            const member = db.prepare('INSERT INTO chat_members(id,chat_id,user_id,role) VALUES(?,?,?,?)');
            for (const id of users) user.run(id, id);
            for (const type of chats) {
                chat.run(type, type, users[0]);
                for (const id of users) member.run(type + id, type, id, id === users[0] ? 'OWNER' : 'MEMBER');
            }
        });
        for (const type of chats) {
            const times: number[] = [];
            const target = users[size - 1];
            assert.equal(await ChatService.isAllowedToSend(type, target), type === 'GROUP');
            for (let i = 0; i < 20; i++) {
                const start = performance.now();
                const members = ChatService.getChatMembers(type);
                const recipients = ChatService.getChatMemberIds(type);
                times.push(performance.now() - start);
                assert.equal(members.length, size);
                assert.equal(recipients.length, size);
                assert.equal(new Set(recipients).size, size);
                assert.ok(recipients.includes(target));
            }
            db.prepare('DELETE FROM chat_members WHERE chat_id=? AND user_id=?').run(type, target);
            assert.ok(!ChatService.getChatMemberIds(type).includes(target));
            assert.equal(await ChatService.isAllowedToSend(type, target), false);
            times.sort((a, b) => a - b);
            console.log(type, size, 'members, 20 roster + recipient reads, p50/p95 ms',
                times[9].toFixed(2), times[18].toFixed(2));
        }
    } finally { db.close(); }
}

try { await exercise(); }
catch (err) { console.error(err); process.exitCode = 1; }
finally { rmSync(root, { recursive: true, force: true }); }
process.exit(process.exitCode ?? 0);
