import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import pg from 'pg'
import {tableDigest} from './integrity.mjs'

// Called only from native.mjs with a newly initialized synthetic cluster.
export async function checkRuntime({root,data,host,port,password,withClient,expected}) {
  const secret=()=>randomBytes(32).toString('hex')
  const rolePassword=secret()
  await withClient('stage',async c=>{
    await c.query('ALTER ROLE twine_runtime PASSWORD '+pg.escapeLiteral(rolePassword))
    await c.query('CREATE DATABASE verify_restore')
  })
  for(const k of Object.keys(process.env)) if(/^(PG|RESTIC_|AZURE_|AWS_|B2_)/.test(k)) delete process.env[k]
  const env=process.env
  Object.assign(env,{
    NODE_ENV:'production',PORT:'0',TWINE_LOOPBACK_ONLY:'1',TWINE_DB_ENGINE:'postgres',
    DB_PATH:join(root,'forbidden','data.db'),UPLOADS_DIR:join(root,'uploads'),MEDIA_BACKEND:'local',
    JWT_SECRET:secret(),TURN_SHARED_SECRET:secret(),TURN_URLS:'turn:localhost:3478',
    PGHOST:host,PGPORT:String(port),PGDATABASE:'stage',PGUSER:'twine_runtime',PGPASSWORD:rolePassword,
    PGSSLMODE:'verify-full',PGSSLROOTCERT:join(data,'server.crt'),
    DB_BACKUP_DIR:'',TWINE_ENCRYPTED_BACKUPS:'1',TWINE_BACKUP_WORK:root,
    RESTIC_REPOSITORY:join(root,'repository'),RESTIC_PASSWORD_FILE:join(root,'key'),
    REDIS_HOST:'127.0.0.1',REDIS_PORT:'1',GATEWAY_CLUSTER_NAMESPACE:'',SEED_DEMO_USERS:'false',
  })
  mkdirSync(env.UPLOADS_DIR)
  writeFileSync(env.RESTIC_PASSWORD_FILE,secret(),{mode:0o600})
  const media=randomBytes(2048)
  writeFileSync(join(env.UPLOADS_DIR,'fixture.bin'),media)
  const restic=(...args)=>execFileSync(env.TWINE_RESTIC || 'restic',['--no-cache',...args],
    {encoding:'utf8',stdio:['ignore','pipe','ignore']})
  restic('init')
  const gateway=await import('../../backend/dist/db/gatewayStore.js')
  env.PGSSLMODE='disable'
  await assert.rejects(gateway.connectConfiguredStore(),/verified TLS/)
  env.PGSSLMODE='verify-full'
  env.PGUSER='twine'
  env.PGPASSWORD=password
  await assert.rejects(gateway.connectConfiguredStore(),/restricted runtime role/)
  env.PGUSER='twine_runtime'
  env.PGPASSWORD=rolePassword
  console.log('PASS refused insecure TLS and privileged runtime user')
  const {server,firstBackup}=await import('../../backend/dist/server.js')
  if(!server.listening) await new Promise(resolve=>server.once('listening',resolve))
  const url='http://127.0.0.1:'+server.address().port+'/api/'
  try {
    assert.equal((await fetch(url+'ready')).status,200)
    assert.equal((await fetch(url+'auth/demo-users')).status,403)
    const database=await import('../../backend/dist/db/index.js')
    assert.equal(database.sqliteAttempts,0)
    assert.equal(existsSync(env.DB_PATH),false)
    console.log('PASS compiled production startup, readiness and demo rejection without SQLite')
    const tag='twine-postgres-managed'
    assert.equal(await firstBackup,true,'Scheduled backup worker failed')
    const id=JSON.parse(restic('snapshots','--json','--tag',tag))[0]?.id
    assert.ok(id,'Missing verified scheduled backup')
    const {restore,backupIfDue}=await import('../../scripts/recovery.mjs')
    assert.equal((await backupIfDue(null,env.UPLOADS_DIR,true)).created,false)
    const target=join(root,'copy')
    restore(id,target,tag)
    assert.deepEqual(readFileSync(join(target,'uploads','fixture.bin')),media)
    execFileSync('pg_restore',['--no-password','--single-transaction','--no-owner','--no-privileges',
      '-d','verify_restore',join(target,'twine.dump')],{env:{...env,PGUSER:'twine',PGPASSWORD:password}})
    await withClient('verify_restore',async c=>{
      for(const {name} of expected) {
        const sql='SELECT * FROM twine.'+pg.escapeIdentifier(name)
        const restored=tableDigest((await c.query(sql)).rows)
        await withClient('stage',async db=>assert.deepEqual(restored,tableDigest((await db.query(sql)).rows),name))
      }
    })
    console.log('PASS scheduled encrypted dump, duplicate suppression, media and all application tables restored')
  } finally {
    server.closeAllConnections()
    server.close()
    await gateway.gatewayStore.close()
  }
}
