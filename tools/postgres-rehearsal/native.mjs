import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { clusterManifest, verifyCluster } from './integrity.mjs'
import { prepareImport } from './import-snapshot.mjs'

const args = process.argv.slice(2)
const browserTest = args.length === 1 && args[0] === '--browser'
const cutover = args.length === 1 && args[0] === '--cutover'
const failover = args.length === 1 && args[0] === '--failover'
const encrypted = args.length === 1 && args[0] === '--encrypted'
const project = args.length === 1 && /^--web-(chromium|firefox|webkit)$/.test(args[0]) ? args[0].slice(6) : null
const runtime = !!project || args.length === 1 && args[0] === '--runtime'
const dbModule=name=>import(runtime ? '../../backend/dist/db/'+name+'.js' : '../../backend/src/db/'+name+'.ts')
const {readMessagePage}=await dbModule('messagePage')
const {writePostgresMessage}=await dbModule('messageWrites')
const {SCHEMA_SQL,SCHEMA_MIGRATIONS}=await dbModule('schema')
const privateSchema = runtime || (args.length === 1 && args[0] === '--private')
if (args.length && !privateSchema && !browserTest && !cutover && !failover && !encrypted && (args.length !== 2 || args[0] !== '--sqlite' || !args[1])) {
  throw Error('Usage: node native.mjs [--web-chromium | --web-firefox | --web-webkit | --runtime | --private | --browser | --cutover | --failover | --encrypted | --sqlite path-to-existing.db]')
}
const inputFile = args[1]
const windows=process.platform==='win32'
const bin = windows ? fileURLToPath(new URL('./node_modules/@embedded-postgres/windows-x64/native/bin/', import.meta.url))
  : execFileSync('pg_config',['--bindir'],{encoding:'utf8'}).trim()
const run = (name, args) => execFileSync(join(bin, name + (windows ? '.exe':'')), args, {
  windowsHide: true, timeout: 60000, stdio: name === 'pg_ctl' ? 'ignore' : 'pipe'
})
console.log(run('postgres', ['--version']).toString().trim())
const host = '127.0.0.1'
const probe = createServer()
await new Promise((resolve, reject) => probe.once('error', reject).listen(0, host, resolve))
const { port } = probe.address()
await new Promise(resolve => probe.close(resolve))
const root = mkdtempSync(join(tmpdir(), 'twine-pg-'))
let data = join(root, 'data')
const password = randomBytes(32).toString('hex')
const source = new DatabaseSync(':memory:')
function start() {
  run('pg_ctl', ['-D', data, '-l', join(root, 'server.log'), '-o', `-h ${host} -p ${port}${windows?'':' -k '+root}${runtime?' -c ssl=on':''}`, '-w', 'start'])
}
function stop() {
  if (existsSync(join(data, 'postmaster.pid'))) run('pg_ctl', ['-D',data,'-m','fast','-w','stop'])
}

async function withClient(database, fn) {
  const client = new pg.Client({ host, port, database, user: 'twine', password, ssl: false, connectionTimeoutMillis: 5000 })
  try {
    await client.connect()
    await fn(client)
  } finally {
    await client.end()
  }
}

async function rehearse() {
  const pw = join(root, 'pw')
  writeFileSync(pw, password, { mode: 0o600 })
  run('initdb', ['-D', data, '-U', 'twine', '--pwfile', pw, '-A', 'scram-sha-256', '--locale=C', '-E', 'UTF8'])
  if (runtime) {
    const gitSsl = windows && process.env.ProgramFiles && join(process.env.ProgramFiles,'Git','usr','bin','openssl.exe')
    const openssl = gitSsl && existsSync(gitSsl) ? gitSsl : 'openssl'
    execFileSync(openssl,['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1',
      '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost',
      '-out','server.crt','-keyout','server.key'],{cwd:data,stdio:'ignore'})
  }
  start()
  source.exec(SCHEMA_SQL)
  for (const migration of SCHEMA_MIGRATIONS) {
    try {
      source.exec(migration)
    } catch (error) {
      if (!/^duplicate column name:/i.test(error.message)) throw error
    }
  }
  if (!inputFile) source.exec(`
    INSERT INTO users(id,display_name) VALUES ('u','Test 👋');
    INSERT INTO chats(id) VALUES ('c');
    INSERT INTO chat_members(id,chat_id,user_id) VALUES ('cm','c','u');
    INSERT INTO messages(id,chat_id,sender_id,ciphertext_payload) VALUES ('m','c','u','AQ==');
    INSERT INTO message_receipts(id,message_id,user_id) VALUES ('r','m','u');
    INSERT INTO chat_drafts(user_id,chat_id,content_text) VALUES ('u','c','test draft');
    INSERT INTO encrypted_preferences(user_id,envelope) VALUES ('u','v1:' || lower(hex(randomblob(48))));
    INSERT INTO submission_tombstones(id,expires_at) VALUES ('msg_0123456789abcdef0123456789abcdef','2099-01-01 00:00:00');
    UPDATE users SET avatar_url='private.jpg',last_seen_at='2026-01-01' WHERE id='u';
    INSERT INTO user_privacy(user_id,show_photo,show_last_seen) VALUES ('u',0,0);
    INSERT INTO devices(user_id,device_id,public_key,install_id) VALUES ('u',1,'AQ==','test');
    INSERT INTO media_upload_owners VALUES ('/uploads/fixture.bin','u');
    INSERT INTO history_transfer_auth(transfer_id,source_user_id,source_device_id,dest_user_id,dest_device_id,challenge,source_ephemeral_pubkey,expires_at)
      VALUES ('t','u',1,'u',2,randomblob(32),randomblob(32),'2099-01-01');
    INSERT INTO history_transfer_sessions(transfer_id,session_enc_key,session_auth_key) VALUES ('t',randomblob(32),randomblob(32));
    INSERT INTO history_transfer_batches(id,transfer_id,batch_seq,message_count,byte_size,envelope) VALUES (42,'t',1,1,3,x'00ff01');
  `)
  if (!inputFile) source.exec(readFileSync(new URL('./fixtures.sql', import.meta.url), 'utf8'))
  assert.deepEqual(source.prepare('PRAGMA foreign_key_check').all(), [])
  const {tables,indexes,snapshot,expected,compare,importSnapshot,external}=prepareImport(source,inputFile)
  await withClient('postgres', async admin => {
    for (const db of ['stage', 'recovered']) {
      await admin.query('CREATE DATABASE ' + db)
      if (privateSchema && db==='stage') {
        await withClient(db,async client=>{
          if (!runtime) await client.query('CREATE SCHEMA twine; REVOKE ALL ON SCHEMA twine FROM PUBLIC')
          await client.query('ALTER ROLE twine IN DATABASE stage SET search_path = twine')
        })
      }
      await withClient(db, async client => {
        const input = {version:1, tables:snapshot}
        if (!inputFile && db === 'recovered') {
          await assert.rejects(importSnapshot(client, {...input,version:2}), /Unknown migration snapshot version/)
          const damaged = structuredClone(input)
          damaged.tables.find(t => t.name === 'history_transfer_batches').rows[0].envelope[0] ^= 1
          await assert.rejects(importSnapshot(client, damaged), /history_transfer_batches count or checksum mismatch/)
          assert.equal((await client.query("SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace")).rowCount, 0)
          console.log('Damaged binary import rejected and all public relations rolled back')
        }
        if (runtime && db==='stage') {
          await client.query('CREATE ROLE twine_runtime LOGIN')
          await importSnapshot(client,input,{createPrivate:true,runtimeRole:'twine_runtime'})
          await assert.rejects(importSnapshot(client,input,{createPrivate:true}),{code:'42P06'})
          console.log('PASS refused to overwrite a populated PostgreSQL schema')
        } else await importSnapshot(client, input)
        if (privateSchema && db==='stage') {
          assert.equal((await client.query("SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace")).rowCount,0)
          assert.equal((await client.query("SELECT current_schema() AS name")).rows[0].name,'twine')
          await client.query('CREATE ROLE unrelated NOLOGIN')
          assert.equal((await client.query("SELECT has_schema_privilege('unrelated','twine','USAGE') AS allowed")).rows[0].allowed,false)
          console.log('PASS private schema import left public empty and denied unrelated role access')
        }
        const absent = randomBytes(24).toString('hex')
        await assert.rejects(client.query('INSERT INTO message_receipts(id,message_id,user_id) VALUES ($1,$2,$3)',
          [absent,absent,absent]), {code:'23503'})
        console.log(db, tables.length, 'tables,', indexes.length, 'explicit indexes, row comparisons and foreign key check passed')
        if (db === 'stage') {
          for (const item of snapshot) item.rows = (await client.query('SELECT * FROM ' + item.name)).rows
        }
      })
    }
  })
  if (project) {
    const {runWeb}=await import('./web.mjs')
    return await runWeb({project,data,host,port,withClient})
  }
  if (runtime) {
    const {checkRuntime}=await import('./runtime.mjs')
    return await checkRuntime({root,data,host,port,password,withClient,expected})
  }
  // Copy only after a clean shutdown. Restore into a different data directory.
  stop()
  const backup = join(root, 'backup')
  const manifestPath = join(root, 'cold-backup.json')
  const manifest = await clusterManifest(data)
  writeFileSync(manifestPath, JSON.stringify(manifest))
  cpSync(data, backup, {recursive:true})
  const saved = JSON.parse(readFileSync(manifestPath, 'utf8'))
  await verifyCluster(backup, saved)
  console.log('Verified stopped cluster backup:', saved.entries.length, 'file and directory entries')
  data = join(root, 'restored')
  let restoreData = () => cpSync(backup, data, {recursive:true})
  if (encrypted) {
    const {backupColdPostgres,restore,latest}=await import('../../scripts/recovery.mjs')
    // The drill never writes into a configured repository.
    for (const name of Object.keys(process.env)) if (name.startsWith('RESTIC_')) delete process.env[name]
    process.env.RESTIC_PASSWORD_FILE=join(root,'archive-key')
    process.env.RESTIC_REPOSITORY=join(root,'repo')
    writeFileSync(process.env.RESTIC_PASSWORD_FILE,randomBytes(32).toString('hex'),{mode:0o600})
    const restic=(...args)=>execFileSync(process.env.TWINE_RESTIC || 'restic',['--no-cache',...args],{windowsHide:true})
    restic('init')
    const uploads=mkdtempSync(join(root,'uploads-'))
    const media=randomBytes(16384)
    writeFileSync(join(uploads,'fixture.bin'),media)
    const id=await backupColdPostgres(backup,uploads)
    assert.ok(latest('twine-postgres-cold',24)>=0)
    restic('check','--read-data')
    const bundle=data
    data=join(bundle,'pgdata')
    restoreData=()=>{
      restore(id,bundle,'twine-postgres-cold')
      assert.deepEqual(readFileSync(join(bundle,'uploads','fixture.bin')),media)
      assert.throws(()=>restore(id,bundle,'twine-postgres-cold'),{code:'EEXIST'})
      console.log('PASS encrypted PostgreSQL and binary uploads restored together without overwrite')
    }
  }
  const restoreStarted = performance.now()
  restoreData()
  await verifyCluster(data, saved)
  start()
  for (const db of ['stage', 'recovered']) {
    await withClient(db, async client => {
      const active = (await client.query('SHOW data_directory')).rows[0].data_directory
      assert.equal(active.replaceAll('\\','/'), data.replaceAll('\\','/'))
      for (const {name,rows} of expected) {
        compare(name, (await client.query('SELECT * FROM ' + pg.escapeIdentifier(name))).rows, rows)
      }
      console.log(db, 'restored counts, SHA-256 and full row comparisons passed')
    })
  }
  console.log('Cold restore through both database comparisons:', Math.round(performance.now()-restoreStarted), 'ms')
  if (encrypted) {
    const {backupColdPostgres}=await import('../../scripts/recovery.mjs')
    await assert.rejects(backupColdPostgres(data,join(root,'restored','uploads')),/Expected stopped/)
    console.log('PASS cold backup refused running PostgreSQL')
    return
  }
  if (failover) {
    const { rehearseFailover } = await import('./failover.mjs')
    return rehearseFailover({root,backup,data,run,port,password})
  }
  if (inputFile) {
    const messages = expected.find(t => t.name === 'messages').rows
    const now = new Date().toISOString().slice(0,19).replace('T',' ')
    const visible = messages.filter(m => !m.is_deleted && (m.expires_at === null || m.expires_at > now))
    const groups = new Map()
    for (const row of visible) {
      if (!groups.has(row.chat_id)) groups.set(row.chat_id, [])
      groups.get(row.chat_id).push(row)
    }
    await withClient('recovered', async client => {
      const count = await client.query('SELECT count(*)::int AS n FROM messages WHERE is_deleted=0 AND (expires_at IS NULL OR expires_at>$1)',[now])
      assert.equal(count.rows[0].n, visible.length)
      for (const [id, rows] of groups) {
        rows.sort((a,b) => a.created_at === b.created_at ? Number(BigInt(b.rowid)-BigInt(a.rowid))
          : a.created_at < b.created_at ? 1 : -1)
        const result = await client.query(`SELECT id FROM messages WHERE chat_id=$1 AND is_deleted=0
          AND (expires_at IS NULL OR expires_at>$2) ORDER BY created_at DESC, rowid DESC`, [id,now])
        if (result.rowCount !== rows.length || rows.some((row,i) => row.id !== result.rows[i].id)) {
          throw Error('Restored message order or expiry mismatch')
        }
      }
      for (const [table, key, floor] of [['messages','rowid','0'],['history_transfer_batches','id',external.batchSequence]]) {
        const high = expected.find(t => t.name === table).rows.reduce((n,row) =>
          BigInt(row[key]) > n ? BigInt(row[key]) : n, BigInt(floor))
        const next = await client.query('SELECT nextval(pg_get_serial_sequence($1,$2)) AS n',[table,key])
        assert.equal(BigInt(next.rows[0].n),high + 1n)
      }
    })
    console.log('PASS restored expiry, ordering and sequence continuation for', visible.length, 'visible messages')
    console.log('PASS read-only SQLite file rehearsal. Temporary PostgreSQL copies will now be removed.')
    return
  }
  if (cutover) {
    const { rehearseCutover } = await import('./cutover.mjs')
    const writer = new pg.Pool({host,port,password,user:'twine',database:'recovered',ssl:false,max:1})
    try {
      await withClient('recovered', client => withClient('recovered', peer =>
        rehearseCutover(source,join(root,'cutover.db'),tables,client,peer,writer)))
    } finally {
      await writer.end()
    }
    return
  }
  if (browserTest) {
    execFileSync(process.execPath,[fileURLToPath(new URL('./browser.mjs',import.meta.url))],{
      cwd:fileURLToPath(new URL('../../',import.meta.url)),input:JSON.stringify({port,password}),
      stdio:['pipe','inherit','inherit'],timeout:120000,windowsHide:true,
    })
  }
  await withClient('stage', async client => {
    assert.deepEqual((await client.query("SELECT avatar_url,last_seen_at FROM visible_profiles WHERE id='u'")).rows,
      [{avatar_url:null,last_seen_at:null}])
    const inserted = await client.query("INSERT INTO history_transfer_batches(transfer_id,batch_seq,message_count,byte_size) VALUES ('t',2,1,3) RETURNING id")
    assert.equal(inserted.rows[0].id,'43')
    console.log('Cold restore passed including binary data, profile privacy and identity continuation')
    const seed = `
      INSERT INTO chats(id) VALUES ('burst');
      INSERT INTO chat_members(id,chat_id,user_id,cleared_at) VALUES ('viewer','burst','u','2020-01-01');
      INSERT INTO messages(id,chat_id,sender_id,created_at) VALUES ('old','burst','u','2019-01-01');
      INSERT INTO messages(id,chat_id,sender_id,expires_at) VALUES ('expired','burst','u','2001-01-01');
      WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<1000)
      INSERT INTO messages(id,chat_id,sender_id,created_at)
      SELECT 'burst-' || n,'burst','u','2025-01-01 00:00:00' FROM nums ORDER BY n;`
    source.exec(seed)
    await client.query(seed)
    let cursor = null
    const sqlite = {engine:'sqlite', all: (sql,params) => source.prepare(sql).all(...params).map(row => ({...row}))}
    const postgres = {engine:'postgres', query: client.query.bind(client)}
    const seen = new Set()
    for (let page = 0; page < 30; page++) {
      const args = ['burst', 47, {viewerId:'u',cursor}]
      const local = await readMessagePage(sqlite, ...args)
      const remote = await readMessagePage(postgres, ...args)
      assert.deepEqual(remote, local)
      for (const row of remote.rows.toReversed()) {
        assert.equal(row.id, 'burst-' + (1000-seen.size))
        seen.add(row.id)
      }
      if (!local.hasMore) break
      cursor = page % 2 ? local.nextCursor : remote.nextCursor
    }
    assert.equal(seen.size,1000)
    const large = `INSERT INTO messages(rowid,id,chat_id,sender_id,created_at) VALUES
      (9007199254740992,'large-a','burst','u','2030-01-01'),
      (9007199254740993,'large-b','burst','u','2030-01-01')`
    source.exec(large)
    await client.query(large)
    // Explicit fixture IDs bypass PostgreSQL's identity sequence. Match the
    // importer so subsequent live arrivals advance the notification cursor.
    await client.query("SELECT setval(pg_get_serial_sequence('messages','rowid'), max(rowid), true) FROM messages")
    const nextId = await client.query("SELECT nextval(pg_get_serial_sequence('messages','rowid')) AS id")
    assert.ok(BigInt(nextId.rows[0].id)>9007199254740993n)
    for (const [first,second] of [[sqlite,postgres],[postgres,sqlite]]) {
      const head = await readMessagePage(first,'burst',1,{viewerId:'u'})
      assert.equal(head.rows[0].id,'large-b')
      const next = await readMessagePage(second,'burst',1,{viewerId:'u',cursor:head.nextCursor})
      assert.equal(next.rows[0].id,'large-a')
      const invalid = Buffer.from('2030-01-01|9223372036854775808').toString('base64url')
      await assert.rejects(readMessagePage(first,'burst',1,{cursor:invalid}), /Invalid message cursor/)
    }
    console.log('Cross-engine 64-bit cursor round trips and overflow rejection passed')
    console.log('SQLite and PostgreSQL matched for 1000 same-second messages with shared cursors')
    const search = async word => (await client.query(`
      SELECT id FROM messages WHERE is_deleted=0 AND ciphertext_payload IS NULL
      AND to_tsvector('simple', coalesce(content_text,'')) @@ plainto_tsquery('simple',$1)
    `, [word])).rows
    await client.query("UPDATE messages SET content_text='invoice' WHERE id='m'")
    await client.query("INSERT INTO messages(id,chat_id,sender_id,content_text) VALUES ('plain','c','v','invoice')")
    assert.deepEqual(await search('invoice'), [{id:'plain'}])
    await client.query("UPDATE messages SET content_text='receipt' WHERE id='plain'")
    assert.deepEqual(await search('invoice'), [])
    assert.deepEqual(await search('receipt'), [{id:'plain'}])
    await client.query("UPDATE messages SET is_deleted=1 WHERE id='plain'")
    assert.deepEqual(await search('receipt'), [])
    const send = "INSERT INTO messages(id,chat_id,sender_id) VALUES ($1,'c','u')"
    await assert.rejects(client.query(send,['blocked']), /Slow mode is active/)
    await client.query("UPDATE messages SET created_at='2000-01-01 00:00:00'")
    await withClient('stage', async peer => {
      const results = await Promise.allSettled([client.query(send,['one']),peer.query(send,['two'])])
      assert.equal(results.filter(r => r.status === 'fulfilled').length,1)
      assert.match(results.find(r => r.status === 'rejected').reason.message,/Slow mode is active/)
    })
    await client.query("UPDATE chat_members SET role='ADMIN'")
    await client.query(send,['admin'])
    console.log('Plaintext search, edit/delete, concurrent slow mode and admin exemption passed')
  })
  const pool = new pg.Pool({host,port,user:'twine',password,database:'stage',ssl:false,max:2,connectionTimeoutMillis:5000})
  try {
    await pool.query("UPDATE chats SET updated_at='2000-01-01' WHERE id='c'")
    const message = {id:'rollback',chatId:'c',senderId:'u',receiptId:'r',type:'TEXT',content:null,ciphertext:'AQ=='}
    await assert.rejects(writePostgresMessage(pool,message), {code:'23505'})
    assert.equal((await pool.query("SELECT id FROM messages WHERE id='rollback'")).rowCount,0)
    assert.equal((await pool.query("SELECT updated_at FROM chats WHERE id='c'")).rows[0].updated_at,'2000-01-01')
    await Promise.all(Array.from({length:20}, (_,i) => writePostgresMessage(pool,{
      ...message,id:'pool-'+i,receiptId:'sent-'+i,
    })))
    const sent = await pool.query(`SELECT m.id FROM messages m
      JOIN message_receipts r ON r.message_id=m.id AND r.user_id=m.sender_id
      JOIN chats c ON c.id=m.chat_id WHERE m.id LIKE 'pool-%' AND r.status='SENT'
      AND m.ciphertext_payload='AQ==' AND m.content_text IS NULL AND c.updated_at <> '2000-01-01'`)
    assert.equal(sent.rowCount,20)
    const queued = {...message,id:'queued',receiptId:'queued-receipt'}
    const delivery = {id:'queued-outbox',recipientId:'v',tempId:'tmp-queued',
      frame:{type:'chat:message',timestamp:Date.now(),payload:{message_id:queued.id}}}
    async function assertNoPartialSend() {
      const result = await pool.query(`SELECT
        EXISTS(SELECT FROM messages WHERE id='queued') OR
        EXISTS(SELECT FROM message_receipts WHERE id='queued-receipt') OR
        EXISTS(SELECT FROM outbox_queue WHERE id='queued-outbox') AS partial`)
      assert.equal(result.rows[0].partial,false)
    }
    await assert.rejects(writePostgresMessage(pool,queued,[delivery,
      {...delivery,id:'ineligible',recipientId:'w'}]),/not a chat member/)
    await assertNoPartialSend()
    await assert.rejects(writePostgresMessage(pool,queued,[{...delivery,id:'pending'}]),{code:'23505'})
    await assertNoPartialSend()
    // Drop the response either side of a real COMMIT on a leased connection.
    let discarded = false
    const interrupted = afterCommit => ({query:pool.query.bind(pool), async connect() {
      const connection = await pool.connect()
      let closed = false
      return {
        async query(sql,values) {
          if (closed) throw new Error('connection closed')
          if (sql === 'COMMIT') {
            if (afterCommit) await connection.query(sql)
            closed = true
            connection.release(true)
            throw new Error(afterCommit ? 'lost commit response' : 'disconnected before commit')
          }
          return connection.query(sql,values)
        },
        release(discard) {
          discarded = discard
          if (!closed) connection.release(discard)
        }
      }
    }})
    await assert.rejects(writePostgresMessage(interrupted(false),queued,[delivery]),/disconnected before commit/)
    assert.equal(discarded,true)
    await assertNoPartialSend()
    assert.equal(await writePostgresMessage(interrupted(true),queued,[delivery]),'reconciled')
    assert.equal(await writePostgresMessage(pool,queued,[delivery]),'duplicate')
    await assert.rejects(writePostgresMessage(pool,{...queued,ciphertext:'changed'},[delivery]),/different write/)
    await assert.rejects(writePostgresMessage(pool,queued,[]),/different write/)
    const race = {...message,id:'race',receiptId:'race-receipt'}
    const results = await Promise.all([writePostgresMessage(pool,race),writePostgresMessage(pool,race)])
    assert.deepEqual(results.sort(),['committed','duplicate'])
    assert.equal((await pool.query("SELECT 1 FROM message_receipts WHERE message_id='race'")).rowCount,1)
    console.log('Lost commit response, conflicting payload, changed recipients and concurrent retry passed')
    const persisted = await pool.query(`SELECT q.payload_json FROM outbox_queue q
      JOIN messages m ON m.id=q.message_id JOIN message_receipts r ON r.message_id=m.id
      WHERE q.id='queued-outbox' AND q.status='PENDING' AND q.attempts=0
      AND q.recipient_user_id='v' AND m.id='queued' AND r.status='SENT'`)
    assert.equal(persisted.rowCount,1)
    assert.deepEqual(JSON.parse(persisted.rows[0].payload_json),delivery.frame)
    console.log('Outbox rollback, membership check, pre-commit disconnect and clean retry passed')
    assert.equal(pool.waitingCount,0)
    assert.equal(pool.idleCount,pool.totalCount)
    console.log('Pooled writes passed: receipt rollback, 20 concurrent sends and connection release')
    await pool.query(`
      INSERT INTO users(id,display_name) VALUES ('usr_alice_001','Alice'),('usr_bob_002','Bob');
      INSERT INTO chats(id,is_e2ee) VALUES ('chat_alice_bob_101',0);
      INSERT INTO chat_members(id,chat_id,user_id) VALUES
        ('cm_101_1','chat_alice_bob_101','usr_alice_001'),('cm_101_2','chat_alice_bob_101','usr_bob_002');
      INSERT INTO users(id,display_name) VALUES ('usr_charlie_003','Charlie');
      INSERT INTO chats(id,type,title,is_e2ee) VALUES ('mod-test','GROUP','Review',0);
      INSERT INTO chat_members(id,chat_id,user_id,role) VALUES
        ('mod-alice','mod-test','usr_alice_001','MEMBER'),('mod-bob','mod-test','usr_bob_002','ADMIN'),
        ('mod-charlie','mod-test','usr_charlie_003','OWNER');
      INSERT INTO polls(id,question) VALUES ('gateway-poll','Gateway poll?');
      INSERT INTO poll_options(id,poll_id,position,text) VALUES ('gateway-answer','gateway-poll',0,'Yes');
      INSERT INTO poll_votes(poll_id,option_id,user_id) VALUES ('gateway-poll','gateway-answer','usr_alice_001');
      INSERT INTO messages(id,chat_id,sender_id,type,media_metadata,created_at)
        VALUES ('gateway-history','chat_alice_bob_101','usr_alice_001','POLL','{"pollId":"gateway-poll"}','2020-01-01');
    `)
    execFileSync(process.execPath,[fileURLToPath(new URL('./gateway.mjs',import.meta.url))],{
      input:JSON.stringify({port,password}),stdio:['pipe','inherit','inherit'],timeout:45000,windowsHide:true,
    })
    const delivered = await pool.query(`SELECT m.content_text FROM messages m
      JOIN message_receipts r ON r.message_id=m.id AND r.status='DELIVERED'
      WHERE m.chat_id='chat_alice_bob_101' AND r.user_id='usr_bob_002'`)
    assert.deepEqual(delivered.rows.map(r=>r.content_text).sort(),
      ['after-reconnect','after-unblock','live','offline-one','offline-two','updated-before-replay'])
    assert.equal((await pool.query("SELECT 1 FROM messages WHERE content_text='remove-before-replay' AND is_deleted=1")).rowCount,1)
    assert.equal((await pool.query("SELECT user_id FROM chat_members WHERE chat_id='mod-test' AND user_id='usr_alice_001'")).rowCount,0)
    assert.deepEqual((await pool.query("SELECT user_id FROM chat_members WHERE chat_id='mod-test' AND role='OWNER'")).rows,[{user_id:'usr_bob_002'}])
    assert.equal((await pool.query("SELECT 1 FROM chat_bans WHERE chat_id='mod-test'")).rowCount,0)
    assert.equal((await pool.query("SELECT 1 FROM messages WHERE chat_id='mod-test' AND is_deleted=1")).rowCount,1)
    console.log('PostgreSQL gateway persisted six deliveries and suppressed blocked and deleted receipts')
    const sessions = await pool.query(`SELECT is_revoked,refresh_token_hash IS NULL AS cleared
      FROM user_sessions WHERE user_id='usr_bob_002'`)
    assert.deepEqual(sessions.rows,[{is_revoked:1,cleared:true},{is_revoked:1,cleared:true}])
    console.log('PostgreSQL confirmed both revoked sessions and cleared refresh hashes')
    const signIns = await pool.query(`SELECT s.device_name FROM user_sessions s JOIN users u ON u.id=s.user_id
      WHERE u.display_name='Rehearsal User' AND s.is_revoked=0 AND s.refresh_token_hash IS NOT NULL`)
    assert.deepEqual(signIns.rows.map(r=>r.device_name).sort(),
      ['OTP Login','QR linked browser','Web Browser','Web Browser','Web Browser'])
    console.log('PostgreSQL confirmed all five sign-in sessions')
    const profiles = await pool.query(`SELECT id FROM users WHERE username='updatedrehearsal'
      AND bio='Local profile check' AND phone_number='+15550102030'
      AND password_hash IS NOT NULL AND display_name='Rehearsal User'`)
    assert.equal(profiles.rowCount,1)
    console.log('PostgreSQL confirmed account registration and updated profile')
    assert.equal((await pool.query(`SELECT id FROM users WHERE username='updatedrehearsal'
      AND is_2fa_enabled=0 AND totp_secret IS NULL AND backup_codes IS NULL`)).rowCount,1)
    assert.equal((await pool.query(`SELECT s.id FROM users u JOIN user_sessions s ON s.user_id=u.id
      WHERE u.email='otp-only@example.invalid' AND u.password_hash IS NULL`)).rowCount,2)
    console.log('PostgreSQL confirmed 2FA cleanup and two sessions for one OTP-only account')
    if (process.env.TWINE_TEST_PG_GATEWAYS==='1') {
      execFileSync(process.execPath,[fileURLToPath(new URL('../../backend/dist/test/cluster_gateways.test.js',import.meta.url))],{
        input:JSON.stringify({port,password}),stdio:['pipe','inherit','inherit'],timeout:245000,windowsHide:true,
      })
      assert.equal((await pool.query(`SELECT 1 FROM devices d JOIN pre_key_bundles b USING(user_id,device_id)
        JOIN one_time_prekeys k USING(user_id,device_id) WHERE d.user_id='usr_bob_002'
        AND k.consumed_at IS NOT NULL AND d.public_key=b.identity_key`)).rowCount,1)
      console.log('PASS PostgreSQL persisted the shared device, identity and consumed prekey')
    }
    execFileSync(process.execPath,[fileURLToPath(new URL('./gateway.mjs',import.meta.url)),'--history'],{
      input:JSON.stringify({port,password}),stdio:['pipe','inherit','inherit'],timeout:60000,windowsHide:true,
    })
  } finally {
    await pool.end()
  }
}

try {
  await rehearse()
} catch (error) {
  // PostgreSQL diagnostics may include source row contents. Never log those.
  if (!inputFile) throw error
  console.error('File rehearsal failed:', error instanceof pg.DatabaseError
    ? [error.code,error.table,error.column,error.constraint].filter(Boolean).join(' ') : error.message)
  process.exitCode = 1
} finally {
  source.close()
  stop()
  if (existsSync(join(root,'standby','postmaster.pid'))) throw Error('Standby still running, retaining rehearsal directory')
  rmSync(root, {recursive:true, force:true, maxRetries:3})
}
if (runtime) process.exit(process.exitCode ?? 0)
