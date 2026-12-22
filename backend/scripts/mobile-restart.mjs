// Exercise the real mobile socket in two different Node processes. Only the
// native keystore and UUID provider are replaced. All records are synthetic.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = mkdtempSync(join(tmpdir(), 'twine-mobile-restart-'));
const worker = join(root, 'client.cjs');
const file = join(root, 'references.json');
const server = createServer();
let db, gateway, client;
try {
  Object.assign(process.env, {
    NODE_ENV:'test', DB_PATH:join(root,'demo.db'), UPLOADS_DIR:join(root,'uploads'),
    JWT_SECRET:randomBytes(32).toString('hex'), SEED_DEMO_USERS:'true',
    REDIS_HOST:'127.0.0.1', REDIS_PORT:'1', SMS_PROVIDER:'test', EMAIL_PROVIDER:'test',
  });
  delete process.env.GATEWAY_CLUSTER_NAMESPACE;
  const store = join(root, 'storage.cjs');
  writeFileSync(store, `
    const fs = require('node:fs');
    const file = process.argv[2];
    exports.setItem = (key,value) => fs.writeFileSync(file, value);
    exports.getItem = key => fs.existsSync(file) ? fs.readFileSync(file,'utf8') : null;
    exports.deleteItemAsync = async () => exports.setItem('', '');
    exports.getItemAsync = async key => exports.getItem(key);
    exports.setItemAsync = async (key,value) => exports.setItem(key,value);
  `);
  await build({
    bundle:true, platform:'node', outfile:worker,
    alias:{'expo-secure-store':store, 'expo-crypto':'node:crypto'},
    stdin:{resolveDir:fileURLToPath(new URL('../../mobile/src/services/',import.meta.url)),contents:`
      import Socket from './ws.ts';
      import {sealGroupMessage} from './crypto.ts';
      import {randomBytes} from 'node:crypto';
      process.once('message', ({url,token,chat,first}) => {
        const service = new Socket(url);
        service.on('auth:ack', () => {
          if (first) service.send('chat:send_message', {
            chat_id:chat,temp_id:'temp_restart',type:'TEXT',content:'',
            ciphertext_payload:sealGroupMessage({plaintext:'synthetic restart',
              senderId:'usr_alice_001',iteration:0,messageKey:new Uint8Array(randomBytes(32))})
          });
        });
        service.on('chat:message_ack', frame => process.send(frame.payload));
        service.connect(token,'mobile_restart_qa',1);
      });
    `},
  });
  const database = await import('../dist/db/index.js');
  db = database.db;
  database.initDatabase();
  const { AuthService } = await import('../dist/services/auth.service.js');
  const { ChatService } = await import('../dist/services/chat.service.js');
  const { setupWebSocketGateway } = await import('../dist/ws/gateway.js');
  const user = 'usr_alice_001';
  const { id: chat } = await ChatService.getOrCreateSavedMessagesChat(user);
  gateway = setupWebSocketGateway(server);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'ws://127.0.0.1:' + server.address().port + '/ws';
  const requests = [];
  let committed;
  gateway.prependListener('connection', socket => {
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString());
      if (frame.type.startsWith('chat:')) requests.push(frame);
    });
    const send = socket.send.bind(socket);
    socket.send = (data,...args) => {
      const frame = JSON.parse(data.toString());
      if (!committed && frame.type === 'chat:message_ack') {
        committed = frame.payload.message_id;
        client.kill('SIGKILL');
        return;
      }
      return send(data,...args);
    };
  });
  for (const first of [true,false]) {
    client = fork(worker,[file],{windowsHide:true,timeout:15000,execArgv:[]});
    const exited = once(client,'exit');
    const reply = first ? exited : once(client,'message',{signal:AbortSignal.timeout(12000)});
    client.send({url,token:AuthService.demoLogin(user).token,chat,first});
    const [result] = await reply;
    assert.ok(committed);
    const saved = readFileSync(file,'utf8');
    if (first) {
      assert.ok(saved.includes(requests[0].payload.request_id));
      assert.ok(!saved.includes('synthetic restart'));
    } else {
      assert.equal(result.reconciled,true);
      assert.equal(result.message_id,committed);
      assert.equal(saved,'');
      client.kill();
    }
    await exited;
  }
  assert.deepEqual(requests.map(f=>f.type),['chat:send_message','chat:send_status']);
  assert.deepEqual(requests[1].payload,{chat_id:chat,temp_id:'temp_restart',request_id:requests[0].payload.request_id});
  const rows = db.prepare('SELECT id,content_text,ciphertext_payload FROM messages WHERE chat_id=?').all(chat);
  assert.equal(rows[0].content_text,'');
  assert.equal(rows[0].ciphertext_payload,requests[0].payload.ciphertext_payload);
  assert.deepEqual(rows.map(r=>r.id),[committed]);
  console.log('PASS mobile process killed before ACK, fresh process recovered one message via one identifier-only lookup');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (client && client.exitCode === null && client.signalCode === null) client.kill();
  for (const socket of gateway?.clients ?? []) socket.terminate();
  gateway?.close();
  server.close();
  db?.close();
  rmSync(root,{recursive:true,force:true,maxRetries:3});
}
process.exit(process.exitCode ?? 0);
