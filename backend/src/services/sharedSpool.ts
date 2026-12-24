import {isAbsolute,relative,resolve,sep} from 'node:path';
import {gatewayStore} from '../db/gatewayStore.js';

// Single-host pilot. Both directories must point at the same private volumes
// on every worker. Never put resumable chunks beneath the public upload root.
export const sharedSpool = process.env.TWINE_SHARED_SPOOL==='1';
if (sharedSpool) {
    const {TWINE_PARTS_DIR:parts,UPLOADS_DIR:uploads}=process.env;
    if (!parts || !uploads || !isAbsolute(parts) || !isAbsolute(uploads) ||
        process.env.NODE_ENV==='production' || process.env.TWINE_LOOPBACK_ONLY!=='1' ||
        process.env.TWINE_DB_ENGINE!=='postgres' || !process.env.GATEWAY_CLUSTER_NAMESPACE) {
        throw Error('Shared spool requires loopback development gateways, PostgreSQL and explicit absolute directories');
    }
    for (const [a,b] of [[parts,uploads],[uploads,parts]]) {
        const path=relative(resolve(a),resolve(b));
        if (!isAbsolute(path) && path!=='..' && !path.startsWith('..'+sep)) {
            throw Error('Upload directories must be disjoint');
        }
    }
}

export class SpoolBusy extends Error {}

// One non-waiting transaction lock per volume. Hold it across quota checks,
// part writes, publication and cleanup. Release automatically on worker exit.
export async function withSpool<T>(volume:'parts'|'large',work:()=>Promise<T>):Promise<T> {
    if (!sharedSpool) return work();
    if (!gatewayStore) throw new SpoolBusy('PostgreSQL unavailable');
    return gatewayStore.adminTransaction(async query=>{
        const [lock]=await query('SELECT pg_try_advisory_xact_lock(1953982821,$1::integer) AS held',
            [volume==='parts'?'1':'2']);
        if(!lock?.held) throw new SpoolBusy('Another gateway is updating uploads');
        // A complete 2 GiB digest can take longer than the ordinary 30 s
        // idle limit. Only the transaction holding the spool lock gets this.
        await query("SET LOCAL idle_in_transaction_session_timeout='10min'",[]);
        return work();
    });
}
