// Run on the database host. Keep backups outside the web root and source tree.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, chmodSync, rmSync, copyFileSync, constants } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

export function check(db) {
    const rows = db.prepare('PRAGMA integrity_check').all();
    if (rows.length !== 1 || rows[0].integrity_check !== 'ok') throw Error('Integrity check failed');
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('Inconsistent foreign keys');
    for (const table of ['users', 'chats', 'messages']) db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get();
}

export function snapshot(source, destination) {
    const stage = mkdtempSync(join(dirname(destination), '.snapshot-'));
    const file = join(stage, 'data.db');
    try {
        const db = new DatabaseSync(source, { readOnly: true });
        try { db.prepare('VACUUM INTO ?').run(file); } finally { db.close(); }
        chmodSync(file, 0o600);
        const copy = new DatabaseSync(file, { readOnly: true });
        try { check(copy); } finally { copy.close(); }
        // Publish only a checked file. An existing destination is never replaced.
        copyFileSync(file, destination, constants.COPYFILE_EXCL);
    } finally { rmSync(stage, { recursive: true, force: true }); }
}

if (import.meta.main) {
const [, , command, input, output] = process.argv;
if (command === 'test') {
    const root = mkdtempSync(join(tmpdir(), 'twine-restore-'));
    try {
        const source = join(root, 'source.db');
        const backup = join(root, 'snapshot.db');
        const restored = join(root, 'recovered.db');
        const db = new DatabaseSync(source);
        try {
            db.exec("PRAGMA journal_mode=WAL; CREATE TABLE users(id); CREATE TABLE chats(id); CREATE TABLE messages(body); INSERT INTO messages VALUES ('first')");
            snapshot(source, backup);
            db.exec("INSERT INTO messages VALUES ('later')");
        } finally { db.close(); }
        snapshot(backup, restored);
        const copy = new DatabaseSync(restored, { readOnly: true });
        try {
            const rows = copy.prepare('SELECT body FROM messages').all();
            if (rows.length !== 1 || rows[0].body !== 'first') throw Error('Wrong recovery point');
        } finally { copy.close(); }
        console.log('PASS recovery from an active WAL snapshot');
    } finally { rmSync(root, { recursive: true, force: true }); }
} else if (command === 'backup' && input && output) {
    mkdirSync(output, { recursive: true, mode: 0o700 });
    const destination = resolve(output, Date.now() + '-' + randomUUID() + '.db');
    snapshot(resolve(input), destination);
    console.log(destination);
} else if (command === 'restore' && input && output) {
    snapshot(resolve(input), resolve(output));
    console.log('Restored and verified', resolve(output));
} else {
    throw Error('Use test, backup <source.db> <directory>, or restore <snapshot.db> <new.db>');
}
}
