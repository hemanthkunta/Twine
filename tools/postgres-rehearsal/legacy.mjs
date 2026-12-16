import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { SCHEMA_SQL, SCHEMA_MIGRATIONS } from '../../backend/src/db/schema.ts'
import { readFileSnapshot } from './sqlite-file.mjs'

const root=mkdtempSync(join(tmpdir(),'twine-legacy-'))
const path=join(root,'legacy.db')
const db=new DatabaseSync(path)
const catalog=new DatabaseSync(':memory:')
try {
  db.exec('PRAGMA journal_mode=WAL')
  for (const conn of [db,catalog]) {
    conn.exec(SCHEMA_SQL)
    for (const migration of SCHEMA_MIGRATIONS) {
      try { conn.exec(migration) } catch (error) {
        if (!/^duplicate column name:/i.test(error.message)) throw error
      }
    }
  }
  db.exec(`
    DROP VIEW visible_profiles;
    DROP INDEX idx_devices_install;
    ALTER TABLE devices DROP COLUMN install_id;
    DROP INDEX idx_messages_expires;
    ALTER TABLE messages DROP COLUMN expires_at;
    ALTER TABLE messages DROP COLUMN is_pinned;
    ALTER TABLE messages DROP COLUMN forwarded_from_message_id;
    ALTER TABLE messages DROP COLUMN forwarded_from_sender_id;
    ALTER TABLE chats DROP COLUMN disappearing_ttl_seconds;
    ALTER TABLE chat_members DROP COLUMN cleared_at;
    ALTER TABLE users DROP COLUMN totp_pending_secret;
    ALTER TABLE users DROP COLUMN totp_pending_backup_codes;
    ALTER TABLE user_privacy DROP COLUMN show_photo;
    ALTER TABLE user_privacy DROP COLUMN show_last_seen;
    DROP TABLE group_sender_keys;
    DROP TABLE encrypted_preferences;
    DROP TRIGGER IF EXISTS retire_submission;
    DROP TRIGGER IF EXISTS reject_retired_submission;
    DROP TABLE submission_tombstones;
    CREATE TABLE group_sender_keys(chain_key_hex TEXT);
    DROP TABLE history_transfer_batches;
    INSERT INTO users(id,display_name) VALUES ('u','Old user');
    INSERT INTO devices(user_id,device_id,public_key) VALUES ('u',1,'AQ==');
    INSERT INTO user_privacy(user_id,allow_calls,phone_search) VALUES ('u',0,0);
    INSERT INTO chats(id,type) VALUES ('c','SAVED');
    INSERT INTO chat_members(id,chat_id,user_id) VALUES ('cm','c','u');
    INSERT INTO messages(rowid,id,chat_id,sender_id,created_at,ciphertext_payload) VALUES
      (9007199254740992,'z','c','u','2020-01-01 00:00:00','AQ=='),
      (9007199254740993,'a','c','u','2020-01-01 00:00:00','Ag==');
    BEGIN;
    INSERT INTO messages(id,chat_id,sender_id) VALUES ('uncommitted','c','u');
  `)
  const tables=catalog.prepare("SELECT name FROM pragma_table_list WHERE type='table' AND name NOT GLOB 'sqlite_*'").all()
  const read=()=>readFileSnapshot(path,catalog,tables).snapshot
  const before=read()
  const rows=name=>before.find(t=>t.name===name).rows
  assert.deepEqual(rows('encrypted_preferences'),[])
  assert.deepEqual(rows('submission_tombstones'),[])
  assert.deepEqual(rows('messages').map(row=>row.rowid).sort(),['9007199254740992','9007199254740993'])
  assert.ok(rows('messages').every(row=>row.expires_at===null && row.is_pinned===0))
  assert.equal(rows('devices')[0].install_id,null)
  assert.equal(rows('user_privacy')[0].phone_search,0)
  assert.equal(rows('user_privacy')[0].allow_calls,0)
  assert.equal(rows('chats')[0].disappearing_ttl_seconds,0)
  const schema=()=>db.prepare('SELECT name,sql FROM sqlite_schema ORDER BY name').all()
  const original=schema()
  if (!process.argv.includes('--fixture-only')) {
    execFileSync(process.execPath,[fileURLToPath(new URL('./native.mjs',import.meta.url)),'--sqlite',path],
      {windowsHide:true,stdio:'inherit',timeout:300000})
  }
  assert.deepEqual(read(),before)
  assert.deepEqual(schema(),original)
  db.exec('ROLLBACK')
  console.log('PASS legacy defaults, privacy restrictions, committed WAL rows and unchanged SQLite source')
} finally {
  db.close()
  catalog.close()
  rmSync(root,{recursive:true,force:true,maxRetries:3})
}
