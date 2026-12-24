import { readFileSync } from 'node:fs'
import { recoveryStatus } from './local-recovery-check.mjs'

const [, , path, hours = '24'] = process.argv
let status = 'missing'
try {
  if (path) {
    const data = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    status = recoveryStatus(JSON.parse(data), Date.now(), Number(hours) * 3600000)
  }
} catch (error) {
  if (error.code !== 'ENOENT') status = 'unreadable'
}
console.log(JSON.stringify({ scope: 'local-synthetic', status }))
process.exitCode = status === 'healthy' ? 0 : 1
