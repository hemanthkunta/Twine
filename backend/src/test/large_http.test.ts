// Run after building backend. All storage and users belong to this disposable drill.
import assert from 'node:assert/strict';
import {fork,type ChildProcess} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import express from 'express';

const size=4*1024**2;
if (process.send && process.argv[2]==='serve') {
    const {initDatabase,db}=await import('../db/index.js');
    const {router}=await import('../http/routes.js');
    initDatabase();
    const app=express();
    app.use(express.json({limit:'8mb'}));
    app.use('/api',router);
    const server=app.listen(0,'127.0.0.1');
    await once(server,'listening');
    process.send((server.address() as {port:number}).port);
    process.on('message',msg=>{
        if (typeof msg==='string' && msg.startsWith('/uploads/large_')) {
            assert.ok(db.prepare("SELECT 1 FROM media_upload_owners WHERE media_url=? AND user_id='usr_alice_001'").get(msg));
            db.prepare("INSERT INTO messages(id,chat_id,sender_id,type,media_url) VALUES('demo-upload','chat_alice_bob_101','usr_alice_001','FILE',?)").run(msg);
            process.send!('linked');
        }
    });
    process.on('disconnect',()=>process.exit());
} else {
    const dir=await mkdtemp(join(tmpdir(),'twine-http-'));
    const length=process.argv.includes('--full') ? 2**31 : 51*1024**2+17;
    let child:ChildProcess|undefined;
    let base='',alice='',bob='';
    async function stop() {
        if (child && child.exitCode===null && !child.signalCode) {
            const exit=once(child,'exit');
            child.kill();
            await exit;
        }
    }
    async function post(path:string,body:object,token='',status=200) {
        for(let i=0;i<6;i++) {
            const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',
                Authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(180000)});
            const result=await response.json() as any;
            if (response.status===429) {await wait(500);continue;}
            assert.equal(response.status,status,result.error ?? path);
            return result;
        }
        throw Error('Rate limit did not recover');
    }
    async function start() {
        child=fork(new URL(import.meta.url),['serve'],{execArgv:['--max-old-space-size=256'],
            env:{...process.env,DB_PATH:join(dir,'db'),UPLOADS_DIR:join(dir,'uploads'),
                TWINE_PARTS_DIR:join(dir,'parts'),NODE_ENV:'test',SEED_DEMO_USERS:'true',
                MEDIA_BACKEND:'local',GATEWAY_CLUSTER_NAMESPACE:'',DB_ENGINE:'sqlite',
                TWINE_TEST_NO_SQLITE:'',TWINE_ENCRYPTED_BACKUPS:'',DB_BACKUP_DIR:''}});
        const [port]=await once(child,'message',{signal:AbortSignal.timeout(45000)});
        base='http://127.0.0.1:'+port+'/api';
        const login=async(userId:string)=>{
            const response=await post('/auth/demo-login',{userId});
            return response.accessToken ?? response.token;
        };
        alice=await login('usr_alice_001');
        bob=await login('usr_bob_002');
        assert.ok(alice && bob);
    }
    try {
        const part=(offset:number)=>Buffer.alloc(Math.min(size,length-offset),'part '+offset+'\n');
        const full=createHash('sha256');
        for(let i=0;i<length;i+=size) full.update(part(i));
        const digest=full.digest('hex');
        console.log('Generated SHA-256 for',length,'bytes');
        await start();
        const meta={digest,length,fileName:'large.txt',mimeType:'text/plain'};
        const send=(extra:object={},status=200)=>post('/media/large',{...meta,...extra},alice,status);
        function chunk(offset:number) {
            const bytes=part(offset);
            return {offset,data:bytes.toString('base64'),checksum:createHash('sha256').update(bytes).digest('hex')};
        }
        await send({length:2**31+1},400);
        await send({...chunk(0),checksum:'f'.repeat(64)},400);
        assert.equal((await send()).offset,0);
        await send(chunk(0));
        await send({cancel:true});
        assert.equal((await send()).offset,0);
        let result=await send(chunk(0));
        assert.equal(result.offset,size);
        assert.equal((await post('/media/large',meta,bob)).offset,0);
        await send(chunk(0),409);
        await stop();
        await start();
        result=await send();
        assert.equal(result.offset,size);
        console.log('PASS oversize, checksum, cancellation, isolation, duplicate and restart');
        for(let i=size;i<length;i+=size) {
            result=await send(chunk(i));
            assert.equal(result.offset,Math.min(length,i+size));
            if (result.offset%(256*1024**2)===0) console.log('Accepted bytes',result.offset);
        }
        assert.equal(result.media.fileSize,length);
        assert.deepEqual(await send(),result);
        const url=result.media.url;
        const headers={Authorization:'Bearer '+bob};
        const denied=await fetch(base+url,{headers});
        assert.equal(denied.status,403);
        await denied.body?.cancel();
        const linked=once(child!,'message',{signal:AbortSignal.timeout(5000)});
        child!.send(url);
        await linked;
        const tail=await fetch(base+url,{headers:{...headers,Range:'bytes=-32'}});
        assert.equal(tail.status,206);
        assert.equal((await tail.arrayBuffer()).byteLength,32);
        const response=await fetch(base+url,{headers});
        assert.equal(response.status,200);
        const hash=createHash('sha256');
        let count=0;
        const reader=response.body!.getReader();
        while(true) {
            const {value,done}=await reader.read();
            if (done) break;
            hash.update(value);
            count+=value.length;
        }
        assert.equal(count,length);
        assert.equal(hash.digest('hex'),digest);
        console.log('PASS authenticated HTTP upload, owner registration, range and full download',count,digest);
    } finally {
        await stop();
        await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:250});
    }
}
