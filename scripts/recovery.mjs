// RESTIC_REPOSITORY and password configuration belong to the operator.
// No automatic initialization, deletion, pruning or production switching.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { check, snapshot } from './sqlite-snapshot.mjs'
import { clusterManifest, verifyCluster } from '../tools/postgres-rehearsal/integrity.mjs'

function restic(args, cwd) {
  if (!process.env.RESTIC_REPOSITORY || !process.env.RESTIC_PASSWORD_FILE) {
    throw Error('Configure RESTIC_REPOSITORY and RESTIC_PASSWORD_FILE')
  }
  const repo = process.env.RESTIC_REPOSITORY
  if (!isAbsolute(process.env.RESTIC_PASSWORD_FILE) || (!isAbsolute(repo) && !/^[a-z]+:/.test(repo))) {
    throw Error('Use absolute local paths or a Restic backend URL')
  }
  try {
    return execFileSync(process.env.TWINE_RESTIC || 'restic',['--no-cache',...args],{
      cwd, windowsHide:true, encoding:'utf8', stdio:['ignore','pipe','pipe'], maxBuffer:32*1024*1024,
    })
  } catch (error) {
    // Avoid forwarding repository URLs, credentials or filenames to job logs.
    throw Error('Restic '+args[0]+' failed ('+(error.code ?? error.status)+')')
  }
}

function outside(root,path) {
  const rel=relative(realpathSync(root),realpathSync(path))
  if (!isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep)) throw Error('Overlapping backup paths')
}

function validateSqlite(dir) {
  const db = new DatabaseSync(join(dir,'data.db'),{readOnly:true})
  try {
    check(db)
    // Legacy references may predate ownership tracking. Do not publish a
    // recovery point that silently loses a live or scheduled attachment.
    for (const {media_url:url} of db.prepare(`
      SELECT media_url FROM media_upload_owners
      UNION SELECT media_url FROM messages WHERE is_deleted=0 AND media_url GLOB '/uploads/*'
      UNION SELECT media_url FROM scheduled_messages WHERE media_url GLOB '/uploads/*'
      UNION SELECT avatar_url FROM users WHERE avatar_url GLOB '/uploads/*'
      UNION SELECT avatar_url FROM chats WHERE avatar_url GLOB '/uploads/*'
    `).iterate()) {
      if (!/^\/uploads\/[^/\\:]+$/.test(url) || !statSync(join(dir,url)).isFile()) {
        throw Error('Expected local upload unavailable')
      }
    }
  } finally { db.close() }
}

function list(tag) {
  return JSON.parse(restic(['snapshots','--json','--tag',tag]))
}

function newest(tag,hours) {
  if (!Number.isFinite(hours) || hours<=0) throw Error('Expected a positive maximum age in hours')
  let selected
  const now=Date.now()
  for (const row of list(tag)) {
    const time=Date.parse(row.time)
    if (!Number.isFinite(time) || time>now) throw Error('Invalid or future-dated backup')
    if (!selected || time>selected.time) selected={id:row.id,time}
  }
  if (!selected || now-selected.time>hours*3600000) throw Error('Missing or stale backup')
  return selected
}

export function latest(tag,hours) {
  const selected=newest(tag,hours)
  return Math.round((Date.now()-selected.time)/1000)
}

export function verifyLatestSqlite(hours, rehearse=false) {
  const started=performance.now()
  const selected=newest('twine-sqlite',hours)
  const parent=process.env.TWINE_BACKUP_WORK || tmpdir()
  const repo=process.env.RESTIC_REPOSITORY
  if (isAbsolute(repo)) outside(repo,parent)
  const work=mkdtempSync(join(parent,'twine-verify-'))
  try {
    restore(selected.id,join(work,'copy'),'twine-sqlite')
    if (rehearse) {
      const env={...process.env,TEMP:work,TMP:work,TMPDIR:work}
      for (const key of Object.keys(env)) {
        if (/^(RESTIC_|PG|TWINE_|DATABASE_URL$)/.test(key)) delete env[key]
      }
      const runner=fileURLToPath(new URL('../tools/postgres-rehearsal/native.mjs',import.meta.url))
      execFileSync(process.execPath,[runner,'--sqlite',join(work,'copy','data.db')],{
        env,windowsHide:true,stdio:['ignore','inherit','inherit']
      })
    }
    const age=Date.now()-selected.time
    if (age<0 || age>hours*3600000) throw Error('Backup outside age limit after restore')
    return {ok:true,ageSeconds:Math.ceil(age/1000),durationMs:Math.round(performance.now()-started)}
  } finally {
    // Only the rehearsal runner may remove its PostgreSQL data directory.
    // If shutdown failed, leave it intact and surface the nonempty directory.
    rmSync(join(work,'copy'),{recursive:true,force:true,maxRetries:3})
    rmdirSync(work)
  }
}

export function restore(id,dir,tag) {
  if (!/^[a-f0-9]{64}$/.test(id) || !list(tag).some(row=>row.id===id)) throw Error('Unknown backup ID')
  mkdirSync(dir,{mode:0o700})
  try {
    restic(['restore',id,'--verify','--target',resolve(dir)])
    if (tag==='twine-sqlite') validateSqlite(dir)
  } catch (error) {
    rmSync(dir,{recursive:true,force:true})
    throw error
  }
}

export async function archive(dir,tag) {
  if (isAbsolute(process.env.RESTIC_REPOSITORY)) outside(dir,process.env.RESTIC_REPOSITORY)
  outside(dir,process.env.RESTIC_PASSWORD_FILE)
  // Only successful runs get the completion tag. Restic can publish a
  // partial snapshot while returning a nonzero status for unreadable files.
  const run='twine-run-'+randomUUID()
  const manifest=await clusterManifest(dir)
  restic(['backup','--quiet','--tag',run,'.'],dir)
  const [candidate]=list(run)
  if (!candidate) throw Error('Backup missing after upload')
  // Verify this exact upload before it can satisfy the freshness monitor.
  // A concurrent writer's successful snapshot cannot mask a failed one.
  const parent=process.env.TWINE_BACKUP_WORK || tmpdir()
  outside(dir,parent)
  if (isAbsolute(process.env.RESTIC_REPOSITORY)) outside(process.env.RESTIC_REPOSITORY,parent)
  const work=mkdtempSync(join(parent,'twine-readback-'))
  try {
    const copy=join(work,'copy')
    restore(candidate.id,copy,run)
    await verifyCluster(copy,manifest)
    if (tag==='twine-sqlite') validateSqlite(copy)
  } finally { rmSync(work,{recursive:true,force:true,maxRetries:3}) }
  restic(['tag','--add',tag,candidate.id])
  const [complete]=list(run).filter(row=>row.tags.includes(tag))
  if (!complete) throw Error('Backup completion marker missing')
  return complete.id
}

export async function backupSqlite(file,uploads) {
  const parent=process.env.TWINE_BACKUP_WORK || tmpdir()
  if (!lstatSync(uploads).isDirectory()) throw Error('Expected a local uploads directory')
  if (!process.env.RESTIC_PASSWORD_FILE || !process.env.RESTIC_REPOSITORY) throw Error('Missing Restic configuration')
  outside(uploads,parent)
  outside(uploads,file)
  outside(uploads,process.env.RESTIC_PASSWORD_FILE)
  if (isAbsolute(process.env.RESTIC_REPOSITORY)) {
    outside(uploads,process.env.RESTIC_REPOSITORY)
    outside(process.env.RESTIC_REPOSITORY,parent)
    outside(process.env.RESTIC_REPOSITORY,process.env.RESTIC_PASSWORD_FILE)
  }
  const stage=mkdtempSync(join(parent,'twine-stage-'))
  try {
    const manifest=await clusterManifest(uploads)
    snapshot(resolve(file),join(stage,'data.db'))
    cpSync(uploads,join(stage,'uploads'),{recursive:true,verbatimSymlinks:true})
    await verifyCluster(join(stage,'uploads'),manifest)
    await verifyCluster(uploads,manifest)
    validateSqlite(stage)
    return await archive(stage,'twine-sqlite')
  } finally { rmSync(stage,{recursive:true,force:true}) }
}

// Offline only. The operator must stop PostgreSQL cleanly and pause uploads
// before starting. A missing PID file alone cannot prove a clean shutdown.
function checkColdSource(data,uploads) {
  if (!lstatSync(data).isDirectory() || !lstatSync(uploads).isDirectory() ||
      existsSync(join(data,'postmaster.pid')) || !lstatSync(join(data,'PG_VERSION')).isFile() ||
      !lstatSync(join(data,'global','pg_control')).isFile()) {
    throw Error('Expected stopped PostgreSQL data and local uploads')
  }
}

export async function backupColdPostgres(data,uploads) {
  checkColdSource(data,uploads)
  const parent=process.env.TWINE_BACKUP_WORK || tmpdir()
  const repo=process.env.RESTIC_REPOSITORY
  const key=process.env.RESTIC_PASSWORD_FILE
  if (!repo || !key) throw Error('Missing Restic configuration')
  outside(data,uploads)
  outside(uploads,data)
  for (const source of [data,uploads]) {
    outside(source,parent)
    outside(source,key)
    if (isAbsolute(repo)) {
      outside(source,repo)
      outside(repo,source)
    }
  }
  if (isAbsolute(repo)) {
    outside(repo,parent)
    outside(repo,key)
  }
  const stage=mkdtempSync(join(parent,'twine-cold-'))
  try {
    const sources=[[data,'pgdata'],[uploads,'uploads']]
    const manifests=await Promise.all(sources.map(([source])=>clusterManifest(source)))
    for (const [i,[source,name]] of sources.entries()) {
      const target=join(stage,name)
      cpSync(source,target,{recursive:true,verbatimSymlinks:true})
      await verifyCluster(target,manifests[i])
    }
    for (const [i,[source]] of sources.entries()) await verifyCluster(source,manifests[i])
    checkColdSource(data,uploads)
    return await archive(stage,'twine-postgres-cold')
  } finally { rmSync(stage,{recursive:true,force:true,maxRetries:3}) }
}

// Read the records in this exact dump. A second query on the live database
// would race concurrent uploads and could verify a different set of files.
function checkDumpMedia(dump,env,manifest) {
  const sql=execFileSync('pg_restore',['--data-only','--schema=twine','--table=media_upload_owners','--file=-',dump],
    {env,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore'],maxBuffer:32*1024*1024,timeout:120000})
  const lines=sql.split(/\r?\n/)
  const start=lines.findIndex(line=>/^COPY twine\.media_upload_owners \(media_url(?:, user_id)?\) FROM stdin;$/.test(line))
  const end=lines.indexOf('\\.',start+1)
  if(start<0 || end<=start) throw Error('Expected media ownership data in dump')
  const files=new Set(manifest.entries.filter(([,hash])=>hash!==null).map(([name])=>'/uploads/'+name))
  for(let i=start+1;i<end;i++){
    const url=lines[i].split('\t',1)[0]
    if(!/^\/uploads\/[^/\\:]+$/.test(url) || !files.has(url)) throw Error('Missing or invalid media reference')
  }
}

// Managed hosts expose a SQL connection, not the PostgreSQL data directory.
export async function backupManagedPostgres(uploads) {
  const {PGHOST,PGUSER,PGDATABASE,PGSSLMODE,PGPASSFILE,RESTIC_REPOSITORY:repo,
    RESTIC_PASSWORD_FILE:key,TWINE_BACKUP_WORK:work}=process.env
  if (!PGHOST || !PGUSER || !PGDATABASE || !repo || !key || PGHOST.includes(',') ||
      process.env.PGHOSTADDR || process.env.PGSERVICE || /[=/]/.test(PGDATABASE) ||
      (!(process.platform!=='win32' && PGHOST.startsWith('/')) && PGSSLMODE!=='verify-full')) {
    throw Error('Expected verified PostgreSQL TLS or a local socket and Restic configuration')
  }
  const parent=work || tmpdir()
  if (!lstatSync(uploads).isDirectory()) throw Error('Expected local uploads')
  for (const path of [parent,key,PGPASSFILE,process.env.PGSSLKEY].filter(Boolean)) outside(uploads,path)
  if (isAbsolute(repo)) {
    outside(repo,parent)
    outside(repo,uploads)
    outside(uploads,repo)
    outside(repo,key)
  }
  const stage=mkdtempSync(join(parent,'twine-managed-'))
  try {
    const manifest=await clusterManifest(uploads)
    const dump=join(stage,'twine.dump')
    const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
      /^(PG[A-Z_]+|PATH|HOME|SystemRoot|TEMP|TMP)$/i.test(name)))
    try {
      execFileSync('pg_dump',['--no-password','--format=custom','--schema=twine','--strict-names',
        '--lock-wait-timeout=10s','--file',dump],{env,windowsHide:true,stdio:'ignore',timeout:900000})
      const toc=execFileSync('pg_restore',['--list',dump],{env,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore']})
      for (const table of ['messages','chat_members','users','media_upload_owners']) {
        if (!toc.includes(' TABLE DATA twine '+table+' ')) throw Error('Incomplete dump')
      }
      execFileSync('pg_restore',['--file=-',dump],{env,windowsHide:true,stdio:'ignore',timeout:900000})
      checkDumpMedia(dump,env,manifest)
    } catch { throw Error('Managed PostgreSQL dump or validation failed') }
    cpSync(uploads,join(stage,'uploads'),{recursive:true,verbatimSymlinks:true})
    await verifyCluster(join(stage,'uploads'),manifest)
    await verifyCluster(uploads,manifest)
    return await archive(stage,'twine-postgres-managed')
  } finally { rmSync(stage,{recursive:true,force:true,maxRetries:3}) }
}

export async function backupIfDue(file,uploads,managed=false) {
  const tag=managed ? 'twine-postgres-managed' : 'twine-sqlite'
  const completed=list(tag)
  if (completed.length && newest(tag,Number.MAX_SAFE_INTEGER).time > Date.now()-20*3600000) {
    return {ok:true,created:false}
  }
  if (managed) await backupManagedPostgres(uploads)
  else await backupSqlite(file,uploads)
  return {ok:true,created:true}
}

if (import.meta.main) {
  const [command,a,b,...extra]=process.argv.slice(2)
  if (command==='scheduled-managed' && a && !b) {
    try { console.log(JSON.stringify(await backupIfDue(null,a,true))) }
    catch { console.error(JSON.stringify({ok:false,error:'backup_cycle_failed'})); process.exitCode=1 }
  } else if (command==='backup-managed' && a && !b) {
    console.log(await backupManagedPostgres(a))
  } else if (!a || !b || extra.length) throw Error('Unexpected backup arguments')
  else if (['verify','rehearse'].includes(command) && a==='twine-sqlite') {
    try { console.log(JSON.stringify(verifyLatestSqlite(Number(b),command==='rehearse'))) }
    catch { console.error(JSON.stringify({ok:false,error:'backup_verification_failed'})); process.exitCode=1 }
  }
  else if (command==='scheduled') {
    try { console.log(JSON.stringify(await backupIfDue(a,b))) }
    catch { console.error(JSON.stringify({ok:false,error:'backup_cycle_failed'})); process.exitCode=1 }
  }
  else if (command==='backup') console.log(await backupSqlite(a,b))
  else if (command==='restore') restore(a,b,'twine-sqlite')
  else if (command==='backup-cold') console.log(await backupColdPostgres(a,b))
  else if (command==='restore-cold') restore(a,b,'twine-postgres-cold')
  else if (command==='restore-managed') restore(a,b,'twine-postgres-managed')
  else if (command==='fresh' && ['twine-sqlite','twine-postgres','twine-postgres-cold','twine-postgres-managed'].includes(a)) {
    console.log('Latest completed backup age in seconds:',latest(a,Number(b)))
  } else throw Error('Use backup <db> <uploads>, backup-cold <pgdata> <uploads>, backup-managed <uploads>, restore, restore-cold or restore-managed <id> <new-dir>, fresh <tag> <hours>, verify twine-sqlite <hours> or rehearse twine-sqlite <hours>')
}
