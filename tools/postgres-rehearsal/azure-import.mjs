// Offline by default. No Azure provisioning, network access or source writes in check mode.
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import pg from 'pg'
import {SCHEMA_SQL,SCHEMA_MIGRATIONS} from '../../backend/dist/db/schema.js'
import {prepareImport} from './import-snapshot.mjs'

const [file,action,...extra]=process.argv.slice(2)
if(!file || extra.length || (action && action!=='--apply')) {
  throw Error('Expected a frozen SQLite snapshot path and optional --apply')
}
const catalog=new DatabaseSync(':memory:')
let client
try {
  catalog.exec(SCHEMA_SQL)
  for(const sql of SCHEMA_MIGRATIONS) {
    try {catalog.exec(sql)} catch(error) {
      if(!/^duplicate column name:/i.test(error.message)) throw error
    }
  }
  const {snapshot,importSnapshot}=prepareImport(catalog,file)
  if(!action) console.log('Local snapshot checks passed. No connection attempted.')
  else {
    const {PGHOST,PGUSER,PGPASSWORD,PGDATABASE,PGSSLMODE,PGSSLROOTCERT,TWINE_RUNTIME_ROLE:role}=process.env
    if(!/^[a-z0-9][a-z0-9-]*\.postgres\.database\.azure\.com$/i.test(PGHOST??'') ||
        !PGUSER || !PGPASSWORD || !PGDATABASE || PGSSLMODE!=='verify-full' ||
        !/^[a-z][a-z0-9_]{0,62}$/.test(role??'') || role===PGUSER ||
        process.env.PGOPTIONS || process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') {
      throw Error('Expected verified Azure host and distinct import and runtime roles')
    }
    client=new pg.Client({host:PGHOST,port:5432,user:PGUSER,password:PGPASSWORD,database:PGDATABASE,
      ssl:{rejectUnauthorized:true,ca:PGSSLROOTCERT ? readFileSync(PGSSLROOTCERT,'utf8') : undefined},
      connectionTimeoutMillis:10000,options:'-c search_path=pg_catalog -c timezone=UTC'})
    await client.connect()
    const allowed=await client.query(`SELECT 1 FROM pg_roles WHERE rolname=$1 AND rolcanlogin
      AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls
      AND NOT pg_has_role(rolname,current_user,'MEMBER')
      AND NOT has_database_privilege(rolname,current_database(),'CREATE')
      AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='twine')`,[role])
    if(!allowed.rowCount) throw Error('Unsafe role or existing target schema')
    await importSnapshot(client,{version:1,tables:snapshot},{createPrivate:true,runtimeRole:role})
    console.log('Import committed. Verify a separate restore before enabling writes.')
  }
} catch(error) {
  // Driver diagnostics can contain private row data.
  console.error('Import failed. Verify target state before retrying.',error instanceof pg.DatabaseError ? error.code : 'Check snapshot and connection prerequisites.')
  process.exitCode=1
} finally {
  catalog.close()
  if(client) await client.end()
}
