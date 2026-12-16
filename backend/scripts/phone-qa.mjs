// Local companion for the ARM64 Twine Local QA APK. Start with an ADB-connected
// phone and a compiled backend. Each run uses a disposable demo database.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import express from 'express';

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
  join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk');
const tool = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const adb = (...args) => execFileSync(existsSync(tool) ? tool : 'adb', args,
  { encoding: 'utf8', windowsHide: true, timeout: 12000 }).trim();
const args = process.argv.slice(2);
const unplugged = args.includes('--check-unplugged');
const restart = args.includes('--restart-send');
const deviceSmoke = args.includes('--device-smoke');
const deviceApp = 'app.twine.messaging.deviceqa';
const relay = deviceSmoke && process.env.TWINE_QA_CALLS==='1' && process.env.TWINE_QA_PASSWORD
  ? {urls:['turn:127.0.0.1:14602?transport=tcp'],username:'qa',credential:process.env.TWINE_QA_PASSWORD} : null;
let relayMapped=false;
if (deviceSmoke && (args.length!==2 || !args.some(a=>!a.startsWith('--')))) {
  throw Error('Use --device-smoke with an explicit serial only');
}
const editGroup = args.includes('--edit-group');
const editPeer = args.includes('--edit-peer') || editGroup || deviceSmoke;
if (editPeer && (args.length !== 2 || !args.some(a=>!a.startsWith('--')))) {
  throw Error('Use --edit-peer or --edit-group with an explicit device serial only');
}
if (restart && (unplugged || args.includes('--check') || !args.some(a => !a.startsWith('--')))) {
  throw Error('Use --restart-send with an explicit device serial and no other check');
}
const serial = args.find(arg => !arg.startsWith('--')) || adb('get-serialno');
if (!serial || serial === 'unknown') throw Error('Connect one authorized Android phone or specify its serial.');
const phone = (...args) => adb('-s', serial, ...args);
if (phone('get-state') !== 'device') throw Error('Android device unavailable');
function verifyUnplugged() {
  const battery = phone('shell', 'dumpsys', 'battery');
  if (/UPDATES STOPPED/i.test(battery) || !/USB powered:\s*false/i.test(battery) ||
      /powered:\s*true/i.test(battery)) {
    throw Error('Use real battery reporting and disconnect all power sources before this check.');
  }
  const saver = phone('shell', 'settings', 'get', 'global', 'low_power');
  if (saver !== '0') throw Error('Battery Saver must be off to isolate the unplugged test.');
}
if (unplugged) verifyUnplugged();
const root = mkdtempSync(join(tmpdir(), 'twine-local-qa-'));
const port = 14601;
const mapping = 'tcp:' + port;
let mapped = false;
let db;
let server;
let gateway;
let browser;
const granted = [];
function close(code = 0) {
  if (relayMapped) {
    try { phone('reverse','--remove','tcp:14602'); relayMapped=false; }
    catch { console.error('Remove QA relay mapping on the test device'); code=1; }
  }
  for (const permission of granted.splice(0)) {
    try { phone('shell','pm','revoke',deviceApp,permission); }
    catch { console.error('Check QA permission manually',permission); code=1; }
  }
  if (browser) {
    const current = browser;
    browser = undefined;
    return current.close().finally(()=>close(code));
  }
  for (const socket of gateway?.clients ?? []) socket.terminate();
  server?.close();
  if (mapped) {
    try { phone('reverse', '--remove', mapping); }
    catch { console.warn('Could not remove the QA mapping. Check adb reverse --list on the selected device.'); }
  }
  db?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  process.exit(code);
}
process.once('SIGINT', () => close());
process.once('SIGTERM', () => close());
// Only the disposable companion server can suppress a reply. Require a
// deliberate marker in Saved Messages before restarting the QA package.
function testRestart() {
  const pkg = 'app.twine.messaging.localqa';
  const marker = 'TwineRestart' + randomBytes(3).toString('hex');
  const fail = reason => { console.error(reason); close(1); };
  const launch = () => phone('shell', 'am', 'start', '-n', pkg + '/.MainActivity');
  let original, committed, firstSocket, sends = 0, checks = 0;
  // The disposable account's Saved Messages starts empty. Its stored body
  // may be encrypted, so compare the complete set of IDs in that chat.
  const rows = () => db.prepare('SELECT id FROM messages WHERE chat_id=?').all(original.chat_id);
  setTimeout(() => fail('Timed out waiting for mobile recovery'), 240000);
  gateway.prependListener('connection', socket => {
    socket.on('message', raw => {
      let frame;
      try { frame = JSON.parse(raw.toString()); } catch { return; }
      const p = frame.payload;
      if (frame.type === 'chat:send_message' && p?.content === marker) {
        if (++sends !== 1 || !p.request_id) return fail('Duplicate send or missing submission identifier');
        original = {chat_id:p.chat_id, temp_id:p.temp_id, request_id:p.request_id};
        firstSocket = socket;
      }
      if (original && frame.type === 'chat:send_status' && p?.temp_id === original.temp_id) {
        if (socket === firstSocket || Object.keys(p).length !== 3 ||
            Object.keys(original).some(k => original[k] !== p[k])) return fail('Invalid recovery request');
        checks++;
      }
    });
    const send = socket.send.bind(socket);
    socket.send = (data, ...args) => {
      const frame = JSON.parse(data.toString());
      const ack = frame.payload;
      if (!original || frame.type !== 'chat:message_ack' || ack.temp_id !== original.temp_id) {
        return send(data, ...args);
      }
      if (!committed) {
        committed = ack.message_id;
        if (rows().length !== 1 || rows()[0].id !== committed ||
            !db.prepare("SELECT 1 FROM chats WHERE id=? AND type='SAVED'").get(original.chat_id)) {
          return fail('Expected one saved message');
        }
        console.log('Committed one message. Withholding ACK and restarting Twine Local QA.');
        setImmediate(() => {
          try {
            phone('shell', 'am', 'force-stop', pkg);
            launch();
          } catch { fail('QA restart failed'); }
        });
        return;
      }
      if (!ack.reconciled || checks !== 1 || ack.message_id !== committed) return fail('Incorrect ACK');
      send(data, ...args);
      setTimeout(() => {
        if (sends !== 1 || checks !== 1 || rows().length !== 1 || rows()[0].id !== committed) {
          return fail('Unexpected duplicate after restart');
        }
        console.log('PASS cold restart recovered the original ID with one lookup, one send and one row');
        close();
      }, 6500);
    };
  });
  launch();
  console.log('Send this exact text in Saved Messages:', marker);
}
// Run against the same disposable gateway as the phone. Read only the
// synthetic chat and confirm both envelope versions on disk.
async function runEditPeer() {
  const marker = randomBytes(4).toString('hex');
  // A fresh browser must not reuse a device address pinned by an earlier run.
  const {AuthService}=await import('../dist/services/auth.service.js');
  const account='qa'+marker;
  const senderId=AuthService.register({username:account,displayName:'QA browser '+marker,
    phoneNumber:'+12025550189',password:'password123'}).user.id;
  let chatId;
  if (!editGroup) {
    const {ChatService}=await import('../dist/services/chat.service.js');
    chatId=(await ChatService.getOrCreateDirectChat(senderId,'usr_bob_002')).id;
  }
  const {chromium} = await import('playwright');
  const origin = 'http://127.0.0.1:' + port;
  browser = await chromium.launch(deviceSmoke ? {args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio',
    '--disable-features=WebRtcHideLocalIpsWithMdns']} : {});
  const page = await browser.newPage({serviceWorkers:'block'});
  if (deviceSmoke) {
    gateway.on('connection',socket=>socket.on('message',raw=>{
      try {
        const {type,payload}=JSON.parse(raw.toString());
        if (type==='webrtc:ice_candidate') {
          const parts=String(payload.candidate?.candidate).split(' ');
          console.log('QA ICE',payload.target_user_id===senderId?'phone':'browser',
            parts[2],parts[4]?.endsWith('.local')?'mDNS':'address',parts[7]);
        } else if (/^webrtc:\w+$/.test(type)) console.log('QA signaling',type);
      } catch {}
    }));
    page.on('console',msg=>{
      if (msg.text().startsWith('QA RTC ')) console.log(msg.text().slice(0,90));
    });
    await page.addInitScript(localRelay=>{
      const RTC=window.RTCPeerConnection;
      window.RTCPeerConnection=class extends RTC {
        constructor(...args) {
          super({...args[0],iceServers:localRelay?[localRelay]:[],iceTransportPolicy:localRelay?'relay':'all'});
          window.qaPeer = this;
          for (const type of ['connectionstatechange','iceconnectionstatechange','signalingstatechange','track'])
            this.addEventListener(type,()=>console.log('QA RTC',type,this.connectionState,this.iceConnectionState,this.signalingState));
        }
      };
    },relay);
  }
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.routeWebSocket(/.*/,ws=>new URL(ws.url()).host===new URL(origin).host?ws.connectToServer():ws.close());
  await page.goto(origin);
  await page.getByPlaceholder('Username (e.g. alice or bob)').fill(account);
  await page.getByPlaceholder('Password',{exact:true}).fill('password123');
  await page.locator('button[type="submit"]:has-text("Sign In")').click();
  await page.waitForFunction(()=>document.documentElement.dataset.wsReady==='true');
  const groupName = 'Twine QA '+marker;
  const original = 'TwineFirst'+marker;
  const revised = 'TwineEdited'+marker;
  console.log('Open Bob demo on QA phone and select',editGroup ? groupName : 'QA browser '+marker);
  const waitFor = async (test,ms) => {
    const end = Date.now()+ms;
    while (!test()) {
      if (Date.now()>end) throw Error('Timed out waiting for phone QA');
      await page.waitForTimeout(500);
    }
  };
  const device = deviceSmoke ? (await import('./phone-ui.mjs')).deviceUI(phone,deviceApp) : null;
  if (device) await device.login();
  await waitFor(()=>db.prepare("SELECT 1 FROM pre_key_bundles WHERE user_id='usr_bob_002'").get(),240000);
  if (device) await device.tap('QA browser '+marker);
  if (editGroup) {
    await page.locator('button[title="New Group / Channel"]').click();
    const modal=page.locator('div.fixed.inset-0:has-text("Create")');
    await modal.locator('input[type="text"]').first().fill(groupName);
    await modal.getByText('Bob Vance',{exact:true}).first().click();
    await modal.locator('button[type="submit"]').click();
    await page.getByRole('heading',{name:groupName,exact:true}).waitFor();
    const group=db.prepare("SELECT id FROM chats WHERE title=? AND type IN ('GROUP','SUPERGROUP')").get(groupName);
    if (!group) throw Error('Created QA group missing from the temporary database');
    chatId=group.id;
  } else {
    await page.locator('aside .interactive-card').filter({hasText:/Bob Vance/}).first().click();
  }
  const input = page.locator('textarea:visible').last();
  await input.fill(original);
  await input.press('Enter');
  const item = page.locator('.message-pop').filter({hasText:original});
  await item.waitFor();
  const latest=db.prepare("SELECT id,content_text,ciphertext_payload,is_edited FROM messages WHERE chat_id=? AND sender_id=? AND type='TEXT' ORDER BY rowid DESC LIMIT 1");
  const read = () => latest.get(chatId,senderId);
  await waitFor(()=>read()?.ciphertext_payload,15000);
  const before = read();
  if (before.content_text) throw Error('Expected encrypted original');
  console.log('Waiting for phone to read',original);
  await waitFor(()=>db.prepare("SELECT 1 FROM message_receipts WHERE message_id=? AND user_id='usr_bob_002' AND status='READ'").get(before.id),180000);
  await item.hover();
  await item.locator('button[title="Edit"]').click();
  await input.fill(revised);
  await input.press('Enter');
  await page.locator('.msg-bubble').filter({hasText:revised}).waitFor();
  const after = read();
  if (!after.is_edited || after.id!==before.id || after.content_text || !after.ciphertext_payload ||
      before.ciphertext_payload===after.ciphertext_payload) throw Error('Invalid encrypted revision');
  console.log('PASS browser edit persisted. Verify on phone:',revised);
  if (device) {
    await device.find(revised);
    await device.reply();
  }
  if (!device) console.log('Send TwineReply from Bob, then edit to TwineReplyUpdated');
  await page.locator('.msg-bubble').filter({hasText:'TwineReply'}).waitFor({timeout:240000});
  const reply = () => latest.get(chatId,'usr_bob_002');
  const first = reply();
  if (!first?.ciphertext_payload || first.content_text) throw Error('Expected encrypted reply');
  if (device) {
    console.log('PASS mobile encrypted reply decrypted in browser');
    if (process.env.TWINE_QA_EXTRA==='1') {
      const {extra}=await import('./phone-extra.mjs');
      await extra(device,phone);
    }
    if (process.env.TWINE_QA_NOTE==='1') {
      await device.note();
      await page.locator('.msg-bubble').filter({hasText:'DeviceNoteTest'}).waitFor({timeout:15000});
      console.log('PASS mobile live note decrypted on web');
      await page.locator('.msg-bubble').filter({hasText:'Shared board'}).waitFor({timeout:15000});
      console.log('PASS mobile whiteboard stroke received on web');
    }
    await device.calls(page,granted);
    return close();
  }
  await page.locator('.msg-bubble').filter({hasText:'TwineReplyUpdated'}).waitFor({timeout:240000});
  const last = reply();
  if (!last.is_edited || first.id!==last.id || last.content_text || !last.ciphertext_payload ||
      first.ciphertext_payload===last.ciphertext_payload) throw Error('Invalid mobile revision');
  console.log('PASS mobile encrypted edit decrypted in browser');
  return close();
}
try {
  Object.assign(process.env, {
    NODE_ENV: 'test', DB_PATH: join(root, 'demo.db'), UPLOADS_DIR: join(root, 'uploads'),
    JWT_SECRET: randomBytes(32).toString('hex'), REDIS_HOST: '127.0.0.1', REDIS_PORT: '1',
    EMAIL_PROVIDER: 'test', SMS_PROVIDER: 'test', SEED_DEMO_USERS: 'true',
  });
  const database = await import('../dist/db/index.js');
  db = database.db;
  database.initDatabase();
  const { router,authMiddleware } = await import('../dist/http/routes.js');
  const { setupWebSocketGateway } = await import('../dist/ws/gateway.js');
  const app = express();
  if (relay) {
    phone('reverse','--no-rebind','tcp:14602','tcp:14602');
    relayMapped=true;
    app.get('/api/turn-credentials',authMiddleware,(_req,res)=>res.json(relay));
  }
  if (editPeer) app.use(express.static('client/dist'));
  app.use(express.json());
  app.use('/api', router);
  server = app.listen(port, '127.0.0.1');
  gateway = setupWebSocketGateway(server);
  await once(server, 'listening');
  phone('reverse', '--no-rebind', mapping, mapping);
  mapped = true;
  if (editPeer) await runEditPeer();
  if (restart) testRestart();
  if (args.includes('--check') || unplugged) {
    const response = await fetch('http://127.0.0.1:' + port + '/api/auth/demo-users');
    if (!response.ok || !(await response.json()).users?.length ||
        !phone('reverse', '--list').includes(mapping + ' ' + mapping)) {
      throw Error('Demo users or ADB mapping unavailable');
    }
    if (unplugged) verifyUnplugged();
    console.log('PASS demo backend and ADB mapping' + (unplugged ? ' on battery power with Battery Saver off' : ''));
    close();
  }
  console.log('Twine Local QA is ready. Open the app and choose a demo account. Ctrl+C stops the server and removes its demo database.');
} catch (error) {
  console.error(error.message);
  close(1);
}
