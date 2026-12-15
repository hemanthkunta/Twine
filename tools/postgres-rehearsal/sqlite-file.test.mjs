import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCHEMA_SQL, SCHEMA_MIGRATIONS } from '../../backend/src/db/schema.ts'
import { readFileSnapshot } from './sqlite-file.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'twine-import-'))
  const path = join(dir,'input.db')
  const db = new DatabaseSync(path)
  const catalog = new DatabaseSync(':memory:')
  t.after(() => {
    db.close()
    catalog.close()
    rmSync(dir,{recursive:true,force:true})
  })
  db.exec('PRAGMA journal_mode=WAL')
  for (const conn of [db,catalog]) {
    conn.exec(SCHEMA_SQL)
    for (const sql of SCHEMA_MIGRATIONS) {
      try { conn.exec(sql) } catch (error) {
        if (!/^duplicate column name:/i.test(error.message)) throw error
      }
    }
  }
  const tables = catalog.prepare("SELECT name FROM pragma_table_list WHERE type='table' AND name NOT GLOB 'sqlite_*'").all()
  return {db,read:() => readFileSnapshot(path,catalog,tables)}
}

test('reads committed WAL rows, preserves large ordinals, never upgrades the source', t => {
  const {db,read} = fixture(t)
  db.exec(`DROP INDEX idx_messages_expires;
    ALTER TABLE messages DROP COLUMN expires_at;
    INSERT INTO users(id,display_name) VALUES('u','Example');
    INSERT INTO chats(id) VALUES('c');
    INSERT INTO messages(rowid,id,chat_id,sender_id) VALUES(9007199254740993,'m','c','u');
    BEGIN;
    INSERT INTO messages(id,chat_id,sender_id) VALUES('pending','c','u');`)
  const rows = read().snapshot.find(t => t.name === 'messages').rows
  assert.equal(rows.length,1)
  assert.equal(rows[0].rowid,'9007199254740993')
  assert.equal(rows[0].expires_at,null)
  db.exec('ROLLBACK')
  assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name='expires_at'").get(),undefined)
})

test('preserves the original replay membership across a rejoin and refuses missing metadata', t => {
  const {db,read} = fixture(t)
  db.exec(`INSERT INTO users(id,display_name) VALUES('a','A'),('b','B');
    INSERT INTO chats(id) VALUES ('room');
    INSERT INTO chat_members(id,chat_id,user_id) VALUES ('new','room','b');
    INSERT INTO messages(id,chat_id,sender_id) VALUES ('message','room','a');
    INSERT INTO outbox_queue(id,chat_id,sender_id,recipient_user_id,message_id,temp_id,payload_json)
    VALUES ('replay_test','room','a','b','message','tmp','{"membership":"old"}')`)
  const row = read().snapshot.find(t=>t.name==='outbox_queue').rows[0]
  assert.equal(row.membership_id,'old')
  assert.equal(row.payload_json,'{"membership":"old"}')
  for (const json of ['{}','not-json','{"membership":""}']) {
    db.prepare('UPDATE outbox_queue SET payload_json=?').run(json)
    assert.throws(read,/original membership/)
  }
})

test('refuses legacy key loss, orphaned references and unknown columns', t => {
  const {db,read} = fixture(t)
  db.exec('DROP TABLE group_sender_keys; CREATE TABLE group_sender_keys(chain_key_hex TEXT)')
  assert.equal(read().snapshot.find(t => t.name === 'group_sender_keys').rows.length,0)
  db.exec("INSERT INTO group_sender_keys VALUES ('synthetic')")
  assert.throws(read,/Populated legacy/)
  db.exec(`DELETE FROM group_sender_keys;
    PRAGMA foreign_keys=OFF;
    INSERT INTO message_receipts(id,message_id,user_id) VALUES('bad','missing','missing')`)
  assert.throws(read,/orphaned/)
  db.exec('DELETE FROM message_receipts; ALTER TABLE users ADD COLUMN unknown_field TEXT')
  assert.throws(read,/Unexpected columns/)
})
