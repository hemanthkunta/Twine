import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clusterManifest, tableDigest, verifyCluster } from './integrity.mjs'

test('table checksums preserve binary content, nulls, large IDs and duplicate rows', () => {
  const first = { id:'9007199254740993', value:Buffer.from([0,255]) }
  const second = { id:'9007199254740992', value:null }
  const expected = tableDigest([first, second])
  assert.deepEqual(tableDigest([second, {value:new Uint8Array([0,255]), id:first.id}]), expected)
  for (const value of [Buffer.from([0,254]), '00ff', null]) {
    assert.notEqual(tableDigest([{ ...first, value }, second]).sha256, expected.sha256)
  }
  assert.notEqual(tableDigest([first, first]).sha256, expected.sha256)
  assert.notEqual(tableDigest([first, { ...second, id:first.id }]).sha256, expected.sha256)
})

test('pre-start verification rejects corrupt, incomplete and unexpected backup contents', async t => {
  const root = mkdtempSync(join(tmpdir(), 'twine-manifest-'))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  const file = join(root, 'PG_VERSION')
  mkdirSync(join(root, 'empty'))
  writeFileSync(file, '17')
  const manifest = await clusterManifest(root)
  await verifyCluster(root, manifest)
  await assert.rejects(verifyCluster(root, {...manifest, version:2}), /Unknown backup format/)
  const rejected = () => assert.rejects(verifyCluster(root, manifest), /contents differ/)
  writeFileSync(file, '16')
  await rejected()
  rmSync(file)
  await rejected()
  writeFileSync(file, '17')
  const extra = join(root, 'extra')
  writeFileSync(extra, '')
  await rejected()
  rmSync(extra)
  rmSync(join(root, 'empty'), {recursive:true})
  await rejected()
})
