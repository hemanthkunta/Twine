import { gatewayStore } from '../db/gatewayStore.js';
import { DeviceConflictError, DeviceRevokedError, DeviceNotFoundError, toDeviceInfo,
    type PreKeyBundle } from './keyDirectory.service.js';

type Query = (sql:string,args:(string|null)[])=>Promise<any[]>;

async function retire(query:Query,user:string,id:string) {
    const args=[user,id];
    const removed=await query(`UPDATE devices SET is_revoked=1 WHERE user_id=$1 AND device_id=$2
        AND is_revoked=0 RETURNING device_id`,args);
    if (!removed.length) return false;
    await query('DELETE FROM pre_key_bundles WHERE user_id=$1 AND device_id=$2',args);
    await query('DELETE FROM one_time_prekeys WHERE user_id=$1 AND device_id=$2',args);
    await query('DELETE FROM signed_prekeys WHERE user_id=$1 AND device_id=$2',args);
    return true;
}

export class PostgresDevices {
    static async register(user:string, requested:number|undefined, name:string|null, key:string,
        install:string|null, connected:Set<number>, limit:number) {
        return gatewayStore!.adminTransaction(async query=>{
            // Serialize allocation even when the account has no devices yet.
            await query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[user]);
            const devices=await query('SELECT * FROM devices WHERE user_id=$1 ORDER BY device_id FOR UPDATE',[user]);
            const own=install ? devices.find(d=>d.install_id===install) : undefined;
            const id=own?.device_id ?? requested ?? ((devices.at(-1)?.device_id ?? 0)+1);
            const current=devices.find(d=>d.device_id===id);
            if (current?.is_revoked) throw new DeviceRevokedError(user,id);
            if (current?.install_id && current.install_id!==install) throw new DeviceConflictError(user,id);
            const [row]=await query(`INSERT INTO devices(user_id,device_id,device_name,public_key,install_id,last_seen_at)
                VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,device_id) DO UPDATE SET
                device_name=coalesce(excluded.device_name,devices.device_name),
                public_key=coalesce(nullif(excluded.public_key,''),devices.public_key),
                install_id=coalesce(excluded.install_id,devices.install_id),last_seen_at=excluded.last_seen_at
                RETURNING *`,[user,String(id),name,key,install,new Date().toISOString()]);
            const active=await query(`SELECT device_id FROM devices WHERE user_id=$1 AND is_revoked=0
                ORDER BY last_seen_at NULLS FIRST,device_id`,[user]);
            let excess=active.length-limit;
            for (const device of active) {
                if (excess<=0) break;
                if (device.device_id===id || connected.has(device.device_id)) continue;
                await retire(query,user,String(device.device_id));
                excess--;
            }
            return toDeviceInfo(row);
        });
    }

    static revoke(user:string,id:number) {
        return gatewayStore!.adminTransaction(query=>retire(query,user,String(id)));
    }

    static async list(user:string) {
        const result=await gatewayStore!.query(`SELECT d.*,b.identity_key,b.registration_id FROM devices d
            LEFT JOIN pre_key_bundles b USING(user_id,device_id) WHERE d.user_id=$1 ORDER BY d.device_id`,[user]);
        return result.rows.map(row=>({...toDeviceInfo(row),identityKey:row.identity_key,registrationId:row.registration_id}));
    }

    static async get(user:string,id:number) {
        return (await this.list(user)).find(d=>d.deviceId===id);
    }

    static publish(user:string,b:PreKeyBundle) {
        return gatewayStore!.adminTransaction(async query=>{
            const ids=[user,String(b.deviceId)];
            const [device]=await query('SELECT is_revoked FROM devices WHERE user_id=$1 AND device_id=$2 FOR UPDATE',ids);
            if (!device) throw new DeviceNotFoundError(user,b.deviceId);
            if (device.is_revoked) throw new DeviceRevokedError(user,b.deviceId);
            await query(`INSERT INTO pre_key_bundles(user_id,device_id,registration_id,identity_key,signed_pre_key_id,
                signed_pre_key_public,signed_pre_key_signature,pre_key_id,pre_key_public,one_time_pre_keys,updated_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(user_id,device_id) DO UPDATE SET
                registration_id=excluded.registration_id,identity_key=excluded.identity_key,
                signed_pre_key_id=excluded.signed_pre_key_id,signed_pre_key_public=excluded.signed_pre_key_public,
                signed_pre_key_signature=excluded.signed_pre_key_signature,pre_key_id=excluded.pre_key_id,
                pre_key_public=excluded.pre_key_public,one_time_pre_keys=excluded.one_time_pre_keys,
                updated_at=excluded.updated_at`,[...ids,String(b.registrationId),b.identityKey,String(b.signedPreKeyId),
                b.signedPreKeyPublic,b.signedPreKeySignature,String(b.preKeyId),b.preKeyPublic,
                JSON.stringify(b.oneTimePreKeys),new Date().toISOString()]);
            await query(`DELETE FROM one_time_prekeys WHERE user_id=$1 AND device_id=$2 AND consumed_at IS NULL`,ids);
            await query(`INSERT INTO one_time_prekeys(user_id,device_id,pre_key_id,public_key)
                SELECT $1,$2,k.id,k."publicKey" FROM jsonb_to_recordset($3::jsonb) AS k(id int,"publicKey" text)
                ON CONFLICT DO NOTHING`,[...ids,JSON.stringify(b.oneTimePreKeys)]);
            await query('UPDATE devices SET public_key=$3 WHERE user_id=$1 AND device_id=$2',[...ids,b.identityKey]);
        });
    }

    static bundle(user:string,id?:number):Promise<PreKeyBundle|null> {
        return gatewayStore!.adminTransaction(async query=>{
            const [b]=await query(`SELECT b.* FROM devices d JOIN pre_key_bundles b USING(user_id,device_id)
                WHERE d.user_id=$1 AND d.is_revoked=0 AND ($2::int IS NULL OR d.device_id=$2)
                ORDER BY b.updated_at DESC,d.device_id DESC LIMIT 1 FOR UPDATE OF d,b`,[user,id==null?null:String(id)]);
            if (!b) return null;
            const oneTimePreKeys=await query(`UPDATE one_time_prekeys SET consumed_at=$3
                WHERE user_id=$1 AND device_id=$2 AND consumed_at IS NULL AND pre_key_id=(
                    SELECT pre_key_id FROM one_time_prekeys WHERE user_id=$1 AND device_id=$2
                    AND consumed_at IS NULL ORDER BY pre_key_id LIMIT 1)
                RETURNING pre_key_id AS id,public_key AS "publicKey"`,[user,String(b.device_id),new Date().toISOString()]);
            return {deviceId:b.device_id,registrationId:b.registration_id,identityKey:b.identity_key,
                signedPreKeyId:b.signed_pre_key_id,signedPreKeyPublic:b.signed_pre_key_public,
                signedPreKeySignature:b.signed_pre_key_signature,preKeyId:b.pre_key_id,preKeyPublic:b.pre_key_public,
                oneTimePreKeys};
        });
    }
}
