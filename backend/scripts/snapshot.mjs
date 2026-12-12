import { backup, DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, linkSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Both backup and recovery create a new file. Never overwrite a live database.
export async function snapshot(source, destination) {
    if (['', '-wal', '-shm', '-journal'].some(suffix => existsSync(destination + suffix))) {
        throw new Error('Choose a fresh destination without SQLite sidecar files');
    }
    const staging = mkdtempSync(join(dirname(destination), '.twine-'));
    const file = join(staging, 'snapshot.db');
    try {
        const db = new DatabaseSync(source, { readOnly: true });
        try {
            await backup(db, file);
        } finally {
            db.close();
        }
        chmodSync(file, 0o600);
        const copy = new DatabaseSync(file);
        try {
            copy.exec('PRAGMA journal_mode = DELETE');
            if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
                copy.prepare('PRAGMA foreign_key_check').get()) {
                throw new Error('Snapshot failed integrity checks');
            }
            for (const table of ['users', 'chats', 'messages', 'scheduled_messages']) {
                copy.prepare('SELECT id FROM ' + table + ' LIMIT 1').get();
            }
        } finally {
            copy.close();
        }
        linkSync(file, destination);
    } finally {
        rmSync(staging, { recursive: true, force: true });
    }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    const [source, destination] = process.argv.slice(2);
    if (!source || !destination) throw new Error('Usage: node scripts/snapshot.mjs SOURCE NEW_DESTINATION');
    await snapshot(source, destination);
    console.log('Verified SQLite snapshot created:', destination);
}
