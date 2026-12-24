import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

const root = fileURLToPath(new URL('../', import.meta.url))
const pg = join(root, 'tools', 'postgres-rehearsal')
const drills = [
  ['sqlite-snapshot', root, 'scripts/sqlite-snapshot.mjs', 'test'],
  ['sqlite-encrypted', root, 'scripts/recovery.test.mjs'],
  ['postgres-encrypted', pg, 'native.mjs', '--encrypted'],
  ['postgres-failover', pg, 'native.mjs', '--failover'],
]

// Validate saved reports independently of the process that ran the drills.
export function recoveryStatus(report, now = Date.now(), maxAgeMs = 24 * 3600000) {
  if (report?.scope !== 'local-synthetic') return 'wrong-scope'
  const start = Date.parse(report.startedAt)
  const end = Date.parse(report.finishedAt)
  if (![start, end, now, maxAgeMs].every(Number.isFinite) || maxAgeMs <= 0 ||
      start > end || end > now) return 'invalid-time'
  if (now - end > maxAgeMs) return 'stale'
  if (!Array.isArray(report.results) || report.results.length !== drills.length ||
      !drills.every(([name]) => report.results.some(row => row?.name === name))) return 'incomplete'
  if (report.ok !== true || !report.results.every(row =>
    row.ok === true && row.status === 0 && !row.failure &&
    Number.isFinite(row.durationMs) && row.durationMs >= 0)) return 'failed'
  return 'healthy'
}

// Keep host tools available without passing application or database configuration.
export function localEnvironment(source, platform = process.platform, exists = existsSync) {
  const env = {}
  for (const key of ['PATH','PATHEXT','SystemRoot','ComSpec','TEMP','TMP','TMPDIR',
    'HOME','USERPROFILE','APPDATA','LOCALAPPDATA','LANG','LC_ALL','TWINE_RESTIC']) {
    if (source[key]) env[key] = source[key]
  }
  if (!env.TWINE_RESTIC && platform === 'win32' && env.LOCALAPPDATA) {
    const exe = join(env.LOCALAPPDATA, 'Twine', 'LocalSQLite', 'restic.exe')
    if (exists(exe)) env.TWINE_RESTIC = exe
  }
  return env
}

export function checkRecovery(run = spawnSync, source = process.env) {
  const startedAt = new Date().toISOString()
  const env = localEnvironment(source)
  const results = drills.map(([name,cwd,...args]) => {
    const start = performance.now()
    let status = null
    let failure
    try {
      const child = run(process.execPath,args,{cwd,env:{...env},windowsHide:true,stdio:'ignore'})
      status = child.status ?? null
      if (child.error) failure = 'launch'
      else if (child.signal) failure = 'interrupted'
      else if (status !== 0) failure = 'drill'
    } catch { failure = 'launch' }
    return {name,ok:!failure,status,failure,durationMs:Math.round(performance.now()-start)}
  })
  return {scope:'local-synthetic',startedAt,finishedAt:new Date().toISOString(),
    ok:results.every(r=>r.ok),results}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = checkRecovery()
  console.log(JSON.stringify(report))
  process.exitCode = report.ok ? 0 : 1
}
