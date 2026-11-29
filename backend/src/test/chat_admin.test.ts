/**
 * A group has to be administrable.
 *
 * The backend already had the *operations* — `GroupService.addMembers`,
 * `removeMember` — and a channel-specific guard in `ChannelService`, but no
 * **route** exposed them. The browser and the phone had nothing to call, so
 * "add somebody to my group", "remove somebody" and "make somebody an admin"
 * were gaps on both clients.
 *
 * These checks drive the real routes over HTTP and pin down the rules:
 *
 *  - an owner or an admin may add, remove and re-role members,
 *  - an ordinary member may not,
 *  - an admin may not touch another admin, and nobody may touch the owner,
 *  - only the owner may hand over the ownership, and then the previous owner
 *    becomes an admin (so the chat is never left without an owner),
 *  - the owner cannot leave before handing the ownership over,
 *  - nobody removes themselves through the removal route — leaving is its own
 *    action.
 *
 * Run: npm run test:chat-admin
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-chat-admin-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { db, initDatabase } = await import('../db/index.js');
const { router } = await import('../http/routes.js');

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
function insertChat(id: string, type: 'GROUP' | 'CHANNEL', ownerId: string): void {
    db.prepare(
        `INSERT INTO chats (id, type, title, description, avatar_url, creator_id, is_e2ee)
         VALUES (?, ?, ?, '', '', ?, 0)`
    ).run(id, type, id, ownerId);
    db.prepare(
        `INSERT INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'OWNER')`
    ).run(`cm_${id}`, id, ownerId);
}

function roleOf(chatId: string, userId: string): string | undefined {
    const row = db
        .prepare('SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?')
        .get(chatId, userId) as { role: string } | undefined;
    return row?.role;
}

function isMember(chatId: string, userId: string): boolean {
    return roleOf(chatId, userId) !== undefined;
}

try {
    const alice = await login('usr_alice_001');
    const bob = await login('usr_bob_002');
    const charlie = await login('usr_charlie_003');
    const diana = await login('usr_diana_004');

    insertChat('chat_admin_group', 'GROUP', 'usr_alice_001');
    insertChat('chat_admin_channel', 'CHANNEL', 'usr_alice_001');

    // --- adding a member ----------------------------------------------------
    const added = await call('/chats/chat_admin_group/members', alice, {
        userIds: ['usr_bob_002'],
    });
    check('an owner can add a member', added.status === 201);
    check('the added member is in the response', added.body?.members?.some((m: any) => m.user_id === 'usr_bob_002'));
    check('the added member is really in the chat', isMember('chat_admin_group', 'usr_bob_002'));

    // The same rules apply to a channel.
    const channelAdded = await call('/chats/chat_admin_channel/members', alice, {
        userIds: ['usr_bob_002'],
    });
    check('the same rule applies to a channel', channelAdded.status === 201);
    check('the member is in the channel', isMember('chat_admin_channel', 'usr_bob_002'));

    // An ordinary member may not.
    await call('/chats/chat_admin_group/members', bob, { userIds: ['usr_charlie_003'] });
    const byMember = await call('/chats/chat_admin_group/members', bob, {
        userIds: ['usr_diana_004'],
    });
    check('an ordinary member cannot add somebody', byMember.status === 403);
    check('the refusal carries a code', typeof byMember.body?.code === 'string');
    check('the member was not added', !isMember('chat_admin_group', 'usr_diana_004'));

    // A stranger may not even learn that the chat is there.
    const stranger = await call('/chats/chat_admin_group/members', diana, {
        userIds: ['usr_charlie_003'],
    });
    check('a non-member cannot add somebody', stranger.status === 403);

    // A user that does not exist is refused.
    const ghost = await call('/chats/chat_admin_group/members', alice, {
        userIds: ['usr_nobody_999'],
    });
    check('a user that does not exist is refused', ghost.status === 404);

    // Adding somebody who is already a member is not an error.
    const again = await call('/chats/chat_admin_group/members', alice, {
        userIds: ['usr_bob_002'],
    });
    check('adding an existing member is not an error', again.status === 201);

    // --- roles --------------------------------------------------------------
    const promoted = await call('/chats/chat_admin_group/members/usr_bob_002', alice, {
        role: 'ADMIN',
    }, 'PUT');
    check('an owner can promote somebody to admin', promoted.status === 200);
    check('the promotion is stored', roleOf('chat_admin_group', 'usr_bob_002') === 'ADMIN');

    // An admin may promote an ordinary member.
    await call('/chats/chat_admin_group/members', alice, { userIds: ['usr_charlie_003'] });
    const byAdmin = await call('/chats/chat_admin_group/members/usr_charlie_003', bob, {
        role: 'ADMIN',
    }, 'PUT');
    check('an admin can promote an ordinary member', byAdmin.status === 200);
    check('the promotion is stored', roleOf('chat_admin_group', 'usr_charlie_003') === 'ADMIN');

    // But an admin may not change another admin.
    const adminOnAdmin = await call('/chats/chat_admin_group/members/usr_charlie_003', bob, {
        role: 'MEMBER',
    }, 'PUT');
    check('an admin cannot change another admin', adminOnAdmin.status === 403);
    check('the role is unchanged', roleOf('chat_admin_group', 'usr_charlie_003') === 'ADMIN');

    // Nobody may demote the owner.
    const demoteOwner = await call('/chats/chat_admin_group/members/usr_alice_001', bob, {
        role: 'MEMBER',
    }, 'PUT');
    check('the owner cannot be demoted', demoteOwner.status === 400);
    check('the owner is still the owner', roleOf('chat_admin_group', 'usr_alice_001') === 'OWNER');

    // --- handing over the ownership ----------------------------------------
    const handover = await call('/chats/chat_admin_group/members/usr_bob_002', alice, {
        role: 'OWNER',
    }, 'PUT');
    check('the owner can hand over the ownership', handover.status === 200);
    check('the new owner is the owner', roleOf('chat_admin_group', 'usr_bob_002') === 'OWNER');
    check('the previous owner became an admin', roleOf('chat_admin_group', 'usr_alice_001') === 'ADMIN');

    // An admin may not hand over the ownership.
    const byAdminHandover = await call('/chats/chat_admin_group/members/usr_charlie_003', alice, {
        role: 'OWNER',
    }, 'PUT');
    check('an admin cannot hand over the ownership', byAdminHandover.status === 403);
    check('the ownership did not move', roleOf('chat_admin_group', 'usr_bob_002') === 'OWNER');

    // --- removing a member --------------------------------------------------
    // After the handover Bob owns the chat, Alice is an admin and Charlie is
    // an admin too.
    const adminOnAdminRemoval = await call(
        '/chats/chat_admin_group/members/usr_charlie_003',
        alice,
        undefined,
        'DELETE'
    );
    check('an admin cannot remove another admin', adminOnAdminRemoval.status === 403);
    check('the admin is still a member', isMember('chat_admin_group', 'usr_charlie_003'));

    const removed = await call(
        '/chats/chat_admin_group/members/usr_charlie_003',
        bob,
        undefined,
        'DELETE'
    );
    check('the owner can remove an admin', removed.status === 200);
    check('the member is gone', !isMember('chat_admin_group', 'usr_charlie_003'));

    // The owner cannot be removed.
    const removeOwner = await call(
        '/chats/chat_admin_group/members/usr_bob_002',
        alice,
        undefined,
        'DELETE'
    );
    check('the owner cannot be removed', removeOwner.status === 400);
    check('the owner is still a member', isMember('chat_admin_group', 'usr_bob_002'));

    // Nobody removes themselves through the removal route.
    const selfRemove = await call(
        '/chats/chat_admin_group/members/usr_bob_002',
        bob,
        undefined,
        'DELETE'
    );
    check('a member cannot remove themselves through the removal route', selfRemove.status === 400);
    check('they are still a member', isMember('chat_admin_group', 'usr_bob_002'));

    // --- leaving ------------------------------------------------------------
    const left = await call('/chats/chat_admin_group/leave', alice, {});
    check('a member can leave', left.status === 200);
    check('they are no longer a member', !isMember('chat_admin_group', 'usr_alice_001'));

    // The owner cannot leave before handing the ownership over.
    const ownerLeft = await call('/chats/chat_admin_group/leave', bob, {});
    check('the owner cannot leave', ownerLeft.status === 400);
    check('the owner is still a member', isMember('chat_admin_group', 'usr_bob_002'));

    // --- the member list is readable ----------------------------------------
    const members = await call('/chats/chat_admin_group/members', bob);
    check('a member can read the member list', members.status === 200);
    check('the owner is in the list', members.body?.members?.some((m: any) => m.user_id === 'usr_bob_002'));
    check('the member list carries the roles', members.body?.members?.some((m: any) => m.role === 'OWNER'));

    const notAMember = await call('/chats/chat_admin_group/members', charlie);
    check('a non-member cannot read the member list', notAMember.status === 403);

    console.log('===============================================================');
    console.log(`Total checks: ${checks} | Failed: 0`);
    console.log('===============================================================');
    server.close();
    process.exit(0);
} catch (error) {
    console.error('Fatal chat-admin failure:', error);
    server.close();
    process.exit(1);
}
