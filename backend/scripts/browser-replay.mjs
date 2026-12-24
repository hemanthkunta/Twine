// Run from the repository root after building backend and client.
import {chromium} from 'playwright';
import express from 'express';
import {once} from 'node:events';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import bcrypt from 'bcryptjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {WebSocket} from 'ws';

const root=mkdtempSync(join(tmpdir(),'twine-browser-'));
Object.assign(process.env,{NODE_ENV:'test',DB_PATH:join(root,'test.db'),UPLOADS_DIR:root,
    REDIS_HOST:'127.0.0.1',REDIS_PORT:'1',SMS_PROVIDER:'test',EMAIL_PROVIDER:'test'});
const database=await import('../dist/db/index.js');
const {db,initDatabase}=database;
const {router}=await import('../dist/http/routes.js');
const {setupWebSocketGateway}=await import('../dist/ws/gateway.js');
const {PresenceService}=await import('../dist/services/presence.service.js');
const {gatewayStore}=await import('../dist/db/gatewayStore.js');
if (!gatewayStore) initDatabase();
if (gatewayStore) {
    assert.equal(database.postgresOnlyTest,true);
    const hash=await bcrypt.hash('password123',12);
    for (const [id,username,name] of [['usr_alice_001','alice','Alice Walker'],['usr_bob_002','bob','Bob Vance']]) {
        await gatewayStore.query('INSERT INTO users(id,username,display_name,password_hash) VALUES ($1,$2,$3,$4)',
            [id,username,name,hash]);
    }
    await gatewayStore.query(`INSERT INTO chats(id,type,title,is_e2ee) VALUES ('chat_alice_bob_101','DIRECT','Alice & Bob',0);
        INSERT INTO chat_members(id,chat_id,user_id) VALUES
        ('cm_101_1','chat_alice_bob_101','usr_alice_001'),('cm_101_2','chat_alice_bob_101','usr_bob_002')`);
}
const app=express();
app.use(express.json(),express.static('client/dist'));
app.use('/api',router);
const server=app.listen(0,'127.0.0.1');
const gateway=setupWebSocketGateway(server);
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
let browser;
let failed=false;
try {
    browser=await chromium.launch();
    const page=await browser.newPage({serviceWorkers:'block'});
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    let browserGateway, rejectRevision=false, disconnectRevision=false, editAttempts=0;
    const legacyErrors=new Map();
    await page.routeWebSocket(/.*/,ws=>{
        if(new URL(ws.url()).host!==new URL(origin).host) return ws.close();
        const connection=ws.connectToServer();
        browserGateway=connection;
        connection.onMessage(raw=>{
            const frame=JSON.parse(raw);
            if(frame.type==='error' && frame.correlation_id?.startsWith('qa-legacy-')){
                legacyErrors.set(frame.correlation_id,frame.payload.code);
            }
            ws.send(raw);
        });
        ws.onMessage(raw=>{
            const frame=JSON.parse(raw);
            if(frame.type==='chat:edit_message'){
                editAttempts++;
                if(disconnectRevision){
                    disconnectRevision=false;
                    void connection.close();
                    void ws.close({code:1011,reason:'QA interrupted save'});
                    return;
                }
            }
            if(rejectRevision && frame.type==='chat:edit_message'){
                rejectRevision=false;
                ws.send(JSON.stringify({type:'error',correlation_id:frame.correlation_id,
                    payload:{code:'EDIT_FAILED',message:'QA rejected edit'},timestamp:Date.now()}));
            } else connection.send(raw);
        });
    });
    await page.addInitScript(()=>{
        window.tones=0;
        const start=OscillatorNode.prototype.start;
        OscillatorNode.prototype.start=function(...args){window.tones++;return start.apply(this,args)};
    });
    await page.goto(origin);
    await page.getByPlaceholder('Username (e.g. alice or bob)').fill('bob');
    await page.getByPlaceholder('Password',{exact:true}).fill('password123');
    await page.locator('button[type="submit"]:has-text("Sign In")').click();
    const ready=()=>page.waitForFunction(()=>document.documentElement.dataset.wsReady==='true');
    await ready();
    const row=page.locator('aside .interactive-card').filter({hasText:/Alice/i}).first();
    await row.waitFor();
    const snapshot=async()=>({
        unread:Number((await row.innerText()).match(/\n(\d+)$/)?.[1]??0),
        tones:await page.evaluate(()=>window.tones)
    });
    const initial=await snapshot();
    const chat_id='chat_alice_bob_101', content='Replay check '+Date.now();
    const response=await fetch(origin+'/api/auth/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({userId:'usr_alice_001'})});
    const auth=await response.json();
    const sender=new WebSocket(origin.replace('http:','ws:')+'/ws');
    const send=(type,payload)=>sender.send(JSON.stringify({type,payload,timestamp:Date.now()}));
    const recipient=[...gateway.clients][0];
    let frame;
    const deliver=PresenceService.deliverLocal.bind(PresenceService);
    PresenceService.deliverLocal=(users,event,exclude)=>{
        if(event.type==='chat:new_message' && event.payload.chat_id===chat_id) frame=structuredClone(event);
        return deliver(users,event,exclude);
    };
    sender.on('message',raw=>{
        if(JSON.parse(raw).type==='auth:ack')send('chat:send_message',{chat_id,temp_id:'probe',content});
    });
    await once(sender,'open');
    send('auth:handshake',{token:auth.accessToken??auth.token});
    await row.getByText(content,{exact:true}).waitFor();
    assert.ok(frame);
    const first=await snapshot();
    recipient.close(1012,'test reconnect');
    await page.waitForFunction(()=>document.documentElement.dataset.wsReady!=='true');
    await ready();
    const before=await snapshot();
    const retry=async()=>{
        assert.equal(await deliver(['usr_bob_002'],frame),1);
        await page.waitForTimeout(600);
        return snapshot();
    };
    const after=await retry();
    await page.reload();
    await ready();
    await row.getByText(content,{exact:true}).waitFor();
    const reloaded=await snapshot();
    const replayed=await retry();
    await row.click();
    const bubbles=page.locator('.msg-bubble').filter({hasText:content});
    await bubbles.first().waitFor();
    const active=await retry();
    const bubblesShown=await bubbles.count();
    console.log('RESULT',JSON.stringify({initial,first,before,after,reloaded,replayed,active,bubblesShown}));
    assert.equal(first.unread,initial.unread+1);
    assert.ok(first.tones>initial.tones,'first delivery should trigger audio');
    assert.deepEqual(before,first,'reconnect alone should preserve the notification state');
    assert.equal(bubblesShown,1);
    if (gatewayStore) {
        const saved=await gatewayStore.query('SELECT id FROM messages WHERE chat_id=$1 AND content_text=$2',[chat_id,content]);
        assert.equal(saved.rowCount,1);
        const receipts=await gatewayStore.query(`SELECT 1 FROM message_receipts
            WHERE message_id=$1 AND user_id='usr_bob_002' AND status='READ'`,[saved.rows[0].id]);
        assert.equal(receipts.rowCount,1);
        assert.equal(database.sqliteAttempts,0);
        console.log('PASS Chromium replay persisted once in PostgreSQL and never in SQLite');
    }
    assert.equal(reloaded.unread,first.unread);
    assert.deepEqual(replayed,reloaded,'replay after a full reload must not repeat notifications');
    assert.deepEqual({after,active},{after:first,active:{unread:0,tones:reloaded.tones}},
        'replaying a known message should not add unread messages or repeat sounds');
    const temp_id='temp_browser_offline';
    const observed=[];
    let committed;
    gateway.prependListener('connection',socket=>{
        socket.on('message',raw=>{
            const f=JSON.parse(raw);
            if([temp_id,'temp_browser_unknown'].includes(f.payload?.temp_id)) observed.push(f);
        });
        const sendFrame=socket.send.bind(socket);
        socket.send=(raw,...args)=>{
            const f=JSON.parse(raw);
            if(!committed && f.type==='chat:message_ack' && f.payload.temp_id===temp_id){
                committed=f.payload.message_id;
                return;
            }
            return sendFrame(raw,...args);
        };
    });
    const queued=(insert=false)=>page.evaluate(({temp_id,chat_id,insert})=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('aerogram_offline_db');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
            const db=open.result;
            const tx=db.transaction('outbox','readwrite');
            const store=tx.objectStore('outbox');
            if(insert) store.put({id:temp_id,owner:'usr_bob_002',chat_id,request_id:crypto.randomUUID(),
                content:'never transmit this text',ciphertext_payload:'AQID',is_plaintext:false,type:'TEXT',created_at:Date.now()});
            const result=store.get(temp_id);
            tx.oncomplete=()=>{db.close();resolve(result.result)};
            tx.onabort=()=>reject(tx.error);
        };
    }),{temp_id,chat_id,insert});
    const original=await queued(true);
    await page.reload();
    await ready();
    for(let i=0;i<40&&!committed;i++) await page.waitForTimeout(100);
    assert.ok(committed,'send should commit even when the acknowledgement is lost');
    assert.equal((await queued())?.submitted,true);
    for(let i=0;i<80&&await queued();i++) await page.waitForTimeout(100);
    assert.equal(await queued(),undefined);
    assert.deepEqual(observed.map(f=>f.type),['chat:send_message','chat:send_status']);
    assert.equal(observed[0].payload.ciphertext_payload,'AQID');
    assert.equal(JSON.stringify(observed).includes(original.content),false);
    assert.deepEqual(observed[1].payload,{temp_id,chat_id,request_id:original.request_id});
    console.log('PASS encrypted offline send recovered without retransmission');
    const edit=(payload,correlation_id)=>browserGateway.send(JSON.stringify({type:'chat:edit_message',timestamp:Date.now(),correlation_id,
        payload:{message_id:committed,chat_id,...payload}}));
    const edited=[];
    sender.on('message',raw=>{
        const f=JSON.parse(raw);
        if(f.type==='chat:message_edited' && f.payload.message.id===committed) edited.push(f.payload.message);
    });
    edit({content_text:'refuse downgrade'},'qa-legacy-text');
    edit({ciphertext_payload:'BAUG'},'qa-legacy-missing-base');
    for(let i=0;i<50 && legacyErrors.size<2;i++) await page.waitForTimeout(100);
    assert.equal(legacyErrors.get('qa-legacy-text'),'EDIT_FAILED');
    assert.equal(legacyErrors.get('qa-legacy-missing-base'),'INVALID_PAYLOAD');
    assert.equal(edited.length,0);
    console.log('PASS legacy edit requests rejected explicitly on encrypted messages');
    edit({previous_ciphertext_payload:'AQID',ciphertext_payload:'BAUG'});
    for(let i=0;i<40&&!edited.length;i++) await page.waitForTimeout(100);
    assert.equal(edited[0]?.ciphertext_payload,'BAUG');
    edit({previous_ciphertext_payload:'AQID',ciphertext_payload:'BwgJ'});
    edit({previous_ciphertext_payload:'BAUG',ciphertext_payload:'CgsM'});
    for(let i=0;i<40&&edited.length<2;i++) await page.waitForTimeout(100);
    assert.deepEqual(edited.map(m=>m.ciphertext_payload),['BAUG','CgsM']);
    const sql='SELECT content_text,ciphertext_payload FROM messages WHERE id=';
    const saved=gatewayStore?(await gatewayStore.query(sql+'$1',[committed])).rows[0]:db.prepare(sql+'?').get(committed);
    assert.deepEqual({...saved},{content_text:'',ciphertext_payload:'CgsM'});
    console.log('PASS encrypted edits reject stale edits and plaintext downgrade');
    const unknownId='temp_browser_unknown';
    const unknown=async insert=>page.evaluate(({id,chat_id,insert})=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('aerogram_offline_db');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
            const db=open.result;
            const tx=db.transaction(['messages','outbox'],'readwrite');
            const messages=tx.objectStore('messages');
            if(insert){
                const owner='usr_bob_002';
                const item={id,chat_id,created_at:new Date().toISOString(),type:'TEXT',ciphertext_payload:'AQID'};
                messages.put({...item,sender_id:owner,status:'QUEUED'});
                tx.objectStore('outbox').put({...item,owner,request_id:crypto.randomUUID(),submitted:true});
            }
            const result=messages.get(id);
            tx.oncomplete=()=>{db.close();resolve(result.result?.status)};
            tx.onabort=()=>reject(tx.error);
        };
    }),{id:unknownId,chat_id,insert});
    assert.equal(await unknown(true),'QUEUED');
    await page.reload();
    await ready();
    for(let i=0;i<50&&await unknown(false)==='QUEUED';i++) await page.waitForTimeout(100);
    assert.equal(await unknown(false),'FAILED');
    assert.deepEqual(observed.filter(f=>f.payload.temp_id===unknownId).map(f=>f.type),['chat:send_status']);
    console.log('PASS unresolved submission marked unconfirmed without resending its body');
    // A second editor commits a revision while the visible composer owns a draft.
    const base='QA revision base';
    const replacement='QA concurrent revision';
    const draft='QA unsaved changes';
    const received=once(sender,'message');
    browserGateway.send(JSON.stringify({type:'chat:send_message',timestamp:Date.now(),
        payload:{chat_id,temp_id:'temp_revision_base',content:base,type:'TEXT'}}));
    await Promise.race([received,page.waitForTimeout(2000)]);
    await page.reload();
    await ready();
    await row.click();
    const item=page.locator('.message-pop').filter({hasText:base});
    await item.waitFor({timeout:10000});
    await item.hover();
    await item.locator('button[title="Edit"]').click();
    const editor=page.locator('textarea:visible').last();
    await editor.fill(draft);
    const stored=gatewayStore?(await gatewayStore.query('SELECT id FROM messages WHERE chat_id=$1 AND content_text=$2',[chat_id,base])).rows[0]
        :db.prepare('SELECT id FROM messages WHERE chat_id=? AND content_text=?').get(chat_id,base);
    browserGateway.send(JSON.stringify({type:'chat:edit_message',timestamp:Date.now(),
        payload:{chat_id,message_id:stored.id,content_text:replacement}}));
    await page.locator('.msg-bubble').filter({hasText:replacement}).waitFor({timeout:10000});
    const warning=page.waitForEvent('dialog',{timeout:5000}).then(async dialog=>{
        const text=dialog.message();
        await dialog.dismiss();
        return text;
    });
    const [notice]=await Promise.all([warning,editor.press('Enter')]);
    assert.match(notice,/changed while you were editing/);
    assert.equal(await editor.inputValue(),draft);
    console.log('PASS concurrent revision retained the browser draft');
    const latestItem=page.locator('.message-pop').filter({hasText:replacement});
    await latestItem.hover();
    await latestItem.locator('button[title="Edit"]').click();
    await editor.fill(draft);
    rejectRevision=true;
    const rejected=page.waitForEvent('dialog',{timeout:5000}).then(async dialog=>{
        const text=dialog.message();
        await dialog.dismiss();
        return text;
    });
    const [failure]=await Promise.all([rejected,editor.press('Enter')]);
    assert.match(failure,/Edit unconfirmed/);
    assert.equal(rejectRevision,false);
    assert.equal(await editor.inputValue(),draft);
    const beforeDisconnect=browserGateway;
    const beforeAttempts=editAttempts;
    disconnectRevision=true;
    const interrupted=page.waitForEvent('dialog',{timeout:20000}).then(async dialog=>{
        const text=dialog.message();
        await dialog.dismiss();
        return text;
    });
    const [lost]=await Promise.all([interrupted,editor.press('Enter')]);
    assert.match(lost,/Edit unconfirmed/);
    assert.equal(disconnectRevision,false);
    for(let i=0;i<100 && browserGateway===beforeDisconnect;i++) await page.waitForTimeout(100);
    assert.notEqual(browserGateway,beforeDisconnect,'browser must reconnect');
    await ready();
    assert.equal(await editor.inputValue(),draft);
    assert.equal(editAttempts,beforeAttempts+1,'reconnect must not replay the edit');
    await editor.press('Enter');
    await page.locator('.msg-bubble').filter({hasText:draft}).waitFor({timeout:10000});
    await page.waitForFunction(()=>document.querySelector('textarea')?.value==='');
    assert.equal(editAttempts,beforeAttempts+2);
    console.log('PASS rejected and interrupted edits retained their draft through reconnect until manual retry');
    // Hold an older page until a live delivery is visible. Force the same
    // timestamp on both sides to reproduce second-resolution database ties.
    await page.reload();
    await ready();
    const held=Promise.withResolvers();
    await page.route('**/api/chats/'+chat_id+'/messages?*',async route=>{
        const response=await route.fetch();
        held.resolve({route,response});
    },{times:1});
    await row.click();
    const {route,response:historyResponse}=await Promise.race([held.promise,page.waitForTimeout(10000).then(()=>{
        throw Error('No chat history request');
    })]);
    const snapshotPage=await historyResponse.json();
    assert.ok(snapshotPage.messages.length);
    const live='Live delivery during history';
    send('chat:send_message',{chat_id,temp_id:'qa_history',content:live});
    const visible=page.locator('.msg-bubble').filter({hasText:live});
    await visible.waitFor({timeout:10000});
    const liveMessage=frame.payload.message;
    assert.equal(liveMessage.content_text,live);
    assert.ok(!snapshotPage.messages.some(m=>m.id===liveMessage.id));
    for(const m of snapshotPage.messages) m.created_at=liveMessage.created_at;
    // Wait for a bubble unique to the delayed response. Encrypted chats may
    // compute suggestions locally, so an AI request is not a merge signal.
    const marker='Only in delayed history';
    const historical=page.locator('.msg-bubble').filter({hasText:marker});
    assert.equal(await historical.count(),0);
    snapshotPage.messages.push({...liveMessage,id:'qa_delayed_history',temp_id:'qa_delayed_history',content_text:marker});
    await route.fulfill({response:historyResponse,json:snapshotPage});
    await historical.waitFor({timeout:10000});
    assert.equal(await historical.count(),1);
    assert.equal(await visible.count(),1);
    console.log('PASS live delivery survives delayed history with tied timestamps');
    if (gatewayStore) {
        assert.equal(database.sqliteAttempts,0);
        assert.equal(existsSync(process.env.DB_PATH),false);
        console.log('PASS PostgreSQL browser replay without SQLite');
    }
} catch(error) {console.error(error);failed=true}
finally {
    await browser?.close();
    for(const socket of gateway.clients)socket.terminate();
    gateway.close();
    server.close();
    if (gatewayStore) await gatewayStore.close();
    else db.close();
    rmSync(root,{recursive:true,force:true,maxRetries:3});
}
process.exit(failed?1:0);
