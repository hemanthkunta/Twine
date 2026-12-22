// Validate the wire format without decrypting any message. Cryptographic
// authenticity is checked by the recipient.
function decode(value: unknown) {
    if (typeof value !== 'string' || !value || value.length > 1_000_000) throw Error('Invalid envelope');
    const bytes = Buffer.from(value, 'base64');
    if (bytes.toString('base64') !== value) throw Error('Invalid base64');
    return bytes;
}
const positive = (id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
export function validEnvelope(payload: unknown, sender: string, group: boolean) {
    if (typeof payload !== 'string' || payload.length > 1_000_000) return false;
    try {
        if (group) {
            const e = JSON.parse(payload);
            return e.v === 1 && e.g === 1 && e.s === sender && Number.isSafeInteger(e.it) && e.it >= 0 &&
                decode(e.n).length === 12 && decode(e.c).length > 16;
        }
        const e = JSON.parse(decode(payload).toString());
        if (e.type !== 'multi_device' || !positive(e.senderDeviceId) || !Array.isArray(e.envelopes) ||
            !e.envelopes.length || e.envelopes.length > 64) return false;
        const seen = new Set<number>();
        for (const item of e.envelopes) {
            if (!positive(item.deviceId) || seen.has(item.deviceId)) return false;
            seen.add(item.deviceId);
            const part = JSON.parse(decode(item.envelope).toString());
            if (![1,3].includes(part.type) || !Array.isArray(part.body) || part.body.length < 16 ||
                !part.body.every((v: number) => Number.isInteger(v) && v >= 0 && v <= 255)) return false;
        }
        return true;
    } catch { return false; }
}

// A forwarded file derives its grant from a live, visible source message.
// Never authorize an upload merely because its path was included in a frame.
export function mediaGrant(engine: 'sqlite'|'postgres', sender: string, url: string, source?: string|null) {
    if (!/^\/uploads\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(url)) throw Error('Invalid attachment');
    const pg = engine === 'postgres';
    const now = pg ? "to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')" : "datetime('now')";
    let sql = source
        ? `SELECT 1 FROM messages m JOIN chat_members cm ON m.chat_id=cm.chat_id
            WHERE cm.user_id=? AND m.media_url=? AND m.id=? AND m.is_deleted=0
            AND m.created_at>COALESCE(cm.cleared_at,'') AND (m.expires_at IS NULL OR m.expires_at>${now})`
        : 'SELECT 1 FROM media_upload_owners WHERE user_id=? AND media_url=?';
    let idx=0;
    if (pg) sql=sql.replaceAll('?',()=>'$'+(++idx))+' FOR SHARE';
    return {sql,params:source ? [sender,url,source] : [sender,url]};
}
export const sqliteLifetime = "created_at > datetime('now','-30 days') AND last_active_at > datetime('now','-7 days')";
export const pgLifetime = "created_at::timestamp > (statement_timestamp() AT TIME ZONE 'UTC') - interval '30 days' AND last_active_at::timestamp > (statement_timestamp() AT TIME ZONE 'UTC') - interval '7 days'";
