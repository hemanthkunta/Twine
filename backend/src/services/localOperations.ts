import { db } from '../db/index.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { clusterBroker } from './cluster.service.js';

let lastCheck=0;
let lastRestore=0;
let lastCheckFailed=false;
export function recordRecoveryCheck(ok:boolean,created:boolean) {
    lastCheck=Date.now();
    lastCheckFailed=!ok;
    if(ok && created) lastRestore=lastCheck;
}

export async function localOperations() {
    const start=Date.now();
    const sql=`SELECT COUNT(*) AS total,
        COUNT(CASE WHEN attempts>=max_attempts THEN 1 END) AS exhausted,
        COUNT(CASE WHEN status IN ('PUSH_WEB','PUSH_MOBILE') THEN 1 END) AS alerts,
        MIN(CASE WHEN status IN ('PUSH_WEB','PUSH_MOBILE') THEN created_at END) AS oldest
        FROM outbox_queue`;
    const row=gatewayStore ? (await gatewayStore.query(sql,[])).rows[0] : db.prepare(sql).get();
    const elapsed=Date.now()-start;
    const issues:string[]=[];
    const cluster=!!process.env.GATEWAY_CLUSTER_NAMESPACE;
    const backup=process.env.TWINE_ENCRYPTED_BACKUPS==='1';
    const parsed=row.oldest ? Date.parse(String(row.oldest).replace(' ','T').replace(/(T\d\d:\d\d:\d\d(?:\.\d+)?)$/,'$1Z')) : NaN;
    const age=Number.isFinite(parsed)? Math.max(0,Math.floor((Date.now()-parsed)/1000)):null;
    if(cluster && !clusterBroker.readyForDelivery)issues.push('broker-disconnected');
    if(Number(row.exhausted))issues.push('attempt-limit');
    if(age!==null && age>=300)issues.push('notification-backlog');
    if(elapsed>=2000)issues.push('database-slow');
    if(backup && lastCheckFailed)issues.push('backup-check-failed');
    if(backup && (!lastCheck || Date.now()-lastCheck>26*3600000))issues.push('backup-check-overdue');
    if(backup && lastRestore && Date.now()-lastRestore>26*3600000)issues.push('restore-overdue');
    return {
        engine:gatewayStore?'postgres':'sqlite',databaseMs:elapsed,
        broker:cluster?clusterBroker.readyForDelivery:'disabled',
        pending:Number(row.total),attemptLimit:Number(row.exhausted),notifications:Number(row.alerts),
        oldestNotificationSeconds:age,issues,
        recovery:backup?{lastCheck:lastCheck||null,lastVerifiedRestore:lastRestore||null}:'disabled'
    };
}
