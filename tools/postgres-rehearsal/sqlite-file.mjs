import { DatabaseSync } from 'node:sqlite'
import { statSync } from 'node:fs'

// Use only the checked-in catalog to produce identifiers and target DDL.
// Never run startup, migrations or seed logic on an input database.
const columns = (db, name) => db.prepare('SELECT name FROM pragma_table_xinfo(?)').all(name).map(c => c.name)
const legacyDefaults = {
  users: {email:null, totp_secret:null, backup_codes:null, twofa_enabled_at:null,
    totp_pending_secret:null, totp_pending_backup_codes:null, is_bot:0},
  devices: {install_id:null},
  chats: {disappearing_ttl_seconds:0},
  messages: {forwarded_from_message_id:null, forwarded_from_sender_id:null, expires_at:null, is_pinned:0},
  chat_members: {cleared_at:null},
  user_privacy: {show_photo:1, show_last_seen:1},
  one_time_prekeys: {consumed_at:null},
  group_sender_keys: {sender_device_id:null, signature:null},
  history_transfer_auth: {source_challenge_signature:null},
  history_transfer_batches: {envelope:null},
}

export function readFileSnapshot(file, catalog, tables) {
  if (!statSync(file).isFile()) throw Error('Expected a SQLite file')
  const db = new DatabaseSync(file, {readOnly:true})
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; BEGIN')
    if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw Error('SQLite integrity check failed')
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('SQLite contains orphaned references')
    const actual = new Set(db.prepare(`SELECT name FROM pragma_table_list WHERE schema='main'
      AND type='table' AND name NOT GLOB 'sqlite_*'`).all().map(t => t.name))
    const known = new Set(tables.map(t => t.name))
    for (const name of actual) if (!known.has(name)) throw Error('Unexpected application table in SQLite file')
    for (const name of ['users','chats','messages','chat_members']) {
      if (!actual.has(name)) throw Error('Missing required table: ' + name)
    }
    const missing = []
    const snapshot = tables.map(({name}) => {
      if (!actual.has(name)) {
        missing.push(name)
        return {name,rows:[]}
      }
      const keys = columns(catalog,name)
      const available = columns(db,name)
      if (name === 'group_sender_keys' && available.includes('chain_key_hex')) {
        if (db.prepare('SELECT 1 FROM group_sender_keys LIMIT 1').get()) {
          throw Error('Populated legacy sender keys require a separate migration')
        }
        missing.push(name)
        return {name,rows:[]}
      }
      if (available.some(k => !keys.includes(k))) throw Error('Unexpected columns in ' + name)
      const defaults = legacyDefaults[name] ?? {}
      const absent = keys.filter(k => !available.includes(k))
      for (const key of absent) {
        if (!Object.hasOwn(defaults,key)) throw Error('Missing required column: ' + name + '.' + key)
      }
      const query = db.prepare('SELECT *' + (name === 'messages' ? ', rowid AS rowid' : '') + ' FROM "' + name + '"')
      query.setReadBigInts(true)
      const rows = query.all().map(row => {
        for (const key of absent) row[key] = defaults[key]
        for (const [key,value] of Object.entries(row)) {
          if (value instanceof Uint8Array) row[key] = Buffer.from(value)
          if (typeof value === 'bigint') {
            if ((name === 'history_transfer_batches' && key === 'id') || (name === 'messages' && key === 'rowid')) {
              row[key] = String(value)
            } else {
              if (value < -2147483648n || value > 2147483647n) throw Error('Target integer overflow: ' + name + '.' + key)
              row[key] = Number(value)
            }
          }
        }
        if (name === 'outbox_queue') {
          row.membership_id = null
          if (row.id.startsWith('replay_') && row.status === 'PENDING') {
            // A rejoin allocates a new membership. Looking up the current
            // member here would make an old queued message eligible again.
            let original
            try { original = JSON.parse(row.payload_json)?.membership } catch {}
            if (typeof original !== 'string' || !original.trim()) {
              throw Error('Cannot migrate pending replay without its original membership')
            }
            row.membership_id = original
          }
        }
        return row
      })
      return {name,rows}
    })
    const sequence = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sqlite_sequence'").get()
      ? db.prepare("SELECT CAST(seq AS TEXT) AS seq FROM sqlite_sequence WHERE name='history_transfer_batches'").get()?.seq : undefined
    if (missing.length) console.log('Empty target tables for absent or empty legacy shapes:', missing.join(', '))
    return {snapshot, batchSequence:sequence ?? '0'}
  } finally {
    db.close()
  }
}
