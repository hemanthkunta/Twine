// Run with tsx so the test executes the current startup code, even before a build.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = mkdtempSync(join(tmpdir(), 'twine-schema-'));
const path = join(root, 'fixture.db');
Object.assign(process.env, {
  DB_PATH: path, NODE_ENV: 'test', SEED_DEMO_USERS: 'false', DROP_LEGACY_TABLES: '0',
  UPLOADS_DIR: join(root, 'uploads'),
});
const snapshot = new URL('../../docs/SQLITE_INVENTORY.md', import.meta.url);
let pool, conn;
try {
  const { config } = await import('../src/config/index.ts');
  assert.equal(config.dbPath, path);
  const { SCHEMA_MIGRATIONS } = await import('../src/db/schema.ts');
  const { db, initDatabase } = await import('../src/db/index.ts');
  pool = db;
  initDatabase();
  conn = new DatabaseSync(path);
  const catalog = () => conn.prepare(`SELECT type,name,sql FROM sqlite_schema
    WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
    AND name NOT IN (SELECT name FROM pragma_table_list WHERE type='shadow')
    ORDER BY type,name`).all();
  const fresh = catalog();
  const columns = table => conn.prepare(`SELECT name,type,"notnull",dflt_value,pk
    FROM pragma_table_info(?) ORDER BY name`).all(table);
  const baseline = new Map(['devices', 'messages'].map(table => [table, columns(table)]));
  // Model a database from before installation IDs and disappearing messages.
  conn.exec(`
    DROP INDEX idx_devices_install;
    ALTER TABLE devices DROP COLUMN install_id;
    DROP INDEX idx_messages_expires;
    ALTER TABLE messages DROP COLUMN expires_at;
    INSERT INTO chats(id) VALUES ('upgrade-chat');
    INSERT INTO messages(id,chat_id,sender_id,ciphertext_payload)
      VALUES ('upgrade-msg','upgrade-chat','usr_ai_bot','opaque-test-payload');
  `);
  for (let pass = 1; pass <= 2; pass++) {
    initDatabase();
    const row = conn.prepare("SELECT ciphertext_payload,expires_at FROM messages WHERE id='upgrade-msg'").get();
    assert.equal(row?.ciphertext_payload, 'opaque-test-payload');
    assert.equal(row.expires_at, null);
    assert.deepEqual(conn.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(conn.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    for (const [table, expected] of baseline) assert.deepEqual(columns(table), expected);
    assert.deepEqual(catalog().filter(o => o.type !== 'table'), fresh.filter(o => o.type !== 'table'));
    console.log('PASS upgrade and data integrity, startup', pass);
  }
  SCHEMA_MIGRATIONS.push('CREATE INDEX invalid_fixture ON messages(missing_fixture_column)');
  try {
    assert.throws(initDatabase, error =>
      error.message === 'SQLite migration ' + SCHEMA_MIGRATIONS.length + ' failed' &&
      /missing_fixture_column/.test(error.cause?.message));
    console.log('PASS unexpected migration errors stop startup');
  } finally {
    SCHEMA_MIGRATIONS.pop();
  }
  const lines = ['# SQLite runtime inventory', '',
    'Generated with `npm --prefix backend run schema:inventory` from a disposable database. The default schema test checks for drift. SQLite internal objects, automatic indexes implied by constraints and FTS shadow tables are omitted.', '',
    '## Startup order', '',
    '1. Inspect legacy sender keys. Dropping the legacy shape requires explicit opt-in.',
    '2. Add missing installation IDs and message expiry columns before creating their indexes.',
    '3. Apply the base schema. Upgrade legacy user email and device-scoped prekey tables.',
    '4. Run the ordered migrations below, then seed according to the environment.', '',
    '## Transfer rules', '',
    'Treat SQLite UTC text without an offset as UTC. Normalize explicit offsets to UTC before comparing instants. Reject invalid dates, preserve nulls and keep duration fields in seconds. The PostgreSQL rehearsal stages UTC text. A future typed import must preserve fractional seconds and compare instants in UTC.', '',
    'Copy message rowid as a decimal string into the PostgreSQL bigint identity. Resume above the maximum imported value, or at 1 for an empty table. Page by created_at and rowid together. Never round through JavaScript Number. SQLite rowids can be reused after deletion, so this rule covers a frozen import and subsequent PostgreSQL writes only.', ''];
  for (const kind of ['table', 'index', 'trigger', 'view']) {
    const items = fresh.filter(o => o.type === kind);
    if (!items.length) continue;
    const label = items.length === 1 ? kind : ({ table:'tables', index:'indexes', trigger:'triggers', view:'views' })[kind];
    lines.push('## ' + items.length + ' ' + label, '');
    for (const item of items) {
      lines.push('### ' + item.name, '', '```sql', item.sql.replace(/\r/g, '').trim() + ';', '```', '');
    }
  }
  lines.push('## Ordered migrations', '', '```sql');
  SCHEMA_MIGRATIONS.forEach((sql, i) => lines.push('-- ' + (i + 1), sql.replace(/\r/g, '').trim().replace(/;$/, '') + ';', ''));
  lines.push('```', '');
  const report = lines.join('\n').replace(/[ \t]+$/gm, '');
  if (process.argv.includes('--write')) writeFileSync(snapshot, report);
  else assert.ok(readFileSync(snapshot, 'utf8').replace(/\r/g, '') === report,
    'Runtime inventory changed. Review and regenerate with npm --prefix backend run schema:inventory');
  console.log('PASS runtime inventory:', fresh.length, 'objects and', SCHEMA_MIGRATIONS.length, 'migrations');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  conn?.close();
  pool?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(process.exitCode ?? 0);
