import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

const digest = value => createHash('sha256').update(value).digest('hex')

// The fixture contains scalar values and bytea. Include column names and
// types, retain duplicate rows and ignore query order and host locale.
export function tableDigest(rows) {
  const hashes = rows.map(row => digest(JSON.stringify(Object.keys(row).sort().map(key => {
    const value = row[key]
    if (value instanceof Uint8Array) return [key, 'bytes', Buffer.from(value).toString('hex')]
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Non-finite fixture value')
    if (value !== null && !['number','string','boolean'].includes(typeof value)) {
      throw Error('Unsupported fixture type for ' + key)
    }
    return [key, typeof value, value]
  }))))
  return { count: rows.length, sha256: digest(hashes.sort().join('')) }
}

// Only for stopped, self-contained clusters. External tablespaces would
// require an explicit mapping and backup of their own.
export async function clusterManifest(root) {
  const entries = []
  async function scan(dir, prefix) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name)
      const name = prefix + item.name
      if (item.isDirectory()) {
        entries.push([name + '/', null])
        await scan(path, name + '/')
      } else if (item.isFile()) {
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(path)) hash.update(chunk)
        entries.push([name, hash.digest('hex')])
      } else throw Error('Unsupported cluster entry: ' + name)
    }
  }
  await scan(root, '')
  entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return { version: 1, algorithm: 'sha256', entries }
}

export async function verifyCluster(root, expected) {
  if (expected.version !== 1 || expected.algorithm !== 'sha256') throw Error('Unknown backup format')
  const actual = await clusterManifest(root)
  if (JSON.stringify(actual.entries) !== JSON.stringify(expected.entries)) {
    throw Error('Cluster contents differ from the stopped source')
  }
}
