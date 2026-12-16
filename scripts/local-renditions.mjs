import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const run = promisify(execFile)

// Standalone single-worker pilot for trusted local fixtures only. Recheck
// consent before publication because conversion can outlast the original grant.
export function renditionQueue(root, resolveMedia) {
  let tail = Promise.resolve()
  let pending = 0
  async function source(id) {
    const media = await resolveMedia(id)
    if (media?.visibility !== 'public' || media.encrypted !== false ||
        media.allowRenditions !== true || media.expiresAt !== null || media.deleted !== false ||
        !/^[a-zA-Z0-9_-]{1,128}\.mp4$/.test(media.file)) throw Error('Media unavailable')
    return join(root, media.file)
  }
  async function processVideo(id) {
    const path = await source(id)
    const original = await stat(path)
    const key = randomUUID()
    const work = join(root, '.' + key)
    const dest = join(root, key)
    await mkdir(work, { mode: 0o700 })
    try {
      await run('ffmpeg', [
        '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-i', path,
        '-map', '0:v:0', '-map', '0:a:0?', '-map', '0:v:0', '-map', '0:a:0?',
        '-map_metadata', '-1', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
        '-filter:v:0', 'scale=-2:180', '-filter:v:1', 'scale=-2:360',
        '-b:v:0', '240k', '-b:v:1', '800k', '-c:a', 'aac', '-b:a', '96k',
        '-force_key_frames', 'expr:gte(t,n_forced*4)', '-f', 'hls', '-hls_time', '4',
        '-hls_playlist_type', 'vod', '-hls_flags', 'independent_segments',
        '-master_pl_name', 'master.m3u8', '-var_stream_map',
        (await hasAudio(path)) ? 'v:0,a:0 v:1,a:1' : 'v:0 v:1', 'stream%v.m3u8',
      ], { cwd: work, timeout: 120000 })
      const current = await stat(path)
      if (current.ino !== original.ino || current.size !== original.size ||
          current.mtimeMs !== original.mtimeMs || await source(id) !== path) throw Error('Media changed')
      await rename(work, dest)
      return join(dest, 'master.m3u8')
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }
  return id => {
    if (pending >= 8) return Promise.reject(Error('Queue full'))
    pending++
    const job = tail.then(() => processVideo(id)).finally(() => pending--)
    tail = job.catch(() => {})
    return job
  }
}

async function hasAudio(path) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file',
    '-f', 'mov', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', path],
  { timeout: 10000 })
  return Boolean(stdout.trim())
}
