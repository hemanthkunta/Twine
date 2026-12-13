/**
 * Group and channel moderation: bans, and the moderator's right to remove a
 * message.
 *
 * The member administration landed on both clients in 2026-12-02, but the
 * *moderation* half was missing everywhere: there was no way to keep somebody
 * out of a group (a removal lets them walk straight back in) and no way for
 * an admin to remove somebody else's message.
 *
 * These checks drive the real routes over HTTP and the real WebSocket
 * handler, and pin down:
 *
 *  - the ban rules (who may ban whom, and the refusals),
 *  - the difference between a removal and a ban (a banned member cannot be
 *    added back until the ban is lifted),
 *  - that the banned member is *told* — the roster broadcast only reaches
 *    the members who are still in the chat,
 *  - that an admin may remove anybody's message, that a plain member may
 *    not, and that the sender's own right still works.
 *
 * Run: npm run test:moderation
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { WebSocket } from 'ws';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-chat-moderation-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { db, initDatabase } = await import('../db/index.js');
const { router } = await import('../http/routes.js');
const { PresenceService } = await import('../services/presence.service.js');
const { setupWebSocketGateway } = await import('../ws/gateway.js');

initDatabase();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', router);
const server = http.createServer(app);
setupWebSocketGateway(server);
server.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const port = (server.address() as any).port;
const base = `http://127.0.0.1:${port}/api`;

let checks = 0;
function check(name: string, value: unknown): void {
    assert.ok(value, name);
    checks++;
    console.log(`PASS ${name}`);
}

/** A frame as it was broadcast: the user ids it went to, and its payload. */
interface Broadcast {
    userIds: string[];
    type: string;
    payload: any;
}

const broadcasts: Broadcast[] = [];
const originalBroadcast = PresenceService.broadcastToUsers.bind(PresenceService);
PresenceService.broadcastToUsers = (userIds: string[], frame: any, exclude?: any) => {
    broadcasts.push({ userIds: [...userIds], type: frame.type, payload: frame.payload });
    return originalBroadcast(userIds, frame, exclude);
};

async function call(
    url: string,
    token?: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST'
) {
    const response = await fetch(base + url, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
        status: response.status,
        body: (await response.json().catch(() => null)) as any,
    };
}

async function login(userId: string): Promise<string> {
    const response = await call('/auth/demo-login', undefined, { userId });
    const token = response.body?.accessToken ?? response.body?.token;
    assert.ok(token, `demo login failed for ${userId}`);
    return token;
}

/** Create a chat directly, so no system greeting pollutes the member list. */
function insertChat(id: string, ownerId: string): void {
    db.prepare(
        `INSERT INTO chats (id, type, title, description, avatar_url, creator_id, is_e2ee)
         VALUES (?, 'GROUP', ?, '', '', ?, 0)`
    ).run(id, id, ownerId);
    db.prepare(
        `INSERT INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'OWNER')`
    ).run(`cm_${id}`, id, ownerId);
}

function addMember(chatId: string, userId: string, role: string): void {
    db.prepare(
        `INSERT INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, ?)`
    ).run(`cm_${chatId}_${userId}`, chatId, userId, role);
}

function isMember(chatId: string, userId: string): boolean {
    const row = db
        .prepare('SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?')
        .get(chatId, userId) as { role: string } | undefined;
    return row?.role !== undefined;
}

function isBanned(chatId: string, userId: string): boolean {
    const row = db
        .prepare('SELECT id FROM chat_bans WHERE chat_id = ? AND user_id = ?')
        .get(chatId, userId) as { id: string } | undefined;
    return row?.id !== undefined;
}

/** Insert a message directly — the chat is not encrypted, so the body is clear. */
function insertMessage(chatId: string, senderId: string, body: string): string {
    const id = `msg_${chatId}_${senderId}_${body.length}_${Math.random().toString(16).slice(2, 8)}`;
    db.prepare(
        `INSERT INTO messages (id, chat_id, sender_id, type, content_text)
         VALUES (?, ?, ?, 'TEXT', ?)`
    ).run(id, chatId, senderId, body);
    return id;
}

/** Whether the message is flagged as deleted (the row itself stays). */
function isDeleted(messageId: string): boolean {
    const row = db.prepare('SELECT is_deleted FROM messages WHERE id = ?').get(messageId) as
        | { is_deleted: number }
        | undefined;
    return row?.is_deleted === 1;
}

/** The frames of one type that were broadcast so far. */
function framesOf(type: string): Broadcast[] {
    return broadcasts.filter((b) => b.type === type);
}

/** The frame of one type that was sent to one user, if any. */
function frameTo(userId: string, type: string): Broadcast | undefined {
    return framesOf(type).find((b) => b.userIds.includes(userId));
}

// ── The WebSocket clients ─────────────────────────────────────────────

interface WsClient {
    ws: WebSocket;
    received: any[];
    waitFor: (
        type: string,
        timeoutMs?: number,
        predicate?: (frame: any) => boolean
    ) => Promise<any>;
    /** Drop the frames received so far, so the next wait is for a *new* one. */
    drain: (type?: string) => void;
    send: (type: string, payload: unknown) => void;
}

function connectClient(name: string, token: string, deviceId: string): Promise<WsClient> {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        const received: any[] = [];
        // Frames are *consumed*: a client that receives the same frame type
        // twice (two messages removed, say) has to hand out the first one on
        // the first wait and the second one on the second wait. Without this
        // the second wait would resolve with the stale frame from the first.
        const consumed = new Set<number>();

        const takeFrame = (type: string, predicate?: (frame: any) => boolean): any | undefined => {
            for (let i = 0; i < received.length; i++) {
                if (consumed.has(i)) continue;
                if (received[i].type !== type) continue;
                if (predicate && !predicate(received[i])) continue;
                consumed.add(i);
                return received[i];
            }
            return undefined;
        };

        ws.on('open', () => {
            ws.send(
                JSON.stringify({
                    type: 'auth:handshake',
                    payload: { token, device_id: deviceId },
                    correlation_id: `corr_${name}`,
                })
            );
        });

        ws.on('message', (raw: Buffer) => {
            try {
                received.push(JSON.parse(raw.toString()));
            } catch {
                // A frame we cannot parse is not this suite's business.
            }
        });

        ws.on('error', reject);

        const waitFor = (
            type: string,
            timeoutMs = 3000,
            predicate?: (frame: any) => boolean
        ): Promise<any> => {
            const existing = takeFrame(type, predicate);
            if (existing) return Promise.resolve(existing);

            return new Promise((res, rej) => {
                const timer = setTimeout(() => {
                    ws.off('message', listener);
                    rej(new Error(`Timeout waiting for ${type} on ${name}`));
                }, timeoutMs);

                const listener = () => {
                    // The general handler above has already pushed the frame.
                    const frame = takeFrame(type, predicate);
                    if (!frame) return;
                    clearTimeout(timer);
                    ws.off('message', listener);
                    res(frame);
                };

                ws.on('message', listener);
            });
        };

        waitFor('auth:ack')
            .then(() => {
                resolve({
                    ws,
                    received,
                    waitFor,
                    drain: (type?: string) => {
                        for (let i = 0; i < received.length; i++) {
                            if (consumed.has(i)) continue;
                            if (!type || received[i].type === type) consumed.add(i);
                        }
                    },
                    send: (type: string, payload: unknown) => {
                        ws.send(
                            JSON.stringify({
                                type,
                                payload,
                                correlation_id: `corr_${name}_${Date.now()}`,
                            })
                        );
                    },
                });
            })
            .catch(reject);
    });
}

try {
    const alice = await login('usr_alice_001');
    const bob = await login('usr_bob_002');
    const charlie = await login('usr_charlie_003');
    insertChat('chat_slow', 'usr_alice_001');
    addMember('chat_slow', 'usr_charlie_003', 'MEMBER');
    const slow = '/chats/chat_slow/slow-mode';
    check('members cannot change slow mode', (await call(slow, charlie, { seconds: 30 }, 'PUT')).status === 403);
    check('invalid interval refused', (await call(slow, alice, { seconds: -1 }, 'PUT')).status === 400);
    check('owner sets slow mode', (await call(slow, alice, { seconds: 30 }, 'PUT')).status === 200);
    check('interval persists', (await call(slow, alice)).body.seconds === 30);
    insertMessage('chat_slow', 'usr_charlie_003', 'one');
    assert.throws(() => insertMessage('chat_slow', 'usr_charlie_003', 'two'), /Slow mode/);
    insertMessage('chat_slow', 'usr_alice_001', 'admin one');
    insertMessage('chat_slow', 'usr_alice_001', 'admin two');
    check('owner disables slow mode', (await call(slow, alice, { seconds: 0 }, 'PUT')).status === 200);
    insertMessage('chat_slow', 'usr_charlie_003', 'three');
    const diana = await login('usr_diana_004');
    insertChat('chat_invites', 'usr_alice_001');
    const invites = '/chats/chat_invites/invites';
    const privacy = { phone: false, calls: false, additions: false, photo: false, lastSeen: false };
    check('privacy can be saved', (await call('/users/privacy', charlie, privacy, 'PUT')).status === 200);
    check('privacy persists', (await call('/users/privacy', charlie)).body.calls === false);
    check('direct addition refused', (await call('/chats/chat_invites/members', alice, { userIds: ['usr_charlie_003'] })).status === 403);
    check('outsider cannot issue invites', (await call(invites, charlie, {})).status === 403);
    const invite = (await call(invites, alice, {})).body;
    const requestJoin = '/group-invites/request';
    check('invite accepts one request', (await call(requestJoin, charlie, invite)).status === 201);
    check('second applicant refused', (await call(requestJoin, diana, invite)).status === 409);
    const pending = (await call(invites, alice)).body.requests[0];
    check('applicant cannot approve', (await call(invites, charlie, { ...pending, approve: true }, 'PUT')).status === 403);
    check('admin can approve', (await call(invites, alice, { ...pending, approve: true }, 'PUT')).status === 200);
    check('approved member can read members', (await call('/chats/chat_invites/members', charlie)).status === 200);
    check('used link stays invalid', (await call(requestJoin, diana, invite)).status === 409);
    const expired = (await call(invites, alice, {})).body;
    db.prepare("UPDATE group_invites SET expires=0 WHERE chat_id='chat_invites'").run();
    check('expired link refused', (await call(requestJoin, diana, expired)).status === 409);
    check('private profile fields are hidden', !!db.prepare('SELECT 1 FROM visible_profiles WHERE id=? AND avatar_url IS NULL AND last_seen_at IS NULL').get('usr_charlie_003'));
    await call('/users/privacy', charlie, { calls: true, additions: true, phone: true, photo: true, lastSeen: true }, 'PUT');

    // ── A. Bans ────────────────────────────────────────────────────────
    //
    // alice owns the chat, bob is an admin, charlie and diana are members.
    insertChat('chat_mod_bans', 'usr_alice_001');
    addMember('chat_mod_bans', 'usr_bob_002', 'ADMIN');
    addMember('chat_mod_bans', 'usr_charlie_003', 'MEMBER');
    addMember('chat_mod_bans', 'usr_diana_004', 'MEMBER');

    broadcasts.length = 0;

    // --- the owner bans a member ---
    const banned = await call('/chats/chat_mod_bans/bans', alice, {
        userId: 'usr_diana_004',
        reason: 'Spam',
    });
    check('the owner can ban a member', banned.status === 201);
    check('the ban is recorded', isBanned('chat_mod_bans', 'usr_diana_004'));
    check('the banned member is out of the chat', !isMember('chat_mod_bans', 'usr_diana_004'));
    check('the answer names the banned person', banned.body?.ban?.user_id === 'usr_diana_004');
    check('the answer carries the reason', banned.body?.ban?.reason === 'Spam');

    const bannedFrame = frameTo('usr_diana_004', 'chat:removed');
    check('the banned member is told', !!bannedFrame);
    check('the frame names the chat', bannedFrame?.payload?.chat_id === 'chat_mod_bans');
    check('the frame says why', bannedFrame?.payload?.reason === 'banned');
    check(
        'the roster frame does not reach the banned member',
        !frameTo('usr_diana_004', 'chat:updated')
    );
    check('the remaining members get the roster frame', !!frameTo('usr_alice_001', 'chat:updated'));

    // --- the difference between a removal and a ban ---
    const readd = await call('/chats/chat_mod_bans/members', alice, {
        userIds: ['usr_diana_004'],
    });
    check('a banned member cannot be added back', readd.status === 403);
    check('the refusal has its own code', readd.body?.code === 'USER_IS_BANNED');
    check('the refusal names the person', String(readd.body?.error ?? '').includes('Diana'));

    // --- the ban list ---
    const banList = await call('/chats/chat_mod_bans/bans', alice);
    check('the owner can read the ban list', banList.status === 200);
    check('the list holds the ban', (banList.body?.bans ?? []).length === 1);
    check('the list names the banned person', banList.body?.bans?.[0]?.user_id === 'usr_diana_004');
    check('the list carries the person', !!banList.body?.bans?.[0]?.user?.display_name);

    const memberBanList = await call('/chats/chat_mod_bans/bans', charlie);
    check('a plain member cannot read the ban list', memberBanList.status === 403);
    check('the refusal has its own code', memberBanList.body?.code === 'NOT_AN_ADMIN');

    // --- who may ban whom ---
    const memberBans = await call('/chats/chat_mod_bans/bans', charlie, {
        userId: 'usr_bob_002',
    });
    check('a plain member cannot ban anybody', memberBans.status === 403);
    check('the refusal has its own code', memberBans.body?.code === 'NOT_AN_ADMIN');

    const adminBansOwner = await call('/chats/chat_mod_bans/bans', bob, {
        userId: 'usr_alice_001',
    });
    check('an admin cannot ban the owner', adminBansOwner.status === 400);
    check('the refusal has its own code', adminBansOwner.body?.code === 'CANNOT_BAN_OWNER');

    // charlie becomes a second admin, so bob has an admin to refuse.
    await call('/chats/chat_mod_bans/members/usr_charlie_003', alice, { role: 'ADMIN' }, 'PUT');

    const adminBansAdmin = await call('/chats/chat_mod_bans/bans', bob, {
        userId: 'usr_charlie_003',
    });
    check('an admin cannot ban another admin', adminBansAdmin.status === 403);
    check(
        'the refusal has its own code',
        adminBansAdmin.body?.code === 'ONLY_OWNER_CAN_CHANGE_ADMIN'
    );

    const ownerBansAdmin = await call('/chats/chat_mod_bans/bans', alice, {
        userId: 'usr_charlie_003',
    });
    check('the owner can ban an admin', ownerBansAdmin.status === 201);
    check('the admin is out of the chat', !isMember('chat_mod_bans', 'usr_charlie_003'));

    const selfBan = await call('/chats/chat_mod_bans/bans', alice, {
        userId: 'usr_alice_001',
    });
    check('nobody can ban themselves', selfBan.status === 400);
    check('the refusal has its own code', selfBan.body?.code === 'CANNOT_BAN_SELF');

    const banStranger = await call('/chats/chat_mod_bans/bans', alice, {
        userId: 'usr_ai_bot',
    });
    check('banning somebody who is not a member is refused', banStranger.status === 404);
    check('the refusal has its own code', banStranger.body?.code === 'USER_NOT_FOUND');

    const banBob = await call('/chats/chat_mod_bans/bans', alice, { userId: 'usr_bob_002' });
    check('the owner can ban the last admin', banBob.status === 201);

    const banTwice = await call('/chats/chat_mod_bans/bans', alice, { userId: 'usr_bob_002' });
    check('banning the same person twice is refused', banTwice.status === 409);
    check('the refusal has its own code', banTwice.body?.code === 'ALREADY_BANNED');

    const liftMissing = await call(
        '/chats/chat_mod_bans/bans/usr_ai_bot',
        alice,
        undefined,
        'DELETE'
    );
    check('lifting a ban that is not there is refused', liftMissing.status === 404);
    check('the refusal has its own code', liftMissing.body?.code === 'NOT_BANNED');

    // --- lifting the ban ---
    const lifted = await call(
        '/chats/chat_mod_bans/bans/usr_diana_004',
        alice,
        undefined,
        'DELETE'
    );
    check('the owner can lift a ban', lifted.status === 200);
    check('the ban is gone', !isBanned('chat_mod_bans', 'usr_diana_004'));

    const readdAfterLift = await call('/chats/chat_mod_bans/members', alice, {
        userIds: ['usr_diana_004'],
    });
    check('the person can be added again once the ban is lifted', readdAfterLift.status === 201);
    check('they are a member again', isMember('chat_mod_bans', 'usr_diana_004'));

    // --- a banned member is locked out ---
    const bannedHistory = await call('/chats/chat_mod_bans/messages', charlie);
    check('the banned member cannot read the history', bannedHistory.status === 403);

    // ── B. The moderator removes somebody else's message ───────────────
    //
    // A second chat, so the bans above do not get in the way.
    insertChat('chat_mod_ws', 'usr_alice_001');
    addMember('chat_mod_ws', 'usr_bob_002', 'ADMIN');
    addMember('chat_mod_ws', 'usr_charlie_003', 'MEMBER');

    const charlieWs = await connectClient('charlie', charlie, 'dev_moderation_charlie');
    const aliceWs = await connectClient('alice', alice, 'dev_moderation_alice');
    const bobWs = await connectClient('bob', bob, 'dev_moderation_bob');

    // --- an admin removes a member's message ---
    const charlieMessage = insertMessage('chat_mod_ws', 'usr_charlie_003', 'spam from charlie');
    broadcasts.length = 0;

    bobWs.send('chat:delete_message', {
        message_id: charlieMessage,
        chat_id: 'chat_mod_ws',
    });

    const removedFrame = await charlieWs.waitFor(
        'chat:message_deleted',
        3000,
        (frame) => frame?.payload?.message_id === charlieMessage
    );
    check('the other members are told', removedFrame?.payload?.message_id === charlieMessage);
    check('the frame names the chat', removedFrame?.payload?.chat_id === 'chat_mod_ws');
    check('the message is gone', isDeleted(charlieMessage));

    const history = await call('/chats/chat_mod_ws/messages', alice);
    const historyIds = (history.body?.messages ?? []).map((m: any) => m.id);
    check('the removed message is out of the history', !historyIds.includes(charlieMessage));

    // --- a plain member may not ---
    const bobMessage = insertMessage('chat_mod_ws', 'usr_bob_002', 'a note from the admin');
    broadcasts.length = 0;

    charlieWs.send('chat:delete_message', {
        message_id: bobMessage,
        chat_id: 'chat_mod_ws',
    });

    const refusal = await charlieWs.waitFor('error');
    check('the refusal is an error frame', refusal?.payload?.code === 'FORBIDDEN');
    check('the message survives the refusal', !isDeleted(bobMessage));

    // --- the sender's own right still works ---
    bobWs.send('chat:delete_message', {
        message_id: bobMessage,
        chat_id: 'chat_mod_ws',
    });
    await aliceWs.waitFor(
        'chat:message_deleted',
        3000,
        (frame) => frame?.payload?.message_id === bobMessage
    );
    check('the sender can still remove their own message', isDeleted(bobMessage));

    // --- the owner moderates too ---
    const bobMessage2 = insertMessage('chat_mod_ws', 'usr_bob_002', 'another note');
    broadcasts.length = 0;
    aliceWs.send('chat:delete_message', {
        message_id: bobMessage2,
        chat_id: 'chat_mod_ws',
    });
    const ownerRemoval = await bobWs.waitFor(
        'chat:message_deleted',
        3000,
        (frame) => frame?.payload?.message_id === bobMessage2
    );
    check('the owner can remove a message', ownerRemoval?.payload?.message_id === bobMessage2);
    check('the message is gone', isDeleted(bobMessage2));

    charlieWs.ws.close();
    aliceWs.ws.close();
    bobWs.ws.close();

    console.log('===============================================================');
    console.log(`Total checks: ${checks} | Failed: 0`);
    console.log('===============================================================');
    PresenceService.broadcastToUsers = originalBroadcast as any;
    server.close();
    process.exit(0);
} catch (error) {
    console.error('Fatal chat-moderation failure:', error);
    PresenceService.broadcastToUsers = originalBroadcast as any;
    server.close();
    process.exit(1);
}
