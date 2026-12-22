import {createHmac,randomUUID} from 'node:crypto';
import {config} from '../config/index.js';
import {db} from '../db/index.js';
import {gatewayStore} from '../db/gatewayStore.js';

// Store only a keyed digest of the identifier, never a raw OTP or polling secret.
// All gateways must use the same application secret and UTC-synchronized clocks.
export function digest(value:string) {
    return createHmac('sha256',config.jwtSecret).update('twine-challenge-v1:'+value).digest('hex');
}

async function rows(sql:string,params:string[]) {
    let i=0;
    if (gatewayStore) return (await gatewayStore.query(sql.replaceAll('?',()=>'$'+(++i)),params)).rows;
    return db.prepare(sql).all(...params) as any[];
}
const now = () => new Date().toISOString();
export async function reserve(key:string,data:object,ttl:number,replaceAfter=ttl) {
    const version = randomUUID();
    const expires = new Date(Date.now()+ttl).toISOString();
    await rows('DELETE FROM auth_challenges WHERE expires<=?',[now()]);
    const results = await rows(`INSERT INTO auth_challenges (id,version,payload,expires,created_at) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET version=excluded.version,payload=excluded.payload,
        expires=excluded.expires,created_at=excluded.created_at WHERE auth_challenges.created_at<=? RETURNING version`,
        [digest(key),version,JSON.stringify(data),expires,now(),new Date(Date.now()-replaceAfter).toISOString()]);
    return results.length ? version : undefined;
}
export async function readChallenge<T>(key:string):Promise<{version:string,data:T}|null>{
    const [row] = await rows('SELECT version,payload FROM auth_challenges WHERE id=? AND expires>?',[digest(key),now()]);
    return row ? {version:row.version,data:JSON.parse(row.payload)} : null;
}
// A single conditional mutation arbitrates concurrent requests on different workers.
export async function exchange(key:string, version:string, data?:object) {
    const args = [digest(key),version,now()];
    const where = ' WHERE id=? AND version=? AND expires>? RETURNING id';
    const result = data
        ? await rows('UPDATE auth_challenges SET version=?,payload=?'+where,[randomUUID(),JSON.stringify(data),...args])
        : await rows('DELETE FROM auth_challenges'+where,args);
    return result.length === 1;
}
