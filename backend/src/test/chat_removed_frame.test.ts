/**
 * A removed member must not keep a conversation they can no longer open.
 *
 * The member-list broadcast (`chat:updated`) only reaches the members who are
 * **still** in the chat — by the time it is sent, the removed member is out of
 * the member list, so the frame never reaches them. The consequence was a
 * stale chat-list entry that only a refetch would clear, on both clients.
 *
 * The protocol now has the other half: a `chat:removed` frame, sent to the
 * account that lost the chat, on every device it has open.
 *
 * These checks drive the real routes over HTTP and pin down:
 *
 *  - removing a member sends `chat:removed` to **that** member,
 *  - the `chat:updated` roster frame does **not** reach them (that is why
 *    the new frame exists),
 *  - the remaining members still get their roster frame,
 *  - leaving sends the same frame with the reason `left`,
 *  - the removed member is really locked out afterwards.
 *
 * Run: npm run test:chat-removed
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-chat-removed-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { db, initDatabase } = await import('../db/index.js');
const { router } = await import('../http/routes.js');
const { PresenceService } = await import('../services/presence.service.js');

initDatabase();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', router);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;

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

function isMember(chatId: string, userId: string): boolean {
    const row = db
        .prepare('SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?')
        .get(chatId, userId) as { role: string } | undefined;
    return row?.role !== undefined;
}

/** The frames of one type that were broadcast so far. */
function framesOf(type: string): Broadcast[] {
    return broadcasts.filter((b) => b.type === type);
}

/** The frame of one type that was sent to one user, if any. */
function frameTo(userId: string, type: string): Broadcast | undefined {
    return framesOf(type).find((b) => b.userIds.includes(userId));
}

try {
    const alice = await login('usr_alice_001');
    const bob = await login('usr_bob_002');
    const charlie = await login('usr_charlie_003');

    insertChat('chat_removed_group', 'usr_alice_001');
    await call('/chats/chat_removed_group/members', alice, { userIds: ['usr_bob_002'] });
    await call('/chats/chat_removed_group/members', alice, { userIds: ['usr_charlie_003'] });

    broadcasts.length = 0;

    // --- removing a member --------------------------------------------------
    const removed = await call(
        '/chats/chat_removed_group/members/usr_bob_002',
        alice,
        undefined,
        'DELETE'
    );
    check('the owner can remove a member', removed.status === 200);
    check('the member is gone', !isMember('chat_removed_group', 'usr_bob_002'));

    const removedFrame = frameTo('usr_bob_002', 'chat:removed');
    check('the removed member is told', !!removedFrame);
    check('the frame names the chat', removedFrame?.payload?.chat_id === 'chat_removed_group');
    check('the frame says why', removedFrame?.payload?.reason === 'removed');

    // The roster frame goes to the members who are still in the chat — which
    // is exactly why the removed member needed a frame of their own.
    const rosterFrame = frameTo('usr_alice_001', 'chat:updated');
    check('the remaining members get the roster frame', !!rosterFrame);
    check('the roster frame names the chat', rosterFrame?.payload?.chat_id === 'chat_removed_group');
    check('the roster frame carries the new member list', Array.isArray(rosterFrame?.payload?.members));
    check(
        'the roster frame no longer lists the removed member',
        !(rosterFrame?.payload?.members ?? []).some((m: any) => m.user_id === 'usr_bob_002')
    );
    check(
        'the roster frame does not reach the removed member',
        !frameTo('usr_bob_002', 'chat:updated')
    );

    // The other member is still in the chat and is not told anything about
    // leaving it.
    check(
        'the member who stayed is not told',
        !frameTo('usr_charlie_003', 'chat:removed')
    );

    // --- the removed member is locked out ------------------------------------
    const afterRemoval = await call('/chats/chat_removed_group/messages', bob);
    check('the removed member cannot read the history', afterRemoval.status === 403);

    const membersRead = await call('/chats/chat_removed_group/members', bob);
    check('the removed member cannot read the member list', membersRead.status === 403);

    // --- leaving ------------------------------------------------------------
    broadcasts.length = 0;

    const left = await call('/chats/chat_removed_group/leave', charlie, {});
    check('a member can leave', left.status === 200);
    check('they are no longer a member', !isMember('chat_removed_group', 'usr_charlie_003'));

    const leftFrame = frameTo('usr_charlie_003', 'chat:removed');
    check('the member who left is told', !!leftFrame);
    check('the frame names the chat', leftFrame?.payload?.chat_id === 'chat_removed_group');
    check('the frame says why', leftFrame?.payload?.reason === 'left');

    // --- a failed action sends nothing ---------------------------------------
    broadcasts.length = 0;

    const refused = await call(
        '/chats/chat_removed_group/members/usr_diana_004',
        alice,
        undefined,
        'DELETE'
    );
    check('removing somebody who is not a member is refused', refused.status === 404);
    check('a refused removal sends no frame', framesOf('chat:removed').length === 0);

    console.log('===============================================================');
    console.log(`Total checks: ${checks} | Failed: 0`);
    console.log('===============================================================');
    PresenceService.broadcastToUsers = originalBroadcast as any;
    server.close();
    process.exit(0);
} catch (error) {
    console.error('Fatal chat-removed failure:', error);
    PresenceService.broadcastToUsers = originalBroadcast as any;
    server.close();
    process.exit(1);
}
