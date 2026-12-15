/**
 * A chat's history has to be reachable past the first page.
 *
 * The backend already answered `GET /chats/:id/messages?limit=50` with the
 * newest 50 messages — but there was no way to ask for the page *before* them.
 * A chat with more than 50 messages simply ended at message 50, in both
 * clients.
 *
 * The route now takes an opaque `cursor` that carries the server's real
 * ordering key. These checks pin down the part that is easy to get wrong:
 * `messages.created_at` is `datetime('now')` — **second** resolution — so a
 * burst of messages shares one stamp, and the server orders by
 * `created_at DESC, rowid DESC`. A cursor that carried only `created_at`
 * would skip or repeat those messages; the rowid travels with it, so every
 * message is reachable exactly once.
 *
 * Run: npm run test:paging
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-paging-'));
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

/** Create a chat directly, so no system greeting pollutes the history. */
function insertChat(id: string, ownerId: string): void {
    db.prepare(
        `INSERT INTO chats (id, type, title, description, avatar_url, creator_id, is_e2ee)
         VALUES (?, 'GROUP', ?, '', '', ?, 0)`
    ).run(id, id, ownerId);
    db.prepare(
        `INSERT INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'OWNER')`
    ).run(`cm_${id}`, id, ownerId);
}

/**
 * Insert a message with an explicit `created_at`.
 *
 * `stamp` is what the test controls: passing the same stamp for a burst of
 * messages is what makes the second-resolution tie-break matter.
 */
function insertMessage(
    chatId: string,
    senderId: string,
    content: string,
    stamp: string
): void {
    db.prepare(
        `INSERT INTO messages (id, chat_id, sender_id, type, content_text, created_at)
         VALUES (?, ?, ?, 'TEXT', ?, ?)`
    ).run(`msg_paging_${content}`, chatId, senderId, content, stamp);
}

try {
    const alice = await login('usr_alice_001');
    const bob = await login('usr_bob_002');

    insertChat('chat_paging_group', 'usr_alice_001');
    const { MessageService } = await import('../services/message.service.js');
    db.exec(`CREATE TRIGGER reject_test_receipt BEFORE INSERT ON message_receipts
        BEGIN SELECT RAISE(ABORT, 'test receipt failed'); END;`);
    try {
        await assert.rejects(MessageService.createMessage({
            chatId: 'chat_paging_group', senderId: 'usr_alice_001',
            type: 'TEXT', contentText: 'must roll back',
        }), /test receipt failed/);
        check('a failed sender receipt leaves no message in history',
            !db.prepare("SELECT id FROM messages WHERE chat_id='chat_paging_group'").get());
    } finally {
        db.exec('DROP TRIGGER reject_test_receipt');
    }

    // --- a burst inside ONE second -----------------------------------------
    // Twelve messages, all stamped the same second. This is the case a
    // `created_at`-only cursor gets wrong.
    const burstStamp = '2026-01-01 10:00:00';
    for (let i = 1; i <= 12; i++) {
        insertMessage('chat_paging_group', 'usr_alice_001', `burst-${i}`, burstStamp);
    }

    // --- and a second, older second ----------------------------------------
    for (let i = 1; i <= 8; i++) {
        insertMessage('chat_paging_group', 'usr_bob_002', `older-${i}`, '2026-01-01 09:00:00');
    }

    // The first page: the newest messages.
    const first = await call('/chats/chat_paging_group/messages?limit=5', alice);
    check('the first page answers 200', first.status === 200);
    check('the first page has the requested number of messages', first.body?.messages?.length === 5);
    check('the first page says there is more', first.body?.has_more === true);
    check('the first page hands out a cursor', typeof first.body?.next_cursor === 'string');

    // The newest page must be the newest messages, in chronological order.
    const firstContents = first.body.messages.map((m: any) => m.content_text);
    check(
        'the first page holds the newest messages, oldest first',
        JSON.stringify(firstContents) ===
            JSON.stringify(['burst-8', 'burst-9', 'burst-10', 'burst-11', 'burst-12'])
    );

    // --- walk the whole history --------------------------------------------
    // Each page is **ascending** (oldest → newest) and each page after it is
    // **older**, so a client that loads older history *prepends* every page.
    // The walk below models exactly that, so the final list is the whole chat
    // in chronological order.
    let history: string[] = [...firstContents];
    let cursor: string | null = first.body.next_cursor;
    let pages = 1;
    let hasMore = true;

    while (hasMore && pages < 20) {
        const page = await call(
            `/chats/chat_paging_group/messages?limit=5&cursor=${encodeURIComponent(cursor!)}`,
            alice
        );
        check(`page ${pages + 1} answers 200`, page.status === 200);
        const contents = page.body.messages.map((m: any) => m.content_text);
        history = [...contents, ...history];
        hasMore = page.body.has_more === true;
        cursor = page.body.next_cursor ?? null;
        pages++;
    }

    check('the walk stopped at the end of the chat', hasMore === false);
    check('the last page has no cursor', cursor === null);
    check('every message was reached exactly once', history.length === 20);
    check(
        'no message was repeated',
        new Set(history).size === history.length
    );
    check(
        'no message was skipped',
        history.includes('burst-1') &&
            history.includes('burst-12') &&
            history.includes('older-1') &&
            history.includes('older-8')
    );
    check(
        'prepending the pages gives the whole history in chronological order',
        JSON.stringify(history) ===
            JSON.stringify([
                ...Array.from({ length: 8 }, (_, i) => `older-${i + 1}`),
                ...Array.from({ length: 12 }, (_, i) => `burst-${i + 1}`),
            ])
    );

    // --- the same-second burst is what the cursor is for --------------------
    const burstSeen = history.filter((c) => c.startsWith('burst-')).length;
    check('every message of the one-second burst was reached', burstSeen === 12);

    // --- a broken cursor is refused, not silently ignored -------------------
    const broken = await call(
        '/chats/chat_paging_group/messages?limit=5&cursor=not-a-cursor',
        alice
    );
    check('a cursor that cannot be read is a 400', broken.status === 400);

    // --- the legacy `before` cursor still works ----------------------------
    const legacy = await call(
        '/chats/chat_paging_group/messages?limit=5&before=2026-01-01 09%3A30%3A00',
        alice
    );
    check('the legacy before cursor answers 200', legacy.status === 200);
    check(
        'the legacy before cursor returns only older messages',
        legacy.body?.messages?.every((m: any) => m.content_text.startsWith('older-'))
    );

    // --- a non-member may not read the history ------------------------------
    const stranger = await call('/chats/chat_paging_group/messages?limit=5', bob);
    check('a non-member cannot read the history', stranger.status === 403);

    process.env.WS_OFFLINE_REPLAY = '1';
    delete process.env.GATEWAY_CLUSTER_NAMESPACE;
    const { handleSendMessage } = await import('../ws/handlers/messageHandler.js');
    const { replayPending } = await import('../ws/replay.js');
    const { PresenceService } = await import('../services/presence.service.js');
    insertChat('replay_chat', 'usr_alice_001');
    db.exec("INSERT INTO chat_members(id,chat_id,user_id) VALUES ('peer','replay_chat','usr_bob_002')");
    const frames: any[] = [];
    const socket = { readyState: 1, send: (data: string) => frames.push(JSON.parse(data)) } as any;
    for (const content of ['keep','removed','elapsed','seen']) {
        await handleSendMessage(socket,{chat_id:'replay_chat',temp_id:content,content},
            {userId:'usr_alice_001'}, null, content);
    }
    const queued = db.prepare("SELECT payload_json FROM outbox_queue WHERE chat_id='replay_chat'").all();
    check('offline sends persist only membership references', queued.length === 4 &&
        queued.every(row => (row as {payload_json:string}).payload_json === '{"membership":"peer"}'));
    db.exec(`UPDATE messages SET is_deleted=1 WHERE content_text='removed';
        UPDATE messages SET expires_at='2000-01-01' WHERE content_text='elapsed';
        INSERT INTO message_receipts(id,message_id,user_id,status)
        SELECT 'read',id,'usr_bob_002','READ' FROM messages WHERE content_text='seen'`);
    const { outboxService } = await import('../services/outbox.service.js');
    check('general outbox worker cannot claim reconnect entries',outboxService.claimDue().length === 0);
    PresenceService.registerConnection('usr_bob_002',socket);
    await Promise.all([replayPending('usr_bob_002'),replayPending('usr_bob_002')]);
    await replayPending('usr_bob_002');
    const received = () => frames.filter(frame => frame.type === 'chat:new_message');
    check('replay skips deleted, expired and read messages and does not repeat',
        received().length === 1 && received()[0].payload.message.content_text === 'keep');
    await MessageService.createMessage({chatId:'replay_chat',senderId:'usr_alice_001',contentText:'old membership',
        offlineDelivery:{recipients:new Set(['usr_bob_002']),tempId:'prior'}});
    db.exec("UPDATE chat_members SET id='replacement' WHERE id='peer'");
    await replayPending('usr_bob_002');
    check('new membership cannot replay the previous membership queue', received().length === 1 &&
        !db.prepare("SELECT id FROM outbox_queue WHERE chat_id='replay_chat'").get());
    console.log(`\nPAGING AUDIT: ${checks} checks passed.`);
    server.close();
    process.exit(0);
} catch (error) {
    console.error('Fatal paging failure:', error);
    server.close();
    process.exit(1);
}
