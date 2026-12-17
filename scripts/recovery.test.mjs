import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { backupIfDue, backupSqlite, latest, restore, verifyLatestSqlite } from './recovery.mjs'
import { SCHEMA_SQL, SCHEMA_MIGRATIONS } from '../backend/src/db/schema.ts'

const root=mkdtempSync(join(tmpdir(),'twine-archive-test-'))
const file=name=>join(root,name)
function monitor(success) {
  const result=spawnSync(process.execPath,[
    fileURLToPath(new URL('./recovery.mjs',import.meta.url)), 'verify','twine-sqlite','24',
  ],{encoding:'utf8',windowsHide:true,timeout:120000})
  assert.ifError(result.error)
  assert.equal(result.status,success ? 0 : 1)
  assert.equal((result.stdout+result.stderr).includes(root),false)
  if (success) {
    const report=JSON.parse(result.stdout)
    assert.ok(report.ok && report.ageSeconds>=0 && report.durationMs>=0)
  } else {
    assert.equal(result.stdout,'')
    assert.deepEqual(JSON.parse(result.stderr.trim().split(/\r?\n/).find(line=>line.startsWith('{'))),
      {ok:false,error:'backup_verification_failed'})
  }
}
const run=(...args)=>execFileSync(process.env.TWINE_RESTIC || 'restic',['--no-cache',...args],{windowsHide:true,stdio:'pipe'})
try {
  for (const name of Object.keys(process.env)) if (name.startsWith('RESTIC_')) delete process.env[name]
  process.env.RESTIC_PASSWORD_FILE=file('key')
  process.env.RESTIC_REPOSITORY=file('repo')
  process.env.TWINE_BACKUP_WORK=root
  writeFileSync(file('key'),randomBytes(32).toString('hex'),{mode:0o600})
  run('init')
  assert.throws(()=>latest('twine-sqlite',24),/Missing/)
  assert.throws(()=>verifyLatestSqlite(24),/Missing/)
  assert.throws(()=>latest('twine-sqlite',NaN),/positive/)
  const media=randomBytes(1024*1024)
  mkdirSync(file('uploads'))
  const db=new DatabaseSync(file('source.db'))
  let id
  try {
    db.exec('PRAGMA journal_mode=WAL')
    db.exec(SCHEMA_SQL)
    for (const sql of SCHEMA_MIGRATIONS) {
      try { db.exec(sql) } catch (error) {
        if (!/^duplicate column name:/i.test(error.message)) throw error
      }
    }
    db.exec(`INSERT INTO users(id,display_name) VALUES ('u','Demo');
      INSERT INTO chats(id,type) VALUES ('c','SAVED');
      INSERT INTO chat_members(id,chat_id,user_id) VALUES ('member','c','u');
      INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth)
        VALUES ('push','u','https://example.invalid/push','fixture','test');
      INSERT INTO history_transfer_auth(transfer_id,source_user_id,source_device_id,dest_user_id,
        dest_device_id,challenge,source_ephemeral_pubkey,status,expires_at)
        VALUES ('t','u',1,'u',2,randomblob(32),randomblob(32),'approved',datetime('now','+1 hour'));
      INSERT INTO history_transfer_sessions(transfer_id,session_enc_key,session_auth_key,total_batches,next_batch_seq)
        VALUES ('t',randomblob(32),randomblob(32),2,1);
      INSERT INTO history_transfer_batches(transfer_id,batch_seq,message_count,byte_size,envelope)
        VALUES ('t',0,1,4,X'00FF0180');
      INSERT INTO media_upload_owners VALUES ('/uploads/note.bin','u');
      INSERT INTO messages(id,chat_id,sender_id,content_text,media_url)
        VALUES ('m','c','u','first','/uploads/note.bin');
      INSERT INTO messages(id,chat_id,sender_id,ciphertext_payload) VALUES ('sealed','c','u','AQID');
      INSERT INTO message_receipts(id,message_id,user_id,status) VALUES ('r','m','u','SENT');`)
    await assert.rejects(backupSqlite(file('source.db'),file('uploads')), {code:'ENOENT'})
    writeFileSync(file('uploads/note.bin'),media)
    db.exec("UPDATE messages SET media_url='/uploads/legacy.bin' WHERE id='m'")
    await assert.rejects(backupSqlite(file('source.db'),file('uploads')), {code:'ENOENT'})
    db.exec("UPDATE messages SET media_url='/uploads/note.bin' WHERE id='m'")
    process.env.TWINE_BACKUP_WORK=file('uploads')
    await assert.rejects(backupSqlite(file('source.db'),file('uploads')),/Overlapping/)
    process.env.TWINE_BACKUP_WORK=root
    assert.deepEqual(await backupIfDue(file('source.db'),file('uploads')),{ok:true,created:true})
    assert.deepEqual(await backupIfDue(file('source.db'),file('uploads')),{ok:true,created:false})
    const completed=JSON.parse(run('snapshots','--tag','twine-sqlite','--json').toString())
    assert.equal(completed.length,1)
    id=completed[0].id
    assert.equal(readdirSync(root).some(name=>name.startsWith('twine-readback-')),false)
    console.log('PASS scheduled readback verified once and duplicate run skipped')
    db.exec("UPDATE messages SET content_text='later' WHERE id='m'")
    writeFileSync(file('uploads/note.bin'),'later')
  } finally { db.close() }
  assert.ok(latest('twine-sqlite',24)>=0)
  monitor(true)
  assert.equal(readdirSync(root).some(name=>name.startsWith('twine-verify-')),false)
  assert.throws(()=>verifyLatestSqlite(0.000001),/stale/)
  console.log('PASS automatic latest restore, age check and temporary cleanup')
  assert.throws(()=>latest('twine-sqlite',0.000001),/stale/)
  run('check','--read-data')
  const started=performance.now()
  restore(id,file('restored'),'twine-sqlite')
  const copy=new DatabaseSync(file('restored/data.db'),{readOnly:true})
  try {
    assert.equal(copy.prepare("SELECT count(*) AS n FROM messages").get().n,2)
    assert.equal(copy.prepare("SELECT endpoint FROM push_subscriptions WHERE user_id='u'").get().endpoint,'https://example.invalid/push')
    const transfer = copy.prepare(`SELECT next_batch_seq, hex(envelope) AS bytes FROM history_transfer_auth
      JOIN history_transfer_sessions USING(transfer_id) JOIN history_transfer_batches USING(transfer_id)
      WHERE transfer_id='t' AND batch_seq=0`).get()
    assert.equal(transfer.next_batch_seq,1)
    assert.equal(transfer.bytes,'00FF0180')
    assert.equal(copy.prepare("SELECT ciphertext_payload FROM messages WHERE id='sealed'").get().ciphertext_payload,'AQID')
    assert.equal(copy.prepare("SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'first'").get().message_id,'m')
    assert.equal(copy.prepare("SELECT status FROM message_receipts WHERE message_id='m'").get().status,'SENT')
    assert.equal(copy.prepare("SELECT media_url FROM messages WHERE content_text='first'").get().media_url,'/uploads/note.bin')
  } finally { copy.close() }
  assert.deepEqual(readFileSync(file('restored/uploads/note.bin')),media)
  console.log('PASS encrypted SQLite WAL and upload restore in',Math.round(performance.now()-started),'ms')
  assert.throws(()=>restore(id,file('restored'),'twine-sqlite'),{code:'EEXIST'})
  const originalKey=readFileSync(file('key'))
  writeFileSync(file('key'),randomBytes(32).toString('hex'))
  assert.throws(()=>restore(id,file('wrong-key'),'twine-sqlite'),/Restic snapshots failed/)
  monitor(false)
  console.log('PASS missing uploads, missed backups, stale backups, overwrite and wrong key rejected')
  writeFileSync(file('key'),originalKey)
  // Damage only disposable packs. A valid snapshot listing cannot establish
  // that all of the data needed to restore still exists.
  const packs=readdirSync(file('repo/data'),{recursive:true,withFileTypes:true}).filter(item=>item.isFile())
  assert.ok(packs.length)
  for (const pack of packs) {
    // Restic can create read-only packs. Only make the isolated fixture writable.
    const target=join(pack.parentPath,pack.name)
    chmodSync(target,0o600)
    writeFileSync(target,'broken')
  }
  assert.ok(latest('twine-sqlite',24)>=0)
  monitor(false)
  assert.equal(readdirSync(root).some(name=>name.startsWith('twine-verify-')),false)
  assert.throws(()=>restore(id,file('damaged'),'twine-sqlite'),/Restic restore failed/)
  assert.equal(existsSync(file('damaged')),false)
  assert.deepEqual(readFileSync(file('restored/uploads/note.bin')),media)
  console.log('PASS damaged archive rejected and incomplete restore removed')
} finally { rmSync(root,{recursive:true,force:true,maxRetries:3}) }
