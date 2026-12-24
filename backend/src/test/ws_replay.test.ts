import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import express from 'express';
import { WebSocket } from 'ws';
import { Redis } from 'ioredis';
import { generateSync } from 'otplib';

const root = mkdtempSync(join(tmpdir(), 'twine-replay-'));
process.env.DB_PATH = join(root, 'test.db');
process.env.UPLOADS_DIR = join(root, 'uploads');
process.env.MEDIA_BACKEND = 'local';
process.env.NODE_ENV = 'test';
process.env.PORT = '0';
delete process.env.DB_BACKUP_DIR;
delete process.env.TWINE_ENCRYPTED_BACKUPS;
process.env.SMS_PROVIDER = 'test';
process.env.EMAIL_PROVIDER = 'test';
process.env.WS_OFFLINE_REPLAY = '1';
delete process.env.GATEWAY_CLUSTER_NAMESPACE;
const database = await import('../db/index.js');
const { gatewayStore } = await import('../db/gatewayStore.js');
const { router } = await import('../http/routes.js');
const { setupWebSocketGateway } = await import('../ws/gateway.js');
const { PresenceService } = await import('../services/presence.service.js');
const {db,postgresOnlyTest} = database;
if (postgresOnlyTest) assert.ok(gatewayStore);
else database.initDatabase();
const app = express();
app.use(express.json());
app.use('/api', router);
const {server,gateway} = postgresOnlyTest ? await import('../server.js') : (() => {
    const server = app.listen(0, '127.0.0.1');
    return {server,gateway:setupWebSocketGateway(server)};
})();
if (!server.listening) await once(server, 'listening');
const address = server.address();
assert.ok(address && typeof address !== 'string');
const host = '127.0.0.1:' + address.port;
assert.equal((await fetch('http://'+host+'/api/ready')).status,200);
const chat = 'chat_alice_bob_101';
const bob = 'usr_bob_002';
const sockets = new Set<WebSocket>();
async function until(check: () => boolean | Promise<boolean>, label: string) {
    const end = Date.now() + 5000;
    while (!(await check())) {
        if (Date.now() > end) throw Error('Timeout waiting for ' + label);
        await pause(10);
    }
}
async function demoSession(userId: string) {
    const response = await fetch('http://' + host + '/api/auth/demo-login', {
        method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({userId}),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { accessToken?: string; token?: string; sessionId:string;refreshToken:string };
    const token = body.accessToken ?? body.token;
    assert.ok(token);
    return {token,sessionId:body.sessionId,refreshToken:body.refreshToken};
}
async function login(userId:string) {
    return (await demoSession(userId)).token;
}
async function connect(token: string) {
    const socket = new WebSocket('ws://' + host + '/ws');
    sockets.add(socket);
    const frames: Array<{ type: string; payload: any }> = [];
    socket.on('message', raw => frames.push(JSON.parse(raw.toString())));
    await once(socket, 'open');
    const send = (type: string, payload: unknown) =>
        socket.send(JSON.stringify({type, payload, timestamp: Date.now()}));
    send('auth:handshake', {token});
    await until(() => {
        const rejection = frames.find(f => f.type === 'error');
        if (rejection) throw Error('WebSocket authentication rejected: ' + rejection.payload.code);
        if (socket.readyState === WebSocket.CLOSED) throw Error('Socket closed before authentication');
        return frames.some(f => f.type === 'auth:ack');
    }, 'authentication');
    return {socket, send, frames, messages: () => frames.filter(f => f.type === 'chat:new_message')
        .map(f => f.payload.message.id)};
}
async function disconnect(socket: WebSocket) {
    socket.close();
    await once(socket, 'close');
    await until(() => !PresenceService.isUserOnline(bob), 'recipient disconnect');
}
async function pending() {
    if (gatewayStore) return gatewayStore.pending(bob);
    return db.prepare("SELECT id FROM outbox_queue WHERE recipient_user_id=? AND status='PENDING'").all(bob).length;
}

let failed = false;
try {
    const aliceToken = await login('usr_alice_001');
    const sender = await connect(aliceToken);
    const firstConnectedAt = performance.now();
    const token = await login(bob);
    const detail = (id:string) => fetch('http://' + host + '/api/chats/' + id,
        {headers:{Authorization:'Bearer ' + token}});
    const opened = await detail(chat);
    assert.equal(opened.status, 200);
    assert.equal(((await opened.json()) as {chat:{id:string}}).chat.id, chat);
    assert.equal((await detail('missing-chat')).status,404);
    console.log('PASS chat detail opens on the active database and hides missing chats');
    async function history(cursor?: string, access = token) {
        const url = new URL('http://' + host + '/api/chats/' + chat + '/messages');
        url.searchParams.set('limit','2');
        if (cursor) url.searchParams.set('cursor', cursor);
        return fetch(url, {headers:{Authorization:'Bearer ' + access}});
    }
    async function page(cursor?: string) {
        const response = await history(cursor);
        assert.equal(response.status, 200);
        return await response.json() as {
            messages: Array<{id:string; content_text:string; status:string; views_count:number; reply_to?:{id:string};
                reactions: Record<string,string[]>;
                thread_message_count:number; poll?:{question:string;total_votes:number}}>;
            has_more:boolean; next_cursor:string;
        };
    }
    const first = await connect(token);
    const sample={chat_id:chat,replay_id:'replay_sample',message_id:'sample'};
    const replayMessage={type:'chat:new_message',timestamp:Date.now(),payload:{...sample,message:{id:'sample'}}};
    const replayReceipt={type:'chat:receipt_update',timestamp:Date.now(),payload:sample};
    for (const frame of [replayMessage,replayReceipt]) {
        assert.equal(await PresenceService.deliverLocal([bob],frame),1);
        assert.equal(await PresenceService.deliverLocal([bob],frame),0);
    }
    const samples=()=>first.frames.filter(f=>f.payload?.message_id==='sample');
    await until(()=>samples().length===2,'distinct legacy message and receipt');
    assert.deepEqual(samples().map(f=>f.type),['chat:new_message','chat:receipt_update']);
    assert.ok(samples().every(f=>!('replay_id' in f.payload)));
    await disconnect(first.socket);
    const reconnected=await connect(token);
    assert.equal(await PresenceService.deliverLocal([bob],replayMessage),1);
    await until(()=>reconnected.messages().includes('sample'),'fresh socket replay');
    await disconnect(reconnected.socket);
    console.log('PASS legacy retries isolated by frame type and connection');
    const reference = {chat_id:chat,temp_id:'offline-one',request_id:'11111111-2222-4333-8444-555555555555'};
    async function send(temp: string, reply_to_id?: string) {
        sender.send('chat:send_message', {chat_id:chat, temp_id:temp, content:temp, reply_to_id,
            request_id:temp===reference.temp_id ? reference.request_id : undefined});
        const ack = () => sender.frames.find(f => f.type === 'chat:message_ack' && f.payload.temp_id === temp);
        await until(() => !!ack(), 'ack ' + temp);
        return ack()!.payload.message_id as string;
    }
    const a = await send('offline-one');
    assert.ok(sender.frames.some(f=>f.type==='auth:ack' && f.payload.send_status===true));
    const b = await send('offline-two');
    if (process.env.TWINE_TEST_REDIS === '1') {
        const { RedisService } = await import('../services/redis.service.js');
        const cache = RedisService.getInstance();
        await until(()=>!cache.isUsingFallback(),'Redis readiness');
        const observer = new Redis({host:'127.0.0.1',port:Number(process.env.REDIS_PORT),
            password:process.env.REDIS_PASSWORD,maxRetriesPerRequest:1});
        try {
            await cache.incrementViews(a);
            assert.equal(await observer.get('views:'+a),'1');
            await observer.set('views:'+b,'7');
            const history = await page();
            assert.deepEqual(history.messages.map(m=>m.views_count),[1,7]);
            assert.equal(cache.isUsingFallback(),false);
            console.log('PASS Redis writes and HTTP history reads verified by a separate connection');
            const {PubSubClusterBroker} = await import('../services/cluster.service.js');
            const left = new PubSubClusterBroker();
            const right = new PubSubClusterBroker();
            const options = {host:'127.0.0.1',port:Number(process.env.REDIS_PORT),
                password:process.env.REDIS_PASSWORD,maxRetriesPerRequest:1};
            try {
                await left.connect(options,'presence_test');
                await right.connect(options,'presence_test');
                const joins = await Promise.all([left.presenceTransition(bob,'join'),right.presenceTransition(bob,'join')]);
                assert.equal(joins.filter(v=>v===true).length,1);
                assert.equal(await left.presenceTransition(bob,'leave'),undefined);
                assert.equal(await right.presenceTransition(bob,'join'),undefined);
                assert.equal(await right.presenceTransition(bob,'leave'),false);
                assert.equal(await left.presenceTransition(bob,'join',150),true);
                left.disconnect();
                await until(async ()=>(await right.expiredPresence()).includes(bob),'worker lease expiry');
                assert.equal(await right.presenceTransition(bob,'sweep'),false);
                assert.equal(await right.presenceTransition(bob,'sweep'),undefined);
                console.log('PASS Redis two-broker presence transitions and worker lease expiry');
            } finally {
                left.disconnect();
                right.disconnect();
            }
        } finally {
            observer.disconnect();
        }
    }
    assert.equal(await pending(), 2);
    assert.deepEqual((await page()).messages.map(m => [m.id,m.status]),[[a,'SENT'],[b,'SENT']]);
    const {MessageService: reactions} = await import('../services/message.service.js');
    await assert.rejects(reactions.toggleReaction(a,'not-a-member','ok'), /unavailable/);
    assert.deepEqual((await reactions.toggleReaction(a,bob,'ok')).reactions.ok,[bob]);
    assert.deepEqual((await page()).messages[0].reactions.ok,[bob]);
    assert.equal((await reactions.toggleReaction(a,bob,'ok')).reactions.ok,undefined);
    assert.equal((await page()).messages[0].reactions.ok,undefined);
    console.log('PASS reactions require membership and toggle atomically');
    const {GroupService} = await import('../services/group.service.js');
    assert.equal(await GroupService.changePin(chat,bob,a),true);
    assert.equal(await GroupService.changePin(chat,'not-a-member',b),false);
    assert.equal(await GroupService.changePin(chat,bob,'missing-message'),false);
    assert.equal((await GroupService.getPinnedMessage(chat))?.id,a);
    assert.equal(await GroupService.changePin(chat,bob,b),true);
    assert.equal((await GroupService.getPinnedMessage(chat))?.id,b);
    assert.equal(await GroupService.changePin(chat,bob,null),true);
    assert.equal(await GroupService.getPinnedMessage(chat),null);
    console.log('PASS pin membership, message checks, replacement and removal');
    if (gatewayStore && !postgresOnlyTest) assert.equal(db.prepare('SELECT id FROM messages WHERE id=?').get(a),undefined);
    const second = await connect(token);
    await until(() => second.messages().length >= 2, 'replay');
    assert.deepEqual(second.messages(), [a,b]);
    await until(async () => await pending() === 0, 'replay completion');
    await until(() => sender.frames.some(f => f.type === 'chat:receipt_update' &&
        f.payload.message_id === b && f.payload.status === 'DELIVERED'), 'sender receipt');
    console.log('PASS offline sends replay in order and notify sender');
    const live = await send('live',b);
    await until(() => second.messages().includes(live), 'live broadcast');
    assert.deepEqual(second.messages(), [a,b,live]);
    const recent = await page();
    assert.deepEqual(recent.messages.map(m => [m.id,m.content_text,m.status]),
        [[b,'offline-two','DELIVERED'],[live,'live','DELIVERED']]);
    assert.ok(recent.has_more && recent.next_cursor);
    assert.equal(recent.messages[1].reply_to?.id,b);
    assert.equal(recent.messages[0].thread_message_count,1);
    const older = await page(recent.next_cursor);
    assert.equal(older.messages.at(-1)?.id,a);
    assert.equal(older.messages.at(-1)?.status,'DELIVERED');
    if (gatewayStore) {
        assert.equal(older.messages[0].poll?.question,'Gateway poll?');
        assert.equal(older.messages[0].poll?.total_votes,1);
        console.log('PASS PostgreSQL history includes poll details and vote count');
    }
    assert.equal((await history('invalid')).status,400);
    assert.equal((await history(undefined,await login('usr_charlie_003'))).status,403);
    console.log('PASS HTTP pages match live and replayed messages, receipts, cursor and membership rules');
    if (gatewayStore) {
        const read = () => second.send('chat:read_receipt',{chat_id:chat,message_id:live});
        const notifications = () => sender.frames.filter(f => f.type === 'chat:receipt_update' &&
            f.payload.message_id === live && f.payload.status === 'READ');
        read();
        await until(() => notifications().length > 0,'PostgreSQL live read receipt');
        read();
        const readAll = async (access:string) => fetch('http://'+host+'/api/chats/'+chat+'/read-all',{
            method:'POST',headers:{Authorization:'Bearer '+access},
        });
        assert.equal((await readAll(await login('usr_charlie_003'))).status,403);
        const results = await Promise.all([readAll(token),readAll(token)]);
        const ids:string[] = [];
        for (const result of results) {
            assert.equal(result.status,200);
            ids.push(...(await result.json() as {readMessageIds:string[]}).readMessageIds);
        }
        assert.equal(ids.length,new Set(ids).size);
        assert.ok(ids.includes(a) && ids.includes(b) && !ids.includes(live));
        assert.equal(notifications().length,1);
        assert.deepEqual((await page()).messages.map(m=>m.status),['READ','READ']);
        console.log('PASS PostgreSQL socket receipts, concurrent read-all and duplicate suppression');
    }
    assert.equal(await pending(), 0);
    await disconnect(second.socket);
    const third = await connect(token);
    const marker = await send('after-reconnect');
    await until(() => third.messages().includes(marker), 'second reconnect');
    assert.deepEqual(third.messages(), [marker]);
    console.log('PASS online sends bypass replay and a second reconnect receives no old frames');
    await disconnect(third.socket);
    const held = await send('queued-before-block');
    assert.equal(await pending(), 1);
    async function changeBlock(access:string, target:string, block:boolean) {
        const headers = {Authorization:'Bearer '+access};
        const url = 'http://'+host+'/api/users/';
        const response = await fetch(url+target+(block?'/block':'/unblock'),{method:'POST',headers});
        assert.equal(response.status,200);
        assert.equal((await response.json() as {success:boolean}).success,true);
        const list = await fetch(url+'blocked',{headers});
        assert.equal(list.status,200);
        const ids = (await list.json() as {blockedUserIds:string[]}).blockedUserIds;
        assert.equal(ids.filter(id=>id===target).length,block?1:0);
    }
    await changeBlock(token,'usr_alice_001',true);
    await changeBlock(token,'usr_alice_001',true);
    sender.send('chat:send_message',{chat_id:chat,temp_id:'blocked-live',content:'blocked-live'});
    await until(()=>sender.frames.some(f=>f.type==='error' && f.payload.code==='BLOCKED'),'blocked send');
    const fourth = await connect(token);
    await until(async () => await pending() === 0, 'blocked queue removal');
    if (gatewayStore) {
        assert.equal((await gatewayStore.query(
            'SELECT 1 FROM message_receipts WHERE message_id=$1 AND user_id=$2',[held,bob])).rowCount,0);
    } else assert.equal(db.prepare('SELECT 1 FROM message_receipts WHERE message_id=? AND user_id=?')
        .get(held,bob), undefined);
    await changeBlock(token,'usr_alice_001',false);
    console.log('PASS block list, duplicate block, send refusal, queued receipt suppression and unblock');
    const after = await send('after-unblock');
    await until(() => fourth.messages().includes(after), 'post-unblock delivery');
    assert.deepEqual(fourth.messages(), [after]);
    console.log('PASS a block before reconnect cancels queued delivery without a false receipt');
    fourth.send('chat:edit_message',{message_id:after,content_text:'not mine'});
    fourth.send('chat:delete_message',{message_id:after});
    await until(() => fourth.frames.filter(f => f.type==='error' && f.payload.code==='FORBIDDEN').length===2,
        'non-owner edit and deletion refusals');
    assert.equal((await page()).messages.at(-1)?.content_text,'after-unblock');
    await disconnect(fourth.socket);
    const removed = await send('remove-before-replay');
    const changed = await send('edit-before-replay',removed);
    sender.send('chat:edit_message',{message_id:changed,content_text:'updated-before-replay'});
    await until(() => sender.frames.some(f => f.type==='chat:message_edited' &&
        f.payload.message.id===changed && f.payload.message.is_edited), 'edit notification');
    sender.send('chat:delete_message',{message_id:removed});
    await until(() => sender.frames.some(f => f.type==='chat:message_deleted' &&
        f.payload.message_id===removed), 'delete notification');
    const editedPage = await page();
    assert.deepEqual(editedPage.messages.map(m=>m.id),[after,changed]);
    assert.equal(editedPage.messages[1].content_text,'updated-before-replay');
    assert.equal(editedPage.messages[1].reply_to,undefined);
    const fifth = await connect(token);
    await until(async () => await pending()===0 && fifth.messages().includes(changed),'edited replay');
    assert.deepEqual(fifth.messages(),[changed]);
    const replay = fifth.frames.find(f => f.type==='chat:new_message')!.payload.message;
    assert.equal(replay.content_text,'updated-before-replay');
    assert.equal(replay.reply_to,undefined);
    console.log('PASS sender-only edits and deletes, fresh replay and omitted deleted reply previews');
    if (!postgresOnlyTest) db.exec(`INSERT INTO chats(id,type,title,is_e2ee) VALUES ('mod-test','GROUP','Review',0);
        INSERT INTO chat_members(id,chat_id,user_id,role) VALUES
        ('mod-alice','mod-test','usr_alice_001','MEMBER'),('mod-bob','mod-test','usr_bob_002','ADMIN'),
        ('mod-charlie','mod-test','usr_charlie_003','OWNER')`);
    async function list(query = '') {
        const response = await fetch('http://' + host + '/api/chats' + query,
            {headers:{Authorization:'Bearer '+token}});
        assert.equal(response.status,200);
        return await response.json() as {
            chats: Array<{id:string; type:string; unread_count:number; member_count:number;
                viewer_role:string; last_message?:{id:string; content_text:string}}>;
            total:number; unread_total:number; next_cursor:string;
        };
    }
    const baseline = await list();
    const expiredSql = `INSERT INTO messages(id,chat_id,sender_id,content_text,expires_at)
        VALUES ('expired-preview','mod-test','usr_alice_001','expired','2000-01-01')`;
    if (gatewayStore) await gatewayStore.query(expiredSql,[]);
    else db.exec(expiredSql);
    const afterExpiry = await list();
    const expiredGroup = afterExpiry.chats.find(c => c.id === 'mod-test');
    assert.equal(expiredGroup?.unread_count,0);
    assert.equal(expiredGroup.last_message,undefined);
    assert.equal(afterExpiry.unread_total,baseline.unread_total);
    assert.ok(!(await list('?filter=unread')).chats.some(c=>c.id==='mod-test'));
    const expiredRead = await fetch('http://'+host+'/api/chats/mod-test/read-all',{
        method:'POST',headers:{Authorization:'Bearer '+token},
    });
    assert.equal(expiredRead.status,200);
    assert.equal((await expiredRead.json() as {count:number}).count,0);
    console.log('PASS expired messages excluded before cleanup from previews, counts, filters and read-all');
    assert.equal(baseline.chats[0].type,'SAVED');
    const direct = baseline.chats.find(c=>c.id===chat);
    assert.equal(direct?.last_message?.content_text,'updated-before-replay');
    assert.equal(direct.member_count,2);
    const firstPage = await list('?limit=1');
    assert.ok(firstPage.next_cursor);
    const nextPage = await list('?limit=1&cursor='+encodeURIComponent(firstPage.next_cursor));
    assert.deepEqual([...firstPage.chats,...nextPage.chats].map(c=>c.id),baseline.chats.map(c=>c.id));
    sender.send('chat:send_message',{chat_id:'mod-test',temp_id:'review',content:'review this'});
    const ack = () => sender.frames.find(f=>f.type==='chat:message_ack' && f.payload.temp_id==='review');
    await until(()=>!!ack(),'group send');
    const review = ack()!.payload.message_id;
    const unread = await list('?filter=unread');
    const group = unread.chats.find(c=>c.id==='mod-test');
    assert.equal(group?.viewer_role,'ADMIN');
    assert.equal(group.unread_count,1);
    assert.equal(group.last_message?.id,review);
    assert.equal(unread.unread_total,baseline.unread_total+1);
    fifth.send('chat:delete_message',{message_id:review});
    await until(()=>sender.frames.some(f=>f.type==='chat:message_deleted' &&
        f.payload.message_id===review),'moderator removal');
    const groups = await list('?filter=groups');
    assert.equal(groups.total,1);
    assert.equal(groups.chats[0].last_message,undefined);
    assert.equal(groups.chats[0].unread_count,0);
    assert.equal(groups.unread_total,baseline.unread_total);
    assert.ok(!(await list('?filter=unread')).chats.some(c=>c.id==='mod-test'));
    console.log('PASS chat-list cursor, previews, admin removal, unread badges and filter totals');
    const alice = 'usr_alice_001';
    function api(path: string, auth: string, method='GET', body?: object) {
        return fetch('http://' + host + '/api/chats/' + path, {
            method, headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},
            body:JSON.stringify(body),
        });
    }
    {
        const prefs = (auth:string, body?:object) => fetch('http://'+host+'/api/me/encrypted-preferences',{
            headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},
            method:body?'PUT':'GET', body:JSON.stringify(body),
        });
        const a = 'p1:'+'01'.repeat(29), b = 'p1:'+'02'.repeat(29), c = 'p1:'+'03'.repeat(29);
        assert.equal((await prefs(aliceToken,{previous:null,envelope:'Compact'})).status,400);
        assert.equal((await prefs(aliceToken,{previous:null,envelope:a})).status,200);
        assert.deepEqual(await (await prefs(token)).json(),{envelope:null});
        const race = await Promise.all([b,c].map(envelope=>prefs(aliceToken,{previous:a,envelope})));
        assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
        const winner = race[0].ok ? b : c;
        assert.deepEqual(await (await prefs(aliceToken)).json(),{envelope:winner});
        assert.equal((await prefs(aliceToken,{previous:a,envelope:null})).status,409);
        assert.equal((await prefs(aliceToken,{previous:winner,envelope:null})).status,200);
        console.log('PASS encrypted settings account isolation, concurrent writes and stale deletion');
    }
    {
        const path = 'mod-test/draft';
        const save = (previous:string|null, envelope:string|null) => api(path,aliceToken,'PUT',{previous,envelope});
        const first = 'v1:' + 'ab'.repeat(35), second = 'v1:' + 'cd'.repeat(38);
        assert.equal((await save(null,'private text')).status,400);
        assert.equal((await save(null,first)).status,200);
        assert.deepEqual(await (await api(path,aliceToken)).json(),{envelope:first});
        assert.deepEqual(await (await api(path,token)).json(),{envelope:null});
        assert.equal((await save(null,second)).status,409);
        assert.equal((await save(first,second)).status,200);
        assert.equal((await save(first,null)).status,409);
        assert.equal((await save(second,null)).status,200);
        assert.equal((await save(second,first)).status,409);
        console.log('PASS private draft handoff, conflict and deletion');
    }
    async function search(q: string) {
        const response = await api('search?q='+encodeURIComponent(q),aliceToken);
        assert.equal(response.status,200);
        return (await response.json() as {chats:{id:string}[]}).chats.map(c=>c.id);
    }
    assert.deepEqual(await search('rEvIeW'),['mod-test']);
    assert.ok((await search('bob')).includes(chat));
    assert.deepEqual(await search('  '),[]);
    assert.equal((await api('mod-test/members/'+bob,aliceToken,'DELETE')).status,403);
    const members = await api('mod-test/members',token);
    assert.equal(members.status,200);
    assert.equal((await members.json() as {members:unknown[]}).members.length,3);
    sender.socket.close();
    await once(sender.socket,'close');
    await until(()=>!PresenceService.isUserOnline(alice),'sender offline');
    fifth.send('chat:send_message',{chat_id:'mod-test',temp_id:'pending-removal',content:'pending removal'});
    await until(()=>fifth.frames.some(f=>f.type==='chat:message_ack' && f.payload.temp_id==='pending-removal'),
        'offline group send');
    const alicePending = async () => gatewayStore ? gatewayStore.pending(alice) :
        db.prepare("SELECT id FROM outbox_queue WHERE recipient_user_id=? AND status='PENDING'").all(alice).length;
    assert.equal(await alicePending(),1);
    assert.equal((await api('mod-test/members/'+alice,token,'DELETE')).status,200);
    assert.equal(await alicePending(),0);
    assert.deepEqual(await search('review'),[]);
    assert.equal((await api('mod-test/messages',aliceToken)).status,403);
    assert.equal((await api('mod-test/members',aliceToken)).status,403);
    const returning = await connect(aliceToken);
    returning.send('chat:send_status',reference);
    await until(()=>returning.frames.some(f=>f.type==='chat:message_ack' && f.payload.reconciled),'lost send acknowledgement');
    const recoveredAck = returning.frames.find(f=>f.type==='chat:message_ack' && f.payload.reconciled)!.payload;
    assert.equal(recoveredAck.message_id,a);
    assert.equal(recoveredAck.temp_id,reference.temp_id);
    assert.equal(recoveredAck.status,gatewayStore?'READ':'DELIVERED');
    fifth.send('chat:send_status',reference);
    returning.send('chat:send_status',{...reference,temp_id:'not-sent'});
    await until(()=>[fifth,returning].every(c=>c.frames.some(f=>f.type==='chat:send_unconfirmed')),'unknown or unrelated send');
    assert.equal(await pending(),0);
    console.log('PASS reconnect recovers the original acknowledgement only for the sender without resending');
    returning.send('chat:send_message',{chat_id:'mod-test',temp_id:'removed',content:'removed'});
    await until(()=>returning.frames.some(f=>f.type==='error' && f.payload.code==='FORBIDDEN'),'removed member refusal');
    assert.deepEqual(returning.messages(),[]);
    console.log('PASS chat search, member listing, removal, offline cancellation and history denial');
    const charlie = 'usr_charlie_003';
    const owner = await login(charlie);
    assert.equal((await api('mod-test/mute',aliceToken,'POST')).status,403);
    assert.equal((await api('mod-test/clear',aliceToken,'POST')).status,403);
    assert.equal((await api('mod-test/disappearing',aliceToken,'PUT',{ttlSeconds:60})).status,403);
    for (const muted of [true,false]) {
        const response = await api('mod-test/'+(muted?'mute':'unmute'),owner,'POST');
        assert.equal(response.status,200);
        assert.deepEqual(await response.json(),{success:true,is_muted:muted});
        const members = gatewayStore ? await gatewayStore.members('mod-test')
            : db.prepare("SELECT user_id,is_muted FROM chat_members WHERE chat_id='mod-test'").all() as any[];
        assert.equal(Number(members.find(row=>row.user_id===charlie).is_muted),Number(muted));
        assert.equal(Number(members.find(row=>row.user_id==='usr_bob_002').is_muted),0);
    }
    const slowPath = 'mod-test/slow-mode';
    assert.equal((await api(slowPath,aliceToken,'PUT',{seconds:10})).status,403);
    assert.equal((await api(slowPath,owner,'PUT',{seconds:11})).status,400);
    for (const seconds of [10,30,0,0]) {
        assert.equal((await api(slowPath,owner,'PUT',{seconds})).status,200);
        assert.deepEqual(await (await api(slowPath,owner)).json(),{seconds});
    }
    console.log('PASS per-member mute and group slow mode persistence, replacement and reset');
    async function roster() {
        const response = await api('mod-test/members',token);
        assert.equal(response.status,200);
        const {members} = await response.json() as {members:{user_id:string;role:string}[]};
        return Object.fromEntries(members.map(m=>[m.user_id,m.role]));
    }
    const role = (user:string, value:string) => api('mod-test/members/'+user,owner,'PUT',{role:value});
    const add = () => api('mod-test/members',token,'POST',{userIds:[alice]});
    assert.equal((await role(charlie,'OWNER')).status,200);
    assert.equal((await roster())[charlie],'OWNER');
    assert.equal((await add()).status,201);
    assert.equal((await role(alice,'ADMIN')).status,200);
    assert.equal((await roster())[alice],'ADMIN');
    assert.equal((await role(alice,'MEMBER')).status,200);
    assert.equal((await roster())[alice],'MEMBER');
    assert.equal((await api('mod-test/bans',token,'POST',{userId:alice,reason:'test'})).status,201);
    assert.equal((await roster())[alice],undefined);
    if (gatewayStore) assert.equal((await gatewayStore.query(
        'SELECT id FROM chat_bans WHERE chat_id=$1 AND user_id=$2',['mod-test',alice])).rowCount,1);
    assert.equal((await (await add()).json() as {code:string}).code,'USER_IS_BANNED');
    assert.equal((await api('mod-test/bans/'+alice,token,'DELETE')).status,200);
    assert.equal((await roster())[alice],undefined);
    assert.equal((await add()).status,201);
    assert.equal((await api('mod-test/leave',aliceToken,'POST',{})).status,200);
    assert.equal((await roster())[alice],undefined);
    assert.equal((await role(bob,'OWNER')).status,200);
    assert.deepEqual(await roster(),{[bob]:'OWNER',[charlie]:'ADMIN'});
    console.log('PASS additions, role changes, ban and lift, leaving and ownership transfer');
    const extra = await demoSession(bob);
    const other = await connect(extra.token);
    const sessionApi = (path:string, access:string, method='GET') =>
        fetch('http://'+host+'/api/'+path,{method,headers:{Authorization:'Bearer '+access}});
    const active = async () => {
        const response = await sessionApi('users/sessions',token);
        assert.equal(response.status,200);
        return (await response.json() as {sessions:{id:string}[]}).sessions;
    };
    assert.ok((await active()).some(s=>s.id===extra.sessionId));
    if (gatewayStore && !postgresOnlyTest) assert.equal(db.prepare('SELECT id FROM user_sessions WHERE id=?').get(extra.sessionId),undefined);
    const refresh = (refreshToken:string) => fetch('http://'+host+'/api/auth/refresh',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refreshToken}),
    });
    const renewals = await Promise.all([refresh(extra.refreshToken),refresh(extra.refreshToken)]);
    assert.deepEqual(renewals.map(r=>r.status).sort(),[200,401]);
    const renewed = await renewals.find(r=>r.ok)!.json() as {sessionId:string;token:string;refreshToken:string};
    assert.equal(renewed.sessionId,extra.sessionId);
    const closed = once(other.socket,'close',{signal:AbortSignal.timeout(5000)});
    assert.equal((await sessionApi('users/sessions/'+extra.sessionId+'/revoke',token,'POST')).status,200);
    assert.equal((await closed)[0],4001);
    assert.equal(fifth.socket.readyState,WebSocket.OPEN);
    assert.ok(!(await active()).some(s=>s.id===extra.sessionId));
    assert.equal((await sessionApi('users/sessions',renewed.token)).status,419);
    assert.equal((await refresh(renewed.refreshToken)).status,401);
    const rejected = new WebSocket('ws://'+host+'/ws');
    sockets.add(rejected);
    await once(rejected,'open');
    const denied = once(rejected,'close',{signal:AbortSignal.timeout(5000)});
    rejected.send(JSON.stringify({type:'auth:handshake',payload:{token:renewed.token}}));
    assert.equal((await denied)[0],4001);
    const loggedOut = once(fifth.socket,'close',{signal:AbortSignal.timeout(5000)});
    assert.equal((await sessionApi('auth/logout',token,'POST')).status,200);
    assert.equal((await loggedOut)[0],4001);
    assert.equal((await sessionApi('users/sessions',token)).status,419);
    console.log('PASS session listing, concurrent rotation, selective socket closure, reconnect refusal and logout');
    async function auth(path: string, body: object, access?: string, expected=200) {
        const response = await fetch('http://'+host+'/api/auth/'+path,{
            method:'POST',headers:{'Content-Type':'application/json',
                ...(access ? {Authorization:'Bearer '+access} : {})},body:JSON.stringify(body),
        });
        assert.equal(response.status,expected,path);
        return await response.json() as any;
    }
    const account = {phoneNumber:'+15550102030',username:'rehearsaluser',
        displayName:'Rehearsal User',password:'Local-test-1234'};
    const registered = await auth('register',account,undefined,201);
    assert.ok(!('password_hash' in registered.user));
    if (gatewayStore && !postgresOnlyTest) {
        assert.equal(db.prepare('SELECT 1 FROM users WHERE id=?').get(registered.user.id),undefined);
    }
    const profile = await fetch('http://'+host+'/api/users/profile',{
        method:'PUT',headers:{Authorization:'Bearer '+registered.token,'Content-Type':'application/json'},
        body:JSON.stringify({username:'updatedrehearsal',bio:'Local profile check'}),
    });
    assert.equal(profile.status,200);
    const credentials = {identifier:'updatedrehearsal',password:account.password};
    const passwordLogin = await auth('login',credentials);
    assert.equal(passwordLogin.user.bio,'Local profile check');
    assert.ok(!('password_hash' in passwordLogin.user));
    console.log('PASS registered profile update and password login with the new username');
    const link = await auth('device-link/start',{});
    await auth('device-link/approve',{id:link.id,number:link.number},passwordLogin.token);
    const linked = await auth('device-link/poll',{id:link.id,secret:link.secret});
    const { OTPService } = await import('../services/otp.service.js');
    OTPService.storeOTP(account.phoneNumber,'246810');
    const otp = await auth('verify-otp',{phoneNumber:account.phoneNumber,otp:'246810'});
    const setup = await auth('2fa/enable',{},registered.token);
    const code = () => generateSync({secret:setup.secret});
    const activation = await auth('2fa/verify',{token:code()},registered.token);
    assert.ok(activation.valid && activation.activated);
    const challenge = await auth('login',credentials);
    assert.ok(challenge.requiresTwoFactor && !challenge.token && !challenge.sessionId);
    const completed = await auth('2fa/challenge',{challengeId:challenge.challengeId,token:code()});
    const issued = [registered,passwordLogin,linked,otp,completed];
    const ids = new Set(issued.map(result=>result.sessionId));
    assert.equal(ids.size,5);
    for (const result of issued) {
        assert.ok(result.token && result.user.id===registered.user.id);
        const response = await sessionApi('users/sessions',result.token);
        assert.equal(response.status,200);
        const body = await response.json() as {sessions:{id:string}[]};
        assert.deepEqual(new Set(body.sessions.map(row=>row.id)),ids);
    }
    if (gatewayStore && !postgresOnlyTest) assert.equal(db.prepare('SELECT id FROM user_sessions WHERE user_id=?')
        .get(registered.user.id),undefined);
    console.log('PASS registration, password, approved QR, OTP and completed 2FA issue five distinct sessions');
    const me = async (access:string) => {
        const response = await sessionApi('auth/me',access);
        assert.equal(response.status,200);
        const {user} = await response.json() as {user:Record<string,unknown>};
        for (const field of ['password_hash','backup_codes','totp_secret','totp_pending_secret']) {
            assert.ok(!(field in user));
        }
        return user;
    };
    assert.ok((await me(completed.token)).is_2fa_enabled);
    const privacy = {calls:false, additions:false, phone:true, photo:false, lastSeen:false};
    const savedPrivacy = await fetch('http://'+host+'/api/users/privacy',{
        method:'PUT',headers:{Authorization:'Bearer '+registered.token,'Content-Type':'application/json'},
        body:JSON.stringify(privacy),
    });
    assert.equal(savedPrivacy.status,200);
    assert.deepEqual(await (await sessionApi('users/privacy',registered.token)).json(),privacy);
    const phoneSearch=async ()=>{
        const response=await sessionApi('users/search?q='+encodeURIComponent(account.phoneNumber),aliceToken);
        assert.equal(response.status,200);
        const result=await response.json() as {users:{id:string}[]};
        return result.users.some(user=>user.id===registered.user.id);
    };
    assert.equal(await phoneSearch(),true);
    for (const phone of [false,true]) {
        const changed=await fetch('http://'+host+'/api/users/privacy',{
            method:'PUT',headers:{Authorization:'Bearer '+registered.token,'Content-Type':'application/json'},
            body:JSON.stringify({...privacy,phone}),
        });
        assert.equal(changed.status,200);
        assert.equal(await phoneSearch(),phone);
    }
    console.log('PASS phone search privacy changes');
    const restricted = await api('mod-test/members',owner,'POST',{userIds:[registered.user.id]});
    assert.equal(restricted.status,403);
    assert.match((await restricted.json() as {error:string}).error,/requires an invite link/);
    const regenerated = await auth('2fa/backup-codes',{token:code()},completed.token);
    assert.equal(regenerated.backupCodes.length,10);
    const status = await sessionApi('auth/2fa/status',completed.token);
    assert.equal((await status.json() as {backupCodesRemaining:number}).backupCodesRemaining,10);
    await auth('2fa/disable',{token:code()},completed.token);
    assert.ok(!(await me(completed.token)).is_2fa_enabled);
    const identifier = 'otp-only@example.invalid';
    async function otpLogin() {
        OTPService.storeOTP(identifier,'357901');
        return auth('verify-otp',{identifier,otp:'357901'});
    }
    const firstOtp = await otpLogin();
    const secondOtp = await otpLogin();
    assert.equal(firstOtp.user.id,secondOtp.user.id);
    assert.notEqual(firstOtp.sessionId,secondOtp.sessionId);
    assert.equal((await me(secondOtp.token)).email,identifier);
    const guestToken = firstOtp.token;
    let encryptedGroup = '';
    if (gatewayStore) {
        const post = (path:string,access:string,body:object) => fetch('http://'+host+'/api/'+path,{
            method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},
            body:JSON.stringify(body),
        });
        const create = (memberIds:string[]) => post('groups/create',guestToken,{title:'Invite test',memberIds});
        assert.equal((await create([registered.user.id])).status,403);
        const created = await create([firstOtp.user.id]);
        assert.equal(created.status,201,created.ok ? 'group creation' : await created.text());
        const {chat:group} = await created.json() as {chat:{id:string;is_e2ee:boolean;viewer_role:string}};
        assert.equal(group.viewer_role,'OWNER');
        assert.equal(group.is_e2ee,true);
        encryptedGroup = group.id;
        if (!postgresOnlyTest) assert.equal(db.prepare('SELECT id FROM chats WHERE id=?').get(group.id),undefined);
        const path = group.id+'/invites';
        const request = (code:string) => post('group-invites/request',registered.token,{code});
        assert.equal((await api(path,registered.token)).status,403);
        for (const approve of [false,true]) {
            const link = await api(path,guestToken,'POST',{});
            assert.equal(link.status,201);
            const {code} = await link.json() as {code:string};
            assert.equal((await request(code)).status,201);
            assert.equal((await request(code)).status,409);
            const {requests} = await (await api(path,guestToken)).json() as {requests:{digest:string}[]};
            assert.equal(requests.length,1);
            const decide = () => api(path,guestToken,'PUT',{digest:requests[0].digest,approve});
            const decisions = await Promise.all([decide(),decide()]);
            assert.deepEqual(decisions.map(r=>r.status).sort(),[200,404]);
            assert.equal((await request(code)).status,409);
            assert.equal((await api(group.id+'/members',registered.token)).status,approve?200:403);
        }
        assert.equal((await api(path,registered.token,'POST',{})).status,403);
        console.log('PASS PostgreSQL-only group creation, single-use links, denial and concurrent approval');
    }
    assert.equal((await api('mod-test/members',owner,'POST',{userIds:[firstOtp.user.id,'missing-user']})).status,404);
    assert.equal((await api('mod-test/members',guestToken)).status,403);
    assert.equal((await api('mod-test/members',owner,'POST',{userIds:[firstOtp.user.id,alice]})).status,201);
    assert.equal((await api('mod-test/bans',guestToken)).status,403);
    assert.equal((await role(firstOtp.user.id,'ADMIN')).status,200);
    assert.equal((await api('mod-test/members/'+charlie,guestToken,'DELETE')).status,403);
    assert.equal((await api('mod-test/members/'+firstOtp.user.id,guestToken,'PUT',{role:'OWNER'})).status,403);
    assert.equal((await api('mod-test/bans',guestToken,'POST',{userId:alice,reason:'test'})).status,201);
    const banList = await api('mod-test/bans',guestToken);
    assert.equal(banList.status,200);
    assert.deepEqual((await banList.json() as {bans:{user_id:string}[]}).bans.map(b=>b.user_id),[alice]);
    assert.equal((await api('mod-test/bans/'+alice,guestToken,'DELETE')).status,200);
    assert.equal((await api('mod-test/members',guestToken,'POST',{userIds:[alice]})).status,201);
    if (gatewayStore && !postgresOnlyTest) {
        assert.equal(db.prepare("SELECT 1 FROM chat_members WHERE chat_id='mod-test' AND user_id=?")
            .get(firstOtp.user.id),undefined);
        assert.equal((db.prepare("SELECT role FROM chat_members WHERE chat_id='mod-test' AND user_id=?")
            .get(charlie) as {role:string}).role,'OWNER');
    }
    console.log('PASS group admin promotion, role restrictions, ban management and batch rollback');
    // The guest is connection 11 from loopback, including the revoked socket.
    // Allow one token to replenish after the initial burst of ten.
    const remaining = 6100 - (performance.now() - firstConnectedAt);
    if (remaining > 0) await pause(remaining);
    const guest = await connect(guestToken);
    const guestPresence = () => returning.frames.filter(f=>f.type==='presence:update' &&
        f.payload.user_id===firstOtp.user.id);
    await until(()=>guestPresence().some(f=>f.payload.is_online),'shared group online notification');
    if (gatewayStore) {
        const seen = await gatewayStore.query('SELECT last_seen_at FROM users WHERE id=$1',[firstOtp.user.id]);
        assert.equal(seen.rows[0].last_seen_at,guestPresence()[0].payload.last_seen_at);
    }
    {
        const issue = (lifetime:number) => api('mod-test/invites',owner,'POST',{lifetime});
        assert.equal((await issue(0)).status,400);
        assert.equal((await issue(86401)).status,400);
        const response = await issue(900);
        assert.equal(response.status,201);
        const {code} = await response.json() as {code:string};
        const digest = (await import('node:crypto')).createHash('sha256').update(code).digest('hex');
        const remaining = gatewayStore ?
            (await gatewayStore.query('SELECT expires-extract(epoch FROM clock_timestamp()) AS ttl FROM group_invites WHERE digest=$1',[digest])).rows[0].ttl :
            (database.db.prepare('SELECT expires-unixepoch() AS ttl FROM group_invites WHERE digest=?').get(digest) as {ttl:number}).ttl;
        assert.ok(Number(remaining) > 870 && Number(remaining) <= 900);
        const other = await (await issue(3600)).json() as {digest:string};
        const revoke = (auth:string) => api('mod-test/invites/'+digest,auth,'DELETE');
        const request = () => fetch('http://'+host+'/api/group-invites/request',{
            method:'POST',headers:{Authorization:'Bearer '+registered.token,'Content-Type':'application/json'},
            body:JSON.stringify({code}),
        });
        assert.equal((await request()).status,201);
        assert.equal((await revoke(registered.token)).status,403);
        assert.equal((await revoke(owner)).status,200);
        assert.equal((await revoke(owner)).status,404);
        assert.equal((await request()).status,409);
        const access = await (await api('mod-test/invites',owner)).json() as {
            links:{digest:string}[];requests:{digest:string}[]};
        assert.ok(access.links.some(link=>link.digest===other.digest));
        assert.ok(!access.links.some(link=>link.digest===digest));
        assert.ok(!access.requests.some(person=>person.digest===digest));
        assert.equal((await api('mod-test/invites',owner,'PUT',{digest,approve:true})).status,404);
        console.log('PASS scoped invite revocation cancels pending approval and retains unrelated links');
        console.log('PASS bounded single-use invite lifetime');
    }
    const join = {chat:'mod-test',action:'join'};
    returning.send('room:signal',join);
    await until(()=>returning.frames.some(f=>f.type==='room:event' && f.payload.peers),'room entry');
    let refusals = 0;
    for (const [access,target] of [[aliceToken,firstOtp.user.id],[guestToken,alice]]) {
        await changeBlock(access,target,true);
        try {
            await PresenceService.broadcastPresence(firstOtp.user.id,true);
            guest.send('room:signal',join);
            guest.send('webrtc:call_user',{target_user_id:alice,call_id:'test-'+refusals,call_type:'voice'});
            refusals++;
            await until(()=>guest.frames.filter(f=>f.type==='room:event' &&
                f.payload.error==='Room unavailable').length===refusals,'blocked group call');
            await until(()=>guest.frames.filter(f=>f.type==='webrtc:call_ended' &&
                f.payload.reason==='blocked').length===refusals,'blocked direct call');
        } finally {
            await changeBlock(access,target,false);
        }
    }
    guest.send('room:signal',join);
    await until(()=>guest.frames.some(f=>f.type==='room:event' && f.payload.peers?.includes(alice)),
        'room entry after unblock');
    const hide = await fetch('http://'+host+'/api/users/privacy',{
        method:'PUT',headers:{Authorization:'Bearer '+guestToken,'Content-Type':'application/json'},
        body:JSON.stringify(privacy),
    });
    assert.equal(hide.status,200);
    await PresenceService.broadcastPresence(firstOtp.user.id,true);
    // The next message on the same socket acts as a delivery barrier.
    const periodic = (enabled:boolean) => fetch('http://'+host+'/api/push/periodic',{
        method:'PUT',headers:{Authorization:'Bearer '+guestToken,'Content-Type':'application/json'},
        body:JSON.stringify({enabled})});
    const registration = await periodic(true);
    assert.equal(registration.status,200);
    const {key:checkKey} = await registration.json() as {key:string};
    const checkAlerts = (ack:string) => fetch('http://'+host+'/api/push/periodic/check',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:checkKey,ack})});
    let threadParent: string | undefined;
    for (const [from,to,temp_id] of [[guest,returning,'guest-send'],[returning,guest,'member-reply']] as const) {
        from.send('chat:send_message',{chat_id:'mod-test',temp_id,content:temp_id,reply_to_id:threadParent});
        await until(()=>from.frames.some(f=>f.type==='chat:message_ack' && f.payload.temp_id===temp_id &&
            to.messages().includes(f.payload.message_id)),temp_id);
        threadParent ??= from.frames.find(f=>f.type==='chat:message_ack' && f.payload.temp_id===temp_id)!.payload.message_id;
    }
    const thread = (access:string) => fetch('http://'+host+'/api/threads/'+threadParent,{
        headers:{Authorization:'Bearer '+access}});
    const replies = await (await thread(guestToken)).json() as {messages:{content_text:string}[]};
    assert.deepEqual(replies.messages.map(m=>m.content_text),['member-reply']);
    assert.equal((await api('mod-test/messages',guestToken)).status,200);
    const notice = await (await checkAlerts('')).json() as {count:number;receipt:string};
    assert.equal(notice.count,1);
    assert.ok(notice.receipt);
    assert.deepEqual(await (await checkAlerts(notice.receipt)).json(),{count:0});
    assert.equal((await periodic(false)).status,200);
    assert.equal((await checkAlerts('')).status,401);
    console.log('PASS periodic alert receipt and disable on the active database');
    // Exercise persistence only. Remove the synthetic subscription before
    // another message can be dispatched, without contacting a provider.
    const {PushNotificationService:push} = await import('../services/push.service.js');
    const endpoint = 'https://updates.push.services.mozilla.com/wpush/v2/twine-fixture';
    const keys = {p256dh:Buffer.alloc(65,1).toString('base64url'),auth:Buffer.alloc(16,2).toString('base64url')};
    const subscribe = (method:string,body:object) => fetch('http://'+host+'/api/push/subscribe',{
        method,headers:{Authorization:'Bearer '+guestToken,'Content-Type':'application/json'},
        body:JSON.stringify(body)});
    try {
        for (const byte of [2,3]) {
            keys.auth=Buffer.alloc(16,byte).toString('base64url');
            assert.equal((await subscribe('POST',{subscription:{endpoint,keys}})).status,200);
        }
        assert.deepEqual(await push.getSubscriptions(firstOtp.user.id),[{userId:firstOtp.user.id,endpoint,keys}]);
        if (gatewayStore && !postgresOnlyTest) assert.equal(db.prepare('SELECT id FROM push_subscriptions WHERE endpoint=?').get(endpoint),undefined);
    } finally {
        assert.equal((await subscribe('DELETE',{endpoint})).status,200);
    }
    assert.deepEqual(await push.getSubscriptions(firstOtp.user.id),[]);
    console.log('PASS web push registration, replacement and unsubscribe on the active database');
    const historyTexts = async (access: string) => {
        const response = await api('mod-test/messages',access);
        assert.equal(response.status,200);
        const page = await response.json() as {messages:{content_text:string}[]};
        return page.messages.map(message=>message.content_text);
    };
    assert.ok((await historyTexts(guestToken)).includes('member-reply'));
    for (const temp_id of ['after-clear-1','after-clear-2']) {
        assert.equal((await api('mod-test/clear',guestToken,'POST')).status,200);
        assert.deepEqual(await historyTexts(guestToken),[]);
        assert.ok((await historyTexts(aliceToken)).includes('member-reply'));
        returning.send('chat:send_message',{chat_id:'mod-test',temp_id,content:temp_id});
        await until(()=>returning.frames.some(f=>f.type==='chat:message_ack' && f.payload.temp_id===temp_id &&
            guest.messages().includes(f.payload.message_id)),temp_id);
        assert.deepEqual(await historyTexts(guestToken),[temp_id]);
    }
    console.log('PASS clearing history preserves peer copies and subsequent arrivals');
    assert.equal((await thread(guestToken)).status,404);
    assert.equal((await thread(aliceToken)).status,200);
    console.log('PASS thread replies respect the viewer history cutoff');
    const analytics = () => fetch('http://'+host+'/api/channels/mod-test/analytics',{
        headers:{Authorization:'Bearer '+guestToken}});
    const stats = await (await analytics()).json() as {messageCount:number,totalReactions:number};
    assert.equal(stats.messageCount,1);
    assert.equal(typeof stats.totalReactions,'number');
    const postFixture = (path:string,body:object) => fetch('http://'+host+'/api/'+path,{
        method:'POST',headers:{Authorization:'Bearer '+guestToken,'Content-Type':'application/json'},
        body:JSON.stringify(body)});
    const cleared = await postFixture('ai/semantic-search',{chatId:'mod-test',query:'member-reply'});
    assert.deepEqual(await cleared.json(),{results:[]});
    const upload = await fetch('http://'+host+'/api/media/upload',{
        method:'POST',headers:{Authorization:'Bearer '+aliceToken,'Content-Type':'application/json'},
        body:JSON.stringify({fileName:'fixture.txt',mimeType:'text/plain',
            base64Data:Buffer.from('shared fixture').toString('base64')})});
    assert.equal(upload.status,200);
    const mediaUrl = (await upload.json() as {media:{url:string}}).media.url;
    const readUpload = (access:string) => fetch('http://'+host+'/api'+mediaUrl,{
        headers:{Authorization:'Bearer '+access}});
    assert.equal((await readUpload(guestToken)).status,403);
    returning.send('chat:send_message',{chat_id:'mod-test',temp_id:'shared-upload',
        content:'shared fixture',type:'FILE',media_url:mediaUrl});
    await until(()=>guest.frames.some(f=>f.type==='chat:new_message' &&
        f.payload.message.media_url===mediaUrl),'attachment delivery');
    assert.equal(await (await readUpload(guestToken)).text(),'shared fixture');
    assert.equal((await api('mod-test/clear',guestToken,'POST')).status,200);
    assert.equal((await readUpload(guestToken)).status,403);
    assert.equal(await (await readUpload(aliceToken)).text(),'shared fixture');
    console.log('PASS upload sharing follows per-member history on the active database');
    const timer = (ttlSeconds:number) => api('mod-test/disappearing',owner,'PUT',{ttlSeconds});
    assert.equal((await timer(60)).status,200);
    const {ScheduledMessageService} = await import('../services/scheduledMessage.service.js');
    const schedule = async () => {
        const result = await api('mod-test/schedule',aliceToken,'POST',{
            scheduledAt:new Date(Date.now()+60000).toISOString(),content:'expiry-test'});
        assert.equal(result.status,200);
        return (await result.json() as {scheduled:{id:string}}).scheduled.id;
    };
    const cancelled = await schedule();
    const cancel = (access:string) => fetch('http://'+host+'/api/scheduled-messages/'+cancelled,{
        method:'DELETE',headers:{Authorization:'Bearer '+access}});
    assert.equal((await cancel(guestToken)).status,403);
    assert.equal((await cancel(aliceToken)).status,200);
    const scheduledId = await schedule();
    const queuedSchedules = await (await api('mod-test/scheduled',aliceToken)).json() as {scheduled:{id:string}[]};
    assert.deepEqual(queuedSchedules.scheduled.map(row=>row.id),[scheduledId]);
    const dueSql = "UPDATE scheduled_messages SET scheduled_at='2000-01-01 00:00:00' WHERE id=";
    if (gatewayStore) await gatewayStore.query(dueSql+'$1',[scheduledId]);
    else db.prepare(dueSql+'?').run(scheduledId);
    const counts = await Promise.all([ScheduledMessageService.dispatchDue(),ScheduledMessageService.dispatchDue()]);
    assert.deepEqual(counts.sort(),[0,1]);
    const expiring = () => guest.frames.find(f=>f.type==='chat:new_message' &&
        f.payload.message.content_text==='expiry-test')?.payload.message;
    await until(()=>Boolean(expiring()),'timer delivery');
    const timed = expiring();
    assert.ok(timed.expires_at);
    assert.equal((await timer(0)).status,200);
    const expireSql = "UPDATE messages SET expires_at='2000-01-01 00:00:00' WHERE id=";
    if (gatewayStore) await gatewayStore.query(expireSql+'$1',[timed.id]);
    else db.prepare(expireSql+'?').run(timed.id);
    assert.ok(!(await historyTexts(guestToken)).includes('expiry-test'));
    await Promise.all([ScheduledMessageService.deleteExpiredMessages(),ScheduledMessageService.deleteExpiredMessages()]);
    const deletions = () => guest.frames.filter(f=>f.type==='chat:messages_deleted' &&
        f.payload.message_ids.includes(timed.id));
    await until(()=>deletions().length>0,'timer deletion');
    assert.equal(deletions().length,1);
    const afterSweep = gatewayStore ? (await gatewayStore.query('SELECT id FROM messages WHERE id=$1',[timed.id])).rows
        : db.prepare('SELECT id FROM messages WHERE id=?').all(timed.id);
    assert.deepEqual(afterSweep,[]);
    assert.equal(await ScheduledMessageService.dispatchDue(),0);
    assert.deepEqual(await ScheduledMessageService.listPending('mod-test',alice),[]);
    console.log('PASS scheduled send committed once, cancellation enforced and no requeue on expiry');
    console.log('PASS disappearing timer inheritance, expiry filtering and concurrent cleanup');
    assert.equal(guestPresence().length,1);
    console.log('PASS group presence, bidirectional blocks and last-seen privacy');
    if (gatewayStore) {
        const {tsImport} = await import('tsx/esm/api');
        const {crypto:signal} = await import('libsignal-protocol-typescript/lib/internal/index.js');
        const fixture = await tsImport('../../../tools/postgres-rehearsal/groupCrypto.ts',import.meta.url);
        const group = encryptedGroup;
        const path = group+'/sender-keys';
        const members = group+'/members';
        assert.equal((await api(path,aliceToken)).status,403);
        assert.equal((await api(members,guestToken,'POST',{userIds:[alice]})).status,201);
        const sealed = await fixture.prepare(group,firstOtp.user.id,alice,await signal.createKeyPair());
        const publication = await api(path,guestToken,'POST',{keys:[sealed.upload]});
        assert.equal(publication.status,200,await publication.text());
        const directory = async (access:string) => (await (await api(path,access)).json()) as
            {keys:unknown[];my_recipients:string[]};
        assert.deepEqual((await directory(guestToken)).my_recipients,[alice]);
        assert.deepEqual((await directory(registered.token)).keys,[]);
        const {keys} = await directory(aliceToken);
        assert.equal(keys.length,1);
        guest.send('chat:send_message',{chat_id:group,temp_id:'sealed',content:'',ciphertext_payload:sealed.envelope});
        const liveMessage = () => returning.frames.find(f=>f.type==='chat:new_message' &&
            f.payload.chat_id===group)?.payload.message;
        await until(()=>!!liveMessage(),'encrypted group delivery');
        const live = liveMessage();
        await sealed.verify(keys[0],live.ciphertext_payload);
        const saved = await gatewayStore.query('SELECT content_text,ciphertext_payload FROM messages WHERE id=$1',[live.id]);
        assert.deepEqual(saved.rows,[{content_text:'',ciphertext_payload:sealed.envelope}]);
        const history = await (await api(group+'/messages',aliceToken)).json() as
            {messages:{id:string;ciphertext_payload:string}[]};
        await sealed.verify(keys[0],history.messages.find(m=>m.id===live.id)!.ciphertext_payload);
        assert.equal((await api(members+'/'+alice,guestToken,'DELETE')).status,200);
        assert.equal((await api(path,aliceToken)).status,403);
        assert.deepEqual((await directory(guestToken)).my_recipients,[]);
        console.log('PASS PostgreSQL signed sender key, encrypted live and history delivery, removal cleanup');
    }
    if (!gatewayStore) {
        // Force adjacent writes to finish out of order unless the dispatcher
        // serializes them. A failed write must release the next send.
        const {MessageService}=await import('../services/message.service.js');
        const original=MessageService.createMessage;
        MessageService.createMessage=async params=>{
            if (params.contentText==='order-failure') throw Error('Synthetic ordering test failure');
            if (params.contentText?.endsWith('-0')) await pause(120);
            return original.call(MessageService,params);
        };
        try {
            const peers=[guest,returning];
            const sent=[[] as string[],[] as string[]];
            const start=peers.map(peer=>peer.frames.length);
            for (let burst=0;burst<4;burst++) {
                await pause(1050);
                for (let index=0;index<30;index++) {
                    peers.forEach((peer,i)=>{
                        if (burst===0 && index===1 && i===0)
                            peer.send('chat:send_message',{chat_id:'mod-test',temp_id:'order-failure',content:'order-failure'});
                        const content='order-'+i+'-'+burst+'-'+index;
                        sent[i].push(content);
                        peer.send('chat:send_message',{chat_id:'mod-test',temp_id:content,content});
                    });
                }
            }
            const frames=(i:number)=>peers[i].frames.slice(start[i]);
            const delivered=(i:number)=>frames(i).filter(f=>f.type==='chat:new_message' &&
                f.payload.chat_id==='mod-test').map(f=>f.payload.message.content_text);
            await until(()=>peers.every((_,i)=>delivered(i).length>=120),'ordered burst delivery');
            for (const i of [0,1]) {
                assert.deepEqual(delivered(i),sent[1-i]);
                assert.deepEqual(frames(i).filter(f=>f.type==='chat:message_ack').map(f=>f.payload.temp_id),sent[i]);
            }
            assert.equal(frames(0).filter(f=>f.type==='error' && f.payload.message==='Synthetic ordering test failure').length,1);
            console.log('PASS 240 ordered sends across two sockets with delayed writes and one additional rejected send');
        } finally {
            MessageService.createMessage=original;
        }
    }
    const createdPoll = await postFixture('polls/create',{chatId:'mod-test',question:'rehearsalpoll',options:['yes','no']});
    assert.equal(createdPoll.status,200);
    const {message:{poll}} = await createdPoll.json() as {message:{poll:{id:string,options:{id:string}[]}}};
    const vote = (index:number) => postFixture('polls/vote',{pollId:poll.id,optionId:poll.options[index].id});
    for (const index of [0,1]) {
        const response = await vote(index);
        assert.equal(response.status,200);
        const result = await response.json() as {poll:{total_votes:number,options:{vote_count:number}[]}};
        assert.equal(result.poll.total_votes,1);
        assert.equal(result.poll.options[index].vote_count,1);
        assert.equal(result.poll.options[1-index].vote_count,0);
    }
    const pollSearch = await postFixture('ai/semantic-search',{query:'rehearsalpoll'});
    assert.equal((await pollSearch.json() as {results:unknown[]}).results.length,1);
    assert.equal((await api('mod-test/leave',guestToken,'POST',{})).status,200);
    assert.equal((await analytics()).status,403);
    assert.equal((await vote(0)).status,403);
    console.log('PASS analytics, AI search, poll creation, vote replacement and membership removal');
    await until(()=>guest.frames.some(f=>f.type==='room:event' && f.payload.error==='Membership ended'),
        'room removal after leaving');
    assert.equal((await api('mod-test/messages',guestToken)).status,403);
    guest.send('chat:send_message',{chat_id:'mod-test',temp_id:'after-leave',content:'after-leave'});
    await until(()=>guest.frames.some(f=>f.type==='error' && f.payload.code==='FORBIDDEN'),'leave enforcement');
    assert.equal((await api('mod-test/leave',aliceToken,'POST',{})).status,200);
    console.log('PASS group admission, two-way delivery, history and leave enforcement');
    if (gatewayStore && !postgresOnlyTest) {
        assert.equal(db.prepare('SELECT 1 FROM users WHERE id IN (?,?)')
            .get(firstOtp.user.id,registered.user.id),undefined);
        console.log('PASS PostgreSQL profile and privacy settings without SQLite account copies');
    }
    console.log('PASS profile reads, 2FA settings, backup regeneration and OTP-only account reuse');
    if (postgresOnlyTest && gatewayStore) {
        const {pushWrites} = await import('../db/messageWrites.js');
        const {drainPushQueue} = await import('../services/pushQueue.js');
        const {PushNotificationService} = await import('../services/push.service.js');
        const originalWeb = PushNotificationService.sendPush;
        const originalMobile = PushNotificationService.notifyMobile;
        const originalOnline = PresenceService.isUserOnline;
        const target = 'usr_bob_002';
        let delivered = 0;
        try {
            process.env.TWINE_DURABLE_PUSH='1';
            PresenceService.isUserOnline = () => false;
            PushNotificationService.sendPush = async () => {
                delivered++;
                return {sent:true,subscriptionCount:1,delivered:1,failed:0};
            };
            PushNotificationService.notifyMobile = async () => {};
            await gatewayStore.query(`INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth)
                VALUES ('test-job',$1,'https://local.invalid/job','dummy','dummy')`,[target]);
            const result = await gatewayStore.query(`SELECT m.id FROM messages m JOIN chat_members cm ON cm.chat_id=m.chat_id
                WHERE cm.user_id=$1 AND m.sender_id<>$1 AND cm.is_muted=0 AND m.is_deleted=0
                AND m.created_at>COALESCE(cm.cleared_at,'') AND m.expires_at IS NULL
                ORDER BY m.rowid DESC LIMIT 1`,[target]);
            assert.ok(result.rows.length);
            for (const job of pushWrites('postgres',result.rows[0].id)) await gatewayStore.query(job.sql,job.values);
            const outstanding = async () => (await gatewayStore!.query(
                "SELECT id FROM outbox_queue WHERE status='PUSH_WEB' AND recipient_user_id=$1",[target])).rowCount;
            assert.equal(await outstanding(),1);
            await Promise.all([drainPushQueue(),drainPushQueue()]);
            assert.equal(await outstanding(),0);
            assert.ok(delivered<=1);
            console.log('PASS PostgreSQL concurrent push claims and dispatch cleanup');
        } finally {
            delete process.env.TWINE_DURABLE_PUSH;
            PresenceService.isUserOnline = originalOnline;
            PushNotificationService.sendPush = originalWeb;
            PushNotificationService.notifyMobile = originalMobile;
            await gatewayStore.query("DELETE FROM push_subscriptions WHERE id='test-job'",[]);
        }
    }
    if (gatewayStore) {
        const {ChatService} = await import('../services/chat.service.js');
        const [left,right] = await Promise.all([
            ChatService.getOrCreateDirectChat(bob,charlie),
            ChatService.getOrCreateDirectChat(charlie,bob),
        ]);
        assert.equal(left.id,right.id);
        assert.equal(left.is_e2ee,true);
        assert.equal(await ChatService.getUserChatById(left.id,'usr_alice_001'),null);
        assert.equal((await ChatService.getOrCreateDirectChat(bob,'usr_alice_001')).id,chat);
        console.log('PASS concurrent direct creation, nonmember exclusion and legacy chat reuse');
    }
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    for (const socket of sockets) socket.terminate();
    for (const socket of gateway.clients) socket.terminate();
    await new Promise<void>(resolve => gateway.close(() => resolve()));
    server.closeAllConnections();
    server.close();
    db.close();
    if (postgresOnlyTest) {
        assert.equal(database.sqliteAttempts,0);
        assert.equal(existsSync(process.env.DB_PATH!),false);
        console.log('PASS gateway ran without any SQLite connection or fallback attempt');
    }
    rmSync(root, {recursive:true, force:true, maxRetries:3});
}
process.exit(failed ? 1 : 0);
