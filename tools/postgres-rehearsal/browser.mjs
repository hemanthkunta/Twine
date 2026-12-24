// Only launched for synthetic data in the disposable recovered database.
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { installRehearsalStore } from '../../backend/dist/db/gatewayStore.js'

process.env.NODE_ENV = 'test'
process.env.TWINE_TEST_NO_SQLITE = '1'
delete process.env.GATEWAY_CLUSTER_NAMESPACE
const {port,password} = JSON.parse(readFileSync(0,'utf8'))
const pool = new pg.Pool({host:'127.0.0.1',port,password,user:'twine',database:'recovered',ssl:false,max:4})
installRehearsalStore(pool)
await import('../../backend/scripts/browser-replay.mjs')
