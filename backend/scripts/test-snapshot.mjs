import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshot } from './snapshot.mjs';
import { SCHEMA_SQL } from '../src/db/schema.ts';

const dir = mkdtempSync(join(tmpdir(), 'twine-drill-'));
const live = join(dir, 'live.db');
const saved = join(dir, 'backup.db');
const restored = join(dir, 'restored.db');
const db = new DatabaseSync(live);
try {
    db.exec('PRAGMA journal_mode=WAL');
    db.exec(SCHEMA_SQL);
    db.exec("INSERT INTO users(id,display_name) VALUES ('u','Before')");
    await snapshot(live, saved);
    db.exec("UPDATE users SET display_name='After'");
    await assert.rejects(snapshot(live, saved), /fresh destination/);
    await snapshot(saved, restored);
    const copy = new DatabaseSync(restored, { readOnly: true });
    try {
        assert.equal(copy.prepare('SELECT display_name FROM users').get().display_name, 'Before');
    } finally {
        copy.close();
    }
    db.exec("PRAGMA foreign_keys=OFF; INSERT INTO scheduled_retries VALUES('orphan',30,'2025-01-01')");
    const invalid = join(dir,'invalid.db');
    await assert.rejects(snapshot(live, invalid), /integrity/);
    assert.equal(existsSync(invalid), false);
    console.log('WAL backup, restore, overwrite refusal and invalid snapshot checks passed');
} finally {
    db.close();
    rmSync(dir, { recursive:true, force:true });
}
