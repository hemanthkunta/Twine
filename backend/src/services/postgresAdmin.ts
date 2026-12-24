import { randomUUID } from 'node:crypto';
import { gatewayStore } from '../db/gatewayStore.js';
import { ChatAdminError } from './chatAdmin.service.js';

type Action =
    | { kind: 'issue'; digest: string; lifetime: number }
    | { kind: 'requests' }
    | { kind: 'links' }
    | { kind: 'revoke'; digest:string }
    | { kind: 'decide'; digest: string; approve: boolean }
    | { kind: 'check' | 'leave' | 'list' }
    | { kind: 'add'; users: string[] }
    | { kind: 'role'; target: string; role: string }
    | { kind: 'remove' | 'ban' | 'lift'; target: string; reason?: string };

// Serialize changes to one group. Recheck authority under the lock even when
// the route already checked it before validating the request body.
export async function postgresAdmin(chat: string, actor: string, action: Action) {
    return gatewayStore!.adminTransaction(async query => {
        const [group] = await query('SELECT type FROM chats WHERE id=$1 FOR UPDATE',[chat]);
        if (!group) throw new ChatAdminError('CHAT_NOT_FOUND','Chat not found');
        const roleOf = async (id: string) => (await query(
            'SELECT role FROM chat_members WHERE chat_id=$1 AND user_id=$2',[chat,id]))[0]?.role;
        const role = await roleOf(actor);
        if (!role) throw new ChatAdminError('NOT_A_MEMBER','You are not a member of this chat');
        if (!['GROUP','SUPERGROUP','CHANNEL'].includes(group.type) ||
            (action.kind !== 'leave' && role !== 'OWNER' && role !== 'ADMIN'))
            throw new ChatAdminError('NOT_AN_ADMIN','Group administrator required');
        const remove = async (target: string) => {
            await query('DELETE FROM group_sender_keys WHERE chat_id=$1 AND (sender_id=$2 OR recipient_id=$2)',
                [chat,target]);
            await query('DELETE FROM chat_members WHERE chat_id=$1 AND user_id=$2',[chat,target]);
            await query("DELETE FROM outbox_queue WHERE chat_id=$1 AND recipient_user_id=$2 AND status='PENDING'",
                [chat,target]);
        };
        switch (action.kind) {
            case 'issue':
                await query('DELETE FROM group_invites WHERE chat_id=$1 AND expires<=extract(epoch FROM clock_timestamp())',[chat]);
                await query('INSERT INTO group_invites(digest,chat_id,expires) VALUES ($1,$2,floor(extract(epoch FROM clock_timestamp()))::bigint+$3::bigint)',[action.digest,chat,String(action.lifetime)]);
                return [];
            case 'links':
                return query('SELECT digest,expires FROM group_invites WHERE chat_id=$1 ' +
                    'AND expires>extract(epoch FROM clock_timestamp()) ORDER BY expires,digest',[chat]);
            case 'revoke':
                return query('DELETE FROM group_invites WHERE chat_id=$1 AND digest=$2 ' +
                    'AND expires>extract(epoch FROM clock_timestamp()) RETURNING digest',[chat,action.digest]);
            case 'requests':
                return query('SELECT r.digest,u.username,u.display_name FROM join_requests r ' +
                    'JOIN group_invites i ON i.digest=r.digest JOIN users u ON u.id=r.applicant ' +
                    'WHERE i.chat_id=$1 AND i.expires>extract(epoch FROM clock_timestamp())',[chat]);
            case 'decide': {
                const [request] = await query('SELECT r.applicant FROM join_requests r ' +
                    'JOIN group_invites i ON i.digest=r.digest WHERE i.chat_id=$1 AND i.digest=$2 ' +
                    'AND i.expires>extract(epoch FROM clock_timestamp()) FOR UPDATE',[chat,action.digest]);
                if (!request) throw new ChatAdminError('USER_NOT_FOUND','Request expired or already handled');
                if (action.approve) {
                    const [ban] = await query('SELECT id FROM chat_bans WHERE chat_id=$1 AND user_id=$2',
                        [chat,request.applicant]);
                    if (ban) throw new ChatAdminError('USER_IS_BANNED','Lift the ban before approving this user');
                    await query("INSERT INTO chat_members(id,chat_id,user_id,role) VALUES ($1,$2,$3,'MEMBER') " +
                        "ON CONFLICT(chat_id,user_id) DO NOTHING",['cm_'+randomUUID(),chat,request.applicant]);
                }
                // Deleting the link also deletes its pending request via the foreign key.
                await query('DELETE FROM group_invites WHERE digest=$1',[action.digest]);
                return [];
            }
            case 'check': return [];
            case 'leave':
                if (role === 'OWNER') throw new ChatAdminError('OWNER_CANNOT_LEAVE','Transfer ownership first');
                await remove(actor);
                return [];
            case 'add': {
                const ids = [...new Set(action.users.filter(id=>typeof id==='string' && id.trim()))];
                if (!ids.length) throw new ChatAdminError('USER_NOT_FOUND','No user was given');
                const batch = JSON.stringify(ids.map(uid=>({uid,id:'cm_'+randomUUID()})));
                const [counts] = await query(`WITH wanted AS (
                    SELECT * FROM jsonb_to_recordset($2::jsonb) AS d(uid text,id text)
                ), valid AS (
                    SELECT w.*,b.id AS ban FROM wanted w JOIN users u ON u.id=w.uid
                    LEFT JOIN chat_bans b ON b.chat_id=$1 AND b.user_id=w.uid
                ), added AS (
                    INSERT INTO chat_members(id,chat_id,user_id,role,joined_at)
                    SELECT id,$1,uid,'MEMBER',$3 FROM valid WHERE ban IS NULL
                    ON CONFLICT(chat_id,user_id) DO NOTHING
                ) SELECT count(*)::int AS found,count(ban)::int AS banned FROM valid`,
                    [chat,batch,new Date().toISOString()]);
                if (counts.found !== ids.length) throw new ChatAdminError('USER_NOT_FOUND','Unknown user');
                if (counts.banned) throw new ChatAdminError('USER_IS_BANNED','This user is banned. Lift the ban before adding them.');
                return [];
            }
            case 'lift': {
                const lifted = await query('DELETE FROM chat_bans WHERE chat_id=$1 AND user_id=$2 RETURNING id',
                    [chat,action.target]);
                if (!lifted.length) throw new ChatAdminError('NOT_BANNED','User is not banned');
                break;
            }
            case 'role':
            case 'remove':
            case 'ban': {
                const target = action.target;
                const current = await roleOf(target);
                if (action.kind==='ban' && (await query(
                    'SELECT id FROM chat_bans WHERE chat_id=$1 AND user_id=$2',[chat,target])).length)
                    throw new ChatAdminError('ALREADY_BANNED','User is already banned');
                if (!current) throw new ChatAdminError('USER_NOT_FOUND','User is not a member');
                if (action.kind!=='role' && actor===target)
                    throw new ChatAdminError(action.kind==='ban'?'CANNOT_BAN_SELF':'CANNOT_REMOVE_SELF','Use leave instead');
                if (current==='OWNER') {
                    if (action.kind==='role' && action.role==='OWNER') return [];
                    throw new ChatAdminError(action.kind==='role'?'CANNOT_DEMOTE_OWNER':
                        action.kind==='ban'?'CANNOT_BAN_OWNER':'CANNOT_REMOVE_OWNER','Transfer ownership first');
                }
                if (role!=='OWNER' && (current==='ADMIN' || (action.kind==='role' && action.role==='OWNER')))
                    throw new ChatAdminError('ONLY_OWNER_CAN_CHANGE_ADMIN','Only the owner can do this');
                if (action.kind==='role') {
                    if (!['OWNER','ADMIN','MEMBER'].includes(action.role))
                        throw new ChatAdminError('INVALID_ROLE','Invalid member role');
                    if (action.role==='OWNER') await query(
                        "UPDATE chat_members SET role='ADMIN' WHERE chat_id=$1 AND user_id=$2",[chat,actor]);
                    await query('UPDATE chat_members SET role=$3 WHERE chat_id=$1 AND user_id=$2',
                        [chat,target,action.role]);
                    return [];
                }
                await remove(target);
                if (action.kind==='remove') return [];
                await query(`INSERT INTO chat_bans(id,chat_id,user_id,banned_by,reason,created_at)
                    VALUES ($1,$2,$3,$4,$5,$6)`,['ban_'+randomUUID(),chat,target,actor,
                    action.reason?.trim() || null,new Date().toISOString()]);
                break;
            }
        }
        return query(`SELECT b.*,json_build_object('id',u.id,'username',u.username,
            'display_name',u.display_name,'avatar_url',u.avatar_url) AS "user"
            FROM chat_bans b JOIN visible_profiles u ON u.id=b.user_id
            WHERE b.chat_id=$1 ORDER BY b.created_at DESC,b.id DESC`,[chat]);
    });
}
