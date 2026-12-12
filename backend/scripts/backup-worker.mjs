import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { snapshot } from './snapshot.mjs';

const prefix = 'twine-auto-';
const filename = /^twine-auto-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.db$/;

function positive(value, max) {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1 || n > max) {
        throw new Error('Expected a whole number from 1 to ' + max);
    }
    return n;
}

export async function runBackup(source, directory, keep, now = new Date()) {
    positive(keep, 10000);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const name = prefix + now.toISOString().replace(/[:.]/g, '-') + '.db';
    const destination = join(directory, name);
    await snapshot(source, destination);
    // Prune only completed, older worker snapshots after publishing a valid copy.
    const older = readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isFile() && filename.test(entry.name) && entry.name < name)
        .map(entry => entry.name).sort().reverse();
    for (const file of older.slice(keep - 1)) {
        const path = join(directory, file);
        if (resolve(path) !== resolve(source)) unlinkSync(path);
    }
    return destination;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    const { DB_PATH, BACKUP_DIR } = process.env;
    if (!DB_PATH || !BACKUP_DIR) throw new Error('Set DB_PATH and BACKUP_DIR');
    const interval = positive(process.env.BACKUP_INTERVAL_MINUTES ?? 1440, 30000) * 60000;
    const keep = positive(process.env.BACKUP_KEEP ?? 7, 10000);
    const controller = new AbortController();
    const { signal } = controller;
    process.on('SIGTERM', () => controller.abort());
    process.on('SIGINT', () => controller.abort());
    while (!signal.aborted) {
        let delay = interval;
        try {
            console.log('Verified snapshot:', await runBackup(DB_PATH, BACKUP_DIR, keep));
        } catch (error) {
            console.error('Snapshot failed:', error);
            delay = Math.min(interval, 300000);
        }
        try {
            await wait(delay, undefined, { signal });
        } catch (error) {
            if (!signal.aborted) throw error;
        }
    }
}
