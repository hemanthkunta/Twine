import {db} from '../../db/index.js';
import {gatewayStore} from '../../db/gatewayStore.js';
import {PresenceService} from '../../services/presence.service.js';

const recent = new WeakMap<object,number>();
export async function noteCursor(socket:object,user:string,payload:any) {
    const {chat_id,offset}=payload ?? {};
    if (!user || typeof chat_id!=='string' || !chat_id || chat_id.length>128 ||
        !Number.isInteger(offset) || offset<0 || offset>1000) return;
    if (Date.now()-(recent.get(socket) ?? 0)<150) return;
    recent.set(socket,Date.now());
    const sql=`SELECT peer.user_id,u.display_name FROM chat_members me
        JOIN chats c ON c.id=me.chat_id AND c.type IN ('DIRECT','GROUP','SUPERGROUP') AND c.disappearing_ttl_seconds=0
        JOIN users u ON u.id=me.user_id
        JOIN chat_members peer ON peer.chat_id=me.chat_id AND peer.user_id<>me.user_id
        WHERE me.chat_id=? AND me.user_id=? AND NOT EXISTS (
            SELECT 1 FROM blocked_users b WHERE
            (b.user_id=me.user_id AND b.blocked_user_id=peer.user_id) OR
            (b.user_id=peer.user_id AND b.blocked_user_id=me.user_id)) LIMIT 101`;
    const rows = (gatewayStore ? (await gatewayStore.query(sql.replace('?','$1').replace('?','$2'),[chat_id,user])).rows
        : db.prepare(sql).all(chat_id,user)) as {user_id:string;display_name:string}[];
    if (!rows.length || rows.length>100) return;
    PresenceService.broadcastToUsers(rows.map(r=>r.user_id),{type:'chat:note_cursor',timestamp:Date.now(),
        payload:{chat_id,user_id:user,name:rows[0].display_name.slice(0,48),offset}});
}
