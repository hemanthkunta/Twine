// Run after building backend. This drill uses only a new local repository.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const work = mkdtempSync(join(tmpdir(),'twine-startup-'));
const env = {...process.env};
for (const name of Object.keys(env)) if (name.startsWith('RESTIC_')) delete env[name];
Object.assign(env,{
  NODE_ENV:'test', PORT:'0', REDIS_HOST:'127.0.0.1', REDIS_PORT:'1',
  DB_PATH:join(work,'source.db'), UPLOADS_DIR:join(work,'uploads'), MEDIA_BACKEND:'local',
  DB_BACKUP_DIR:'', GATEWAY_CLUSTER_NAMESPACE:'', TWINE_ENCRYPTED_BACKUPS:'1',
  TWINE_BACKUP_WORK:work, RESTIC_REPOSITORY:join(work,'repository'),
  RESTIC_PASSWORD_FILE:join(work,'key'), EMAIL_PROVIDER:'test', SMS_PROVIDER:'test',
});
const restic = (...args) => execFileSync(env.TWINE_RESTIC || 'restic',['--no-cache',...args],
    {env,windowsHide:true,stdio:'pipe',encoding:'utf8'});
let server;
try {
  mkdirSync(env.UPLOADS_DIR);
  writeFileSync(join(env.UPLOADS_DIR,'fixture.bin'),randomBytes(8192));
  writeFileSync(env.RESTIC_PASSWORD_FILE,randomBytes(32).toString('hex'),{mode:0o600});
  restic('init');
  server = spawn(process.execPath,[fileURLToPath(new URL('../backend/dist/server.js',import.meta.url))],
    {env,cwd:work,windowsHide:true,stdio:['ignore','pipe','pipe']});
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Timed out waiting for backup')),180000);
    const finish=error=>{clearTimeout(timeout); error ? reject(error) : resolve()};
    server.once('error',finish);
    server.once('exit',()=>finish(Error('Server exited before backup')));
    let log='';
    for (const stream of [server.stdout,server.stderr]) stream.on('data',chunk=>{
      log=(log+chunk).slice(-8192);
      if (log.includes('Encrypted backup check failed')) finish(Error('Backup worker failed'));
      if (log.includes('Encrypted backup restored and verified')) finish();
    });
  });
  const snapshots=JSON.parse(restic('snapshots','--json','--tag','twine-sqlite'));
  assert.equal(snapshots.length,1);
  console.log('PASS compiled server launched encrypted backup worker and published a verified snapshot');
} finally {
  if (server?.pid && server.exitCode===null && server.signalCode===null) {
    const closed=once(server,'close');
    server.kill();
    await closed;
  }
  rmSync(work,{recursive:true,force:true,maxRetries:3});
}
