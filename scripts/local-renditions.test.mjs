import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { renditionQueue } from './local-renditions.mjs'

test('FFmpeg HLS ladder, private media exclusion and withdrawal', async t => {
  const root = await mkdtemp(join(tmpdir(), 'twine-hls-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = { file: 'fixture.mp4', visibility: 'public', allowRenditions: true,
    encrypted: false, expiresAt: null, deleted: false }
  let checks = 0
  const enqueue = renditionQueue(root, override => {
    if (override.withdraw && ++checks > 1) return null
    return { ...source, ...override }
  })
  for (const rule of [{ encrypted: true }, { visibility: 'private' }, { expiresAt: 1 },
    { deleted: true }, { allowRenditions: false }]) await assert.rejects(enqueue(rule), /unavailable/)
  assert.deepEqual(await readdir(root), [])
  for (const audio of [false, true]) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=10',
      ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440'] : []), '-t', '5', '-c:v', 'libx264',
      join(root, source.file)])
    if (!audio) {
      await assert.rejects(enqueue({ withdraw: true }), /unavailable/)
      assert.deepEqual(await readdir(root), [source.file])
    }
    const master = await enqueue({})
    const manifest = await readFile(master, 'utf8')
    for (const [index, size] of ['320x180', '640x360'].entries()) {
      assert.ok(manifest.includes('RESOLUTION=' + size))
      const playlist = join(dirname(master), 'stream' + index + '.m3u8')
      execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', playlist, '-f', 'null', '-'])
    }
  }
})
