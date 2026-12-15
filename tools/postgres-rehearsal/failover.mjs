import assert from 'node:assert/strict'
import { once } from 'node:events'
import { cpSync, existsSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import pg from 'pg'
import { writePostgresMessage } from '../../backend/src/db/messageWrites.ts'

async function waitFor(check, label) {
  const deadline = Date.now() + 15000
  while (!await check()) {
    if (Date.now() >= deadline) throw Error('Timeout waiting for ' + label)
    await pause(100)
  }
}

export async function rehearseFailover({root,backup,data,run,port,password}) {
  const host = '127.0.0.1'
  const standby = join(root,'standby')
  cpSync(backup,standby,{recursive:true})
  writeFileSync(join(standby,'standby.signal'),'')
  writeFileSync(join(standby,'postgresql.auto.conf'),
    `primary_conninfo = 'host=${host} port=${port} user=twine password=${password} sslmode=disable application_name=twine_standby'\n`,
    {mode:0o600})
  const probe = createServer().listen(0,host)
  await once(probe,'listening')
  const replicaPort = probe.address().port
  // The pool keeps one endpoint. Only new TCP connections change destination.
  let target = port
  const sockets = new Set()
  const endpoint = createServer(socket=>{
    const upstream = createConnection({host,port:target})
    for (const s of [socket,upstream]) {
      sockets.add(s)
      s.on('error',()=>s.destroy())
      s.on('close',()=>{ sockets.delete(s); upstream.destroy(); socket.destroy() })
    }
    socket.pipe(upstream).pipe(socket)
  }).listen(0,host)
  await once(endpoint,'listening')
  await new Promise(resolve=>probe.close(resolve))
  const options = {host,user:'twine',password,database:'recovered',ssl:false,connectionTimeoutMillis:4000}
  const pool = new pg.Pool({...options,port:endpoint.address().port,max:3,idleTimeoutMillis:0})
  const replica = new pg.Client({...options,port:replicaPort})
  const ctl = (...args)=>run('pg_ctl',['-D',standby,'-w',...args])
  let unfinished
  try {
    process.env.NODE_ENV='test'
    delete process.env.GATEWAY_CLUSTER_NAMESPACE
    const gateway = await import('../../backend/dist/db/gatewayStore.js')
    gateway.installRehearsalStore(pool)
    const store = gateway.gatewayStore
    ctl('-l',join(root,'replica.log'),'-o',`-h ${host} -p ${replicaPort}`,'start')
    await replica.connect()
    assert.equal((await replica.query('SELECT pg_is_in_recovery() AS standby')).rows[0].standby,true)
    await waitFor(async()=> (await pool.query(
      "SELECT 1 FROM pg_stat_replication WHERE application_name='twine_standby' AND state='streaming'"
    )).rowCount===1,'streaming replica')
    await assert.rejects(replica.query("UPDATE chats SET title='read only' WHERE id='c'"),{code:'25006'})
    await pool.query("INSERT INTO users(id,display_name) VALUES ('fo-peer','Replica peer')")
    await pool.query("INSERT INTO chats(id,type) VALUES ('fo-chat','DIRECT')")
    await pool.query("INSERT INTO chat_members(id,chat_id,user_id) VALUES ('fo-member','fo-chat','fo-peer'),('fo-owner','fo-chat','u')")
    const message={id:'fo-send',senderId:'u',chatId:'fo-chat',type:'TEXT',content:null,ciphertext:'AQ==',receiptId:'fo-receipt'}
    const delivery={id:'replay_fo',recipientId:'fo-peer',tempId:'temp_fo',
      frame:{type:'chat:new_message',timestamp:Date.now(),payload:{message_id:message.id}}}
    unfinished=await pool.connect()
    unfinished.on('error',()=>{})
    await unfinished.query('BEGIN')
    await unfinished.query(`INSERT INTO messages(id,chat_id,sender_id,ciphertext_payload)
      VALUES ('fo-incomplete','fo-chat','u','Ag==')`)
    let failoverStarted, idleDropped=false
    const interrupted={
      query:pool.query.bind(pool),
      async connect() {
        const client=await pool.connect()
        await pool.query('SELECT 1')
        pool.once('error',()=>{ idleDropped=true })
        client.on('error',()=>{}) // expected disconnect when the old primary stops
        return {
          release:discard=>client.release(discard),
          async query(sql,values) {
            const result=await client.query(sql,values)
            if (sql!=='COMMIT') return result
            // Simulate a lost commit response at the driver boundary. Never
            // promote until the exact commit is replayed and the old writer is down.
            const {lsn}=(await client.query('SELECT pg_current_wal_flush_lsn() AS lsn')).rows[0]
            await waitFor(async()=> (await replica.query(
              'SELECT pg_last_wal_replay_lsn() >= $1::pg_lsn AS ready',[lsn])).rows[0].ready,'commit replay')
            console.log('PASS streaming standby rejected writes and replayed the message transaction')
            const start=performance.now()
            run('pg_ctl',['-D',data,'-m','immediate','-w','stop'])
            assert.ok(!existsSync(join(data,'postmaster.pid')))
            ctl('promote')
            assert.equal((await replica.query('SELECT pg_is_in_recovery() AS standby')).rows[0].standby,false)
            target=replicaPort
            await waitFor(()=>idleDropped,'old idle connection eviction')
            failoverStarted=start
            throw Error('Commit response lost during failover')
          },
        }
      },
    }
    assert.equal(await writePostgresMessage(interrupted,message,[delivery]),'reconciled')
    assert.ok(Number.isFinite(failoverStarted))
    assert.equal((await pool.query('SELECT inet_server_port() AS port')).rows[0].port,replicaPort)
    console.log('PASS original pool reconciled on promoted primary in',Math.round(performance.now()-failoverStarted),'ms')
    assert.equal(await writePostgresMessage(pool,message,[delivery]),'duplicate')
    await assert.rejects(writePostgresMessage(pool,{...message,ciphertext:'Ag=='},[delivery]),/different write/)
    const rows=await pool.query(`SELECT m.ciphertext_payload,q.payload_json,q.status FROM messages m
      JOIN message_receipts r ON r.message_id=m.id JOIN outbox_queue q ON q.message_id=m.id
      WHERE m.id=$1 AND r.status='SENT' AND q.recipient_user_id='fo-peer'`,[message.id])
    assert.deepEqual(rows.rows,[{ciphertext_payload:message.ciphertext,payload_json:JSON.stringify(delivery.frame),status:'PENDING'}])
    assert.equal(await store.load('fo-incomplete'),undefined)
    assert.equal(await store.pending(delivery.recipientId),1)
    assert.equal((await store.next(delivery.recipientId)).id,delivery.id)
    assert.equal(await store.eligible(delivery.id,delivery.recipientId),'fo-member')
    assert.equal((await store.load(message.id)).ciphertext_payload,message.ciphertext)
    await store.delivered(message.id,delivery.recipientId)
    await store.delivered(message.id,delivery.recipientId)
    assert.equal(await store.eligible(delivery.id,delivery.recipientId),undefined)
    await store.remove(delivery.id)
    assert.equal(await writePostgresMessage(pool,message,[delivery]),'duplicate')
    assert.equal(await store.pending(delivery.recipientId),0)
    assert.equal((await replica.query("SELECT id FROM message_receipts WHERE message_id='fo-send' AND status='DELIVERED'")).rowCount,1)
    console.log('PASS idle connection evicted, open transaction absent, one delivery receipt and no requeue')
    await store.save({...message,id:'fo-next',receiptId:'fo-next-receipt'},new Set([delivery.recipientId]),'temp_next')
    assert.equal((await store.next(delivery.recipientId)).message_id,'fo-next')
    assert.equal((await replica.query("SELECT id FROM messages WHERE id='fo-next'")).rowCount,1)
    console.log('PASS one queued delivery, duplicate suppressed, changed retry rejected and fresh write accepted')
  } finally {
    unfinished?.release(true)
    await pool.end()
    await replica.end()
    for (const socket of sockets) socket.destroy()
    endpoint.close()
    if (existsSync(join(standby,'postmaster.pid'))) ctl('-m','fast','stop')
  }
}
