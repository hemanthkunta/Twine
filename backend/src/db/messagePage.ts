// Both engines store UTC text timestamps. PostgreSQL preserves SQLite rowids
// in an identity column so previously issued composite cursors remain valid.
function messagePageQuery(
    engine: 'sqlite' | 'postgres',
    chatId: string,
    limit: number,
    options: { before?: string | null; viewerId?: string },
    cursor: { createdAt: string; rowid: string } | null
) {
    const params: (string | number)[] = [];
    function bind(value: string | number) {
        params.push(value);
        return engine === 'sqlite' ? '?' : '$' + params.length;
    }
    const now = engine === 'sqlite' ? "datetime('now')" :
        "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')";
    const ordinal = engine === 'sqlite' ? 'CAST(m.rowid AS TEXT) AS rowid,' : '';
    let query = `SELECT ${ordinal} m.*, u.username AS sender_username, u.display_name AS sender_name,
        u.avatar_url AS sender_avatar, u.is_bot AS sender_is_bot
        FROM messages m JOIN visible_profiles u ON m.sender_id = u.id
        WHERE m.chat_id = ${bind(chatId)} AND m.is_deleted = 0
        AND (m.expires_at IS NULL OR m.expires_at > ${now})`;
    if (options.viewerId) {
        query += ` AND EXISTS (SELECT 1 FROM chat_members cm
            WHERE cm.chat_id = m.chat_id AND cm.user_id = ${bind(options.viewerId)}
            AND m.created_at > COALESCE(cm.cleared_at, ''))`;
    }
    if (cursor) {
        query += ` AND (m.created_at, m.rowid) < (${bind(cursor.createdAt)}, CAST(${bind(cursor.rowid)} AS BIGINT))`;
    } else if (options.before) {
        query += ` AND m.created_at < ${bind(options.before)}`;
    }
    // Fetch a lookahead row to determine whether another page exists.
    query += ` ORDER BY m.created_at DESC, m.rowid DESC LIMIT ${bind(limit + 1)}`;
    return { query, params };
}

type Params = (string | number)[];
type Reader<Row> =
    | { engine: 'sqlite'; all(sql: string, params: Params): Row[] }
    | { engine: 'postgres'; query(sql: string, params: Params): Promise<{ rows: Row[] }> };

// Preserve decimal IDs as text across both drivers, including values above 2^53.
function decodeCursor(token: string) {
    const raw = Buffer.from(token, 'base64url').toString('utf8');
    const separator = raw.lastIndexOf('|');
    const rowid = raw.slice(separator + 1);
    if (separator <= 0 || !/^[1-9]\d{0,18}$/.test(rowid) || BigInt(rowid) > 9223372036854775807n) {
        throw new Error('Invalid message cursor');
    }
    return { createdAt: raw.slice(0, separator), rowid };
}

export async function readMessagePage<Row extends { created_at: string; rowid: string }>(
    reader: Reader<Row>, chatId: string, limit: number,
    options: { cursor?: string | null; before?: string | null; viewerId?: string }
) {
    const cursor = options.cursor ? decodeCursor(options.cursor) : null;
    const { query, params } = messagePageQuery(reader.engine, chatId, limit, options, cursor);
    const rows = reader.engine === 'sqlite'
        ? reader.all(query, params) : (await reader.query(query, params)).rows;
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const oldest = rows.at(-1);
    const nextCursor = hasMore && oldest
        ? Buffer.from(`${oldest.created_at}|${oldest.rowid}`).toString('base64url') : null;
    return { rows: rows.reverse(), hasMore, nextCursor };
}
