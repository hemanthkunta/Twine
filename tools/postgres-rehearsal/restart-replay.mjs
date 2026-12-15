// Each invocation boots the compiled SQLite gateway in a separate process.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire } from 'node:module'

const {WebSocket} = createRequire(new URL('../../backend/package.json',import.meta.url))('ws')
const mode = process.argv[2]
assert.ok(['rejoined','before-receipt','after-receipt','recover','restart'].includes(mode))
const {path,id,message,delivery,request_id} = JSON.parse(readFileSync(0,'utf8'))
const file = realpathSync(path)
assert.match(relative(realpathSync(tmpdir()),file),/^twine-pg-[\w-]+[\\/]cutover\.db(?:\.rejoined)?$/)
assert.equal(file.endsWith('.rejoined'),mode==='rejoined')
Object.assign(process.env,{
  NODE_ENV:'test', DB_PATH:file, UPLOADS_DIR:join(dirname(file),'uploads'),
  JWT_SECRET:randomBytes(32).toString('hex'), SEED_DEMO_USERS:'false', DROP_LEGACY_TABLES:'0',
  WS_OFFLINE_REPLAY:'1', REDIS_HOST:'127.0.0.1', REDIS_PORT:'1', EMAIL_PROVIDER:'test', SMS_PROVIDER:'test',
})
delete process.env.GATEWAY_CLUSTER_NAMESPACE
const {db,initDatabase} = await import('../../backend/dist/db/index.js')
const {AuthService} = await import('../../backend/dist/services/auth.service.js')
const {MessageService} = await import('../../backend/dist/services/message.service.js')
const {reconcileSqliteRetry} = await import('../../backend/dist/db/messageWrites.js')
const {setupWebSocketGateway} = await import('../../backend/dist/ws/gateway.js')
const {replayPending} = await import('../../backend/dist/ws/replay.js')
const server = createServer()
let gateway, socket
async function until(check,label) {
  const deadline = Date.now()+8000
  while (!check()) {
    if (Date.now()>deadline) throw Error('Timeout waiting for '+label)
    await delay(15)
  }
}
try {
  initDatabase()
  const pending = () => db.prepare("SELECT 1 FROM outbox_queue WHERE id=? AND status='PENDING'").get(id)
  const receipts = () => db.prepare(`SELECT user_id FROM message_receipts
    WHERE message_id=? AND status='DELIVERED'`).all(message.id).map(r=>r.user_id)
  assert.equal(Boolean(pending()),mode!=='restart')
  assert.deepEqual(receipts(),['recover','restart'].includes(mode)?['u']:[])
  const current = () => db.prepare('SELECT count(*) n FROM messages WHERE id=?').get(message.id).n
  assert.equal(reconcileSqliteRetry(db,message,[delivery]),'duplicate')
  assert.throws(()=>reconcileSqliteRetry(db,{...message,ciphertext:'changed'},[delivery]),/different write/)
  assert.throws(()=>reconcileSqliteRetry(db,message,[{...delivery,recipientId:'other'}]),/different write/)
  assert.throws(()=>reconcileSqliteRetry(db,message,[{...delivery,frame:{...delivery.frame,timestamp:0}}]),/different write/)
  assert.equal(reconcileSqliteRetry(db,{...message,id:'unknown'},[]),'unresolved')
  assert.equal(reconcileSqliteRetry(db,{...message,id:'before-switch'},[]),'unresolved')
  assert.equal(current(),1)
  if (mode.endsWith('-receipt')) {
    const persist = MessageService.updateReceipt.bind(MessageService)
    MessageService.updateReceipt = (...args)=>{
      if (args[0]!==message.id || args[1]!=='u' || args[2]!=='DELIVERED') return persist(...args)
      if (mode==='after-receipt') persist(...args)
      process.send({pending:Boolean(pending()),receipts:receipts().length})
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25000)
      throw Error('Parent failed to stop the gateway at the receipt boundary')
    }
  }
  if (mode==='rejoined') {
    db.exec(`DELETE FROM chat_members WHERE id='delta-u';
      INSERT INTO chat_members(id,chat_id,user_id) VALUES('new-delta-u','delta','u')`)
    assert.ok(pending())
  }
  gateway=setupWebSocketGateway(server)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const {token}=AuthService.demoLogin('u')
  if (mode.endsWith('-receipt')) {
    process.send({port:server.address().port,token})
    await delay(30000)
    throw Error('Crash scenario timed out')
  }
  const frames=[]
  socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/ws')
  socket.on('message',raw=>frames.push(JSON.parse(raw.toString())))
  await once(socket,'open')
  socket.send(JSON.stringify({type:'auth:handshake',timestamp:Date.now(),payload:{token}}))
  await until(()=>frames.some(f=>f.type==='auth:ack'),'handshake')
  await until(()=>!pending(),'queue drain')
  await replayPending('u')
  // A pong comes after all preceding server frames on this connection.
  const pong=once(socket,'pong')
  socket.ping()
  await pong
  const messages=frames.filter(f=>f.type==='chat:new_message').map(f=>f.payload.message)
  assert.deepEqual(messages,[])
  assert.deepEqual(receipts(),mode==='rejoined'?[]:['u'])
  assert.ok(db.prepare("SELECT 1 FROM message_write_keys WHERE message_id=?").get(message.id))
  assert.equal(reconcileSqliteRetry(db,message,[delivery]),'duplicate')
  assert.equal(current(),1)
  assert.equal(Boolean(pending()),false)
  console.log('PASS SQLite gateway',mode,'messages',messages.length,'delivery receipts',receipts().length)
  if (mode==='restart') {
    const sender=new WebSocket(socket.url)
    const replies=[]
    sender.on('message',raw=>replies.push(JSON.parse(raw.toString())))
    await once(sender,'open')
    const send=(type,payload)=>sender.send(JSON.stringify({type,payload,timestamp:Date.now()}))
    send('auth:handshake',{token:AuthService.demoLogin('v').token})
    await until(()=>replies.some(f=>f.type==='auth:ack'),'sender handshake')
    const status=()=>send('chat:send_status',{chat_id:message.chatId,temp_id:delivery.tempId,request_id})
    status()
    await until(()=>replies.some(f=>f.type==='chat:message_ack'),'recovered acknowledgement')
    const ack=replies.find(f=>f.type==='chat:message_ack').payload
    assert.equal(ack.message_id,message.id)
    assert.equal(ack.status,'DELIVERED')
    assert.equal(ack.reconciled,true)
    // A hard delete cascades to the retry ledger. An old retry must never
    // recreate either the message or its delivery when that evidence is gone.
    db.transaction(conn=>{
      conn.prepare('DELETE FROM messages WHERE id=?').run(message.id)
      assert.equal(reconcileSqliteRetry(conn,message,[delivery]),'unresolved')
      assert.equal(conn.prepare('SELECT count(*) AS n FROM messages WHERE id=?').get(message.id).n,0)
      assert.equal(conn.prepare('SELECT count(*) AS n FROM outbox_queue WHERE id=?').get(id).n,0)
    },true)
    status()
    await until(()=>replies.some(f=>f.type==='chat:send_unconfirmed'),'unconfirmed deleted send')
    assert.equal(current(),0)
    assert.equal(Boolean(pending()),false)
    sender.terminate()
    console.log('PASS sender recovered original delivery after rollback and deletion stayed unconfirmed')
    console.log('PASS exact retry recognized, changed writes rejected, missing and deleted writes not resent')
  }
} catch (error) {
  console.error(error)
  process.exitCode=1
} finally {
  socket?.terminate()
  for (const client of gateway?.clients ?? []) client.terminate()
  gateway?.close()
  server.close()
  db.close()
}
process.exit(process.exitCode ?? 0)
