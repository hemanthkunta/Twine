import {createHash} from 'node:crypto';
import { FederationBridgeService } from './federation.service.js';

const base='http://127.0.0.1:8008';
const access=process.env.TWINE_MATRIX_TOKEN;
const target=process.env.TWINE_MATRIX_ROOM;
const operator=process.env.TWINE_MATRIX_OPERATOR;
const path=base+'/_matrix/client/v3/rooms/'+encodeURIComponent(target??'');
const headers={Authorization:'Bearer '+access,'Content-Type':'application/json'};
const audit=new Map<string,{time:number;outcome:'blocked'|'pending'|'sent'|'unknown'}>();
const retention=24*60*60*1000;
const enabled=(user:string)=>process.env.NODE_ENV!=='production' &&
    process.env.TWINE_LOOPBACK_ONLY==='1' && process.env.TWINE_LOCAL_MATRIX==='1' &&
    !!operator && user===operator && !!access && !!target && /^![^\s/]{1,250}$/.test(target);

function prune() {
    const cutoff=Date.now()-retention;
    for(const [id,row] of audit) if(row.time<cutoff) audit.delete(id);
}
if (process.env.TWINE_LOCAL_MATRIX==='1') setInterval(prune,60000).unref();

async function available() {
    // Refuse encrypted rooms. Only accept a Matrix missing-state response
    // after establishing access to the configured room.
    const options={headers,redirect:'error' as const,signal:AbortSignal.timeout(4000)};
    const state=await fetch(path+'/state/m.room.create/',options);
    if (!state.ok) return false;
    await state.body?.cancel();
    const encryption=await fetch(path+'/state/m.room.encryption/',options);
    if (encryption.status!==404) { await encryption.body?.cancel(); return false; }
    return (await encryption.json() as {errcode?:string}).errcode==='M_NOT_FOUND';
}

export async function matrixStatus(user:string) {
    if(!enabled(user)) return FederationBridgeService.getBridgeStatus();
    prune();
    const events=[...audit.values()].sort((a,b)=>b.time-a.time);
    const sent=events.filter(e=>e.outcome==='sent');
    const connected=await available().catch(()=>false);
    return {enabled:true,homeserver:base,roomAlias:target,xmppBridge:null,
        federationConnected:connected,syncedEventsCount:sent.length,
        lastSyncTime:sent.length?new Date(sent[0].time).toISOString():null,
        supportedProtocols:['Matrix · one-way text'],recent:events.slice(0,10),
        note:connected?'Only announcements you enter here are sent. The local Matrix server and room members can read them.':
            'The local Matrix room is unavailable or encrypted. Publishing is disabled.'};
}

export async function publishMatrix(user:string,input:unknown) {
    if(!enabled(user)) return 403;
    const {body,id,confirmRoom}=(input??{}) as Record<string,unknown>;
    if(confirmRoom!==target || typeof body!=='string' || !body.trim() || body.length>2000 ||
       typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) return 400;
    prune();
    const tx=createHash('sha256').update(JSON.stringify([user,target,id,body])).digest('hex');
    const previous=audit.get(tx);
    if(previous?.outcome==='sent') return 200;
    if(previous?.outcome==='pending') return 409;
    if(audit.size>=2000 || [...audit.values()].filter(e=>e.time>Date.now()-60000).length>=10) return 429;
    const record=(outcome:'blocked'|'pending'|'sent'|'unknown')=>audit.set(tx,{time:Date.now(),outcome});
    // Local outbound policy only. Do not inspect private conversations.
    const normalized=body.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/gu,'');
    if(/-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:password|api[_ -]?key|access[_ -]?token)\s*[:=]|\bbearer\s+\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\d[ -]?){13,19}/iu.test(normalized)) {
        record('blocked');
        return 422;
    }
    record('pending');
    try {
        if(!await available()) {record('blocked');return 403;}
        const response=await fetch(path+'/send/m.room.message/'+tx,{
            method:'PUT',headers,redirect:'error',signal:AbortSignal.timeout(5000),
            body:JSON.stringify({msgtype:'m.text',body})
        });
        if(!response.ok || typeof (await response.json() as {event_id?:string}).event_id!=='string') throw Error();
        record('sent');
        return 200;
    } catch {record('unknown');return 502;}
}
