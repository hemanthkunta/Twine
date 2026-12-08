/**
 * The chat list is paged — and every part of that has to hold.
 *
 * The browser used to download **every** conversation of the account and open
 * the sealed preview of each one before it could show the sidebar. It now
 * holds one page and asks for the next one when the reader wants more, which
 * moves three things onto the server:
 *
 * - the **filter** (Direct / Groups / Channels / Unread), because a paged list
 *   can only be filtered over the rows the client happens to hold;
 * - the **search**, for the same reason;
 * - the **unread badge**, because it counts the unread messages of every
 *   conversation of the account and cannot be computed from one page.
 *
 * The paging itself is a **keyset** walk, not an offset walk: the ordering key
 * is `(updated_at, id)` and `chats.updated_at` has **second** resolution, so a
 * hundred conversations can share one stamp. A cursor carrying only the stamp
 * would skip or repeat those rows; the id travels with it.
 *
 * These checks drive the real routes against the real service.
 *
 * Run: npm run test:chat-list
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-chat-list-'));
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

async function call(url: string, token?: string) {
    const response = await fetch(base + url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return {
        status: response.status,
        body: (await response.json().catch(() => null)) as any,
    };
}

async function login(userId: string): Promise<string> {
    const response = await fetch(base + '/auth/demo-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
    });
    const body = (await response.json()) as any;
    const token = body?.accessToken ?? body?.token;
    assert.ok(token, `demo login failed for ${userId}`);
    return token;
}

/**
 * Insert a chat with an explicit `updated_at`.
 *
 * The stamp is what the test controls: giving several chats the **same**
 * second is what makes the id tie-break matter.
 */
function insertChat(
    id: string,
    type: 'DIRECT' | 'GROUP' | 'CHANNEL',
    title: string,
    ownerId: string,
    memberIds: string[],
    stamp: string
): void {
    db.prepare(
        `INSERT INTO chats (id, type, title, description, avatar_url, creator_id, is_e2ee, updated_at)
         VALUES (?, ?, ?, '', '', ?, 0, ?)`
    ).run(id, type, title, ownerId, stamp);
    for (const memberId of memberIds) {
        db.prepare(
            `INSERT INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'MEMBER')`
        ).run(`cm_${id}_${memberId}`, id, memberId);
    }
}

function insertMessage(
    chatId: string,
    senderId: string,
    content: string,
    stamp: string
): void {
    db.prepare(
        `INSERT INTO messages (id, chat_id, sender_id, type, content_text, created_at)
         VALUES (?, ?, ?, 'TEXT', ?, ?)`
    ).run(`msg_chatlist_${chatId}_${content}`, chatId, senderId, content, stamp);
}

try {
    const charlie = await login('usr_charlie_003');
    const bob = await login('usr_bob_002');

    // Charlie is the paging account: he has no seeded conversations, so the
    // list is exactly what the test puts there.
    const sameStamp = '2026-01-01 12:00:00';

    // Three conversations that share ONE `updated_at` — the tie-break case.
    insertChat('chat_cl_same_a', 'GROUP', 'Same Stamp A', 'usr_charlie_003', ['usr_charlie_003'], sameStamp);
    insertChat('chat_cl_same_b', 'GROUP', 'Same Stamp B', 'usr_charlie_003', ['usr_charlie_003'], sameStamp);
    insertChat('chat_cl_same_c', 'GROUP', 'Same Stamp C', 'usr_charlie_003', ['usr_charlie_003'], sameStamp);

    // The rest, each with its own stamp.
    insertChat('chat_cl_group_1', 'GROUP', 'Paging Group One', 'usr_charlie_003', ['usr_charlie_003'], '2026-01-01 11:00:00');
    insertChat('chat_cl_group_2', 'GROUP', 'Paging Group Two', 'usr_charlie_003', ['usr_charlie_003'], '2026-01-01 10:00:00');
    insertChat('chat_cl_channel_1', 'CHANNEL', 'Paging Channel', 'usr_charlie_003', ['usr_charlie_003'], '2026-01-01 09:00:00');
    insertChat('chat_cl_direct_bob', 'DIRECT', 'Bob', 'usr_charlie_003', ['usr_charlie_003', 'usr_bob_002'], '2026-01-01 08:00:00');
    insertChat('chat_cl_direct_alice', 'DIRECT', 'Alice', 'usr_charlie_003', ['usr_charlie_003', 'usr_alice_001'], '2026-01-01 07:00:00');

    // An unread message in one conversation that is **not** on the first page
    // and another in one that is. The badge counts both.
    insertMessage('chat_cl_group_2', 'usr_bob_002', 'unread-old', '2026-01-01 10:30:00');
    insertMessage('chat_cl_same_a', 'usr_bob_002', 'unread-new', '2026-01-01 12:30:00');

    // --- the first page ----------------------------------------------------
    const first = await call('/chats?limit=4', charlie);
    check('the first page answers 200', first.status === 200);
    check(
        'the first page holds the requested number of conversations',
        first.body?.chats?.length === 4
    );
    check('the first page says there is more', first.body?.has_more === true);
    check('the first page hands out a cursor', typeof first.body?.next_cursor === 'string');
    check(
        'the first page holds the Saved Messages chat',
        first.body?.chats?.some((c: any) => c.is_saved_messages === true)
    );
    check(
        'the total counts every conversation of the account',
        first.body?.total === 9
    );
    check(
        'the badge counts the unread messages of every conversation',
        first.body?.unread_total === 2
    );
    check(
        'the badge counts a conversation that is not on the page',
        first.body?.chats?.filter((c: any) => (c.unread_count || 0) > 0).length < 2
    );

    // --- the whole walk ----------------------------------------------------
    const seen: string[] = first.body.chats.map((c: any) => c.id);
    let cursor: string | null = first.body.next_cursor;
    let hasMore = first.body.has_more === true;
    let pages = 1;

    while (hasMore && pages < 20) {
        const page = await call(
            `/chats?limit=4&cursor=${encodeURIComponent(cursor!)}`,
            charlie
        );
        check(`page ${pages + 1} answers 200`, page.status === 200);
        seen.push(...page.body.chats.map((c: any) => c.id));
        hasMore = page.body.has_more === true;
        cursor = page.body.next_cursor ?? null;
        pages++;
    }

    check('the walk stopped at the end of the list', hasMore === false);
    check('the last page has no cursor', cursor === null);
    check('every conversation was reached exactly once', seen.length === 9);
    check('no conversation was repeated', new Set(seen).size === seen.length);
    check(
        'every inserted conversation was reached',
        [
            'chat_cl_same_a',
            'chat_cl_same_b',
            'chat_cl_same_c',
            'chat_cl_group_1',
            'chat_cl_group_2',
            'chat_cl_channel_1',
            'chat_cl_direct_bob',
            'chat_cl_direct_alice',
        ].every((id) => seen.includes(id))
    );
    check(
        'the Saved Messages chat was reached exactly once',
        seen.filter((id) => id.includes('saved')).length === 1
    );

    // The three conversations that share one `updated_at` must be ordered by
    // the id tie-break and each reached once.
    const sameStampOrder = seen.filter((id) => id.startsWith('chat_cl_same_'));
    check('the three same-stamp conversations were all reached', sameStampOrder.length === 3);
    check(
        'the same-stamp conversations are ordered by the id tie-break',
        JSON.stringify(sameStampOrder) ===
            JSON.stringify(['chat_cl_same_a', 'chat_cl_same_b', 'chat_cl_same_c'])
    );

    // --- the cursor does not shift when a conversation is updated -----------
    // The list is ordered by recency, so a conversation that received a
    // message while the client was reading moves to the top. A keyset page
    // cannot skip a row because of that; an offset page would.
    const beforeMove = await call('/chats?limit=4', charlie);
    db.prepare(`UPDATE chats SET updated_at = '2026-12-31 23:59:59' WHERE id = ?`).run('chat_cl_group_2');
    const afterMove = await call(
        `/chats?limit=4&cursor=${encodeURIComponent(beforeMove.body.next_cursor)}`,
        charlie
    );
    const afterSeen = afterMove.body.chats.map((c: any) => c.id);
    check(
        'a conversation that moved to the top is not lost by the next page',
        afterSeen.length === 4 && new Set(afterSeen).size === 4
    );
    check(
        'the moved conversation is not repeated on the next page',
        !afterSeen.includes('chat_cl_group_2')
    );

    // --- the server-side filter --------------------------------------------
    const direct = await call('/chats?filter=direct&limit=50', charlie);
    check('the direct filter answers 200', direct.status === 200);
    check(
        'the direct filter holds only direct conversations',
        direct.body?.chats?.every((c: any) => c.type === 'DIRECT')
    );
    check('the direct filter counts only direct conversations', direct.body?.total === 2);

    const groups = await call('/chats?filter=groups&limit=50', charlie);
    check(
        'the groups filter holds only groups',
        groups.body?.chats?.every((c: any) => c.type === 'GROUP' || c.type === 'SUPERGROUP')
    );
    check('the groups filter counts only groups', groups.body?.total === 5);

    const channels = await call('/chats?filter=channels&limit=50', charlie);
    check(
        'the channels filter holds only channels',
        channels.body?.chats?.every((c: any) => c.type === 'CHANNEL')
    );
    check('the channels filter counts only channels', channels.body?.total === 1);

    const unknown = await call('/chats?filter=nonsense&limit=50', charlie);
    check('an unknown filter is treated as "all"', unknown.status === 200 && unknown.body?.total === 9);

    // --- the unread filter agrees with the badge ----------------------------
    const unread = await call('/chats?filter=unread&limit=50', charlie);
    check('the unread filter answers 200', unread.status === 200);
    check(
        'the unread filter holds only conversations with unread messages',
        unread.body?.chats?.every((c: any) => (c.unread_count || 0) > 0)
    );
    check(
        'the unread filter holds exactly the conversations the badge counts',
        unread.body?.chats?.length === 2 && unread.body?.total === 2
    );
    check(
        'the badge and the unread tab tell the same story',
        unread.body?.unread_total === 2
    );

    // --- the search ---------------------------------------------------------
    const byTitle = await call('/chats/search?q=Paging%20Group%20One', charlie);
    check('the search answers 200', byTitle.status === 200);
    check(
        'the search finds a group by its title',
        byTitle.body?.chats?.some((c: any) => c.id === 'chat_cl_group_1')
    );
    check(
        'the search does not answer with conversations that do not match',
        byTitle.body?.chats?.every((c: any) =>
            (c.title || c.peer_user?.display_name || '').toLowerCase().includes('paging group one')
        )
    );

    const byPeer = await call('/chats/search?q=Bob', charlie);
    check(
        'the search finds a direct chat by the peer name',
        byPeer.body?.chats?.some((c: any) => c.id === 'chat_cl_direct_bob')
    );

    const empty = await call('/chats/search?q=', charlie);
    check('an empty search holds nothing', empty.status === 200 && empty.body?.chats?.length === 0);

    const noMatch = await call('/chats/search?q=there-is-no-such-conversation', charlie);
    check('a search that matches nothing holds nothing', noMatch.body?.chats?.length === 0);

    // --- one chat on its own ------------------------------------------------
    const one = await call('/chats/chat_cl_group_1', charlie);
    check('one chat answers 200', one.status === 200);
    check('one chat answers with the row', one.body?.chat?.id === 'chat_cl_group_1');
    check(
        'one chat carries the same fields a list row carries',
        one.body?.chat?.unread_count !== undefined &&
            one.body?.chat?.viewer_role !== undefined &&
            one.body?.chat?.member_count !== undefined
    );

    const stranger = await call('/chats/chat_cl_group_1', bob);
    check('a non-member cannot read a conversation', stranger.status === 404);
    check(
        'a non-member is told the conversation was not found',
        stranger.body?.error === 'Chat not found'
    );

    const missing = await call('/chats/chat_cl_does_not_exist', charlie);
    check('a conversation that does not exist is a 404', missing.status === 404);

    // --- a cursor that cannot be read ---------------------------------------
    const broken = await call('/chats?limit=4&cursor=not-a-cursor', charlie);
    check('a cursor that cannot be read is a 400', broken.status === 400);
    check('a broken cursor is named as such', broken.body?.error === 'Invalid cursor');

    // --- the phone's legacy offset page still works -------------------------
    const offset = await call('/chats?limit=3&offset=0', charlie);
    check('the offset page answers 200', offset.status === 200);
    check('the offset page holds the requested number of rows', offset.body?.chats?.length === 3);
    const offsetNext = await call('/chats?limit=3&offset=3', charlie);
    check('the offset page walks forward', offsetNext.status === 200 && offsetNext.body?.chats?.length > 0);
    check(
        'the two offset pages do not overlap',
        !offset.body.chats.some((c: any) =>
            offsetNext.body.chats.some((d: any) => d.id === c.id)
        )
    );

    console.log(`\nCHAT LIST PAGING AUDIT: ${checks} checks passed.`);
    server.close();
    process.exit(0);
} catch (error) {
    console.error('Fatal chat-list paging failure:', error);
    server.close();
    process.exit(1);
}
