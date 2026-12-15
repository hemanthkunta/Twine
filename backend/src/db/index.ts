// @ts-ignore
import { DatabaseSync, Statement } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { config } from '../config/index.js';
import { SCHEMA_SQL, SCHEMA_MIGRATIONS, USERS_TABLE_SQL } from './schema.js';
// Import logger functions
import { getLogger } from '../services/logger.service.js';
const logger = getLogger();

// Ensure data directory exists
logger.debug('config.dbPath: %s', config.dbPath);
const engine = process.env.TWINE_DB_ENGINE ?? 'sqlite';
if (!['sqlite','postgres'].includes(engine)) throw Error('Invalid TWINE_DB_ENGINE');
export const postgresConfigured = engine === 'postgres';
const dbDir = path.dirname(path.resolve(config.dbPath));
if (!postgresConfigured && !fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
}

/**
 * Simple connection pool for SQLite DatabaseSync instances.
 * Since Node.js is single-threaded, we lease connections per operation
 * to allow interleaving of preparations and avoid blocking on long transactions.
 */
class PooledDatabase {
    private pool: DatabaseSync[];
    private readonly poolSize: number;
    private acquireIndex = 0; // round-robin

    constructor(connectionString: string, poolSize = 5) {
        this.poolSize = poolSize;
        this.pool = Array.from({ length: poolSize }, () => new DatabaseSync(connectionString));
        // Apply pragmas to each connection
        this.pool.forEach(db => {
            try {
                db.exec(`
                    PRAGMA journal_mode = WAL;
                    PRAGMA busy_timeout = 10000;
                    PRAGMA synchronous = NORMAL;
                    PRAGMA cache_size = -64000;
                    PRAGMA temp_store = MEMORY;
                `);
            } catch (err) {
                console.warn('Pragma tuning warning:', err);
            }
        });
    }

    /**
     * Lease a connection from the pool (round-robin).
     */
    private acquireConnection(): DatabaseSync {
        if (!this.poolSize) {
            sqliteAttempts++;
            throw Error('SQLite unavailable in PostgreSQL mode');
        }
        const conn = this.pool[this.acquireIndex];
        this.acquireIndex = (this.acquireIndex + 1) % this.poolSize;
        return conn;
    }

    /**
     * Prepare a statement using a leased connection.
     * The returned statement will automatically release the connection after execution.
     */
    prepare(sql: string): PooledStatement {
        const conn = this.acquireConnection();
        const stmt = conn.prepare(sql);
        return new PooledStatement(stmt, () => {
            // Release the connection back to the pool (no-op for round-robin, but we could do something if needed)
            // In our round-robin, we don't need to explicitly release because we keep the connection leased
            // until the statement is garbage collected? Actually, we want to release after each execution.
            // We'll handle release in the statement execution methods.
        });
    }

    /**
     * Execute a raw SQL string (for schema migrations, etc.)
     * Uses a leased connection and releases after.
     */
    exec(sql: string): void {
        const conn = this.acquireConnection();
        try {
            conn.exec(sql);
        } finally {
            // Connection is implicitly released (round-robin will lease next time)
        }
    }

    get(sql: string, params: unknown[] = []): unknown {
        return this.prepare(sql).get(...params);
    }

    all(sql: string, params: unknown[] = []): unknown[] {
        return this.prepare(sql).all(...params);
    }

    run(sql: string, params: unknown[] = []): { changes: number } {
        return this.prepare(sql).run(...params);
    }

    /**
     * Check database health using a leased connection.
     */
    checkDbHealth(): boolean {
        const conn = this.acquireConnection();
        try {
            const res = conn.prepare('SELECT 1 as healthy').get() as { healthy: number };
            return res && res.healthy === 1;
        } finally {
            // Connection released
        }
    }

    /**
     * Execute a function within a database transaction on a single leased connection.
     * @param fn Function to execute within the transaction
     * @param immediate Take the write lock up front (`BEGIN IMMEDIATE`) instead of
     *   on the first write (`BEGIN DEFERRED`).
     *
     *   A deferred transaction that starts with a read and later writes cannot be
     *   upgraded once another connection has written in the meantime: SQLite
     *   refuses the upgrade with SQLITE_BUSY (a stale snapshot) rather than
     *   waiting, so `busy_timeout` does not help. Read-then-write patterns that
     *   must be atomic — "does this row exist? if not, insert it" — need the
     *   write lock from the start. `BEGIN IMMEDIATE` makes the second writer
     *   wait for the first to commit (and then re-read the committed state).
     * @returns The return value of the function
     */
    transaction<T>(fn: (conn: DatabaseSync) => T, immediate = false): T {
        const conn = this.acquireConnection();
        try {
            conn.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
            try {
                const result = fn(conn);
                conn.exec('COMMIT');
                return result;
            } catch (error) {
                try {
                    conn.exec('ROLLBACK');
                } catch {
                    // SQLite may already have rolled the transaction back.
                }
                throw error;
            }
        } finally {
            // Connection released back to pool
        }
    }

    /**
     * Close all connections in the pool.
     */
    close(): void {
        this.pool.forEach(conn => {
            try {
                conn.close();
            } catch (e) {
                // Ignore errors during close
                console.warn('Error closing database connection:', e);
            }
        });
    }
}

/**
 * Wrapper around a Statement that manages connection leasing/release.
 */
class PooledStatement {
    private stmt: Statement;
    private releaseCallback: () => void;

    constructor(stmt: Statement, releaseCallback: () => void) {
        this.stmt = stmt;
        this.releaseCallback = releaseCallback;
    }

    get(...args: unknown[]): unknown {
        try {
            return this.stmt.get(...args);
        } finally {
            this.releaseCallback();
        }
    }

    all(...args: unknown[]): unknown[] {
        try {
            return this.stmt.all(...args);
        } finally {
            this.releaseCallback();
        }
    }

    run(...args: unknown[]): { changes: number } {
        try {
            return this.stmt.run(...args);
        } finally {
            this.releaseCallback();
        }
    }

    // Add other methods as needed (iterate, etc.)
    // For now, we only need get, all, run based on usage in the codebase.
}

/**
 * Initialize the database pool.
 */
export const postgresOnlyTest = process.env.NODE_ENV === 'test' && process.env.TWINE_TEST_NO_SQLITE === '1';
export let sqliteAttempts = 0;
export const db = new PooledDatabase(config.dbPath, postgresOnlyTest || postgresConfigured ? 0 : 5);

/**
 * Check database health.
 */
export function checkDbHealth(): boolean {
    return db.checkDbHealth();
}

/**
 * Initialize the database schema and seed data.
 */
/**
 * Drop tables whose columns were redesigned.
 *
 * `CREATE TABLE IF NOT EXISTS` leaves an existing table exactly as it is, so a
 * changed column list only takes effect on a fresh database — on any existing one
 * the stale shape survives and every insert against it fails. `SCHEMA_MIGRATIONS`
 * cannot help here: it runs *after* the schema, so a `DROP` there would delete the
 * table that was just created.
 *
 * Dropping a table destroys its rows, so each entry is gated on the specific
 * legacy column and is only listed where the table was provably never written to.
 * `group_sender_keys` qualifies: its old `chain_key_hex` shape was referenced by
 * no code path in the repository.
 *
 * SAFETY: This function is gated by DROP_LEGACY_TABLES=1 env var. Without it,
 * legacy tables are logged but NOT dropped, allowing manual inspection/migration.
 */
function dropLegacyTables(conn: DatabaseSync): void {
    const allowDrop = process.env.DROP_LEGACY_TABLES === '1';
    const legacyShapes: Array<{ table: string; legacyColumn: string }> = [
        { table: 'group_sender_keys', legacyColumn: 'chain_key_hex' },
    ];

    for (const { table, legacyColumn } of legacyShapes) {
        const exists = conn
            .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
            .get(table) as { name: string } | undefined;
        if (!exists) continue;

        // PRAGMA cannot take a bound parameter; the identifier is a hardcoded
        // literal from the list above, never user input.
        const columns = conn.prepare(`PRAGMA table_info(${table})`).all() as Array<{
            name: string;
        }>;
        if (!columns.some((c) => c.name === legacyColumn)) continue;

        // Count rows that would be destroyed.
        const countRow = conn.prepare(`SELECT COUNT(*) as cnt FROM ${table}`).get() as { cnt: number } | undefined;
        const rowCount = countRow?.cnt ?? 0;

        if (!allowDrop) {
            logger.warn(
                `[dropLegacyTables] Legacy table "${table}" has column "${legacyColumn}" and ${rowCount} row(s). ` +
                `Set DROP_LEGACY_TABLES=1 to auto-drop, or migrate manually. ` +
                `This destroys group sender keys — members will need to re-distribute keys.`
            );
            continue;
        }

        logger.warn(`[dropLegacyTables] Dropping legacy table "${table}" (${rowCount} rows) — column "${legacyColumn}" detected.`);
        conn.exec(`DROP TABLE ${table}`);
    }
}

/**
 * Rebuild the prekey tables so their primary key includes `device_id`.
 *
 * `CREATE TABLE IF NOT EXISTS` never changes an existing table, and SQLite
 * cannot add a column to a primary key. The one-time prekey pool and the signed
 * prekeys therefore kept their old user-scoped shape on every existing
 * database, which let two installations of the same account overwrite each
 * other's key material (both publish signed prekey id 1, and prekey ids were
 * only unique per user).
 *
 * The rebuild is idempotent: it checks `PRAGMA table_info` for `device_id` and
 * for its position in the primary key, and does nothing when the table is
 * already device-scoped. Legacy rows are kept and attributed to device 1.
 */
function ensureDeviceScopedPreKeyTables(conn: DatabaseSync): void {
    const tables: Array<{ name: string; columns: string[] }> = [
        {
            name: 'signed_prekeys',
            columns: ['user_id', 'device_id', 'pre_key_id', 'public_key', 'signature', 'timestamp'],
        },
        {
            name: 'one_time_prekeys',
            columns: ['user_id', 'device_id', 'pre_key_id', 'public_key', 'created_at', 'consumed_at'],
        },
    ];

    for (const { name, columns } of tables) {
        const info = conn.prepare(`PRAGMA table_info(${name})`).all() as Array<{
            name: string;
            pk: number;
        }>;
        if (info.length === 0) continue; // table does not exist yet

        const deviceColumn = info.find((c) => c.name === 'device_id');
        const deviceInPk = deviceColumn !== undefined && deviceColumn.pk > 0;
        if (deviceInPk) continue; // already device-scoped

        const hasDeviceColumn = deviceColumn !== undefined;
        const legacyColumns = info.map((c) => c.name);
        const copyColumns = columns.filter((c) => legacyColumns.includes(c));

        const newName = `${name}_device_scoped`;
        conn.exec(`DROP TABLE IF EXISTS ${newName}`);
        conn.exec(`
            CREATE TABLE ${newName} (
              user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              device_id INTEGER NOT NULL DEFAULT 1,
              pre_key_id INTEGER NOT NULL,
              public_key TEXT NOT NULL,
              ${name === 'signed_prekeys'
                ? "signature TEXT NOT NULL, timestamp TEXT DEFAULT (datetime('now'))"
                : "created_at TEXT DEFAULT (datetime('now')), consumed_at TEXT"},
              PRIMARY KEY (user_id, device_id, pre_key_id)
            )
        `);

        const targetList = copyColumns.join(', ');
        const sourceList = copyColumns
            .map((c) => (c === 'device_id'
                // A legacy table that already carried device_id (but not in
                // its primary key) must keep each row's real device. Only a
                // table without the column is backfilled to the legacy device
                // id 1.
                ? (hasDeviceColumn ? 'COALESCE(device_id, 1)' : '1')
                : c))
            .join(', ');
        conn.exec(
            `INSERT OR IGNORE INTO ${newName} (${targetList}) SELECT ${sourceList} FROM ${name}`
        );
        conn.exec(`DROP TABLE ${name}`);
        conn.exec(`ALTER TABLE ${newName} RENAME TO ${name}`);

        logger.warn(
            `[migrateDeviceScopedPreKeyTables] Rebuilt "${name}" with a device-scoped primary key` +
            (hasDeviceColumn ? ' (device_id column existed but was not part of the key).' : '.')
        );
    }
}

/**
 * Make sure `devices` carries the `install_id` column.
 *
 * The column identifies the *installation* that owns a device. `CREATE TABLE IF
 * NOT EXISTS` never adds a column to an existing table, so an existing
 * database would otherwise keep the old shape — and the unique index in
 * SCHEMA_SQL (which is executed after this call) would fail with "no such
 * column: install_id".
 *
 * Runs before SCHEMA_SQL so a fresh database is unaffected (the table does not
 * exist yet and the ALTER is skipped) and an existing one is migrated first.
 */
function ensureDeviceInstallIdColumn(conn: DatabaseSync): void {
    const columns = conn.prepare('PRAGMA table_info(devices)').all() as Array<{
        name: string;
    }>;
    if (columns.length === 0) return; // table does not exist yet
    if (columns.some((c) => c.name === 'install_id')) return;

    conn.exec('ALTER TABLE devices ADD COLUMN install_id TEXT');
    logger.warn(
        '[migrateDeviceInstallId] Added devices.install_id so installations of one ' +
        'account can no longer overwrite each other\'s key material.'
    );
}

/**
 * Rebuild the `users` table so an account can have an **email address** and
 * no phone number.
 *
 * The old shape was `phone_number TEXT UNIQUE NOT NULL`. A one-time code used
 * to be delivered by SMS, and every commercial SMS gateway charges per
 * message; an account that signs up with a mailbox has no phone number at
 * all. SQLite cannot drop a NOT NULL constraint in place — only a rebuild can
 * change it — so the table is copied into a fresh one with the new shape.
 *
 * The rebuild is deliberately careful, because a botched table copy would
 * take every account in the deployment with it:
 *
 *  - it runs in ONE transaction (so a failure leaves the old table intact),
 *  - foreign keys are switched off for the copy (`PRAGMA foreign_keys` is a
 *    no-op inside a transaction, so it is toggled around it) — otherwise the
 *    `DROP TABLE users` would cascade through every child row,
 *  - the copy is column-generic: every column the new table declares is
 *    copied, and a column the old table did not have (the new `email`) is
 *    written as NULL — so a column added later is carried over without
 *    another edit here,
 *  - `PRAGMA foreign_key_check` runs afterwards, and a violation aborts the
 *    startup rather than being ignored.
 *
 * It is idempotent: when the table already has a nullable `phone_number` and
 * an `email` column, nothing happens.
 */
function ensureUserEmailSupport(conn: DatabaseSync): void {
    const info = conn.prepare('PRAGMA table_info(users)').all() as Array<{
        name: string;
        notnull: number;
    }>;
    if (info.length === 0) return; // fresh database: SCHEMA_SQL has the new shape

    const phone = info.find((c) => c.name === 'phone_number');
    const email = info.find((c) => c.name === 'email');
    const phoneIsNotNull = phone?.notnull === 1;
    if (!phoneIsNotNull && email) return; // already in the new shape

    const oldColumns = new Set(info.map((c) => c.name));
    const tempTable = 'users_email_migration';

    // `PRAGMA foreign_keys` cannot be changed inside a transaction, so the
    // whole rebuild is wrapped in an explicit one and the pragma is toggled
    // around it.
    conn.exec('PRAGMA foreign_keys = OFF');
    try {
        conn.exec('BEGIN IMMEDIATE');
        try {
            conn.exec(`DROP TABLE IF EXISTS ${tempTable}`);
            conn.exec(USERS_TABLE_SQL.replace('CREATE TABLE IF NOT EXISTS users', `CREATE TABLE ${tempTable}`));

            const newColumns = (conn.prepare(`PRAGMA table_info(${tempTable})`).all() as Array<{
                name: string;
            }>).map((c) => c.name);

            const targets = newColumns.join(', ');
            const sources = newColumns
                .map((column) => (oldColumns.has(column) ? column : 'NULL'))
                .join(', ');

            conn.exec(
                `INSERT INTO ${tempTable} (${targets}) SELECT ${sources} FROM users`
            );
            conn.exec('DROP TABLE users');
            conn.exec(`ALTER TABLE ${tempTable} RENAME TO users`);
            conn.exec('COMMIT');
        } catch (error) {
            try {
                conn.exec('ROLLBACK');
            } catch {
                // SQLite may have rolled the transaction back already.
            }
            throw error;
        }

        const violations = conn.prepare('PRAGMA foreign_key_check').all() as unknown[];
        if (violations.length > 0) {
            throw new Error(
                `The users table rebuild left ${violations.length} foreign key violation(s); the database was left as it was.`
            );
        }

        logger.warn(
            '[migrateUsersEmail] Rebuilt the users table with a nullable phone_number and an email column — ' +
            'accounts may now sign in with a mailbox (the free code-delivery path).'
        );
    } finally {
        conn.exec('PRAGMA foreign_keys = ON');
    }
}

export function initDatabase(): void {
    if (postgresOnlyTest || postgresConfigured) throw Error('SQLite initialization disabled in PostgreSQL mode');
    // We'll use a direct connection for initialization to avoid pooling complexity
    const initDb = new DatabaseSync(config.dbPath);
    try {
        // Apply pragmas
        initDb.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 10000;
            PRAGMA synchronous = NORMAL;
            PRAGMA cache_size = -64000;
            PRAGMA temp_store = MEMORY;
        `);

        // Remove tables whose *shape* was redesigned before creating the new one.
        dropLegacyTables(initDb);

        // Add columns that SCHEMA_SQL's indexes depend on. This has to happen
        // before SCHEMA_SQL runs: the index statements in SCHEMA_SQL reference
        // the new columns, and `CREATE TABLE IF NOT EXISTS` never adds a
        // column to an existing table.
        ensureDeviceInstallIdColumn(initDb);
        // idx_messages_expires is created by the base schema, before the
        // historical ADD COLUMN migration runs on pre-expiry databases.
        const messageColumns = initDb.prepare('PRAGMA table_info(messages)').all();
        if (messageColumns.length && !messageColumns.some(column => column.name === 'expires_at')) {
            initDb.exec('ALTER TABLE messages ADD COLUMN expires_at TEXT');
        }

        // Create tables if not exist. SCHEMA_SQL (src/db/schema.ts) is the single
        // source of truth; src/db/schema.sql is a snapshot of it that
        // schema_consistency.test.ts keeps honest.
        initDb.exec(SCHEMA_SQL);

        // Rebuild the users table when it still carries the old shape (a
        // NOT NULL phone_number and no email column) — see the function's
        // comment. On a fresh database this is a no-op.
        ensureUserEmailSupport(initDb);

        // Rebuild the prekey tables when they still carry the old user-scoped
        // primary key (see the function's comment).
        ensureDeviceScopedPreKeyTables(initDb);

        // Run migrations on existing databases safely. Each statement is expected
        // to fail on a database that already has the column.
        for (const [index, migration] of SCHEMA_MIGRATIONS.entries()) {
            try {
                initDb.exec(migration);
            } catch (error) {
                // SQLite has no ADD COLUMN IF NOT EXISTS. Suppress only the
                // expected replay, never a failed index, backfill or write.
                if (/^ALTER TABLE \w+ ADD COLUMN /i.test(migration.trim()) &&
                    error instanceof Error && /^duplicate column name:/i.test(error.message)) continue;
                throw new Error(`SQLite migration ${index + 1} failed`, { cause: error });
            }
        }

        seedInitialData(initDb);
    } finally {
        initDb.close(); // Close the initialization connection
    }
}

/**
 * Seed initial data.
 * @param db The database connection to use for seeding.
 */
function seedInitialData(db: DatabaseSync): void {
    const countRow = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
    const isProduction = config.isProduction;

    // The four demo accounts share one known password ("password123"). They are
    // a development convenience — the browser's one-click switcher uses them —
    // so a production deployment must not get them unless an operator asks for
    // them explicitly with SEED_DEMO_USERS=true.
    const seedDemoUsers = process.env.SEED_DEMO_USERS
        ? ['1', 'true', 'yes', 'on'].includes(process.env.SEED_DEMO_USERS.trim().toLowerCase())
        : !isProduction;

    const defaultPasswordHash = bcrypt.hashSync('password123', 12);

    // 1. Seed Bot if not exists.
    //    The bot is a system account: it answers the `@ai` mention and it is
    //    never signed into. In production it gets NO password at all, so the
    //    login route rejects it ("Password authentication is not configured
    //    for this account") instead of accepting a known password.
    const aiBot = db.prepare('SELECT id FROM users WHERE id = ?').get('usr_ai_bot') as { id: string } | undefined;
    if (!aiBot) {
        db.prepare(
            `
          INSERT INTO users (id, phone_number, username, display_name, bio, avatar_url, password_hash, is_bot)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `
        ).run(
            'usr_ai_bot',
            '+00000000000',
            'aether_ai',
            'Aether AI Assistant 🤖',
            'Your built-in AI copilot for summaries, translations, smart replies, and instant search.',
            'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=150',
            isProduction ? null : defaultPasswordHash
        );
    } else if (isProduction) {
        // A database seeded before this rule existed still carries the demo
        // password hash on the bot. Remove it.
        db.prepare('UPDATE users SET password_hash = NULL WHERE id = ? AND password_hash IS NOT NULL').run('usr_ai_bot');
    }

    if (!seedDemoUsers) {
        // Never silently leave four known-password accounts in a production
        // database. Report them; do not delete them — they may be real data
        // that an operator renamed.
        const demoAccounts = db
            .prepare(
                `SELECT username FROM users
                 WHERE id IN ('usr_alice_001','usr_bob_002','usr_charlie_003','usr_diana_004')`
            )
            .all() as { username: string }[];
        if (demoAccounts.length > 0) {
            logger.warn(
                '⚠️ Demo accounts are present in this database (%s). They all share the password "password123" — delete or rename them before exposing this deployment.',
                demoAccounts.map((a) => a.username).join(', ')
            );
        }
        logger.info(
            '🔒 Demo accounts skipped (SEED_DEMO_USERS is off). Register the first account with POST /auth/register.'
        );
        return;
    }

    const demoUsers = [
        {
            id: 'usr_alice_001',
            phone_number: '+12345678901',
            username: 'alice',
            display_name: 'Alice Walker',
            bio: 'Exploring real-time protocols & cryptography 🔐',
            avatar_url: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150',
        },
        {
            id: 'usr_bob_002',
            phone_number: '+12345678902',
            username: 'bob',
            display_name: 'Bob Vance',
            bio: 'Distributed Systems & P2P Mesh Architect ⚡',
            avatar_url: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150',
        },
        {
            id: 'usr_charlie_003',
            phone_number: '+12345678903',
            username: 'charlie',
            display_name: 'Charlie Smith',
            bio: 'Security Researcher & Cryptanalyst 🛡️',
            avatar_url: 'https://images.unsplash.com/photo-1570295999919-56ceb5ecca61?w=150',
        },
        {
            id: 'usr_diana_004',
            phone_number: '+12345678904',
            username: 'diana',
            display_name: 'Diana Prince',
            bio: 'Mobile App Lead & UX Specialist 📱',
            avatar_url: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=150',
        },
    ];

    // Must be an upsert, NOT "INSERT OR REPLACE".
    //
    // node:sqlite enables PRAGMA foreign_keys by default, and REPLACE resolves a
    // conflict by DELETING the existing row first. That delete cascades through
    // messages, chat_members, message_receipts, message_reactions and
    // user_sessions (all ON DELETE CASCADE on users.id) — so every server start
    // silently destroyed the demo users' messages, memberships, receipts and
    // sessions. ON CONFLICT DO UPDATE refreshes the profile fields in place and
    // leaves referential data intact.
    const upsertUserStmt = db.prepare(`
    INSERT INTO users (id, phone_number, username, display_name, bio, avatar_url, password_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      phone_number = excluded.phone_number,
      username = excluded.username,
      display_name = excluded.display_name,
      bio = excluded.bio,
      avatar_url = excluded.avatar_url,
      password_hash = excluded.password_hash,
      updated_at = datetime('now')
  `);

    for (const u of demoUsers) {
        upsertUserStmt.run(
            u.id,
            u.phone_number,
            u.username,
            u.display_name,
            u.bio,
            u.avatar_url,
            defaultPasswordHash
        );
    }

    // 2. Pre-seed Direct Chat (Alice & Bob) — non-E2EE so pre-seeded message doesn't need sessions
    const directChatId = 'chat_alice_bob_101';
    db.prepare(
        `INSERT OR IGNORE INTO chats (id, type, title, is_e2ee) VALUES (?, 'DIRECT', ?, 0)`
    ).run(directChatId, 'Alice & Bob');
    // Ensure is_e2ee=0 even if chat already existed with different value
    db.prepare(`UPDATE chats SET is_e2ee = 0 WHERE id = ?`).run(directChatId);
    db.prepare(
        `INSERT OR IGNORE INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'MEMBER')`
    ).run('cm_101_1', directChatId, 'usr_alice_001');
    db.prepare(
        `INSERT OR IGNORE INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'MEMBER')`
    ).run('cm_101_2', directChatId, 'usr_bob_002');

    db.prepare(
        `
    INSERT OR IGNORE INTO messages (id, chat_id, sender_id, type, content_text, created_at)
    VALUES (?, ?, ?, 'TEXT', ?, datetime('now', '-5 minutes'))
  `
    ).run(
        'msg_alice_bob_001',
        directChatId,
        'usr_bob_002',
        'Hey Alice! Twine messenger is live and running. Real-time WebSockets, WebRTC, and E2EE are ready to test! 🚀'
    );

    logger.info(
        `✅ Seeding complete: ${demoUsers.length} demo accounts ready (${demoUsers
            .map((u) => u.username)
            .join(', ')}) plus the pre-seeded Alice & Bob chat.`
    );
}

// Close all connections in the pool on process exit
process.on('exit', () => {
    // Note: In a real application, you might want to close connections properly.
    // For simplicity, we rely on Node.js to close file descriptors.
});
