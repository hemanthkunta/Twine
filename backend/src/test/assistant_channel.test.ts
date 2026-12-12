/**
 * The assistant's channel.
 *
 * The assistant (Aether AI) is a **service account**: it has no device, no
 * password and no key material on any client. There is nobody on the other
 * end to hold a private key, so a conversation with it cannot be sealed —
 * and a sealed question would never be answered, because the assistant's
 * answers are produced *by the server* and it can only read what the server
 * can see.
 *
 * That has one consequence for a question asked in a sealed conversation:
 * the server never sees the question, so it cannot answer it **there**. The
 * question is **routed** to the assistant's own conversation instead, and
 * the sealed conversation never receives the plaintext — not even the
 * question.
 *
 * These checks drive the real service and the real gateway and pin down:
 *
 *  - the **trigger rule**, which is shared by the server and both clients
 *    (the old rule only matched a text that *started* with `@ai`, so the
 *    clients' `🤖 @ai …` button inserted a marker nothing answered),
 *  - that the assistant's conversation is spoken in the clear,
 *  - that a routed question is answered **honestly** — the assistant says it
 *    cannot read the conversation instead of summarising a thread it has
 *    never seen,
 *  - that the server does **not** take the client's word for where the
 *    question came from: a source conversation the sender is not a member of
 *    is ignored,
 *  - and that the sealed conversation receives **nothing** — not the
 *    question, not the answer.
 *
 * Run: npm run test:assistant
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { WebSocket } from 'ws';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-assistant-channel-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { db, initDatabase } = await import('../db/index.js');
const { router } = await import('../http/routes.js');
const {
    AIService,
    AI_BOT_USER_ID,
    isAssistantTrigger,
    assistantPrompt,
} = await import('../services/ai.service.js');
const { ChatService } = await import('../services/chat.service.js');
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
let failed = 0;
function check(name: string, value: unknown): void {
    checks++;
    try {
        assert.ok(value, name);
        console.log(`PASS ${name}`);
    } catch (err: any) {
        failed++;
        console.log(`FAIL ${name}: ${err?.message ?? err}`);
    }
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

/** Create a chat directly, so no system greeting pollutes the history. */
function insertChat(
    id: string,
    ownerId: string,
    title: string,
    isE2ee: number,
    memberIds: string[]
): void {
    db.prepare(
        `INSERT INTO chats (id, type, title, description, avatar_url, creator_id, is_e2ee)
         VALUES (?, 'GROUP', ?, '', '', ?, ?)`
    ).run(id, title, ownerId, isE2ee);
    db.prepare(
        `INSERT INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'MEMBER')`
    ).run(`cm_${id}_${ownerId}`, id, ownerId);
    for (const memberId of memberIds) {
        db.prepare(
            `INSERT OR IGNORE INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'MEMBER')`
        ).run(`cm_${id}_${memberId}`, id, memberId);
    }
}

// ---------------------------------------------------------------------------
// 1. The trigger rule.
// ---------------------------------------------------------------------------

check('a plain @ai is a trigger', isAssistantTrigger('@ai summarize this thread'));
check(
    'the robot emoji the clients insert is a trigger',
    isAssistantTrigger('🤖 @ai summarize this thread')
);
check('leading whitespace is allowed', isAssistantTrigger('   @ai'));
check('the trigger is case-insensitive', isAssistantTrigger('@AI summarize'));
check('a trigger in the middle of a sentence is not a trigger', !isAssistantTrigger('hello @ai'));
check('a word that merely starts with @ai is not a trigger', !isAssistantTrigger('@aix'));
check('an empty message is not a trigger', !isAssistantTrigger(''));

check(
    'the question is what is left after the trigger',
    assistantPrompt('@ai summarize this thread') === 'summarize this thread'
);
check(
    'the robot emoji is removed with the trigger',
    assistantPrompt('🤖 @ai summarize this thread') === 'summarize this thread'
);
check('a bare trigger has no question left', assistantPrompt('@ai') === '');

// ---------------------------------------------------------------------------
// 2. The clients ask the server's rule.
//
// The browser and the phone each carry a copy of the trigger rule, because
// the client has to decide **where** a question goes before it is sealed.
// A copy that drifts from the server's rule is a question the server never
// sees — the exact defect the old rule had. The rule is compared by source.
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(process.cwd(), '..');
const serverSource = fs.readFileSync(
    path.join(process.cwd(), 'src', 'services', 'ai.service.ts'),
    'utf8'
);
const browserSource = fs.readFileSync(
    path.join(repoRoot, 'client', 'src', 'services', 'assistantChannel.ts'),
    'utf8'
);
const phoneSource = fs.readFileSync(
    path.join(repoRoot, 'mobile', 'src', 'services', 'assistantChannel.ts'),
    'utf8'
);

/** The regex literal a file declares for the trigger. */
function triggerRuleOf(source: string): string {
    const match = source.match(/const ASSISTANT_TRIGGER\s*=\s*(\/.*\/[a-z]*);/);
    assert.ok(match, 'the trigger rule is not declared in this file');
    return match![1];
}

/** The prefix regex literal a file declares for the question. */
function prefixRuleOf(source: string): string {
    const match = source.match(/const ASSISTANT_TRIGGER_PREFIX\s*=\s*(\/.*\/[a-z]*);/);
    assert.ok(match, 'the trigger prefix rule is not declared in this file');
    return match![1];
}

check(
    'the browser asks the server the same trigger rule',
    triggerRuleOf(browserSource) === triggerRuleOf(serverSource)
);
check(
    'the phone asks the server the same trigger rule',
    triggerRuleOf(phoneSource) === triggerRuleOf(serverSource)
);
check(
    'the browser asks the server the same prefix rule',
    prefixRuleOf(browserSource) === prefixRuleOf(serverSource)
);
check(
    'the phone asks the server the same prefix rule',
    prefixRuleOf(phoneSource) === prefixRuleOf(serverSource)
);
check(
    'the assistant account is the same on the server and in the clients',
    browserSource.includes(`AI_BOT_USER_ID = '${AI_BOT_USER_ID}'`) &&
        phoneSource.includes(`AI_BOT_USER_ID = '${AI_BOT_USER_ID}'`)
);

// ---------------------------------------------------------------------------
// 3. The assistant's conversation is spoken in the clear.
// ---------------------------------------------------------------------------

const aliceToken = await login('usr_alice_001');
const bobToken = await login('usr_bob_002');

const assistantChatResponse = await call('/chats/direct', aliceToken, {
    targetUserId: AI_BOT_USER_ID,
});
check('the assistant conversation can be opened', assistantChatResponse.status === 200);
const assistantChatId: string = assistantChatResponse.body?.chat?.id;
check('the assistant conversation has an id', Boolean(assistantChatId));
check(
    'the assistant conversation is not encrypted',
    // The flag travels as a boolean: `ChatService.getChatById` reports
    // `Boolean(row.is_e2ee)`, and the client's own type says the same.
    assistantChatResponse.body?.chat?.is_e2ee === false
);
check(
    'the assistant is marked as the bot it is',
    assistantChatResponse.body?.chat?.peer_user?.is_bot === true
);

// An older row claimed to be encrypted. It is repaired, because a reply
// written into it was stored as a placeholder no client could open.
db.prepare('UPDATE chats SET is_e2ee = 1 WHERE id = ?').run(assistantChatId);
await ChatService.getOrCreateDirectChat('usr_alice_001', AI_BOT_USER_ID);
const repaired = db
    .prepare('SELECT is_e2ee FROM chats WHERE id = ?')
    .get(assistantChatId) as { is_e2ee: number };
check('an encrypted assistant conversation is repaired', repaired.is_e2ee === 0);

// A conversation between two people is still encrypted.
//
// Not Alice and Bob: their seeded conversation (`chat_alice_bob_101`) is
// deliberately **not** encrypted — the demo needs one readable direct chat
// so the plaintext features can be walked through — and this check is
// about the rule the assistant's conversation is exempt from, not about
// the demo's exception.
const charlieChat = await ChatService.getOrCreateDirectChat(
    'usr_alice_001',
    'usr_charlie_003'
);
const charlieChatRow = db
    .prepare('SELECT is_e2ee FROM chats WHERE id = ?')
    .get(charlieChat.id) as { is_e2ee: number };
check('a conversation between two people stays encrypted', charlieChatRow.is_e2ee === 1);

// ---------------------------------------------------------------------------
// 4. What the assistant says when it cannot read the conversation.
// ---------------------------------------------------------------------------

const readableMessage = {
    id: 'msg_readable',
    chat_id: 'chat_x',
    sender_id: 'usr_bob_002',
    type: 'TEXT',
    content_text: 'The deploy plan is ready. Please review it today.',
    ciphertext_payload: undefined,
    is_deleted: false,
    created_at: '2026-12-09 10:00:00',
} as any;

const sealedMessage = {
    id: 'msg_sealed',
    chat_id: 'chat_y',
    sender_id: 'usr_bob_002',
    type: 'TEXT',
    content_text: '',
    ciphertext_payload: '[ENCRYPTED:base64]',
    is_deleted: false,
    created_at: '2026-12-09 10:00:00',
} as any;

check('a readable message is readable', AIService.hasReadableMessages([readableMessage]));
check(
    'a sealed message is not readable',
    !AIService.hasReadableMessages([sealedMessage])
);
check('an empty conversation is not readable', !AIService.hasReadableMessages([]));
check(
    'no conversation at all is not readable',
    !AIService.hasReadableMessages(null as any)
);

const readableAnswer = AIService.generateBotResponse('summarize this thread', [
    readableMessage,
]);
check(
    'a readable conversation is summarised',
    readableAnswer.includes('Aether AI Conversation Summary')
);

const sealedAnswer = AIService.generateBotResponse(
    'summarize this thread',
    [sealedMessage],
    { contextUnreadable: true }
);
check(
    'a conversation the assistant cannot read is called unreadable',
    sealedAnswer.includes(AIService.SEALED_CONTEXT_NOTE)
);
check(
    'no summary is invented for a conversation the assistant cannot read',
    !sealedAnswer.includes('Aether AI Conversation Summary')
);
check(
    'the refusal says what to do instead',
    sealedAnswer.includes('paste the text you want summarised')
);

const generalSealedAnswer = AIService.generateBotResponse('what can you do', [], {
    contextUnreadable: true,
});
check(
    'even a general question says the context could not be read',
    generalSealedAnswer.includes(AIService.SEALED_CONTEXT_NOTE)
);

// ---------------------------------------------------------------------------
// 5. The gateway: a routed question.
// ---------------------------------------------------------------------------

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';
const SEALED_GROUP = 'chat_sealed_group_assistant';
const READABLE_GROUP = 'chat_readable_group_assistant';
const FOREIGN_GROUP = 'chat_foreign_group_assistant';

insertChat(SEALED_GROUP, ALICE, 'Sealed', 1, [ALICE, BOB]);
insertChat(READABLE_GROUP, ALICE, 'Readable', 0, [ALICE, BOB]);
insertChat(FOREIGN_GROUP, BOB, 'Foreign', 0, [BOB]);

// A sealed conversation of its own, for the trigger that arrives in a
// sealed chat (a client that sent the plaintext instead of sealing it).
const SEALED_TRIGGER_GROUP = 'chat_sealed_trigger_assistant';
insertChat(SEALED_TRIGGER_GROUP, ALICE, 'Sealed trigger', 1, [ALICE, BOB]);

// Something to summarise: the readable group has a message in it before
// the question is asked, so the answer has a thread to report.
db.prepare(
    `INSERT INTO messages (id, chat_id, sender_id, type, content_text, created_at)
     VALUES (?, ?, ?, 'TEXT', ?, datetime('now'))`
).run(
    'msg_readable_group_intro',
    READABLE_GROUP,
    BOB,
    'The deploy plan is ready. Please review it today.'
);

const wsUrl = `ws://127.0.0.1:${port}/ws`;

interface Frame {
    type: string;
    payload: any;
}

function openSocket(token: string): Promise<{ socket: WebSocket; frames: Frame[] }> {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(wsUrl);
        const frames: Frame[] = [];
        socket.on('message', (raw: any) => {
            try {
                frames.push(JSON.parse(raw.toString()));
            } catch {
                // A frame that is not JSON is not one of ours.
            }
        });
        socket.once('open', () => {
            socket.send(
                JSON.stringify({
                    type: 'auth:handshake',
                    payload: { token, device_id: 1 },
                    timestamp: Date.now(),
                })
            );
            resolve({ socket, frames });
        });
        socket.once('error', reject);
    });
}

function waitForFrame(
    frames: Frame[],
    predicate: (frame: Frame) => boolean,
    timeoutMs = 8000
): Promise<Frame | null> {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
        const poll = () => {
            const found = frames.find(predicate);
            if (found) {
                resolve(found);
                return;
            }
            if (Date.now() > deadline) {
                resolve(null);
                return;
            }
            setTimeout(poll, 25);
        };
        poll();
    });
}

/** Wait for the bot's answer in a conversation. */
async function waitForBotReply(frames: Frame[], chatId: string): Promise<string | null> {
    const frame = await waitForFrame(
        frames,
        (f) =>
            f.type === 'chat:new_message' &&
            f.payload?.message?.sender_id === AI_BOT_USER_ID &&
            f.payload?.message?.chat_id === chatId
    );
    return frame?.payload?.message?.content_text ?? null;
}

/**
 * Wait for the assistant to write in a conversation.
 *
 * The answer arrives after the thinking delay, so a check that says the
 * assistant did **not** answer has to wait for that delay to pass before
 * it can say so.
 */
async function waitForAssistantRows(chatId: string, timeoutMs = 8000): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const row = db
            .prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND sender_id = ?')
            .get(chatId, AI_BOT_USER_ID) as { n: number };
        if (row.n > 0 || Date.now() > deadline) return row.n;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

const alice = await openSocket(aliceToken);
const aliceAck = await waitForFrame(alice.frames, (f) => f.type === 'auth:ack');
check('the socket authenticates', Boolean(aliceAck));

// 5a. A question asked in the assistant's conversation is answered there.
alice.socket.send(
    JSON.stringify({
        type: 'chat:send_message',
        payload: {
            temp_id: 'temp_assistant_1',
            chat_id: assistantChatId,
            type: 'TEXT',
            content: 'summarize this thread',
            assistant_source_chat_id: SEALED_GROUP,
        },
        timestamp: Date.now(),
    })
);
const sealedRoutedReply = await waitForBotReply(alice.frames, assistantChatId);
check('a routed question is answered', typeof sealedRoutedReply === 'string');
check(
    'the answer says the conversation could not be read',
    (sealedRoutedReply ?? '').includes(AIService.SEALED_CONTEXT_NOTE)
);
check(
    'no summary is invented for the sealed conversation',
    !(sealedRoutedReply ?? '').includes('Aether AI Conversation Summary')
);

// The sealed conversation received **nothing**: not the question, not the
// answer. A routed question that leaked into the sealed conversation would
// hand the server the very text the seal exists to protect.
const sealedRows = db
    .prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?')
    .get(SEALED_GROUP) as { n: number };
check('the sealed conversation received nothing', sealedRows.n === 0);

// 5b. The trigger is not stored in the assistant's conversation: the
//     assistant is asked a question, not shown a command.
const storedInAssistant = db
    .prepare(
        `SELECT content_text FROM messages
         WHERE chat_id = ? AND sender_id = ? ORDER BY rowid ASC LIMIT 1`
    )
    .get(assistantChatId, ALICE) as { content_text: string };
check(
    'the trigger is not stored with the question',
    storedInAssistant.content_text === 'summarize this thread'
);

// 5c. A source conversation the sender is **not** in is ignored.
//
// The client says where the question came from; the server does not take
// the client's word for it. A source the sender is not a member of is not
// read at all, so the answer is not the sealed one.
alice.frames.length = 0;
alice.socket.send(
    JSON.stringify({
        type: 'chat:send_message',
        payload: {
            temp_id: 'temp_assistant_2',
            chat_id: assistantChatId,
            type: 'TEXT',
            content: 'summarize this thread',
            assistant_source_chat_id: FOREIGN_GROUP,
        },
        timestamp: Date.now(),
    })
);
const foreignRoutedReply = await waitForBotReply(alice.frames, assistantChatId);
check('a question with a foreign source is still answered', typeof foreignRoutedReply === 'string');
check(
    'a source conversation the sender is not in is ignored',
    !(foreignRoutedReply ?? '').includes(AIService.SEALED_CONTEXT_NOTE)
);
const foreignRows = db
    .prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?')
    .get(FOREIGN_GROUP) as { n: number };
check('the foreign conversation received nothing', foreignRows.n === 0);

// 5d. A question asked **in** a conversation the server can read is answered
//     there — the answer is not routed away from the people who were
//     talking.
alice.frames.length = 0;
alice.socket.send(
    JSON.stringify({
        type: 'chat:send_message',
        payload: {
            temp_id: 'temp_readable_1',
            chat_id: READABLE_GROUP,
            type: 'TEXT',
            content: '@ai summarize this thread',
        },
        timestamp: Date.now(),
    })
);
const inPlaceReply = await waitForBotReply(alice.frames, READABLE_GROUP);
check('a question in a readable conversation is answered there', typeof inPlaceReply === 'string');
check(
    'the answer is a real summary',
    (inPlaceReply ?? '').includes('Aether AI Conversation Summary')
);
check(
    'the summary quotes the message that was actually there',
    (inPlaceReply ?? '').includes('deploy plan')
);
check(
    'the question is not reported back as part of the thread',
    !(inPlaceReply ?? '').includes('summarize this thread')
);
const readableRows = db
    .prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?')
    .get(READABLE_GROUP) as { n: number };
check(
    'the readable conversation holds the message, the question and the answer',
    readableRows.n === 3
);

// The assistant answered in a conversation it is **not** a member of — and
// it did not take a seat in it. A roster seat would change the member
// count of every conversation the assistant ever answered in, and it would
// have to be taken away again when it left.
const readableMembers = db
    .prepare('SELECT COUNT(*) AS n FROM chat_members WHERE chat_id = ?')
    .get(READABLE_GROUP) as { n: number };
check('the assistant does not join the conversation it answers in', readableMembers.n === 2);
const answeredBy = db
    .prepare('SELECT sender_id FROM messages WHERE chat_id = ? AND sender_id = ?')
    .get(READABLE_GROUP, AI_BOT_USER_ID) as { sender_id: string } | undefined;
check('the answer is attributed to the assistant', answeredBy?.sender_id === AI_BOT_USER_ID);

// 5e. The trigger the clients insert is answered: the old rule only matched
//     a text that started with `@ai`, so `🤖 @ai …` was never a trigger.
alice.frames.length = 0;
alice.socket.send(
    JSON.stringify({
        type: 'chat:send_message',
        payload: {
            temp_id: 'temp_readable_2',
            chat_id: READABLE_GROUP,
            type: 'TEXT',
            content: '🤖 @ai summarize this thread',
        },
        timestamp: Date.now(),
    })
);
const emojiReply = await waitForBotReply(alice.frames, READABLE_GROUP);
check('the trigger the clients insert is answered', typeof emojiReply === 'string');

// 5f. A trigger that arrives in a **sealed** conversation is not answered
//     there.
//
// A client that sends the trigger in a sealed conversation has sent it in
// the clear — the seal exists to keep the text away from the server. The
// assistant could not read that conversation (there is nothing there to
// read) and its answer would be stored in a form no client could open, so
// the server answers **nothing** in place. The clients route such a
// question to the assistant's own conversation instead.
alice.frames.length = 0;
alice.socket.send(
    JSON.stringify({
        type: 'chat:send_message',
        payload: {
            temp_id: 'temp_sealed_trigger_1',
            chat_id: SEALED_TRIGGER_GROUP,
            type: 'TEXT',
            content: '@ai summarize this thread',
        },
        timestamp: Date.now(),
    })
);
const sealedTriggerRows = await waitForAssistantRows(SEALED_TRIGGER_GROUP, 3500);
check('a trigger in a sealed conversation is not answered there', sealedTriggerRows === 0);

alice.socket.close();

console.log(`ASSISTANT CHANNEL AUDIT: ${checks} checks passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
