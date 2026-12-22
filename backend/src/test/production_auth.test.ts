import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import {once} from 'node:events';
import {WebSocket} from 'ws';
const root=mkdtempSync(join(tmpdir(),'twine-release-'));
Object.assign(process.env,{NODE_ENV:'production',DB_PATH:join(root,'db'),UPLOADS_DIR:root,
    JWT_SECRET:randomBytes(32).toString('hex'),TURN_SHARED_SECRET:randomBytes(32).toString('hex'),
    TURN_URLS:'turn:relay.invalid:3478',SMS_PROVIDER:'webhook',SMS_WEBHOOK_URL:'https://gateway.invalid',
    EMAIL_PROVIDER:'console',SEED_DEMO_USERS:'false'});
const {initDatabase,db}=await import('../db/index.js');
const {router}=await import('../http/routes.js');
const {OTPService}=await import('../services/otp.service.js');
const {createEmailProvider}=await import('../services/email.service.js');
const {setupWebSocketGateway}=await import('../ws/gateway.js');
const {MetricsService}=await import('../services/metrics.service.js');
initDatabase();
const app=express();
app.use(express.json());
app.use('/api',router);
const server=app.listen(0,'127.0.0.1');
const gateway=setupWebSocketGateway(server);
await once(server,'listening');
const host='127.0.0.1:'+(server.address() as any).port;
const origin='https://'+host;
const post=async (path:string,body:object,cookie='',from=origin)=>{
    const res=await fetch('http://'+host+'/api/auth/'+path,{method:'POST',
        headers:{'content-type':'application/json','X-Twine-Browser':'1',cookie,origin:from},
        body:JSON.stringify(body)});
    return {status:res.status,cookie:res.headers.get('set-cookie')??'',body:await res.json().catch(()=>({})) as any};
};
try {
    assert.throws(()=>createEmailProvider(),/disabled/);
    const original=OTPService.sendOTP;
    const phoneNumber='+15550102345';
    let code='';
    OTPService.sendOTP=async()=>{throw Error('Synthetic failure')};
    await assert.rejects(OTPService.issue(phoneNumber,'123456','sms'));
    assert.equal(await OTPService.consume(phoneNumber,'123456'),false);
    OTPService.sendOTP=async(_,value)=>{code=value};
    await OTPService.issue(phoneNumber,'123457','sms');
    const results=await Promise.all(Array.from({length:4},()=>OTPService.consume(phoneNumber,'123457')));
    assert.equal(results.filter(Boolean).length,1);
    const issued=await post('request-otp',{identifier:phoneNumber});
    assert.equal(issued.status,200);
    assert.equal(issued.body.devCode,undefined);
    assert.equal((await post('request-otp',{identifier:phoneNumber})).status,400);
    const row=db.prepare("SELECT payload FROM auth_challenges").get() as {payload:string};
    assert.ok(!JSON.parse(row.payload).otp);
    const signup=await post('register',{phoneNumber,otp:code,password:'example-only-123',username:'synthetic',displayName:'Test'});
    assert.equal(signup.status,201);
    assert.equal(signup.body.refreshToken,'cookie:'+signup.body.sessionId);
    for (const flag of ['HttpOnly','Secure','SameSite=Strict','Path=/']) assert.ok(signup.cookie.includes(flag));
    const cookie=signup.cookie.split(';')[0], body={refreshToken:signup.body.refreshToken};
    assert.equal((await post('refresh',body,cookie,'https://example.invalid')).status,403);
    assert.equal((await post('refresh',body)).status,401);
    assert.equal((await post('refresh',body,cookie)).status,200);
    assert.equal((await post('refresh',body,cookie)).status,401);
    // A fresh worker uses the shared database with no in-memory session state.
    const worker = (source: string) => execFileSync(process.execPath, [
        '--import', 'tsx', '--input-type=module', '-e', source,
    ], { timeout: 20000, encoding: 'utf8' });
    const secondPhone = '+15550102346';
    await OTPService.issue(secondPhone,'123458','sms');
    worker(`
        import assert from 'node:assert/strict';
        import {OTPService} from './src/services/otp.service.ts';
        assert.equal(await OTPService.consume('${secondPhone}','123458'),true);
        process.exit(0);
    `);
    assert.equal(await OTPService.consume(secondPhone,'123458'),false);
    const {acceptPart} = await import('../services/uploadParts.js');
    const user = (db.prepare('SELECT id FROM users WHERE username=?').get('synthetic') as {id:string}).id;
    const first = 'A'.repeat(2 * 1024 * 1024);
    const info = {length:first.length+4,digest:createHash('sha256').update(first+'AQID').digest('hex')};
    const last = {...info,offset:first.length,data:'AQID'};
    worker(`
        import {acceptPart} from './src/services/uploadParts.ts';
        await acceptPart(${JSON.stringify(user)}, {...${JSON.stringify(info)}, offset:0, data:'A'.repeat(${first.length})});
        process.exit(0);
    `);
    assert.equal((await acceptPart('another-account',info)).offset,0);
    assert.equal((await acceptPart(user,info)).offset,first.length);
    assert.equal((await acceptPart(user,last)).body===first+'AQID',true);
    await assert.rejects(acceptPart(user,last), /Invalid upload part/);
    await acceptPart(user,{...info,offset:0,data:first});
    db.prepare('UPDATE upload_parts SET expires=?').run(new Date(0).toISOString());
    assert.equal((await acceptPart(user,info)).offset,0);
    console.log('PASS cross-process OTP and upload resume, replay denial, isolation and expiry');
    OTPService.sendOTP=original;
    const count=()=>Number(MetricsService.getMetricsText().match(/^aerogram_ws_messages_received_total (\d+)$/m)?.[1]);
    const socket=new WebSocket('ws://'+host+'/ws');
    await once(socket,'open');
    const send=async(type:string,payload:object)=>{
        socket.send(JSON.stringify({type,payload}));
        return JSON.parse(String((await once(socket,'message'))[0]));
    };
    const before=count();
    assert.equal((await send('dashboard:connect',{})).type,'error');
    assert.equal(count(),before+1);
    assert.equal((await send('auth:handshake',{token:signup.body.token})).type,'auth:ack');
    assert.equal((await send('dashboard:connect',{})).type,'error');
    socket.close();
    console.log('PASS production OTP delivery failure, single use, registration, cookie rotation, origin and socket checks');
} finally {
    for (const client of gateway.clients) client.terminate();
    gateway.close();
    server.close();
    rmSync(root,{recursive:true,force:true});
}
process.exit(0);
