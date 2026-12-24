import { createHash } from 'node:crypto';
import { db } from '../db/index.js';
import { gatewayStore } from '../db/gatewayStore.js';

const endpoint = 'http://127.0.0.1:7880';
const key = process.env.TWINE_SFU_KEY;
const secret = process.env.TWINE_SFU_SECRET;
export const largeRoomsEnabled = process.env.NODE_ENV !== 'production'
    && process.env.TWINE_LOOPBACK_ONLY === '1' && process.env.TWINE_LOCAL_SFU === '1'
    && !!key && !!secret && secret.length >= 32;

async function roster(chat:string) {
    // A blocked pair cannot meet, even when two gateways admit users concurrently.
    const sql = `SELECT m.user_id,m.id,u.display_name FROM chat_members m
        JOIN chats c ON c.id=m.chat_id JOIN users u ON u.id=m.user_id
        WHERE m.chat_id=? AND c.type IN ('GROUP','SUPERGROUP')
          AND NOT EXISTS (SELECT 1 FROM blocked_users b
            JOIN chat_members a ON a.user_id=b.user_id AND a.chat_id=c.id
            JOIN chat_members z ON z.user_id=b.blocked_user_id AND z.chat_id=c.id)
        ORDER BY m.id LIMIT 5001`;
    type Member = {user_id:string;id:string;display_name:string};
    const members:Member[] = gatewayStore
        ? (await gatewayStore.query(sql.replace('?','$1'),[chat])).rows
        : db.prepare(sql).all(chat) as Member[];
    if (!members.length || members.length > 5000) return null;
    const version = createHash('sha256').update(JSON.stringify(
        [chat,members.map(m=>[m.id,m.user_id])])).digest('hex');
    return {name:'twine-local-'+version, members};
}

export async function joinLargeRoom(chat:string,user:string) {
    if (!largeRoomsEnabled) return null;
    const group = await roster(chat);
    const member = group?.members.find(m=>m.user_id===user);
    if (!group || !member) return null;
    const {RoomServiceClient,AccessToken} = await import('livekit-server-sdk');
    const service = new RoomServiceClient(endpoint,key,secret);
    const room = await service.createRoom({name:group.name,metadata:chat,
        maxParticipants:32,emptyTimeout:60,departureTimeout:15});
    if (room.maxParticipants !== 32 || room.metadata !== chat) throw Error('Room policy mismatch');
    const token = new AccessToken(key,secret,{identity:user,name:member.display_name,ttl:30});
    token.addGrant({room:group.name,roomJoin:true,canSubscribe:true,canPublish:true,
        canPublishData:false,canUpdateOwnMetadata:false});
    return {url:'ws://127.0.0.1:7880',token:await token.toJwt()};
}

// Any gateway can retire obsolete rooms, including after a missed notification.
let sweeping = false;
export async function reconcileLargeRooms() {
    if (!largeRoomsEnabled || sweeping) return;
    sweeping = true;
    try {
        const {RoomServiceClient} = await import('livekit-server-sdk');
        const service = new RoomServiceClient(endpoint,key,secret);
        for (const room of await service.listRooms()) {
            if (!/^twine-local-[a-f0-9]{64}$/.test(room.name)) continue;
            const group = room.metadata ? await roster(room.metadata).catch(()=>null) : null;
            if (group?.name !== room.name) {
                await service.deleteRoom(room.name).catch(()=>console.warn('Local room cleanup will retry'));
            }
        }
    } catch { console.warn('Local SFU reconciliation unavailable'); }
    finally { sweeping = false; }
}
