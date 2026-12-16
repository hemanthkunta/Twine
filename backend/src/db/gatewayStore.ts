import { randomUUID } from 'node:crypto';
import type { User } from '../types/protocol.js';
import { writePostgresMessage, type MessageWrite, type Pool } from './messageWrites.js';

interface GatewayPool extends Pool {
    end?(): Promise<void>;
    on(event: 'error', listener: (error: Error) => void): unknown;
    query(sql: string, values: (string | number | Buffer | null)[]): Promise<{ rowCount: number | null; rows: any[] }>;
}

// Runtime connections and disposable test pools have separate entry points.
export let gatewayStore: PostgresGatewayStore | undefined;
export async function connectConfiguredStore() {
    if (gatewayStore || process.env.TWINE_DB_ENGINE !== 'postgres') throw Error('Unexpected PostgreSQL initialization');
    const {PGHOST,PGDATABASE,PGUSER,PGPASSWORD,PGSSLROOTCERT,PGPORT='5432'} = process.env;
    if (!PGHOST || !/^[a-z0-9.-]+$/i.test(PGHOST) || !PGDATABASE || !PGUSER || !PGPASSWORD ||
        !/^\d{1,5}$/.test(PGPORT) || Number(PGPORT)<1 || Number(PGPORT)>65535 ||
        process.env.PGSSLMODE!=='verify-full' || process.env.PGHOSTADDR || process.env.PGSERVICE ||
        process.env.PGOPTIONS || process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') {
        throw Error('PostgreSQL requires explicit host, database, credentials and verified TLS');
    }
    const {readFileSync}=await import('node:fs');
    const {Pool}=await import('pg');
    const pool=new Pool({
        host:PGHOST,port:Number(PGPORT),database:PGDATABASE,user:PGUSER,password:PGPASSWORD,
        ssl:{rejectUnauthorized:true,ca:PGSSLROOTCERT ? readFileSync(PGSSLROOTCERT,'utf8') : undefined},
        options:'-c search_path=twine -c timezone=UTC',max:5,connectionTimeoutMillis:8000,
        statement_timeout:30000,idle_in_transaction_session_timeout:30000,
    });
    pool.on('error',()=>console.warn('PostgreSQL idle connection closed'));
    try {
        const {rows}=await pool.query(`SELECT current_schema()='twine' AND NOT rolsuper AND NOT rolcreatedb
            AND NOT rolcreaterole AND NOT rolbypassrls AND NOT has_schema_privilege('twine','CREATE')
            AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='twine'
                AND EXISTS (SELECT 1 FROM aclexplode(coalesce(nspacl,acldefault('n',nspowner))) a
                    WHERE a.grantee=0 AND a.privilege_type='USAGE'))
            AND EXISTS (SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
            AND NOT pg_is_in_recovery() AS safe FROM pg_roles WHERE rolname=current_user`);
        if (!rows[0]?.safe) throw Error('Expected a restricted runtime role on the private twine schema');
        const {SCHEMA_SQL}=await import('./schema.js');
        const tables=Array.from(SCHEMA_SQL.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/gi),m=>m[1]);
        tables.push('message_write_keys');
        const objects=await pool.query(`SELECT table_name FROM information_schema.tables
            WHERE table_schema='twine' AND table_type='BASE TABLE'
            AND has_table_privilege(format('%I.%I',table_schema,table_name),'SELECT')
            AND has_table_privilege(format('%I.%I',table_schema,table_name),'INSERT')
            AND has_table_privilege(format('%I.%I',table_schema,table_name),'UPDATE')
            AND has_table_privilege(format('%I.%I',table_schema,table_name),'DELETE')`);
        const present=new Set(objects.rows.map(r=>r.table_name));
        if (!tables.every(t=>present.has(t))) throw Error('Incomplete Twine migration or missing table permissions');
        await pool.query('SELECT m.rowid,q.membership_id FROM messages m, outbox_queue q, visible_profiles v LIMIT 0');
        gatewayStore=new PostgresGatewayStore(pool);
    } catch(error) {
        await pool.end();
        throw error;
    }
}
export function installRehearsalStore(pool: GatewayPool) {
    if (process.env.NODE_ENV !== 'test' || gatewayStore ||
        (process.env.GATEWAY_CLUSTER_NAMESPACE && process.env.TWINE_TEST_PG_GATEWAYS !== '1'))
        throw Error('Expected a fresh gateway test process');
    // pg evicts broken idle connections itself. An unhandled pool error would
    // otherwise terminate the gateway during a database restart.
    pool.on('error', () => console.warn('PostgreSQL gateway lost an idle connection'));
    gatewayStore = new PostgresGatewayStore(pool);
}

class PostgresGatewayStore {
    private pool: GatewayPool;
    constructor(pool: GatewayPool) { this.pool = pool; }
    async close() { await this.pool.end?.(); }

    readonly engine = 'postgres' as const;
    async query(sql: string, values: (string | number | Buffer | null)[]) {
        return this.pool.query(sql, values);
    }

    async register(account: {id:string;phone:string;username:string;display:string;bio:string;
        avatar:string;passwordHash:string}, sessionHash:string, device:string, type:string, ip?:string) {
        const sessionId = 'sess_' + randomUUID().replaceAll('-', '').slice(0,20);
        await this.pool.query(`WITH account AS (
            INSERT INTO users(id,phone_number,username,display_name,bio,avatar_url,password_hash)
            VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id
        ) INSERT INTO user_sessions(id,user_id,refresh_token_hash,device_name,device_type,ip_address)
            SELECT $8,id,$9,$10,$11,$12 FROM account`,
            [account.id,account.phone,account.username,account.display,account.bio,account.avatar,
                account.passwordHash,sessionId,sessionHash,device,type,ip ?? null]);
        return sessionId;
    }

    async passwordAccount(identifier:string) {
        const result = await this.pool.query(`SELECT id,password_hash FROM users
            WHERE lower(username)=$1 OR phone_number=$2 LIMIT 1`,
            [identifier.trim().toLowerCase(),identifier.trim()]);
        return result.rows[0] as {id:string;password_hash:string|null} | undefined;
    }

    async profile(id: string): Promise<User | null> {
        const result = await this.pool.query(`SELECT id,phone_number,email,username,display_name,bio,
            avatar_url,is_2fa_enabled,is_bot,last_seen_at,created_at,updated_at FROM users WHERE id=$1`, [id]);
        const row = result.rows[0];
        return row ? {...row,is_bot:Boolean(row.is_bot),is_2fa_enabled:Boolean(row.is_2fa_enabled)} : null;
    }

    async otpProfile(channel: 'email'|'sms', value:string, displayName:string) {
        const column = channel === 'email' ? 'email' : 'phone_number';
        const id = 'usr_' + randomUUID().replaceAll('-', '').slice(0,16);
        await this.pool.query(`INSERT INTO users(id,${column},display_name) VALUES ($1,$2,$3)
            ON CONFLICT (${column}) DO NOTHING`,[id,value,displayName]);
        const result = await this.pool.query(`SELECT id FROM users WHERE ${column}=$1`,[value]);
        const user = result.rows[0] && await this.profile(result.rows[0].id);
        if (!user) throw Error('OTP account unavailable');
        return user as User;
    }

    async updateProfile(id:string, patch:{username?:string;displayName?:string;bio?:string;avatarUrl?:string}) {
        const result = await this.pool.query(`UPDATE users SET username=COALESCE($2,username),
            display_name=COALESCE($3,display_name),bio=COALESCE($4,bio),avatar_url=COALESCE($5,avatar_url),
            updated_at=to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')
            WHERE id=$1 AND ($5::text IS NULL OR $5 NOT LIKE '/uploads/%' OR EXISTS (
              SELECT 1 FROM media_upload_owners WHERE media_url=$5 AND user_id=$1))`,
            [id,patch.username?.trim().toLowerCase() || null,patch.displayName?.trim() ?? null,
                patch.bio ?? null,patch.avatarUrl ?? null]);
        if (result.rowCount !== 1) throw Error('Profile or owned avatar unavailable');
        return this.profile(id);
    }

    async createSession(user: {id:string;display_name:string}, hash: string, deviceName: string,
        deviceType: string, ipAddress?: string) {
        const id = 'sess_' + randomUUID().replaceAll('-', '').slice(0,20);
        await this.pool.query(`INSERT INTO user_sessions
            (id,user_id,device_name,device_type,refresh_token_hash,ip_address)
            VALUES ($1,$2,$4,$5,$3,$6)`, [id,user.id,hash,deviceName,deviceType,ipAddress ?? null]);
        return id;
    }

    async validateSession(id: string, user: string) {
        const result = await this.pool.query(`UPDATE user_sessions SET
            last_active_at=to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')
            WHERE id=$1 AND user_id=$2 AND is_revoked=0`, [id,user]);
        return result.rowCount === 1;
    }

    async rotateSession(previous: string, next: string) {
        const result = await this.pool.query(`UPDATE user_sessions SET refresh_token_hash=$2,
            last_active_at=to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')
            WHERE refresh_token_hash=$1 AND is_revoked=0 RETURNING id,user_id`, [previous,next]);
        if (result.rowCount !== 1) throw Error('Invalid or revoked refresh token');
        return result.rows[0] as {id:string;user_id:string};
    }

    async sessions(user: string) {
        return (await this.pool.query(`SELECT id,user_id,device_name,device_type,client_version,
            ip_address,last_active_at,created_at FROM user_sessions
            WHERE user_id=$1 AND is_revoked=0 ORDER BY last_active_at DESC`, [user])).rows;
    }

    async revokeSession(user: string, id: string) {
        await this.pool.query(`UPDATE user_sessions SET is_revoked=1,refresh_token_hash=NULL
            WHERE user_id=$1 AND id=$2 AND is_revoked=0`, [user,id]);
    }

    async queryIn<T>(sql: string, ids: string[]): Promise<T[]> {
        if (!ids.length) return [];
        const params = ids.map((_, i) => '$' + (i + 1)).join(',');
        return (await this.pool.query(sql.replace('{{IN}}', params), ids)).rows;
    }

    async setBlock(user: string, target: string, block: boolean) {
        if (!user || !target || user === target) return false;
        if (!block) return (await this.pool.query(
            'DELETE FROM blocked_users WHERE user_id=$1 AND blocked_user_id=$2',[user,target])).rowCount === 1;
        const result = await this.pool.query(`WITH target AS (SELECT id FROM users WHERE id=$2),
            added AS (INSERT INTO blocked_users(id,user_id,blocked_user_id,created_at)
                SELECT $3,$1,id,$4 FROM target ON CONFLICT(user_id,blocked_user_id) DO NOTHING)
            SELECT id FROM target`,[user,target,'blk_'+randomUUID(),new Date().toISOString()]);
        return result.rowCount === 1;
    }

    async blockedIds(user: string, bothDirections = false): Promise<string[]> {
        const sql = 'SELECT blocked_user_id AS id FROM blocked_users WHERE user_id=$1';
        const reverse = ' UNION SELECT user_id AS id FROM blocked_users WHERE blocked_user_id=$1';
        return (await this.pool.query(bothDirections ? sql+reverse : sql,[user])).rows.map(row=>row.id);
    }

    async vote(poll:string,option:string,user:string) {
        const client = await this.pool.connect();
        let discard = false;
        try {
            await client.query('BEGIN');
            const allowed = await client.query(`SELECT p.id FROM polls p
                JOIN messages m ON m.type='POLL' AND m.media_metadata::jsonb->>'pollId'=p.id
                JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=$2
                WHERE p.id=$1 AND p.closed=0 AND m.is_deleted=0 AND m.created_at>COALESCE(cm.cleared_at,'')
                AND (m.expires_at IS NULL OR m.expires_at::timestamp > statement_timestamp() AT TIME ZONE 'UTC')
                FOR UPDATE OF p FOR SHARE OF cm,m`,[poll,user]);
            if (!allowed.rowCount) throw Error('You are not a member of this chat');
            await client.query(`INSERT INTO poll_votes(poll_id,option_id,user_id) VALUES ($1,$2,$3)
                ON CONFLICT(poll_id,user_id) DO UPDATE SET option_id=excluded.option_id`,[poll,option,user]);
            await client.query(`UPDATE polls SET total_votes=(SELECT COUNT(*) FROM poll_votes WHERE poll_id=$1)
                WHERE id=$1`,[poll]);
            await client.query('COMMIT');
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch { discard=true; }
            throw error;
        } finally { client.release(discard); }
    }

    async isMember(chat: string, user: string) {
        const result = await this.pool.query(
            'SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2', [chat,user]);
        return result.rowCount === 1;
    }

    async setTimer(chat: string, user: string, seconds: number) {
        const result = await this.pool.query(`UPDATE chats SET disappearing_ttl_seconds=$3
            WHERE id=$1 AND EXISTS (SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2)`,
            [chat,user,seconds]);
        return result.rowCount === 1;
    }

    async expiration(chat: string, override?: number | null): Promise<string | null> {
        const result = await this.pool.query(`SELECT CASE WHEN ttl > 0 THEN
            to_char((statement_timestamp() AT TIME ZONE 'UTC') +
                LEAST(ttl,31536000) * interval '1 second','YYYY-MM-DD HH24:MI:SS')
            END AS expiration FROM (SELECT COALESCE($2::integer,disappearing_ttl_seconds)
                AS ttl FROM chats WHERE id=$1) settings`,[chat,override ?? null]);
        if (!result.rows.length) throw Error('Missing chat for disappearing timer');
        return result.rows[0].expiration;
    }

    async deleteExpired(): Promise<{id:string;chat_id:string}[]> {
        await this.pool.query(`DELETE FROM submission_tombstones WHERE expires_at <=
            to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')`, []);
        const result = await this.pool.query(`WITH batch AS (
            SELECT id FROM messages WHERE expires_at IS NOT NULL AND expires_at <=
                to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')
            ORDER BY expires_at,id LIMIT 200 FOR UPDATE SKIP LOCKED
        ), completed AS (
            DELETE FROM scheduled_messages WHERE sent_message_id IN (SELECT id FROM batch)
        ) DELETE FROM messages m USING batch WHERE m.id=batch.id RETURNING m.id,m.chat_id`,[]);
        return result.rows;
    }

    async setMuted(chat: string, user: string, muted: boolean) {
        const result = await this.pool.query(
            'UPDATE chat_members SET is_muted=$3 WHERE chat_id=$1 AND user_id=$2',
            [chat,user,muted ? 1 : 0]);
        return result.rowCount === 1;
    }

    async slowMode(chat: string, user: string, seconds?: number): Promise<number | null> {
        // Authorize and write in one statement. Lock the membership during a
        // change so removal or demotion cannot race a separate permission check.
        const admin = `SELECT cm.chat_id FROM chat_members cm JOIN chats c ON c.id=cm.chat_id
            WHERE cm.chat_id=$1 AND cm.user_id=$2 AND cm.role IN ('OWNER','ADMIN')
            AND c.type IN ('GROUP','SUPERGROUP')`;
        if (seconds === undefined) {
            const result = await this.pool.query(`SELECT COALESCE(s.seconds,0) AS seconds
                FROM (${admin}) a LEFT JOIN group_slow_mode s USING(chat_id)`,[chat,user]);
            return result.rows.length ? Number(result.rows[0].seconds) : null;
        }
        const change = seconds === 0
            ? 'DELETE FROM group_slow_mode WHERE chat_id IN (SELECT chat_id FROM allowed)'
            : `INSERT INTO group_slow_mode(chat_id,seconds) SELECT chat_id,$3 FROM allowed
               ON CONFLICT(chat_id) DO UPDATE SET seconds=EXCLUDED.seconds`;
        const result = await this.pool.query(`WITH allowed AS (${admin} FOR UPDATE OF cm),
            changed AS (${change}) SELECT chat_id FROM allowed`,
            seconds === 0 ? [chat,user] : [chat,user,seconds]);
        return result.rowCount === 1 ? seconds : null;
    }

    async markRead(chat: string, user: string, message: string | null = null) {
        // A concurrent socket and read-all request may race. Only the insert
        // winner returns the message ID for view counting and notification.
        const result = await this.pool.query(`INSERT INTO message_receipts(id,message_id,user_id,status)
            SELECT 'rcpt_' || gen_random_uuid()::text,m.id,cm.user_id,'READ'
            FROM messages m JOIN chat_members cm ON cm.chat_id=m.chat_id
            WHERE m.chat_id=$1 AND cm.user_id=$2 AND ($3::text IS NULL OR m.id=$3)
              AND m.sender_id<>cm.user_id AND m.is_deleted=0
              AND m.created_at>COALESCE(cm.cleared_at,'')
              AND (m.expires_at IS NULL OR m.expires_at>to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS'))
              AND NOT EXISTS (SELECT 1 FROM message_receipts r WHERE r.message_id=m.id
                  AND r.user_id=cm.user_id AND r.status='READ')
            ORDER BY m.rowid
            ON CONFLICT (message_id,user_id,status) DO NOTHING RETURNING message_id`, [chat,user,message]);
        return result.rows.map(row => String(row.message_id));
    }

    async memberIds(chat: string): Promise<string[]> {
        return (await this.pool.query('SELECT user_id FROM chat_members WHERE chat_id=$1',[chat]))
            .rows.map(row => row.user_id);
    }

    async canSend(chat: string, user: string) {
        return (await this.pool.query(`SELECT 1 FROM chat_members m JOIN chats c ON c.id=m.chat_id
            WHERE m.chat_id=$1 AND m.user_id=$2 AND (c.type<>'CHANNEL' OR m.role IN ('OWNER','ADMIN'))`,
            [chat,user])).rowCount === 1;
    }

    async adminTransaction<T>(work: (query: (sql:string, args:(string|null)[]) => Promise<any[]>) => Promise<T>) {
        const client = await this.pool.connect();
        let discard = false;
        try {
            await client.query('BEGIN');
            const result = await work(async (sql,args) => {
                const response = await client.query(sql,args) as {rowCount:number|null; rows:any[]};
                return response.rows;
            });
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch { discard = true; }
            throw error;
        } finally {
            client.release(discard);
        }
    }

    async members(chat: string) {
        return (await this.pool.query(`SELECT cm.*,u.username,u.display_name,u.avatar_url,u.is_bot
            FROM chat_members cm JOIN visible_profiles u ON cm.user_id=u.id
            WHERE cm.chat_id=$1`, [chat])).rows;
    }

    async ensureSaved(user: string) {
        await this.pool.query(`WITH created AS (
            INSERT INTO chats(id,type,title,description,is_e2ee)
            SELECT $1,'SAVED','Saved Messages','Personal cloud storage & notes',1
            WHERE NOT EXISTS (SELECT FROM chats c JOIN chat_members cm ON cm.chat_id=c.id
                              WHERE c.type='SAVED' AND cm.user_id=$2)
            ON CONFLICT DO NOTHING RETURNING id
        ) INSERT INTO chat_members(id,chat_id,user_id,role) SELECT $3,id,$2,'OWNER' FROM created`,
            ['saved_'+user,user,'cm_saved_'+user]);
    }

    async save(message: MessageWrite, recipients: ReadonlySet<string>, tempId: string, scheduleId?: string) {
        await writePostgresMessage(this.pool, message, Array.from(recipients, recipientId => ({
            recipientId, tempId, id: 'replay_' + randomUUID(),
            frame: {type:'chat:new_message',timestamp:Date.now(),payload:{message_id:message.id}},
        })),scheduleId);
    }

    async load(id: string) {
        const result = await this.pool.query(`SELECT m.*, u.username AS sender_username,
            u.display_name AS sender_name, u.avatar_url AS sender_avatar, u.is_bot AS sender_is_bot
            FROM messages m JOIN visible_profiles u ON u.id=m.sender_id
            WHERE m.id=$1 AND m.is_deleted=0 AND (m.expires_at IS NULL OR
            m.expires_at::timestamp > clock_timestamp() AT TIME ZONE 'UTC')`, [id]);
        return result.rows[0];
    }

    async edit(id: string, sender: string, text: string) {
        const result = await this.pool.query(`UPDATE messages m
            SET content_text=$3, is_edited=1,
                edit_timestamp=to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')
            FROM chat_members cm WHERE m.id=$1 AND m.sender_id=$2
            AND cm.chat_id=m.chat_id AND cm.user_id=$2 AND m.is_deleted=0
            AND m.ciphertext_payload IS NULL
            AND (m.expires_at IS NULL OR m.expires_at::timestamp > clock_timestamp() AT TIME ZONE 'UTC')`,
            [id,sender,text]);
        return result.rowCount === 1;
    }

    async deleteMessage(id: string, actor: string, moderator: boolean) {
        // Remove pending delivery references in the same statement as the soft delete.
        const result = await this.pool.query(`WITH removed AS (
            UPDATE messages m SET is_deleted=1 FROM chat_members cm JOIN chats c ON c.id=cm.chat_id
            WHERE m.id=$1 AND cm.chat_id=m.chat_id AND cm.user_id=$2 AND m.is_deleted=0
              AND (m.sender_id=$2 OR ($3::boolean AND c.type IN ('GROUP','CHANNEL','SUPERGROUP')
                   AND cm.role IN ('OWNER','ADMIN')))
            RETURNING m.id,m.chat_id
        ), cancelled AS (
            DELETE FROM outbox_queue q USING removed r WHERE q.message_id=r.id
              AND q.status='PENDING'
        ) SELECT chat_id FROM removed`, [id,actor,String(moderator)]);
        return {success:result.rowCount === 1,chatId:result.rows[0]?.chat_id as string | undefined};
    }

    async next(user: string) {
        const result = await this.pool.query(`SELECT q.id,q.message_id FROM outbox_queue q
            LEFT JOIN messages m ON m.id=q.message_id
            WHERE q.recipient_user_id=$1 AND q.status='PENDING' AND left(q.id,7)='replay_'
            ORDER BY m.rowid LIMIT 1`, [user]);
        return result.rows[0];
    }

    async pending(user: string) {
        const result = await this.pool.query(`SELECT count(*)::int AS n FROM outbox_queue
            WHERE recipient_user_id=$1 AND status='PENDING'`, [user]);
        return result.rows[0].n as number;
    }

    async eligible(id: string, user: string) {
        const result = await this.pool.query(`SELECT cm.id FROM outbox_queue q
            JOIN messages m ON m.id=q.message_id AND m.chat_id=q.chat_id
            JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=q.recipient_user_id
            WHERE q.id=$1 AND q.recipient_user_id=$2 AND q.status='PENDING'
            AND cm.id=q.membership_id AND m.is_deleted=0
            AND q.created_at::timestamp > (clock_timestamp() AT TIME ZONE 'UTC') - interval '7 days'
            AND (m.expires_at IS NULL OR m.expires_at::timestamp > clock_timestamp() AT TIME ZONE 'UTC')
            AND m.created_at>COALESCE(cm.cleared_at,'')
            AND NOT EXISTS (SELECT FROM message_receipts r WHERE r.message_id=m.id
                AND r.user_id=cm.user_id AND r.status IN ('DELIVERED','READ'))
            AND NOT EXISTS (SELECT FROM blocked_users b WHERE
                (b.user_id=cm.user_id AND b.blocked_user_id=m.sender_id) OR
                (b.user_id=m.sender_id AND b.blocked_user_id=cm.user_id))`, [id,user]);
        return result.rows[0]?.id as string | undefined;
    }

    async delivered(message: string, user: string) {
        await this.pool.query(`INSERT INTO message_receipts(id,message_id,user_id,status)
            VALUES ($1,$2,$3,'DELIVERED') ON CONFLICT DO NOTHING`, ['rcpt_'+randomUUID(),message,user]);
    }

    async remove(id: string) {
        await this.pool.query("DELETE FROM outbox_queue WHERE id=$1 AND left(id,7)='replay_'", [id]);
    }
}
