// Synthetic rehearsal only. No external database path or server is accepted by the CLI.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { backup, DatabaseSync } from 'node:sqlite'
import pg from 'pg'
import { tableDigest } from './integrity.mjs'
import { submissionId, writePostgresMessage } from '../../backend/src/db/messageWrites.ts'

const quote = pg.escapeIdentifier
const {WebSocket} = createRequire(new URL('../../backend/package.json',import.meta.url))('ws')

// Keep the receiver alive outside the gateway. Terminate only the child we
// started, after observing both the actual frame and the receipt boundary.
async function interruptDelivery(worker,mode,input) {
  const child = fork(worker,[mode],{stdio:['pipe','inherit','inherit','ipc'],windowsHide:true})
  const exited = once(child,'exit')
  let socket
  try {
    const signal = AbortSignal.timeout(20000)
    const ready = once(child,'message',{signal})
    child.stdin.end(input)
    const [{port,token}] = await ready
    const boundary = once(child,'message',{signal})
    socket = new WebSocket('ws://127.0.0.1:'+port+'/ws')
    const received = new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(Error('No replay frame before deadline')),{once:true})
      socket.on('error',reject)
      socket.on('message',raw=>{
        const frame=JSON.parse(raw.toString())
        if (frame.type==='chat:new_message') resolve(frame.payload.message)
      })
    })
    await once(socket,'open',{signal})
    socket.send(JSON.stringify({type:'auth:handshake',timestamp:Date.now(),payload:{token}}))
    const [message,[state]] = await Promise.all([received,boundary])
    assert.equal(message.id,JSON.parse(input).message.id)
    assert.equal(message.ciphertext_payload,'BAUG')
    assert.deepEqual(state,{pending:true,receipts:mode==='before-receipt'?0:1})
    assert.ok(child.kill('SIGKILL'))
    await exited
    console.log('PASS received original ciphertext and interrupted gateway',mode)
  } finally {
    socket?.terminate()
    if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')
    await exited
  }
}
function sqliteRows(db, tables) {
  return tables.map(({name}) => {
    const ordinal = name === 'messages' ? ', CAST(rowid AS TEXT) AS rowid' : ''
    const rows = db.prepare('SELECT *' + ordinal + ' FROM ' + quote(name)).all()
    for (const row of rows) {
      if (name === 'history_transfer_batches') row.id = String(row.id)
      for (const [key,value] of Object.entries(row)) {
        if (value instanceof Uint8Array) row[key] = Buffer.from(value)
      }
    }
    return {name,rows}
  })
}

async function pgRows(client, tables) {
  const snapshot = []
  for (const {name} of tables) {
    const result = await client.query('SELECT * FROM ' + quote(name))
    snapshot.push({name,rows:result.rows})
  }
  return snapshot
}

function reconcile(actual, expected) {
  assert.equal(actual.length, expected.length)
  for (const [i,{name,rows}] of expected.entries()) {
    assert.equal(actual[i].name,name)
    assert.deepEqual(tableDigest(actual[i].rows),tableDigest(rows),'Divergence in ' + name)
  }
}

// Build changes from the frozen source and the last verified common snapshot.
// A destination that has diverged must be rejected before any writes.
function plan(base, current, tables) {
  const removes = [], writes = []
  for (const [i,{name,keys}] of tables.entries()) {
    const index = rows => {
      const map = new Map()
      for (const row of rows) {
        const key = JSON.stringify(keys.map(k => row[k]))
        assert.ok(keys.length && keys.every(k => row[k] != null) && !map.has(key), 'Invalid key in ' + name)
        map.set(key,row)
      }
      return map
    }
    const before = index(base[i].rows), after = index(current[i].rows)
    for (const [id,row] of before) {
      if (!after.has(id)) removes.push({name,keys,row,kind:'delete'})
    }
    for (const [id,row] of after) {
      const prior = before.get(id)
      if (!prior || tableDigest([prior]).sha256 !== tableDigest([row]).sha256) {
        writes.push({name,keys,row,kind:prior ? 'update' : 'insert'})
      }
    }
  }
  return [...removes.reverse(),...writes]
}

async function apply(changes, target, postgres) {
  for (const {name,keys,row,kind} of changes) {
    const values = []
    function bind(key) {
      values.push(row[key])
      return postgres ? '$' + values.length : '?'
    }
    const cols = Object.keys(row)
    const where = () => keys.map(k => quote(k) + '=' + bind(k)).join(' AND ')
    const table = quote(name)
    let sql
    if (kind === 'delete') sql = 'DELETE FROM ' + table + ' WHERE ' + where()
    else if (kind === 'insert') {
      sql = 'INSERT INTO ' + table + ' (' + cols.map(quote) + ') VALUES (' + cols.map(bind) + ')'
    } else {
      const assignments = cols.filter(k => !keys.includes(k)).map(k => quote(k) + '=' + bind(k))
      sql = 'UPDATE ' + table + ' SET ' + assignments.join(',') + ' WHERE ' + where()
    }
    const affected = postgres ? (await target.query(sql,values)).rowCount : target.prepare(sql).run(...values).changes
    assert.equal(affected,1,'Unexpected change count in ' + name)
  }
}

export async function rehearseCutover(source,path,catalog,client,peer,writer) {
  const deliveryId = 'replay_'+randomUUID()
  const request_id='11111111-2222-4333-8444-555555555555'
  const message = {id:submissionId('v','delta','delta-temp',request_id),chatId:'delta',senderId:'v',receiptId:'delta-sent',
    type:'TEXT',content:null,ciphertext:'BAUG',replyTo:'before-switch'}
  const delivery = {id:deliveryId,recipientId:'u',tempId:'delta-temp',
    frame:{type:'chat:new_message',timestamp:Date.now(),payload:{message_id:message.id}}}
  await backup(source,path)
  const db = new DatabaseSync(path)
  const rival = new DatabaseSync(path)
  try {
    // Rehearsal-only extensions on the disposable rollback file. Production
    // SQLite does not yet consume the retry or membership metadata.
    db.exec(`ALTER TABLE outbox_queue ADD COLUMN membership_id TEXT;
      CREATE TABLE message_write_keys (
        message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL
      )`)
    const tables = [...catalog,{name:'message_write_keys'}].map(({name}) => ({
      name, keys:db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').all(name).map(c=>c.name),
    }))
    const initial = sqliteRows(db,tables)
    reconcile(await pgRows(client,tables),initial)
    db.exec(`INSERT INTO chats(id,updated_at) VALUES ('delta','2000-01-01');
      INSERT INTO chat_members(id,chat_id,user_id) VALUES ('delta-u','delta','u'),('delta-v','delta','v');
      INSERT INTO messages(id,chat_id,sender_id,ciphertext_payload) VALUES ('before-switch','delta','u','AQID');
      UPDATE chat_drafts SET content_text='edited before freeze' WHERE user_id='u' AND chat_id='c';
      DELETE FROM scheduled_messages WHERE id='later';
      BEGIN IMMEDIATE`)
    rival.exec('PRAGMA busy_timeout=0')
    assert.throws(()=>rival.exec('BEGIN IMMEDIATE'),/database is locked/)
    const frozen = sqliteRows(db,tables)
    const forward = plan(initial,frozen,tables)
    assert.equal(forward.length,6)
    const lock = 'LOCK TABLE ' + tables.map(t=>quote(t.name)).join(',') +
      ' IN SHARE ROW EXCLUSIVE MODE'
    await client.query('BEGIN')
    await client.query(lock)
    await client.query('SAVEPOINT conflict')
    await client.query("UPDATE users SET display_name='unexpected change' WHERE id='u'")
    const drifted = await pgRows(client,tables)
    assert.throws(()=>reconcile(drifted,initial),/Divergence in users/)
    await client.query('ROLLBACK TO conflict')
    reconcile(await pgRows(client,tables),initial)
    await apply(forward,client,true)
    reconcile(await pgRows(client,tables),frozen)
    const next = BigInt((await client.query('SELECT max(rowid) AS n FROM messages')).rows[0].n)+1n
    await client.query('ALTER TABLE messages ALTER COLUMN rowid RESTART WITH ' + next)
    await client.query('COMMIT')
    console.log('PASS SQLite write freeze, divergence rejection and six final changes')

    assert.equal(await writePostgresMessage(writer,message,[delivery]),'committed')
    assert.equal(await writePostgresMessage(writer,message,[delivery]),'duplicate')
    await client.query(`BEGIN;
      UPDATE messages SET ciphertext_payload='BwgJ',is_edited=1 WHERE id='before-switch';
      INSERT INTO message_receipts(id,message_id,user_id,status) VALUES ('delta-read','before-switch','v','READ');
      UPDATE chat_drafts SET content_text='after switch' WHERE user_id='u' AND chat_id='c';
      DELETE FROM message_reactions WHERE id='react';
      COMMIT`)
    await client.query('BEGIN')
    await client.query(lock)
    await peer.query("SET lock_timeout='250ms'")
    await assert.rejects(peer.query("UPDATE messages SET is_deleted=1 WHERE id=$1",[message.id]),{code:'55P03'})
    const rollback = await pgRows(client,tables)
    const reverse = plan(frozen,rollback,tables)
    assert.equal(reverse.length,9)
    reconcile(sqliteRows(db,tables),frozen)
    db.exec('SAVEPOINT interrupted')
    await apply(reverse.slice(0,2),db,false)
    db.exec('ROLLBACK TO interrupted; RELEASE interrupted')
    reconcile(sqliteRows(db,tables),frozen)
    await apply(reverse,db,false)
    reconcile(sqliteRows(db,tables),rollback)
    assert.equal(plan(rollback,sqliteRows(db,tables),tables).length,0)
    // SQLite checks the membership captured at enqueue time inside the JSON.
    // Do not substitute a current membership: the user may have left and rejoined.
    const adapted = db.prepare(`UPDATE outbox_queue
      SET payload_json=json_set(payload_json,'$.membership',membership_id)
      WHERE id GLOB 'replay_*' AND status='PENDING' AND membership_id IS NOT NULL
        AND json_type(payload_json,'$.membership') IS NULL`).run()
    assert.equal(adapted.changes,1)
    const transferred = rollback.find(t=>t.name==='outbox_queue').rows.find(row=>row.id===delivery.id)
    transferred.payload_json = JSON.stringify({...delivery.frame,membership:transferred.membership_id})
    reconcile(sqliteRows(db,tables),rollback)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    db.exec('COMMIT')
    reconcile(sqliteRows(rival,tables),rollback)
    assert.equal(rival.prepare("SELECT count(*) n FROM message_write_keys WHERE message_id=?").get(message.id).n,1)
    const queued = rival.prepare("SELECT membership_id,payload_json FROM outbox_queue WHERE id=?").get(delivery.id)
    assert.equal(queued.membership_id,'delta-u')
    assert.deepEqual(JSON.parse(queued.payload_json),{...delivery.frame,membership:'delta-u'})
    await client.query('COMMIT')
    const resumed = rival.prepare("INSERT INTO messages(id,chat_id,sender_id) VALUES ('resumed','delta','u')").run()
    assert.equal(BigInt(resumed.lastInsertRowid),next+1n)
    console.log('PASS PostgreSQL write freeze, interrupted rollback, nine recovered changes and SQLite resume')
    console.log('PASS duplicate send suppressed, retry fingerprint and queued recipient membership preserved')
    await backup(rival,path+'.rejoined')
  } finally {
    rival.close()
    db.close()
  }
  const worker = fileURLToPath(new URL('./restart-replay.mjs',import.meta.url))
  for (const mode of ['rejoined','before-receipt','after-receipt','recover','restart']) {
    const input=JSON.stringify({path:mode==='rejoined'?path+'.rejoined':path,id:deliveryId,message,delivery,request_id})
    if (mode.endsWith('-receipt')) {
      await interruptDelivery(worker,mode,input)
      continue
    }
    execFileSync(process.execPath,[worker,mode],{
      input,
      stdio:['pipe','inherit','inherit'],timeout:30000,windowsHide:true,
    })
  }
}
