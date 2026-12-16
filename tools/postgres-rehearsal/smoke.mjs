import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { PGlite } from '@electric-sql/pglite'

// Both databases are ephemeral. Never open the application's database.
const source = new DatabaseSync(':memory:')
const target = new PGlite()
try {
  const schema = readFileSync(new URL('../../backend/src/db/schema.sql', import.meta.url), 'utf8')
  for (const table of ['users', 'chats', 'messages']) {
    const start = schema.indexOf('CREATE TABLE IF NOT EXISTS ' + table + ' (')
    assert.ok(start >= 0, table)
    source.exec(schema.slice(start, schema.indexOf(');', start) + 2))
  }
  source.exec(`
    INSERT INTO users(id, display_name) VALUES ('u','Test');
    INSERT INTO chats(id) VALUES ('c');
    INSERT INTO messages(id, chat_id, sender_id, ciphertext_payload, created_at)
      VALUES ('z','c','u','AA==','2026-01-01 00:00:00'),
             ('a','c','u','AQ==','2026-01-01 00:00:00');
  `)
  const rows = source.prepare('SELECT rowid AS ordinal,id,chat_id,sender_id,ciphertext_payload,created_at FROM messages ORDER BY created_at DESC,rowid DESC').all()
  // Minimal projection only. SQLite rowid breaks ties in existing chat previews.
  await target.exec(`
    CREATE TABLE messages (ordinal bigint UNIQUE, id text PRIMARY KEY,
      chat_id text NOT NULL, sender_id text NOT NULL, ciphertext_payload text,
      created_at timestamptz);
  `)
  async function copy(tx) {
    for (const row of rows) {
      await tx.query('INSERT INTO messages VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING',
        [row.ordinal,row.id,row.chat_id,row.sender_id,row.ciphertext_payload,row.created_at + 'Z'])
    }
  }
  await assert.rejects(target.transaction(async tx => {
    await copy(tx)
    throw new Error('simulated interruption')
  }), /simulated interruption/)
  assert.equal((await target.query('SELECT * FROM messages')).rows.length, 0)
  await target.transaction(copy)
  await target.transaction(copy)
  const result = await target.query('SELECT id, ciphertext_payload FROM messages ORDER BY created_at DESC, ordinal DESC')
  assert.deepEqual(result.rows, [{id:'a',ciphertext_payload:'AQ=='},{id:'z',ciphertext_payload:'AA=='}])
  console.log('Passed rollback, repeat import, ciphertext preservation and same-second ordering')
  await target.exec(`
    ALTER TABLE messages ADD COLUMN content_text text, ADD COLUMN is_deleted integer DEFAULT 0;
    CREATE TABLE submission_tombstones(id text PRIMARY KEY, expires_at text NOT NULL);
    CREATE TABLE group_slow_mode(chat_id text, seconds integer);
    CREATE TABLE chat_members(chat_id text, user_id text, role text);
  `)
  await target.exec(readFileSync(new URL('./compat.sql',import.meta.url),'utf8'))
  const id = 'msg_' + 'a'.repeat(32)
  const insert = () => target.query("INSERT INTO messages(id,chat_id,sender_id) VALUES ($1,'c','u')",[id])
  await insert()
  await target.query('DELETE FROM messages WHERE id=$1',[id])
  await assert.rejects(insert(), /Submission retired/)
  assert.equal((await target.query('SELECT * FROM messages WHERE id=$1',[id])).rows.length,0)
  await target.exec("UPDATE submission_tombstones SET expires_at='2000-01-01 00:00:00'")
  await insert()
  await target.exec('DELETE FROM messages')
  assert.deepEqual((await target.query('SELECT id FROM submission_tombstones')).rows,[{id}])
  await assert.rejects(insert(), /Submission retired/)
  console.log('Passed PostgreSQL retirement, expiry and renewed suppression after deletion')
} finally {
  source.close()
  await target.close()
}
