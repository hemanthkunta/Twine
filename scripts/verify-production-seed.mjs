// Verifies the production seed behaviour of backend/src/db/index.ts.
//   node scripts/verify-production-seed.mjs
// It creates three throwaway databases and checks what each one contains.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seedcheck-'));
const dbModule = pathToFileURL(path.resolve('backend/dist/db/index.js')).href;

const probe = (dbPath) => {
    const out = execFileSync(process.execPath, [
        '--input-type=module',
        '-e',
        `import { initDatabase } from '${dbModule}'; initDatabase();`,
    ], {
        env: {
            ...process.env,
            NODE_ENV: 'production',
            JWT_SECRET: 'production-verification-secret-at-least-32-chars',
            TURN_SHARED_SECRET: 'production-verification-turn-secret',
            TURN_URLS: 'turn:turn.example.com:3478',
            DB_PATH: dbPath,
            SEED_DEMO_USERS: process.env.EXPECT_SEED_DEMO_USERS ?? '',
        },
        encoding: 'utf8',
    });
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const users = db.prepare('SELECT id, username, password_hash FROM users ORDER BY id').all();
    const chats = db.prepare('SELECT COUNT(*) AS n FROM chats').get();
    db.close();
    return { out, users, chats: chats.n };
};

const report = (label, r) => {
    console.log(`\n=== ${label} ===`);
    for (const line of r.out.split(/\r?\n/).filter((l) => l.includes('SEED') || l.includes('seed') || l.includes('Demo') || l.includes('demo'))) {
        console.log('  log:', line);
    }
    for (const u of r.users) {
        console.log(`  user ${u.id} (${u.username}) password_hash=${u.password_hash === null ? 'NULL' : 'SET'}`);
    }
    console.log(`  chats=${r.chats}`);
};

// 1. Production, no opt-in -> no demo accounts, bot without a password.
const a = probe(path.join(tmp, 'a.db'));
report('production, SEED_DEMO_USERS unset', a);
const aDemo = a.users.filter((u) => u.id !== 'usr_ai_bot');
if (aDemo.length !== 0) throw new Error('FAIL: demo accounts were seeded in production');
const aBot = a.users.find((u) => u.id === 'usr_ai_bot');
if (!aBot) throw new Error('FAIL: the AI bot was not seeded');
if (aBot.password_hash !== null) throw new Error('FAIL: the AI bot has a password in production');
if (a.chats !== 0) throw new Error('FAIL: the demo chat was seeded in production');
console.log('  OK: only the bot, without a password, and no chats');

// 2. Production with SEED_DEMO_USERS=true -> the demo accounts exist.
process.env.EXPECT_SEED_DEMO_USERS = 'true';
const b = probe(path.join(tmp, 'b.db'));
report('production, SEED_DEMO_USERS=true', b);
if (b.users.filter((u) => u.id !== 'usr_ai_bot').length !== 4) throw new Error('FAIL: the opt-in did not seed the demo accounts');
console.log('  OK: the explicit opt-in seeded the demo accounts');

// 3. Production, a database that already holds the demo accounts -> warning.
process.env.EXPECT_SEED_DEMO_USERS = '';
const c = probe(path.join(tmp, 'c.db'));
fs.copyFileSync(path.join(tmp, 'b.db'), path.join(tmp, 'c.db'));
const d = probe(path.join(tmp, 'c.db'));
report('production, database that already held the demo accounts', d);
if (!d.out.includes('Demo accounts are present')) throw new Error('FAIL: no warning for the pre-existing demo accounts');
console.log('  OK: the pre-existing demo accounts are reported');

// 4. Development must still seed the demo accounts — the browser client's
//    one-click switcher and the Playwright agent suite depend on them.
const devDb = path.join(tmp, 'dev.db');
const devOut = execFileSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import { initDatabase } from '${dbModule}'; initDatabase();`,
], {
    env: {
        ...process.env,
        NODE_ENV: 'development',
        JWT_SECRET: 'development-verification-secret',
        DB_PATH: devDb,
        SEED_DEMO_USERS: '',
    },
    encoding: 'utf8',
});
const dev = new DatabaseSync(devDb, { readOnly: true });
const devUsers = dev.prepare('SELECT id, username, password_hash FROM users ORDER BY id').all();
const devChats = dev.prepare('SELECT COUNT(*) AS n FROM chats').get();
dev.close();
console.log('\n=== development, SEED_DEMO_USERS unset ===');
for (const u of devUsers) {
    console.log(`  user ${u.id} (${u.username}) password_hash=${u.password_hash === null ? 'NULL' : 'SET'}`);
}
console.log(`  chats=${devChats.n}`);
if (devUsers.filter((u) => u.id !== 'usr_ai_bot').length !== 4) throw new Error('FAIL: development did not seed the demo accounts');
if (devChats.n !== 1) throw new Error('FAIL: development did not seed the demo chat');

// The seed summary must name every account it created. It used to say
// "2 accounts ready (Alice & Bob)" while creating four — a log line that
// contradicts the database is a log line nobody can trust.
const devLog = devOut.toLowerCase();
for (const name of ['alice', 'bob', 'charlie', 'diana']) {
    if (!devLog.includes(name)) {
        throw new Error(`FAIL: the seed summary does not mention the account "${name}"`);
    }
}
console.log('  OK: development still seeds the demo accounts and the demo chat');
console.log('  OK: the seed summary names every account it created');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\nAll production-seed checks passed.');
