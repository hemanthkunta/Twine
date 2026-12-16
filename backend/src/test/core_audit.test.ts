import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import webPush from 'web-push';
import { KeyHelper } from 'libsignal-protocol-typescript';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-core-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';
process.env.SMS_PROVIDER = 'webhook';
process.env.SMS_WEBHOOK_URL = 'https://sms.example.test/send';
const { db, initDatabase } = await import('../db/index.js');
const { MessageService } = await import('../services/message.service.js');
const { PushNotificationService: Push } = await import('../services/push.service.js');
const { OTPService } = await import('../services/otp.service.js');
const { KeyDirectoryService } = await import('../services/keyDirectory.service.js');
const { router } = await import('../http/routes.js');
initDatabase();
const app = express();
app.use(express.json({ limit: '2mb' }));
let dropNextCheck = false;
app.post('/api/push/periodic/check', (_req, res, next) => {
    if (dropNextCheck) {
        // Disconnect only after the route has committed the pending receipt.
        res.json = () => {
            dropNextCheck = false;
            res.destroy();
            return res;
        };
    }
    next();
});
app.use('/api', router);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
const alice = 'usr_alice_001', bob = 'usr_bob_002', charlie = 'core_charlie', outsider = 'core_outsider';
for (const id of [charlie, outsider]) db.prepare("INSERT INTO users(id,phone_number,username,display_name) VALUES(?,?,?,?)").run(id, id, id, id);
let checks = 0;
const check = (name: string, value: unknown) => { assert.ok(value, name); checks++; console.log(`PASS ${name}`); };
const call = async (url: string, token?: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json().catch(() => null) as any };
};
try {
    const identity = await KeyHelper.generateIdentityKeyPair();
    const signed = await KeyHelper.generateSignedPreKey(identity, 1);
    const b64 = (value: ArrayBuffer) => Buffer.from(value).toString('base64');
    check('real Signal signed prekey accepted', await KeyDirectoryService.verifySignedPreKey(b64(identity.pubKey), b64(signed.keyPair.pubKey), b64(signed.signature)));
    const corrupt = new Uint8Array(signed.signature.slice(0)); corrupt[0] ^= 1;
    check('tampered Signal signature rejected', !await KeyDirectoryService.verifySignedPreKey(b64(identity.pubKey), b64(signed.keyPair.pubKey), b64(corrupt.buffer)));
    const tokens: Record<string, string> = {};
    for (const id of [alice, bob, charlie, outsider]) {
        const login = await call('/auth/demo-login', undefined, { userId: id });
        tokens[id] = login.body.accessToken ?? login.body.token;
        assert.ok(tokens[id]);
    }
    for (const [id, type, members] of [
        ['core_source', 'DIRECT', [alice, bob]], ['core_target', 'DIRECT', [bob, charlie]],
        ['core_channel', 'CHANNEL', [alice, bob]],
    ] as const) {
        db.prepare('INSERT INTO chats(id,type,creator_id,is_e2ee) VALUES(?,?,?,0)').run(id, type, members[0]);
        members.forEach((user, i) => db.prepare('INSERT INTO chat_members(id,chat_id,user_id,role) VALUES(?,?,?,?)').run(id + user, id, user, i ? 'MEMBER' : 'OWNER'));
    }
    const original = await MessageService.createMessage({ chatId: 'core_source', senderId: alice, contentText: 'audit keyword' });
    const indexed = () => db.prepare('SELECT count(*) AS n FROM messages_fts WHERE message_id=?').get(original.id) as {n:number};
    check('plain message indexed once',indexed().n===1);
    db.prepare("UPDATE messages SET ciphertext_payload='sealed' WHERE id=?").run(original.id);
    check('ciphertext transition removes the text index entry',indexed().n===0);
    db.prepare('UPDATE messages SET ciphertext_payload=NULL,is_deleted=1 WHERE id=?').run(original.id);
    db.prepare("INSERT INTO messages_fts(message_id,chat_id,content) VALUES(?,'core_source','legacy text')").run(original.id);
    const {SCHEMA_MIGRATIONS} = await import('../db/schema.js');
    for (const sql of SCHEMA_MIGRATIONS.filter(s=>s.includes('SAVEPOINT refresh_search') || s.startsWith('INSERT INTO messages_fts'))) db.exec(sql);
    check('migration clears stale deleted text and backfill skips it',indexed().n===0);
    db.prepare('UPDATE messages SET is_deleted=0 WHERE id=?').run(original.id);
    check('restored plaintext reindexed exactly once',indexed().n===1);
    const submission = {
        chatId: 'core_source', senderId: alice, contentText: 'original submission',
        offlineDelivery: { recipients: new Set([bob]), tempId: 'stable-temp',
            requestId: '259bfceb-0071-4fc2-a453-66e757961f0b' },
    };
    const submitted = await MessageService.createMessage(submission);
    MessageService.deleteMessage(submitted.id, alice);
    // Model the replay sweep removing the stale queue entry. The soft-deleted
    // message itself must still prevent both duplicate and modified retries.
    db.prepare('DELETE FROM outbox_queue WHERE message_id=?').run(submitted.id);
    for (const contentText of [submission.contentText, 'changed submission']) {
        await assert.rejects(MessageService.createMessage({...submission, contentText}));
    }
    check('same submission cannot resurrect a deleted message',
        !!db.prepare('SELECT 1 FROM messages WHERE id=? AND is_deleted=1').get(submitted.id));
    check('rejected retries cannot requeue delivery',
        !db.prepare('SELECT 1 FROM outbox_queue WHERE message_id=?').get(submitted.id));
    const { ScheduledMessageService } = await import('../services/scheduledMessage.service.js');
    db.prepare("UPDATE messages SET expires_at=datetime('now','-1 minute') WHERE id=?").run(submitted.id);
    await ScheduledMessageService.deleteExpiredMessages();
    check('expiry removes content but retains seven-day submission guard',
        !db.prepare('SELECT 1 FROM messages WHERE id=?').get(submitted.id) &&
        !!db.prepare(`SELECT 1 FROM submission_tombstones WHERE id=?
            AND expires_at BETWEEN datetime('now','+7 days','-1 minute') AND datetime('now','+7 days')`).get(submitted.id));
    for (const contentText of [submission.contentText, 'changed submission']) {
        await assert.rejects(MessageService.createMessage({...submission, contentText}), /Submission retired/);
    }
    check('expired submission retries cannot requeue delivery',
        !db.prepare('SELECT 1 FROM outbox_queue WHERE message_id=?').get(submitted.id));
    db.prepare("UPDATE submission_tombstones SET expires_at=datetime('now') WHERE id=?").run(submitted.id);
    await ScheduledMessageService.deleteExpiredMessages();
    check('idle sweep prunes expired submission guards',
        !db.prepare('SELECT 1 FROM submission_tombstones WHERE id=?').get(submitted.id));
    const forward = (user: string, messageId: string, target: string, payload?: string) => call('/messages/forward', tokens[user], {
        messageId, targetChatIds: [target], ...(payload ? { destinationPayloads: { [target]: payload } } : {}),
    });
    check('channel subscriber forwarding forbidden over HTTP', (await forward(bob, original.id, 'core_channel')).status === 403);
    check('channel owner forwarding permitted', (await forward(alice, original.id, 'core_channel')).status === 200);
    db.prepare("UPDATE chat_members SET role='ADMIN' WHERE chat_id='core_channel' AND user_id=?").run(bob);
    check('channel admin forwarding permitted', (await forward(bob, original.id, 'core_channel')).status === 200);
    db.prepare("UPDATE chat_members SET role='MEMBER' WHERE chat_id='core_channel' AND user_id=?").run(bob);
    await assert.rejects(MessageService.createMessage({ chatId: 'core_channel', senderId: bob, contentText: 'bypass' })); checks++;
    const encrypted = await MessageService.createMessage({ chatId: 'core_source', senderId: alice, contentText: '', ciphertextPayload: 'source-sealed' });
    check('encrypted forward without destination ciphertext rejected', (await forward(bob, encrypted.id, 'core_target')).status === 400);
    check('copied source ciphertext rejected', (await forward(bob, encrypted.id, 'core_target', 'source-sealed')).status === 400);
    const fresh = await forward(bob, encrypted.id, 'core_target', 'fresh-destination-sealed');
    check('fresh destination envelope preserved without plaintext', fresh.status === 200 && fresh.body.messages[0].ciphertext_payload === 'fresh-destination-sealed' && fresh.body.messages[0].content_text === '');
    check('search excludes ciphertext messages', !(await MessageService.searchMessages(bob, { query: '' })).some(m => m.ciphertext_payload));
    const upload = await call('/media/upload', tokens[alice], { base64Data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV3sAAAAASUVORK5CYII=', fileName: 'avatar.png', mimeType: 'image/png' });
    assert.equal(upload.status, 200); const media = upload.body.media.url;
    check('avatar profile save', (await call('/users/profile', tokens[alice], { avatarUrl: media }, 'PUT')).status === 200);
    const mediaStatus = async (user?: string) => (await fetch(base + media, { headers: user ? { Authorization: `Bearer ${tokens[user]}` } : {} })).status;
    check('avatar owner can fetch', await mediaStatus(alice) === 200);
    check('avatar shared-chat peer can fetch', await mediaStatus(bob) === 200);
    check('avatar outsider forbidden', await mediaStatus(outsider) === 403);
    check('avatar anonymous forbidden', await mediaStatus() === 419);
    check('outsider cannot claim another upload as avatar', (await call('/users/profile', tokens[outsider], { avatarUrl: media }, 'PUT')).status !== 200);
    const attachment = await MessageService.createMessage({ chatId: 'core_source', senderId: alice, contentText: '', mediaUrl: media, type: 'IMAGE' });
    check('forward attachment HTTP success', (await forward(bob, attachment.id, 'core_target')).status === 200);
    check('destination-only recipient can fetch forwarded attachment', await mediaStatus(charlie) === 200);
    check('unrelated outsider cannot fetch forwarded attachment', await mediaStatus(outsider) === 403);
    const keys = webPush.generateVAPIDKeys();
    const sub = { userId: charlie, endpoint: 'https://fcm.googleapis.com/fcm/send/core-test', keys: { p256dh: keys.publicKey, auth: Buffer.alloc(16, 1).toString('base64url') } };
    await Push.saveSubscription(sub);
    delete process.env.VAPID_PUBLIC_KEY;
    check('unconfigured push never reports success', !(await Push.sendPush(charlie, 'Test', 'Body')).sent);
    process.env.VAPID_PUBLIC_KEY = keys.publicKey; process.env.VAPID_PRIVATE_KEY = keys.privateKey; process.env.VAPID_SUBJECT = 'mailto:test@example.test';
    const realSend = webPush.sendNotification;
    let calls = 0;
    webPush.sendNotification = (async (_sub: any, payload: any) => { calls++; check('push contains no message text', !String(payload).includes('audit keyword')); return { statusCode: 201 }; }) as any;
    check('push success requires provider acknowledgement', (await Push.sendPush(charlie, 'Twine', 'New message')).sent);
    await Push.notifyOfflineMessage('core_target', bob, original.id);
    check('offline recipient dispatched', calls >= 2);
    const {drainPushQueue} = await import('../services/pushQueue.js');
    process.env.TWINE_DURABLE_PUSH = '1';
    const queued = () => db.prepare("SELECT * FROM outbox_queue WHERE status='PUSH_WEB'").all() as any[];
    const enqueue = () => MessageService.createMessage({chatId:'core_target',senderId:bob,contentText:'private queue test'});
    let dispatched = 0;
    try {
        webPush.sendNotification = (async () => { dispatched++; throw {statusCode:503}; }) as any;
        const item = await enqueue();
        check('push is committed without dispatch or plaintext', queued().length===1 &&
            queued()[0].message_id===item.id && !JSON.stringify(queued()).includes('private queue test') && !dispatched);
        await Promise.all([drainPushQueue(),drainPushQueue()]);
        check('one claim and bounded retry after provider failure', dispatched===1 && queued()[0]?.attempts===1);
        await drainPushQueue();
        check('active lease is respected',dispatched===1);
        db.prepare("UPDATE outbox_queue SET next_attempt_at='2000-01-01' WHERE status='PUSH_WEB'").run();
        webPush.sendNotification = (async () => { dispatched++; return {statusCode:201}; }) as any;
        await Promise.all([drainPushQueue(),drainPushQueue()]);
        check('retry after lease expiry drains once', Number(dispatched)===2 && !queued().length);
        await enqueue();
        db.prepare("UPDATE chat_members SET is_muted=1 WHERE chat_id='core_target' AND user_id=?").run(charlie);
        await drainPushQueue();
        check('late mute suppresses queued notification',Number(dispatched)===2 && !queued().length);
        db.prepare("UPDATE chat_members SET is_muted=0 WHERE chat_id='core_target' AND user_id=?").run(charlie);
        const deleted = await enqueue();
        db.prepare('UPDATE messages SET is_deleted=1 WHERE id=?').run(deleted.id);
        await drainPushQueue();
        check('deleted message produces no alert',Number(dispatched)===2 && !queued().length);
        const first = await enqueue();
        const second = await enqueue();
        // A fresh worker dies after taking a lease, before provider acceptance.
        const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
        const service = (name:string) => new URL('../services/'+name+'.'+extension,import.meta.url).href;
        const crashed = spawnSync(process.execPath, [
            ...(extension==='ts' ? ['--import','tsx'] : []), '--input-type=module','-e', `
                import { PushNotificationService } from '${service('push.service')}';
                import { drainPushQueue } from '${service('pushQueue')}';
                PushNotificationService.sendPush = async () => process.exit(73);
                await drainPushQueue();
                process.exit(1);
            `], {timeout:20000,encoding:'utf8',cwd:new URL('../../',import.meta.url)});
        assert.equal(crashed.status,73,crashed.stderr);
        const order:string[] = [];
        webPush.sendNotification = (async (_sub:unknown,payload:string) => {
            order.push(JSON.parse(payload).data.messageId);
            return {statusCode:201};
        }) as any;
        await drainPushQueue();
        check('a crashed worker blocks later alerts only on its lane', order.length===0 &&
            queued().find(q=>q.message_id===first.id)?.attempts===1 &&
            queued().find(q=>q.message_id===second.id)?.attempts===0);
        db.prepare("UPDATE outbox_queue SET next_attempt_at='2000-01-01' WHERE status='PUSH_WEB'").run();
        await Promise.all([drainPushQueue(),drainPushQueue()]);
        check('competing workers recover both alerts in insertion order exactly once before acceptance',
            order.join(',')===[first.id,second.id].join(',') && queued().length===0);
    } finally {
        delete process.env.TWINE_DURABLE_PUSH;
    }
    webPush.sendNotification = (async () => { throw { statusCode: 503 }; }) as any;
    check('provider failure reported', !(await Push.sendPush(charlie, 'Test', 'Body')).sent);
    webPush.sendNotification = (async () => { throw { statusCode: 410 }; }) as any;
    await Push.sendPush(charlie, 'Test', 'Body');
    check('expired subscription removed', (await Push.getSubscriptions(charlie)).length === 0);
    webPush.sendNotification = realSend;
    const realFetch = globalThis.fetch;
    const registration = { token: 'ExpoPushToken[local_test_only]' };
    const link = (await call('/auth/device-link/start', undefined, {})).body;
    const poll = () => call('/auth/device-link/poll', undefined, { id: link.id, secret: link.secret });
    check('new browser waits for approval', (await poll()).body.pending === true);
    check('existing session approves matching number', (await call('/auth/device-link/approve', tokens[alice],
        { id: link.id, number: link.number })).body.approved === true);
    const linked = await poll();
    check('approved device gets its own session', linked.body.user?.id === alice && Boolean(linked.body.sessionId));
    check('approval consumed once', (await poll()).status === 410);
    check('mobile registration saved', (await call('/push/mobile', tokens[charlie], registration, 'PUT')).status === 200);
    const periodic = (enabled: boolean) => call('/push/periodic', tokens[charlie], { enabled }, 'PUT');
    check('periodic checks cannot replace an existing mobile provider', (await periodic(true)).status === 409);
    check('turning off checks preserves the mobile provider', (await periodic(false)).status === 200);
    const mobileAlerts: any[] = [];
    globalThis.fetch = async (_input, options) => {
        mobileAlerts.push(...JSON.parse(String(options?.body)));
        return Response.json({ data: [{ status: 'ok' }] });
    };
    try { await Push.notifyMobile(charlie); }
    finally { globalThis.fetch = realFetch; }
    check('only a generic mobile alert is sent', mobileAlerts.length === 1 &&
        mobileAlerts[0].body === 'You have a new message' && !mobileAlerts[0].data);
    process.env.TWINE_DURABLE_PUSH = '1';
    try {
        await enqueue();
        const mobileJobs = () => db.prepare("SELECT attempts FROM outbox_queue WHERE status='PUSH_MOBILE'").all();
        check('registered mobile device receives a durable job',mobileJobs().length===1);
        globalThis.fetch = async () => Response.json({data:[{status:'error',details:{error:'MessageRateExceeded'}}]});
        await drainPushQueue();
        check('mobile HTTP success with failed ticket remains queued',mobileJobs().length===1);
        db.prepare("UPDATE outbox_queue SET next_attempt_at='2000-01-01' WHERE status='PUSH_MOBILE'").run();
        globalThis.fetch = async () => Response.json({data:[{status:'ok'}]});
        await drainPushQueue();
        check('mobile provider acceptance completes work',!mobileJobs().length);
    } finally {
        globalThis.fetch = realFetch;
        delete process.env.TWINE_DURABLE_PUSH;
    }
    check('mobile registration removed', (await call('/push/mobile', tokens[charlie], { token: null }, 'PUT')).status === 200);
    const { key } = (await periodic(true)).body;
    const countNew = () => call('/push/periodic/check', undefined, { key });
    check('periodic ignores backlog', (await countNew()).body.count === 0);
    await MessageService.createMessage({ chatId: 'core_target', senderId: bob, contentText: 'private' });
    check('only returns count', JSON.stringify((await countNew()).body) === '{"count":1}');
    check('no duplicate checks', (await countNew()).body.count === 0);
    db.prepare("UPDATE chat_members SET is_muted=1 WHERE chat_id='core_target' AND user_id=?").run(charlie);
    await MessageService.createMessage({ chatId: 'core_target', senderId: bob, contentText: 'muted' });
    check('muted skipped', (await countNew()).body.count === 0);
    db.prepare("UPDATE chat_members SET is_muted=0 WHERE chat_id='core_target' AND user_id=?").run(charlie);
    check('unmuting does not replay old messages', (await countNew()).body.count === 0);
    const incoming = () => MessageService.createMessage({ chatId: 'core_target', senderId: bob, contentText: 'check' });
    const read = await incoming();
    db.prepare("INSERT INTO message_receipts(id,message_id,user_id,status) VALUES('poll_read',?,?,'READ')").run(read.id, charlie);
    db.prepare("UPDATE messages SET expires_at=datetime('now','-1 minute') WHERE id=?").run((await incoming()).id);
    db.prepare("UPDATE messages SET is_deleted=1 WHERE id=?").run((await incoming()).id);
    await MessageService.createMessage({ chatId: 'core_target', senderId: charlie, contentText: 'mine' });
    await MessageService.createMessage({ chatId: 'core_source', senderId: bob, contentText: 'another chat' });
    check('read, expired, deleted, own and unrelated messages excluded', (await countNew()).body.count === 0);
    await incoming();
    db.prepare("INSERT INTO blocked_users(id,user_id,blocked_user_id) VALUES('poll_block',?,?)").run(charlie, bob);
    check('blocked sender excluded', (await countNew()).body.count === 0);
    db.prepare("DELETE FROM blocked_users WHERE id='poll_block'").run();
    await incoming();
    await incoming();
    check('two messages counted together', (await countNew()).body.count === 2);
    const pollWithAck = async (ack: string) =>
        (await call('/push/periodic/check', undefined, { key, ack })).body;
    await incoming();
    dropNextCheck = true;
    await assert.rejects(pollWithAck(''), TypeError);
    check('client loses the HTTP response after the server handles the check', !dropNextCheck);
    const retry = await pollWithAck('');
    check('check returns only a count and opaque receipt', retry.count === 1 &&
        /^[a-f0-9]{32}$/.test(retry.receipt) && Object.keys(retry).length === 2);
    check('a dropped response leaves the alert pending', retry.count === 1);
    await incoming();
    const newer = await pollWithAck(retry.receipt);
    check('acknowledgement preserves later arrivals', newer.count === 1);
    const replay = await pollWithAck(retry.receipt);
    check('repeating an acknowledgement after a lost response retains later arrivals', replay.count === 1);
    check('a confirmed notification is not repeated', (await pollWithAck(replay.receipt)).count === 0);
    const unread = await incoming();
    await pollWithAck('');
    db.prepare("INSERT INTO message_receipts(id,message_id,user_id,status) VALUES('poll_retry_read',?,?,'READ')").run(unread.id, charlie);
    check('a message read before retry is suppressed', (await pollWithAck('')).count === 0);
    const replacement = (await periodic(true)).body.key;
    check('new registration invalidates previous one', (await countNew()).status === 401);
    await periodic(false);
    check('disabled checks denied', (await call('/push/periodic/check', undefined, { key: replacement })).status === 401);
    const finalRegistration = await periodic(true);
    check('checks can be re-enabled', finalRegistration.status === 200 && Boolean(finalRegistration.body.key));
    db.prepare("UPDATE user_sessions SET is_revoked=1 WHERE user_id=? AND push_token GLOB 'poll:*'").run(charlie);
    check('revoking the session stops its background checks',
        (await call('/push/periodic/check', undefined, { key: finalRegistration.body.key })).status === 401);
    globalThis.fetch = (async () => new Response('', { status: 503 })) as typeof fetch;
    OTPService.storeOTP('+15550000001', '123456');
    await assert.rejects(OTPService.sendOTP('+15550000001', '123456'));
    check('failed SMS invalidates OTP and cooldown', OTPService.peekOTP('+15550000001') === null && OTPService.getResendCooldownSeconds('+15550000001') === 0);
    globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
    await OTPService.sendOTP('+15550000001', '123456'); checks++;
    globalThis.fetch = realFetch;
    console.log(`CORE AUDIT: ${checks} checks passed. Provider responses mocked; physical delivery not claimed.`);
    server.close(); process.exit(0);
} catch (error) { console.error(error); server.close(); process.exit(1); }
