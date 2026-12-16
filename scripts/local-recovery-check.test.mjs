import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { checkRecovery, localEnvironment } from './local-recovery-check.mjs'

test('Windows uses the installed tool only if present and honors an explicit override',()=>{
  const env = {LOCALAPPDATA:'apps'}
  assert.equal(localEnvironment(env,'win32',()=>true).TWINE_RESTIC,join('apps','Twine','LocalSQLite','restic.exe'))
  assert.equal(localEnvironment(env,'win32',()=>false).TWINE_RESTIC,undefined)
  assert.equal(localEnvironment({...env,TWINE_RESTIC:'custom'},'win32',()=>true).TWINE_RESTIC,'custom')
})

test('only synthetic drills run and inherited destinations never reach the child',()=>{
  const calls = []
  const report = checkRecovery((node,args,options)=>{
    calls.push([node,args,options])
    return {status:0,stdout:'private'}
  },{PATH:'tools',DATABASE_URL:'private',RESTIC_REPOSITORY:'private',PGHOST:'private',
    NODE_OPTIONS:'private',TWINE_TEST_PG_GATEWAYS:'1',DB_PATH:'private'})
  assert.equal(report.ok,true)
  assert.deepEqual(calls.map(c=>c[1]),[['scripts/sqlite-snapshot.mjs','test'],['scripts/recovery.test.mjs'],
    ['native.mjs','--encrypted'],['native.mjs','--failover']])
  for (const [node,,options] of calls) {
    assert.equal(node,process.execPath)
    assert.deepEqual(options.env,{PATH:'tools'})
  }
  assert.ok(!JSON.stringify(report).includes('private'))
})

test('reports failures without leaking errors and continues independent checks',()=>{
  let i=0
  const report=checkRecovery(()=>{
    if (++i===1) throw Error('private')
    if (i===2) return {status:null,signal:'SIGTERM'}
    return {status:i===3?1:0}
  },{})
  assert.equal(report.ok,false)
  assert.deepEqual(report.results.map(r=>r.failure),['launch','interrupted','drill',undefined])
  assert.ok(!JSON.stringify(report).includes('private'))
})
