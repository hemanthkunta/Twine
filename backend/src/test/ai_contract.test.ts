/**
 * The AI contract: what the routes answer, and what the service refuses to
 * claim.
 *
 * In an end-to-end encrypted chat the server stores the body in
 * `ciphertext_payload` and leaves `content_text` empty — the rows exist, but
 * the server has never read them. The AI service used to answer as if it
 * had: a fixed list of "smart replies" for a thread it could not see, a
 * summary of a discussion it had never read, and the same four hashtags for
 * every group in the product.
 *
 * These checks drive the real routes over HTTP and pin down:
 *
 *  - the shape of every AI answer (the smart-replies route answers
 *    `{ replies: string[], reason }` — the **reason** says why the list is
 *    empty, because a client cannot work that out on its own and a client
 *    that guesses tells the user a falsehood),
 *  - the new honesty rules: a chat the server cannot read yields no replies,
 *    no summary and no topics,
 *  - that the suggested topics are derived from the text instead of being a
 *    fixed list,
 *  - and that a non-member is still refused.
 *
 * Run: npm run test:ai
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import type { Message } from '../types/protocol.js';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-ai-contract-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { db, initDatabase } = await import('../db/index.js');
const { router } = await import('../http/routes.js');
const { AIService } = await import('../services/ai.service.js');

initDatabase();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', router);
const server = http.createServer(app);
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
function insertChat(id: string, ownerId: string, title: string, isE2ee = 0): void {
    db.prepare(
        `INSERT INTO chats (id, type, title, description, avatar_url, creator_id, is_e2ee)
         VALUES (?, 'GROUP', ?, '', '', ?, ?)`
    ).run(id, title, ownerId, isE2ee);
    db.prepare(
        `INSERT INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, 'OWNER')`
    ).run(`cm_${id}`, id, ownerId);
}

function addMember(chatId: string, userId: string, role: string): void {
    db.prepare(
        `INSERT INTO chat_members (id, chat_id, user_id, role) VALUES (?, ?, ?, ?)`
    ).run(`cm_${chatId}_${userId}`, chatId, userId, role);
}

/** Insert a message whose body the server can read. */
function insertMessage(chatId: string, senderId: string, body: string): string {
    const id = `msg_${chatId}_${senderId}_${body.length}_${Math.random().toString(16).slice(2, 8)}`;
    db.prepare(
        `INSERT INTO messages (id, chat_id, sender_id, type, content_text)
         VALUES (?, ?, ?, 'TEXT', ?)`
    ).run(id, chatId, senderId, body);
    return id;
}

/** Insert a message the server cannot read: the body is a sealed envelope. */
function insertEncryptedMessage(chatId: string, senderId: string): string {
    const id = `msg_${chatId}_${senderId}_${Math.random().toString(16).slice(2, 8)}`;
    const envelope = JSON.stringify({
        v: 1,
        g: 1,
        s: senderId,
        it: 1,
        n: 'nonce',
        c: 'ciphertext',
    });
    db.prepare(
        `INSERT INTO messages (id, chat_id, sender_id, type, content_text, ciphertext_payload)
         VALUES (?, ?, ?, 'TEXT', '', ?)`
    ).run(id, chatId, senderId, envelope);
    return id;
}

/** The seeded display names, so a fixture carries the sender the real one does. */
const SEEDED_NAMES: Record<string, string> = {
    usr_alice_001: 'Alice Walker',
    usr_bob_002: 'Bob Vance',
    usr_charlie_003: 'Charlie',
};

/** A message as the service sees it, for the service-level checks. */
function fakeMessage(id: string, senderId: string, contentText: string): Message {
    return {
        id,
        chat_id: 'chat_ai_service',
        sender_id: senderId,
        type: 'TEXT',
        content_text: contentText,
        is_edited: false,
        is_deleted: false,
        created_at: '2026-12-03T00:00:00.000Z',
        status: 'SENT',
        sender: {
            id: senderId,
            username: senderId,
            display_name: SEEDED_NAMES[senderId] ?? 'Member',
        },
    };
}

/**
 * A **system notice** — the greeting a new group starts with.
 *
 * The server stores it in the clear so every client can render it, so it is
 * readable. It is still not a conversation.
 */
function fakeSystemMessage(id: string, senderId: string, contentText: string): Message {
    return { ...fakeMessage(id, senderId, contentText), type: 'SYSTEM' };
}

try {
    const alice = await login('usr_alice_001');
    const bob = await login('usr_bob_002');
    const charlie = await login('usr_charlie_003');

    // A chat whose bodies the server can read…
    insertChat('chat_ai_readable', 'usr_alice_001', 'Release Crew');
    addMember('chat_ai_readable', 'usr_bob_002', 'MEMBER');
    insertMessage('chat_ai_readable', 'usr_bob_002', 'We need to deploy the pipeline today');
    insertMessage('chat_ai_readable', 'usr_alice_001', 'The pipeline looks green after review');
    insertMessage('chat_ai_readable', 'usr_bob_002', 'Deploy notes are in the pipeline dashboard');

    // …and one whose bodies are sealed: the server sees the rows, never the
    // text.
    insertChat('chat_ai_encrypted', 'usr_alice_001', 'Encrypted Crew', 1);
    addMember('chat_ai_encrypted', 'usr_bob_002', 'MEMBER');
    insertEncryptedMessage('chat_ai_encrypted', 'usr_bob_002');
    insertEncryptedMessage('chat_ai_encrypted', 'usr_alice_001');

    // ── A. The shape of every answer ─────────────────────────────────
    //
    // The smart-replies route answers `{ replies, reason }`. The browser once
    // expected `{ replies: string[] }` from a route that answered a bare
    // array, so the pills never appeared at all; the shape is pinned here —
    // and so is the **reason**, which is what tells a client why the list is
    // empty.

    const replies = await call('/ai/smart-replies/chat_ai_readable', alice);
    check('the smart-replies route answers 200', replies.status === 200);
    check(
        'the smart-replies answer is an object',
        !!replies.body && typeof replies.body === 'object' && !Array.isArray(replies.body)
    );
    check(
        'the smart-replies answer carries a list of strings',
        Array.isArray(replies.body?.replies) &&
            replies.body.replies.every((r: unknown) => typeof r === 'string')
    );
    check(
        'the smart-replies answer carries a known reason',
        ['available', 'no_messages', 'unreadable', 'no_human_message', 'own_message'].includes(
            replies.body?.reason
        )
    );
    check(
        'a chat the server can read has suggestions',
        replies.body?.reason === 'available' && replies.body?.replies?.length > 0
    );

    const summary = await call('/ai/summarize', alice, { chatId: 'chat_ai_readable' });
    check('the summarize route answers 200', summary.status === 200);
    check(
        'the summary is a non-empty string',
        typeof summary.body?.summary === 'string' && summary.body.summary.length > 0
    );
    check(
        'the key points are an array of strings',
        Array.isArray(summary.body?.keyPoints) &&
            summary.body.keyPoints.every((k: unknown) => typeof k === 'string')
    );
    check(
        'the action items are an array of strings',
        Array.isArray(summary.body?.actionItems) &&
            summary.body.actionItems.every((a: unknown) => typeof a === 'string')
    );
    check(
        'the sentiment is one of the three known values',
        ['positive', 'neutral', 'urgent'].includes(summary.body?.sentiment)
    );

    const phishing = await call('/ai/moderate', alice, {
        text: 'Claim your free crypto tokens now at t.me/scam_bot',
    });
    check('the moderate route answers 200', phishing.status === 200);
    check('the phishing text is flagged', phishing.body?.flagged === true);
    check('the phishing text is deleted', phishing.body?.action === 'DELETE');
    check('the phishing text has a category', typeof phishing.body?.category === 'string');

    const clean = await call('/ai/moderate', alice, {
        text: 'Hello team, the build is green today.',
    });
    check('the clean text is not flagged', clean.body?.flagged === false);
    check('the clean text is allowed', clean.body?.action === 'ALLOW');

    const topics = await call('/ai/suggest-topics', alice, {
        chatId: 'chat_ai_readable',
        chatTitle: 'Release Crew',
    });
    check('the suggest-topics route answers 200', topics.status === 200);
    check(
        'the suggested topics are an array of strings',
        Array.isArray(topics.body?.suggestedTopics) &&
            topics.body.suggestedTopics.every((t: unknown) => typeof t === 'string')
    );
    check(
        'the activity summary is a non-empty string',
        typeof topics.body?.activitySummary === 'string' &&
            topics.body.activitySummary.length > 0
    );

    const search = await call('/ai/semantic-search', alice, {
        chatId: 'chat_ai_readable',
        query: 'deploy',
    });
    check('the semantic-search route answers 200', search.status === 200);
    check('the semantic search returns an array of results', Array.isArray(search.body?.results));

    // ── B. The honesty rules ──────────────────────────────────────────

    const unreadable: Message[] = [
        fakeMessage('m_unreadable_1', 'usr_bob_002', ''),
        fakeMessage('m_unreadable_2', 'usr_alice_001', '   '),
    ];
    const readable: Message[] = [
        fakeMessage('m_readable_1', 'usr_alice_001', 'We need to deploy the pipeline today'),
        fakeMessage('m_readable_2', 'usr_bob_002', 'The pipeline looks green after review'),
        fakeMessage('m_readable_3', 'usr_alice_001', 'Deploy notes are in the pipeline dashboard'),
    ];

    check(
        'smart replies for an unreadable chat are empty',
        AIService.generateSmartReplies(unreadable, 'usr_alice_001').length === 0
    );
    check(
        'an unreadable chat says the server cannot read it',
        AIService.generateSmartRepliesWithReason(unreadable, 'usr_alice_001').reason === 'unreadable'
    );
    const greetings = AIService.generateSmartReplies([], 'usr_alice_001');
    check('an empty chat still gets the greeting list', greetings.length === 3);
    check(
        'the greeting list is unchanged',
        JSON.stringify(greetings) ===
            JSON.stringify(['👋 Hey there!', 'How can I help?', 'Looking good!'])
    );
    check(
        'an empty chat says there is nothing there yet',
        AIService.generateSmartRepliesWithReason([], 'usr_alice_001').reason === 'no_messages'
    );
    check(
        'a chat whose newest message is the caller\'s own says so',
        AIService.generateSmartRepliesWithReason(readable, 'usr_alice_001').reason === 'own_message'
    );
    check(
        'a chat whose newest message is somebody else\'s has suggestions',
        AIService.generateSmartRepliesWithReason(readable, 'usr_bob_002').reason === 'available'
    );

    const honestSummary = AIService.summarizeChat(unreadable);
    check('an unreadable chat has no key points', honestSummary.keyPoints.length === 0);
    check('an unreadable chat has no action items', honestSummary.actionItems.length === 0);
    check('an unreadable chat is neutral', honestSummary.sentiment === 'neutral');
    check(
        'the summary says why there is nothing to summarize',
        honestSummary.summary ===
            'There are no readable messages in this chat to summarize — the messages are end-to-end encrypted, so the server never sees their text.'
    );
    check(
        'an empty chat keeps its own summary',
        AIService.summarizeChat([]).summary === 'No messages to summarize yet.'
    );

    const honestTopics = AIService.suggestGroupTopics('Encrypted Crew', unreadable);
    check('an unreadable chat gets no topics', honestTopics.suggestedTopics.length === 0);
    check(
        'the activity summary says there is nothing readable',
        honestTopics.activitySummary ===
            'There are no readable messages in this chat yet — the topics come from the messages the server can actually see.'
    );

    // ── C. A system notice is not a conversation ───────────────────────
    //
    // A new group starts with a greeting the server stores in the clear:
    // `Group "E2EE Test Group" created.` It is readable, so it used to pass
    // the readability check, and the topics came out as `#Group #E2ee #Test
    // #Created` — hashtags claiming the group is about its own name. The
    // browser's header then rendered them, and the Playwright gate's
    // `header >> text=E2EE` locator matched two elements and failed.

    const systemOnly: Message[] = [
        fakeSystemMessage('m_system_1', 'usr_alice_001', 'Group "E2EE Test Group" created.'),
    ];
    const systemPlusHuman: Message[] = [
        fakeSystemMessage('m_system_2', 'usr_alice_001', 'Group "Release Crew" created.'),
        fakeMessage('m_human_1', 'usr_bob_002', 'We need to deploy the pipeline today'),
    ];

    check(
        'a chat with only system notices gets no topics',
        AIService.suggestGroupTopics('E2EE Test Group', systemOnly).suggestedTopics.length === 0
    );
    check(
        'a chat with only system notices says so',
        AIService.suggestGroupTopics('E2EE Test Group', systemOnly).activitySummary ===
            'There is no conversation in this chat yet — the only readable messages are system notices, so there is nothing to derive a topic from.'
    );
    check(
        'the group name is not turned into hashtags',
        !AIService.suggestGroupTopics('E2EE Test Group', systemOnly).suggestedTopics.some((t: string) =>
            ['#Group', '#E2ee', '#Test', '#Created'].includes(t)
        )
    );
    check(
        'a system notice is not a key point',
        AIService.summarizeChat(systemOnly).keyPoints.length === 0
    );
    check(
        'a chat with only system notices says there is no conversation',
        AIService.summarizeChat(systemOnly).summary ===
            'There is no conversation in this chat yet — the only readable messages are system notices, not something anybody wrote.'
    );
    check(
        'smart replies do not answer a system notice',
        AIService.generateSmartReplies(systemOnly, 'usr_bob_002').length === 0
    );
    check(
        'a chat with only system notices says nobody has spoken',
        AIService.generateSmartRepliesWithReason(systemOnly, 'usr_bob_002').reason ===
            'no_human_message'
    );
    check(
        'the topics come from the human message when there is one',
        AIService.suggestGroupTopics('Release Crew', systemPlusHuman).suggestedTopics.some(
            (t: string) => t.includes('Deploy') || t.includes('Pipeline')
        )
    );
    check(
        'the system notice is not counted as a discussion',
        !AIService.suggestGroupTopics('Release Crew', systemPlusHuman).suggestedTopics.some(
            (t: string) => t.includes('Created')
        )
    );
    check(
        'the summary counts only the human message',
        AIService.summarizeChat(systemPlusHuman).summary.includes('1 readable message')
    );
    check(
        'the system notice is not a key point next to a human message',
        !AIService.summarizeChat(systemPlusHuman).keyPoints.some((kp: string) =>
            kp.includes('created.')
        )
    );

    const derivedTopics = AIService.suggestGroupTopics('Release Crew', readable);
    check(
        'the topics are derived from the text',
        derivedTopics.suggestedTopics.some(
            (t: string) => t.includes('Deploy') || t.includes('Pipeline')
        )
    );
    check(
        'the fixed topic set is gone',
        !derivedTopics.suggestedTopics.some((t: string) =>
            ['#WebRTC', '#Security', '#MeshRelay', '#Architecture'].includes(t)
        )
    );
    check(
        'the topics are not repeated',
        new Set(derivedTopics.suggestedTopics.map((t: string) => t.toLowerCase())).size ===
            derivedTopics.suggestedTopics.length
    );
    check(
        'there are at most four topics',
        derivedTopics.suggestedTopics.length <= 4
    );
    check(
        'the activity summary counts the readable messages',
        derivedTopics.activitySummary.includes('3 readable messages')
    );
    check(
        'the activity summary does not claim a velocity it never measured',
        !/high velocity/i.test(derivedTopics.activitySummary)
    );
    check(
        'the activity summary names the topics that were found',
        derivedTopics.activitySummary.includes('#') &&
            derivedTopics.suggestedTopics.some((t: string) =>
                derivedTopics.activitySummary.includes(t)
            )
    );

    // ── C. The summary is derived, not canned ─────────────────────────
    //
    // The phone found this: the summary of a one-message thread claimed
    // "latency reported under 15ms", "verified" encryption and two action
    // items about "real-time protocol integration testing" — none of which
    // appeared in the thread. The summary has to be made of the messages.

    const derivedSummary = AIService.summarizeChat(readable);
    check(
        'the key points quote the messages that were actually sent',
        derivedSummary.keyPoints.some((point: string) => point.includes('deploy the pipeline'))
    );
    check(
        'the key points name the sender',
        derivedSummary.keyPoints.some((point: string) => point.startsWith('Bob Vance:'))
    );
    check(
        'the summary does not claim a discussion it never read',
        !/real-time delivery|architecture optimization|feature enhancements/i.test(
            derivedSummary.summary
        )
    );
    check(
        'the summary does not invent a latency measurement',
        !derivedSummary.keyPoints.some((point: string) => /15ms|under \d+ms/i.test(point))
    );
    check(
        'the summary counts the messages the server could read',
        derivedSummary.summary.includes('3 readable messages')
    );
    check(
        'the summary names the topic words it found',
        derivedSummary.summary.includes('pipeline') || derivedSummary.summary.includes('deploy')
    );
    check(
        'the action item is the request the text actually makes',
        derivedSummary.actionItems.some((item: string) => item.includes('deploy the pipeline'))
    );
    const noRequestSummary = AIService.summarizeChat([
        fakeMessage('m_no_request_1', 'usr_alice_001', 'The pipeline looks green after review'),
        fakeMessage('m_no_request_2', 'usr_bob_002', 'Deploy notes are in the pipeline dashboard'),
    ]);
    check(
        'a thread that makes no request has no action items',
        noRequestSummary.actionItems.length === 0
    );
    check(
        'the old hard-coded action items are gone',
        !derivedSummary.actionItems.some((item: string) =>
            /real-time protocol integration testing|group and channel member permissions/i.test(item)
        )
    );

    const askingSummary = AIService.summarizeChat([
        fakeMessage('m_ask_1', 'usr_alice_001', 'Please review the release notes before Friday'),
        fakeMessage('m_ask_2', 'usr_bob_002', 'I will do it'),
    ]);
    check(
        'a thread that makes a request lists it as an action item',
        askingSummary.actionItems.some((item: string) => item.includes('review the release notes'))
    );
    check(
        'a request does not make the summary positive by itself',
        askingSummary.sentiment === 'neutral'
    );

    const urgentSummary = AIService.summarizeChat([
        fakeMessage('m_urgent_1', 'usr_alice_001', 'This is urgent, the deploy is blocked'),
    ]);
    check('an urgent thread is reported as urgent', urgentSummary.sentiment === 'urgent');

    const warmSummary = AIService.summarizeChat([
        fakeMessage('m_warm_1', 'usr_alice_001', 'Great work, thanks for the quick fix'),
    ]);
    check('a warm thread is reported as positive', warmSummary.sentiment === 'positive');

    // ── D. The moderation matcher catches what it claims to catch ──────
    //
    // The phone ran the classifier on "Click here to win a free prize,
    // verify your account at http://evil.example.com now!" and the server
    // answered "ALLOW · CLEAN". The old matcher looked for four exact
    // phrases; the obvious lures slipped through.

    const lure =
        'Click here to win a free prize, verify your account at http://evil.example.com now!';
    const lowVerdict = AIService.moderateContent(lure, 'LOW');
    check('the obvious phishing lure is flagged at LOW', lowVerdict.flagged === true);
    check('the obvious phishing lure is a delete', lowVerdict.action === 'DELETE');
    check('the obvious phishing lure is a phishing', lowVerdict.category === 'PHISHING');
    check(
        'the reason names the lure that matched',
        typeof lowVerdict.reason === 'string' && /click-to-claim|prize|verification/i.test(lowVerdict.reason)
    );

    check(
        'a crypto giveaway is flagged',
        AIService.moderateContent('Get your free crypto tokens today', 'LOW').category === 'PHISHING'
    );
    check(
        'a claim-your-tokens lure is flagged',
        AIService.moderateContent('Claim your tokens before midnight', 'LOW').category === 'PHISHING'
    );
    check(
        'a "you won a prize" lure is flagged',
        AIService.moderateContent('You have won a free gift card', 'LOW').category === 'PHISHING'
    );
    check(
        'a won game is not a phishing lure',
        AIService.moderateContent('You won the game, well played', 'LOW').flagged === false
    );

    const toxic = 'You are an idiot';
    check(
        'toxicity is not checked at LOW',
        AIService.moderateContent(toxic, 'LOW').flagged === false
    );
    const toxicMedium = AIService.moderateContent(toxic, 'MEDIUM');
    check('toxicity is checked at MEDIUM', toxicMedium.flagged === true);
    check('toxicity is a warning at MEDIUM', toxicMedium.action === 'WARN');
    check('toxicity is a toxicity', toxicMedium.category === 'TOXICITY');
    check(
        'toxicity is a delete at STRICT',
        AIService.moderateContent(toxic, 'STRICT').action === 'DELETE'
    );

    check(
        'a plain link is not flagged at MEDIUM',
        AIService.moderateContent('See https://example.com/docs', 'MEDIUM').flagged === false
    );
    const strictLink = AIService.moderateContent('See https://example.com/docs', 'STRICT');
    check('a plain link is flagged at STRICT', strictLink.flagged === true);
    check('a plain link is a warning at STRICT', strictLink.action === 'WARN');
    check('a plain link is a spam', strictLink.category === 'SPAM');

    check(
        'an ordinary message is still clean',
        AIService.moderateContent('Hello team, the build is green today.', 'MEDIUM').action ===
            'ALLOW'
    );

    // ── E. The same rules over HTTP ───────────────────────────────────
    //
    // The service is the unit under test above; these prove the routes do
    // not paper over it.

    const encryptedReplies = await call('/ai/smart-replies/chat_ai_encrypted', alice);
    check('the smart-replies route answers 200 for an encrypted chat', encryptedReplies.status === 200);
    check(
        'an encrypted chat gets no smart replies',
        Array.isArray(encryptedReplies.body?.replies) && encryptedReplies.body.replies.length === 0
    );
    check(
        'an encrypted chat says the server cannot read it',
        encryptedReplies.body?.reason === 'unreadable'
    );

    const encryptedSummary = await call('/ai/summarize', alice, { chatId: 'chat_ai_encrypted' });
    check('the summarize route answers 200 for an encrypted chat', encryptedSummary.status === 200);
    check(
        'an encrypted chat gets no key points',
        Array.isArray(encryptedSummary.body?.keyPoints) &&
            encryptedSummary.body.keyPoints.length === 0
    );
    check(
        'an encrypted chat gets no action items',
        Array.isArray(encryptedSummary.body?.actionItems) &&
            encryptedSummary.body.actionItems.length === 0
    );
    check(
        'an encrypted chat gets the honest summary',
        encryptedSummary.body?.summary ===
            'There are no readable messages in this chat to summarize — the messages are end-to-end encrypted, so the server never sees their text.'
    );

    const encryptedTopics = await call('/ai/suggest-topics', alice, {
        chatId: 'chat_ai_encrypted',
        chatTitle: 'Encrypted Crew',
    });
    check('the suggest-topics route answers 200 for an encrypted chat', encryptedTopics.status === 200);
    check(
        'an encrypted chat gets no topics',
        Array.isArray(encryptedTopics.body?.suggestedTopics) &&
            encryptedTopics.body.suggestedTopics.length === 0
    );

    // ── F. Authorisation ──────────────────────────────────────────────

    const deniedSummary = await call('/ai/summarize', charlie, { chatId: 'chat_ai_readable' });
    check('a non-member cannot summarize a chat', deniedSummary.status === 403);

    const deniedReplies = await call('/ai/smart-replies/chat_ai_readable', charlie);
    check('a non-member cannot get smart replies', deniedReplies.status === 403);

    const deniedTopics = await call('/ai/suggest-topics', charlie, {
        chatId: 'chat_ai_readable',
    });
    check('a non-member cannot get topic suggestions', deniedTopics.status === 403);

    console.log('===============================================================');
    console.log(`Total checks: ${checks} | Failed: ${failed}`);
    console.log('===============================================================');
    server.close();
    process.exit(failed ? 1 : 0);
} catch (error) {
    console.error('Fatal AI-contract failure:', error);
    failed++;
    console.log('===============================================================');
    console.log(`Total checks: ${checks} | Failed: ${failed}`);
    console.log('===============================================================');
    server.close();
    process.exit(1);
}
