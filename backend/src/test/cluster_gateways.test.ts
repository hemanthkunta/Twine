import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer, createConnection, type Socket } from 'node:net';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { Redis } from 'ioredis';
import express from 'express';
import { KeyHelper } from 'libsignal-protocol-typescript';

assert.equal(process.env.TWINE_TEST_REDIS,'1','Run with test:gateways in tools/postgres-rehearsal');
const options = {host:'127.0.0.1',port:Number(process.env.REDIS_PORT),password:process.env.REDIS_PASSWORD};
const alice = 'usr_alice_001', bob = 'usr_bob_002';
const explicit=process.env.TWINE_TEST_ACKS==='1';

async function worker() {
    process.once('disconnect',()=>process.exit(0));
    if (process.env.TWINE_TEST_PG_GATEWAYS==='1') {
        const [{port,password}]=await once(process,'message');
        const {Pool}=createRequire(new URL('../../../tools/postgres-rehearsal/package.json',import.meta.url))('pg');
        const {installRehearsalStore}=await import('../db/gatewayStore.js');
        installRehearsalStore(new Pool({host:'127.0.0.1',port,password,user:'twine',database:'stage',max:3}));
    }
    const {initDatabase} = await import('../db/index.js');
    const {router} = await import('../http/routes.js');
    const {setupWebSocketGateway} = await import('../ws/gateway.js');
    const {PresenceService} = await import('../services/presence.service.js');
    const {clusterBroker} = await import('../services/cluster.service.js');
    initDatabase();
    PresenceService.listenForRemoteFrames();
    await clusterBroker.connect({...options,port:Number(process.env.TEST_BROKER_PORT)},process.env.GATEWAY_CLUSTER_NAMESPACE!);
    PresenceService.startClusterPresence();
    const {startClusterReplay}=await import('../ws/replay.js');
    startClusterReplay();
    // Test-only fault injection. The parent must see the socket frame before
    // killing this worker. Hold the call stack before the receipt write.
    const online=PresenceService.isUserOnline.bind(PresenceService);
    process.on('message',async command=>{
        // Select the claimant deterministically while keeping broker fanout live.
        if (command==='skip-claim' || command==='allow-claim') {
            PresenceService.isUserOnline=user=>(command==='allow-claim' || user!==bob) && online(user);
            process.send!('configured');
            return;
        }
        if (typeof command==='object' && command && 'queueId' in command && typeof command.queueId==='string') {
            const {gatewayStore}=await import('../db/gatewayStore.js');
            const {db}=await import('../db/index.js');
            const row=gatewayStore ? (await gatewayStore.query('SELECT status FROM outbox_queue WHERE id=$1',[command.queueId])).rows[0]
                : db.prepare('SELECT status FROM outbox_queue WHERE id=?').get(command.queueId);
            process.send!({status:row?.status ?? null});
            return;
        }
        if (command!=='pause-after-send' && command!=='pause-after-receipt') return;
        const deliver=PresenceService.deliverLocal.bind(PresenceService);
        PresenceService.deliverLocal=async (users,frame,exclude)=>{
            const count=await deliver(users,frame,exclude);
            const pauseHere=command==='pause-after-send'
                ? frame.type==='chat:new_message' && users.includes(bob)
                : frame.type==='chat:receipt_update' && users.includes(alice) && frame.payload.chat_id==='chat_alice_bob_101';
            if (count && pauseHere) {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000);
                throw Error('Test worker was not stopped at the delivery boundary');
            }
            return count;
        };
        process.send!('armed');
    });
    const app = express();
    app.use(express.json());
    app.use('/api',router);
    const server = app.listen(0,options.host);
    const gateway=setupWebSocketGateway(server);
    // Drop just the initial sender ACK. The parent can verify the commit
    // independently, but the sender must reconnect with only its own IDs.
    if (explicit) gateway.prependListener('connection',socket=>{
        socket.send=new Proxy(socket.send,{
            apply(target,receiver,args) {
                const frame=typeof args[0]==='string' ? JSON.parse(args[0]) : null;
                if (frame?.type==='chat:message_ack' && frame.payload.temp_id==='explicit-ack' &&
                    !frame.payload.reconciled) {
                    process.send!({dropped:frame.payload});
                    return;
                }
                return Reflect.apply(target,receiver,args);
            },
        });
    });
    await once(server,'listening');
    const address = server.address();
    assert.ok(address && typeof address!=='string');
    process.send!({host:options.host+':'+address.port});
}

async function until(check:()=>boolean|Promise<boolean>,label:string,ms=6000) {
    const end=Date.now()+ms;
    while (!await check()) {
        if (Date.now()>end) throw Error('Timeout waiting for '+label);
        await pause(30);
    }
}

async function api(host:string,path:string,token?:string,body?:object) {
    const response=await fetch('http://'+host+'/api/'+path,{
        method:body?'POST':'GET',headers:{'Content-Type':'application/json',
            ...(token?{Authorization:'Bearer '+token}:{})},
        body:JSON.stringify(body),signal:AbortSignal.timeout(6000),
    });
    assert.ok(response.ok,path+' returned '+response.status);
    return await response.json() as any;
}

async function exerciseMixedDelivery(senders:WebSocket[],recipients:WebSocket[],chat:string) {
    const count=120;
    const total=count*senders.length;
    const errors:string[]=[];
    const receipts=senders.map(()=>[] as string[]);
    const acks=senders.map(()=>new Map<string,string>());
    const deliveries=recipients.map(()=>[] as string[]);
    senders.forEach((socket,index)=>socket.on('message',raw=>{
        const {type,payload}=JSON.parse(raw.toString());
        if (type==='error') errors.push(payload.code);
        if (payload.chat_id!==chat) return;
        if (type==='chat:message_ack') {
            if (acks[index].has(payload.temp_id)) errors.push('duplicate sender acknowledgement');
            acks[index].set(payload.temp_id,payload.message_id);
        }
        if (type==='chat:receipt_update' && payload.user_id===bob && payload.status==='DELIVERED')
            receipts[index].push(payload.message_id);
    }));
    recipients.forEach((socket,index)=>socket.on('message',raw=>{
        const {type,payload}=JSON.parse(raw.toString());
        if (type==='chat:new_message' && payload.chat_id===chat) deliveries[index].push(payload.message.id);
    }));
    const start=Date.now();
    // Concurrent bursts below the existing per-gateway user rate limit.
    for (let i=0;i<count;i++) {
        if (i && i%30===0) await pause(1000);
        senders.forEach((socket,index)=>{
            const temp_id='load-'+index+'-'+i;
            socket.send(JSON.stringify({type:'chat:send_message',timestamp:Date.now(),
                payload:{chat_id:chat,temp_id,content:temp_id}}));
        });
    }
    await until(()=>errors.length>0 || (acks.every(a=>a.size===count) &&
        [...receipts,...deliveries].every(ids=>ids.length>=total)),'mixed delivery and receipts',45000);
    assert.deepEqual(errors,[]);
    const elapsed=Date.now()-start;
    await pause(2200);
    const expected=acks.map((map,index)=>Array.from({length:count},(_,i)=>{
        const tempId='load-'+index+'-'+i;
        const id=map.get(tempId);
        assert.ok(id,'Missing acknowledgement for '+tempId);
        return id;
    }));
    const all=new Set(expected.flat());
    assert.equal(all.size,total);
    for (const ids of [...receipts,...deliveries]) {
        assert.equal(ids.length,total);
        assert.deepEqual(new Set(ids),all);
    }
    console.log('PASS mixed delivery: '+total+' messages reached both devices and both sender sockets received all receipts in '+elapsed+'ms');
    for (const stream of expected) {
        const keys=new Set(stream);
        for (const ids of deliveries) assert.deepEqual(ids.filter(id=>keys.has(id)),stream,'per-sender order');
    }
    console.log('PASS per-sender ordering across concurrent bursts');
}

async function run() {
    const root=mkdtempSync(join(tmpdir(),'twine-gateways-'));
    const postgres=process.env.TWINE_TEST_PG_GATEWAYS==='1' ? JSON.parse(readFileSync(0,'utf8')) : null;
    const namespace=randomUUID();
    const env={...process.env,NODE_ENV:'test',JWT_SECRET:randomUUID(),DB_PATH:join(root,'shared.db'),
        UPLOADS_DIR:join(root,'uploads'),GATEWAY_CLUSTER_NAMESPACE:namespace,WS_OFFLINE_REPLAY:'1',WS_CLUSTER_REPLAY:'1'};
    const children:ChildProcess[]=[];
    const sockets:WebSocket[]=[];
    const redis=new Redis(options);
    const states:boolean[]=[];
    // Interrupt only the second worker's test broker connections. Keep the
    // database, both HTTP servers and the clients' WebSockets running.
    let interrupted=false;
    const links=new Set<Socket>();
    const relay=createServer(socket=>{
        if (interrupted) { socket.destroy(); return; }
        const upstream=createConnection({host:options.host,port:options.port});
        for (const connection of [socket,upstream]) {
            links.add(connection);
            connection.on('error',()=>connection.destroy());
            connection.once('close',()=>{
                links.delete(connection);
                socket.destroy();
                upstream.destroy();
            });
        }
        socket.pipe(upstream).pipe(socket);
    });
    async function start(port=options.port) {
        const child=fork(new URL(import.meta.url),['worker'],{env:{...env,TEST_BROKER_PORT:String(port)},
            windowsHide:true,stdio:['ignore','ignore','inherit','ipc']});
        children.push(child);
        if (postgres) child.send(postgres);
        const [ready]=await once(child,'message',{signal:AbortSignal.timeout(20000)});
        return {host:ready.host as string, child};
    }
    async function stop(child:ChildProcess) {
        if (child.exitCode!==null || child.signalCode!==null) return;
        const done=once(child,'exit');
        child.kill('SIGKILL');
        await done;
    }
    async function connect(host:string,token:string,device?:number,optIn=explicit,observe?:(frame:any)=>void) {
        const ws=new WebSocket('ws://'+host+'/ws');
        sockets.push(ws);
        let ready=false;
        ws.on('message',data=>{
            const frame=JSON.parse(data.toString());
            observe?.(frame);
            if (frame.type==='auth:ack') ready=(frame.payload.replay_acks===true)===optIn;
            if (optIn && frame.payload?.replay_id && frame.payload.chat_id!=='chat_alice_bob_101')
                ack(ws,frame.payload.replay_id,frame.type==='chat:new_message'?'message':'receipt');
            if (frame.type==='presence:update' && frame.payload.user_id===bob && !device)
                states.push(frame.payload.is_online);
        });
        await once(ws,'open',{signal:AbortSignal.timeout(6000)});
        ws.send(JSON.stringify({type:'auth:handshake',payload:{token,e2ee_device_id:device,...(optIn?{replay_acks:true}:{})},timestamp:Date.now()}));
        await until(()=>ready,'socket handshake');
        return ws;
    }
    function ack(socket:WebSocket,replay_id:string,phase:string) {
        socket.send(JSON.stringify({type:'chat:replay_ack',payload:{replay_id,phase},timestamp:Date.now()}));
    }
    try {
        relay.listen(0,options.host);
        await once(relay,'listening');
        const address=relay.address();
        assert.ok(address && typeof address!=='string');
        const left=await start(), right=await start(address.port);
        assert.notEqual(left.child.pid,right.child.pid);
        const login=async (host:string,userId:string)=>{
            const result=await api(host,'auth/demo-login',undefined,{userId});
            return result.accessToken ?? result.token;
        };
        const viewer=await login(left.host,alice), peer=await login(right.host,bob);
        const mobileTest=process.env.TWINE_TEST_MOBILE_ACKS==='1';
        const initialSender=mobileTest ? undefined : await connect(left.host,viewer);
        const installation={installId:randomUUID(),deviceName:'test'};
        const [first,secondRegistration]=await Promise.all([api(right.host,'devices',peer,installation),
            api(left.host,'devices',peer,installation)]);
        const {device:{deviceId}}=first;
        assert.equal(secondRegistration.device.deviceId,deviceId);
        const identity=await KeyHelper.generateIdentityKeyPair();
        const signed=await KeyHelper.generateSignedPreKey(identity,1);
        const pre=await KeyHelper.generatePreKey(2);
        const b64=(v:ArrayBuffer)=>Buffer.from(v).toString('base64');
        const identityKey=b64(identity.pubKey);
        const single=await KeyHelper.generatePreKey(3);
        const publication={deviceId,registrationId:42,identityKey,
            preKeyId:2,preKeyPublic:b64(pre.keyPair.pubKey),signedPreKeyId:1,
            signedPreKeyPublic:b64(signed.keyPair.pubKey),signedPreKeySignature:b64(signed.signature),
            oneTimePreKeys:[{id:3,publicKey:b64(single.keyPair.pubKey)}]};
        await api(right.host,'keys/bundle',peer,publication);
        const discovery=await api(left.host,'keys/identity/'+bob+'/'+deviceId,viewer);
        assert.equal(discovery.identity.identityKey,identityKey);
        const fetchBundle=(host:string)=>api(host,'keys/bundle/'+bob+'/'+deviceId,viewer);
        const results=await Promise.all([fetchBundle(left.host),fetchBundle(right.host)]);
        assert.deepEqual(results.flatMap(result=>result.bundle.oneTimePreKeys),publication.oneTimePreKeys);
        await api(left.host,'keys/bundle',peer,publication);
        assert.deepEqual((await fetchBundle(right.host)).bundle.oneTimePreKeys,[]);
        console.log('PASS concurrent registration and single-use prekey consumption across gateways');
        console.log('PASS device identity published and discovered across gateway processes');
        const lease='twine:gateway:'+namespace+':user:'+bob;
        const remoteConnected=async ()=>{
            const {devices}=await api(left.host,'keys/devices/'+bob,viewer);
            const remote=devices.find((entry:{deviceId:number})=>entry.deviceId===deviceId);
            assert.equal(remote.identityKey,identityKey);
            return remote.connected;
        };
        assert.equal(await remoteConnected(),false);
        // The PostgreSQL run also replays group history from the preceding suite.
        const directChat='chat_alice_bob_101';
        if (mobileTest) {
            const {mobileReplay}=await import(new URL('../../scripts/mobile-replay.mjs',import.meta.url).href);
            await mobileReplay({root,viewer,peer,deviceId,directChat,left:left.host,right:right.host,until,
                async status(queueId:string) {
                    const response=once(right.child,'message',{signal:AbortSignal.timeout(3000)});
                    right.child.send({queueId});
                    return (await response)[0].status;
                }});
            return;
        }
        assert.ok(initialSender);
        const sender=initialSender;
        const primary=await connect(right.host,peer,deviceId);
        const received:string[]=[];
        const receipts:string[]=[];
        const acknowledgements=new Map<string,{message_id:string;status:string}>();
        sender.on('message',data=>{
            const {type,payload}=JSON.parse(data.toString());
            if (type==='chat:message_ack') acknowledgements.set(payload.temp_id,payload);
            if (type==='chat:receipt_update' && payload.chat_id===directChat &&
                payload.user_id===bob && payload.status==='DELIVERED')
                receipts.push(payload.message_id);
        });
        primary.on('message',data=>{
            const {type,payload}=JSON.parse(data.toString());
            if (type==='chat:new_message' && payload.chat_id===directChat) received.push(payload.message.id);
        });
        async function send(temp_id:string) {
            sender.send(JSON.stringify({type:'chat:send_message',timestamp:Date.now(),
                payload:{chat_id:directChat,temp_id,content:temp_id}}));
            await until(()=>acknowledgements.has(temp_id),'message persistence');
            const ack=acknowledgements.get(temp_id)!;
            assert.equal(ack.status,'SENT');
            return ack.message_id;
        }
        await until(()=>states.length===1,'remote online');
        assert.equal(await remoteConnected(),true);
        if (explicit) {
            let replayId='';
            const notifications:string[]=[];
            primary.on('message',raw=>{
                const frame=JSON.parse(raw.toString());
                if (frame.type==='chat:new_message' && frame.payload.chat_id===directChat)
                    replayId=frame.payload.replay_id;
            });
            function watch(ws:WebSocket) {
                ws.on('message',raw=>{
                    const frame=JSON.parse(raw.toString());
                    if (frame.type==='chat:receipt_update' && frame.payload.chat_id===directChat)
                        notifications.push(frame.payload.replay_id);
                });
            }
            async function status(queueId=replayId) {
                const result=once(right.child,'message',{signal:AbortSignal.timeout(3000)});
                right.child.send({queueId});
                return (await result)[0].status;
            }
            watch(sender);
            const ref={chat_id:directChat,temp_id:'explicit-ack',request_id:randomUUID()};
            const dropped=once(left.child,'message',{signal:AbortSignal.timeout(6000)});
            sender.send(JSON.stringify({type:'chat:send_message',timestamp:Date.now(),
                payload:{...ref,content:ref.temp_id}}));
            const original=(await dropped)[0].dropped;
            assert.equal(original.status,'SENT');
            const id=original.message_id;
            await until(()=>received.includes(id),'explicit delivery');
            assert.match(replayId,/^replay_/);
            await pause(2200);
            assert.equal(await status(),'PENDING');
            assert.equal(receipts.length,0);
            const armed=once(left.child,'message',{signal:AbortSignal.timeout(5000)});
            left.child.send('pause-after-receipt');
            assert.equal((await armed)[0],'armed');
            ack(primary,replayId,'message');
            ack(primary,replayId,'message');
            await until(()=>notifications.length===1,'receipt before crash');
            assert.deepEqual(receipts,[id]);
            await stop(left.child);
            assert.equal(acknowledgements.has(ref.temp_id),false);
            assert.equal(await status(),'RECEIPT');
            const replacement=await start();
            const restored=await connect(replacement.host,viewer);
            watch(restored);
            const recovered:string[]=[];
            restored.on('message',raw=>{
                const {type,payload}=JSON.parse(raw.toString());
                if (type==='chat:message_ack' && payload.temp_id===ref.temp_id && payload.reconciled)
                    recovered.push(payload.message_id+' '+payload.status);
            });
            function lookup() {
                restored.send(JSON.stringify({type:'chat:send_status',timestamp:Date.now(),payload:ref}));
            }
            lookup();
            await until(()=>recovered.length===1,'sender status on replacement gateway');
            assert.deepEqual(recovered,[id+' DELIVERED']);
            assert.equal(await status(),'RECEIPT');
            await until(()=>notifications.length>=2,'unacknowledged receipt retry',42000);
            assert.deepEqual(notifications,[replayId,replayId]);
            ack(restored,replayId,'receipt');
            ack(restored,replayId,'receipt');
            await until(async ()=>await status()===null,'acknowledged receipt cleanup');
            lookup();
            await until(()=>recovered.length===2,'sender status after queue cleanup');
            assert.deepEqual(recovered,[id+' DELIVERED',id+' DELIVERED']);
            assert.equal(await status(),null);
            console.log('PASS lost sender ACK recovered on replacement gateway before and after queue cleanup');
            assert.deepEqual(received,[id]);
            console.log('PASS explicit message acknowledgement, stable receipt retry after sender crash and duplicate acknowledgement cleanup');
            const legacyDevice=await api(right.host,'devices',peer,{installId:randomUUID(),deviceName:'legacy'});
            const legacyMessages:string[]=[];
            const legacy=await connect(right.host,peer,legacyDevice.device.deviceId,false,({type,payload})=>{
                if (type==='chat:new_message' && payload.chat_id===directChat) {
                    assert.equal(payload.replay_id,undefined);
                    legacyMessages.push(payload.message.id);
                }
            });
            function transmit(temp_id:string) {
                restored.send(JSON.stringify({type:'chat:send_message',timestamp:Date.now(),
                    payload:{chat_id:directChat,temp_id,content:temp_id}}));
            }
            transmit('mixed-versions');
            await until(()=>legacyMessages.length===1 && received.length===2 && notifications.length===3,'mixed delivery');
            assert.deepEqual(legacyMessages,[received[1]]);
            assert.equal(replayId,undefined);
            assert.match(notifications[2],/^replay_/);
            ack(restored,notifications[2],'receipt');
            const closed=once(legacy,'close',{signal:AbortSignal.timeout(6000)});
            legacy.close();
            await closed;
            transmit('resume-explicit');
            await until(()=>received.length===3,'explicit delivery after legacy disconnect');
            assert.match(replayId,/^replay_/);
            assert.equal(await status(),'PENDING');
            const disconnected=once(primary,'close',{signal:AbortSignal.timeout(6000)});
            primary.close();
            await disconnected;
            const retries:string[]=[];
            const resumed=await connect(right.host,peer,deviceId,true,({type,payload})=>{
                if (type==='chat:new_message' && payload.chat_id===directChat) {
                    if (payload.message.id===received[2]) {
                        assert.equal(payload.replay_id,replayId);
                        retries.push(payload.message.id);
                    }
                }
            });
            await until(()=>retries.length>0,'recipient retry after reconnect',42000);
            assert.deepEqual(retries,[received[2]]);
            assert.equal(notifications.length,3);
            ack(resumed,replayId,'message');
            await until(()=>notifications.length===4,'receipt after recipient retry');
            assert.equal(notifications[3],replayId);
            ack(restored,replayId,'receipt');
            await until(async ()=>await status()===null,'retry cleanup');
            console.log('PASS mixed versions, restored explicit delivery and stable message retry after reconnect');
            const third=await start();
            const older:string[]=[];
            const newer:{id:string;replay_id?:string}[]=[];
            resumed.on('message',raw=>{
                const {type,payload}=JSON.parse(raw.toString());
                if (type==='chat:new_message' && payload.chat_id===directChat)
                    newer.push({id:payload.message.id,replay_id:payload.replay_id});
            });
            await connect(third.host,peer,legacyDevice.device.deviceId,false,({type,payload})=>{
                if (type==='chat:new_message' && payload.chat_id===directChat) {
                    assert.equal(payload.replay_id,undefined);
                    older.push(payload.message.id);
                }
            });
            async function configure(child:ChildProcess,claim:boolean) {
                const reply=once(child,'message',{signal:AbortSignal.timeout(5000)});
                child.send(claim?'allow-claim':'skip-claim');
                assert.equal((await reply)[0],'configured');
            }
            for (const index of [0,1]) {
                await configure(third.child,index===1);
                await configure(right.child,index===0);
                transmit('split-versions-'+index);
                await until(()=>older.length>index && newer.length>index,'split gateway fanout');
                const current=newer[index];
                assert.equal(current.id,older[index]);
                if (index===0) {
                    assert.match(current.replay_id!,/^replay_/);
                    assert.equal(await status(current.replay_id),'PENDING');
                    // Withhold confirmation through a full claim expiry. Only
                    // the modern connection should receive the second copy.
                    await until(()=>newer.length===2,'split gateway retry',42000);
                    assert.deepEqual(newer.pop(),current);
                    ack(resumed,current.replay_id!,'message');
                } else assert.equal(current.replay_id,undefined);
                await until(()=>notifications.length===5+index,'split gateway receipt');
                const receipt=notifications[4+index];
                assert.match(receipt,/^replay_/);
                if (index===0) assert.equal(receipt,current.replay_id);
                ack(restored,receipt,'receipt');
                await until(async ()=>await status(receipt)===null,'split gateway cleanup');
            }
            assert.deepEqual(older,newer.map(message=>message.id));
            assert.equal(new Set(older).size,2);
            console.log('PASS mixed versions across three gateways, both claim orders and legacy retry suppression');
            return;
        }
        if (process.env.TWINE_TEST_LOAD==='1') {
            const local=await api(left.host,'devices',peer,{installId:randomUUID(),deviceName:'load peer'});
            const localPeer=await connect(left.host,peer,local.device.deviceId);
            const remoteSender=await connect(right.host,viewer);
            await exerciseMixedDelivery([sender,remoteSender],[localPeer,primary],directChat);
            return;
        }
        async function checkVisibility(visible:boolean) {
            const results=await api(left.host,'users/search?q=Bob',viewer);
            const found=results.users.find((u:{id:string})=>u.id===bob);
            const page=await api(left.host,'chats',viewer);
            const direct=page.chats.find((c:{peer_user?:{id:string}})=>c.peer_user?.id===bob);
            for (const profile of [found,direct.peer_user]) {
                assert.equal(profile.is_online,visible);
                if (!visible) assert.ok(!profile.last_seen_at);
            }
        }
        await checkVisibility(true);
        for (const lastSeen of [false,true]) {
            const changed=await fetch('http://'+right.host+'/api/users/privacy',{
                method:'PUT',headers:{Authorization:'Bearer '+peer,'Content-Type':'application/json'},
                body:JSON.stringify({calls:true,additions:true,phone:true,photo:true,lastSeen}),
            });
            assert.equal(changed.status,200);
            await checkVisibility(lastSeen);
        }
        console.log('PASS remote status and last-seen privacy in search and chat lists');
        const other=await api(left.host,'devices',peer,{installId:randomUUID(),deviceName:'other'});
        const otherId=other.device.deviceId;
        assert.notEqual(otherId,deviceId);
        const otherSocket=await connect(right.host,peer,otherId);
        const closed=once(otherSocket,'close',{signal:AbortSignal.timeout(10000)});
        const revoked=await fetch('http://'+left.host+'/api/devices/'+otherId,{
            method:'DELETE',headers:{Authorization:'Bearer '+peer},signal:AbortSignal.timeout(6000),
        });
        assert.equal(revoked.status,200);
        assert.equal((await closed)[0],4003);
        assert.equal(await remoteConnected(),true);
        console.log('PASS remote revocation closes only the matching device');
        const spare=await api(left.host,'devices',peer,{installId:randomUUID(),deviceName:'outage test'});
        const spareId=spare.device.deviceId;
        const spareSocket=await connect(right.host,peer,spareId);
        const subscriptions=async ()=>{
            const reply=await redis.pubsub('NUMSUB','twine:gateway:'+namespace) as [string,number];
            return Number(reply[1]);
        };
        assert.equal(await subscriptions(),2);
        interrupted=true;
        for (const connection of links) connection.destroy();
        await until(async ()=>await subscriptions()===1,'subscriber disconnected');
        const queued=[await send('outage-first'),await send('outage-second')];
        // The reverse direction delivers on the healthy gateway. The sender
        // cannot receive the receipt via Pub/Sub until its connection returns.
        const reverseReceipts:string[]=[];
        let reverseId='',reverseDelivered='';
        primary.on('message',raw=>{
            const {type,payload}=JSON.parse(raw.toString());
            if (type==='chat:message_ack' && payload.temp_id==='reverse-outage') reverseId=payload.message_id;
            if (type==='chat:receipt_update' && payload.user_id===alice && payload.chat_id===directChat)
                reverseReceipts.push(payload.message_id);
        });
        sender.on('message',raw=>{
            const {type,payload}=JSON.parse(raw.toString());
            if (type==='chat:new_message' && payload.chat_id===directChat) reverseDelivered=payload.message.id;
        });
        primary.send(JSON.stringify({type:'chat:send_message',timestamp:Date.now(),
            payload:{chat_id:directChat,temp_id:'reverse-outage',content:'reverse-outage'}}));
        await until(()=>!!reverseId && reverseDelivered===reverseId,'reverse delivery during outage');
        assert.deepEqual(reverseReceipts,[]);
        const missedClose=once(spareSocket,'close',{signal:AbortSignal.timeout(12000)});
        const missed=await fetch('http://'+left.host+'/api/devices/'+spareId,{
            method:'DELETE',headers:{Authorization:'Bearer '+peer},signal:AbortSignal.timeout(6000),
        });
        assert.equal(missed.status,200);
        assert.equal((await missedClose)[0],4003);
        assert.equal(await subscriptions(),1);
        assert.deepEqual(received,[]);
        assert.equal(receipts.length,0);
        interrupted=false;
        await until(async ()=>await subscriptions()===2,'Redis resubscription',10000);
        await until(()=>received.length>=2 && receipts.length>=2,'missed messages and delivery receipts',10000);
        assert.deepEqual(received,queued);
        assert.deepEqual(receipts,queued);
        await until(()=>reverseReceipts.length>0,'sender receipt after broker recovery');
        assert.deepEqual(reverseReceipts,[reverseId]);
        console.log('PASS sender gateway recovered its missed delivery receipt');
        console.log('PASS ordered outage recovery without reconnect or premature receipts');
        assert.equal(await remoteConnected(),true);
        console.log('PASS missed revocation recovered from database during Redis disconnect and broker resubscribed');
        const second=await connect(left.host,peer,deviceId);
        await until(async ()=>await redis.zcard(lease)===2,'both gateway leases');
        second.close();
        await until(async ()=>await redis.zcard(lease)===1,'one remaining lease');
        await pause(16000);
        assert.deepEqual(states,[true]);
        assert.equal(await remoteConnected(),true);
        console.log('PASS one gateway disconnect preserves remote online status');
        const restart=process.env.TWINE_REDIS_RESTART!;
        const marker='twine:restart:'+namespace;
        await redis.set(marker,'before');
        redis.on('error',()=>{}); // A short connection refusal is expected during restart.
        writeFileSync(restart,'restart',{flag:'wx'});
        await until(()=>existsSync(restart+'.stopped'),'Redis process stopped');
        queued.push(await send('during-full-outage'));
        assert.deepEqual(received,queued.slice(0,2));
        assert.deepEqual(receipts,queued.slice(0,2));
        writeFileSync(restart+'.resume','resume',{flag:'wx'});
        await until(()=>existsSync(restart+'.done'),'Redis process restart',12000);
        await until(async ()=>await subscriptions()===2,'both gateway subscriptions restored',10000);
        assert.equal(await redis.get(marker),null);
        await until(async ()=>await redis.zcard(lease)===1,'presence restored from live sockets',6000);
        assert.equal(primary.readyState,WebSocket.OPEN);
        await until(()=>received.length>=3 && receipts.length>=3,'message queued during full Redis outage',10000);
        assert.deepEqual(received,queued);
        assert.deepEqual(receipts,queued);
        console.log('PASS message persisted during full Redis outage and replayed after restart');
        assert.equal(await remoteConnected(),true);
        await checkVisibility(true);
        queued.push(await send('post-restart'));
        await until(()=>received.length>=4 && receipts.length>=4,'message after Redis restart');
        assert.deepEqual(received,queued);
        assert.deepEqual(receipts,queued);
        const extra=await api(left.host,'devices',peer,{installId:randomUUID(),deviceName:'after restart'});
        const extraSocket=await connect(right.host,peer,extra.device.deviceId);
        const closeAfterRestart=once(extraSocket,'close',{signal:AbortSignal.timeout(10000)});
        const result=await fetch('http://'+left.host+'/api/devices/'+extra.device.deviceId,{
            method:'DELETE',headers:{Authorization:'Bearer '+peer},signal:AbortSignal.timeout(6000),
        });
        assert.equal(result.status,200);
        assert.equal((await closeAfterRestart)[0],4003);
        // A cold restart may reannounce online status when the lease is rebuilt.
        assert.ok(states.every(Boolean));
        const beforeLoss=states.length;
        console.log('PASS cold Redis restart restored subscriptions, presence, discovery and revocation');
        await stop(right.child);
        await until(()=>states.length>beforeLoss,'offline after worker loss',70000);
        assert.deepEqual(states.slice(beforeLoss),[false]);
        assert.equal(await redis.zcard(lease),0);
        assert.equal(await remoteConnected(),false);
        console.log('PASS worker loss produces offline notification after lease expiry');
        const doomed=await start(), replacement=await start();
        const oldSocket=await connect(doomed.host,peer,deviceId);
        const seen:string[]=[];
        oldSocket.on('message',raw=>{
            const {type,payload}=JSON.parse(raw.toString());
            if (type==='chat:new_message') seen.push(payload.message.id);
        });
        const armed=once(doomed.child,'message',{signal:AbortSignal.timeout(6000)});
        doomed.child.send('pause-after-send');
        assert.equal((await armed)[0],'armed');
        const interruptedId=await send('crash-after-send');
        await until(()=>seen.includes(interruptedId),'socket write before worker crash');
        await stop(doomed.child);
        assert.ok(!receipts.includes(interruptedId));
        const another=await api(left.host,'devices',peer,{installId:randomUUID(),deviceName:'parallel'});
        const following=await send('queued-behind-crash');
        const replayed:string[][]=[[],[]];
        await Promise.all([left,replacement].map(async (gateway,index)=>{
            const ws=await connect(gateway.host,peer,index===0?deviceId:another.device.deviceId);
            ws.on('message',raw=>{
                const {type,payload}=JSON.parse(raw.toString());
                if (type==='chat:new_message' && payload.chat_id===directChat)
                    replayed[index].push(payload.message.id);
            });
        }));
        await until(()=>replayed.every(ids=>ids.length>=2) && receipts.includes(following),
            'claim expiry and simultaneous reconnects',45000);
        await pause(2300);
        for (const ids of replayed) assert.deepEqual(ids,[interruptedId,following]);
        assert.deepEqual(receipts,[...queued,interruptedId,following]);
        assert.deepEqual(reverseReceipts,[reverseId]);
        console.log('PASS crash before receipt persistence, ordered replay to two devices and one receipt per message');
    } finally {
        // Keep the relay up while workers process their final socket closes.
        for (const socket of sockets) socket.terminate();
        await Promise.all(children.map(stop));
        relay.close();
        for (const connection of links) connection.destroy();
        redis.disconnect();
        rmSync(root,{recursive:true,force:true,maxRetries:5});
    }
}

try {
    if (process.argv[2]==='worker') await worker();
    else { await run(); process.exit(0); }
} catch(error) { console.error(error); process.exit(1); }
