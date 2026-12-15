import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'

const host = '127.0.0.1'
const probe = createServer()
probe.listen(0,host)
await once(probe,'listening')
const port = probe.address().port
await new Promise(resolve=>probe.close(resolve))
const password = randomBytes(32).toString('hex')
const dir = mkdtempSync(join(tmpdir(),'twine-redis-'))
let redis
async function startRedis() {
  redis = spawn('redis-server',['test.conf'],{cwd:dir,windowsHide:true,stdio:'ignore'})
  await once(redis,'spawn')
  await pause(500)
  if (redis.exitCode !== null || redis.signalCode !== null) throw Error('Temporary Redis failed to start')
}
async function stopRedis() {
  if (!redis?.pid || redis.exitCode !== null || redis.signalCode !== null) return
  const stopped = once(redis,'exit')
  redis.kill()
  await stopped
}
try {
  writeFileSync(join(dir,'test.conf'),[
    'bind '+host,'port '+port,'save ""','appendonly no','requirepass '+password,
  ].join('\n')+'\n',{mode:0o600})
  await startRedis()
  const restart = join(dir,'restart-request')
  const suite = process.argv.includes('--gateways') ? '../../backend/dist/test/cluster_gateways.test.js' : './native.mjs'
  const test = spawn(process.execPath,[fileURLToPath(new URL(suite,import.meta.url))],{
    windowsHide:true,stdio:'inherit',
    env:{...process.env,REDIS_HOST:host,REDIS_PORT:String(port),REDIS_DB:'0',
      REDIS_PASSWORD:password,TWINE_TEST_REDIS:'1',TWINE_REDIS_RESTART:restart,
      TWINE_TEST_LOAD:process.argv.includes('--load')?'1':'0',
      TWINE_TEST_MOBILE_ACKS:process.argv.includes('--mobile-acks')?'1':'0',
      TWINE_TEST_ACKS:process.argv.includes('--acks')?'1':'0',
      TWINE_TEST_PG_GATEWAYS:process.argv.includes('--pg-gateways')?'1':'0'},
  })
  const finished = once(test,'exit')
  if (process.argv.includes('--gateways') || process.argv.includes('--pg-gateways')) {
    while (test.exitCode===null && test.signalCode===null && !existsSync(restart)) await pause(100)
    if (existsSync(restart)) {
      await stopRedis()
      writeFileSync(restart+'.stopped','stopped')
      const deadline = Date.now()+15000
      while (!existsSync(restart+'.resume') && test.exitCode===null && test.signalCode===null) {
        if (Date.now()>deadline) throw Error('Timed out waiting for the disconnected send')
        await pause(50)
      }
      await startRedis()
      writeFileSync(restart+'.done','ready')
    }
  }
  const [code] = await finished
  if (code !== 0) throw Error('PostgreSQL and Redis rehearsal failed')
  if (redis.exitCode !== null) throw Error('Temporary Redis stopped unexpectedly')
} finally {
  await stopRedis()
  rmSync(dir,{recursive:true,force:true,maxRetries:3})
}
