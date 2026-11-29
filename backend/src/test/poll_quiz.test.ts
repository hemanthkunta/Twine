/**
 * A quiz has to be able to name its answer.
 *
 * The poll options are minted by the server (`opt_<position>_<random>`), so a
 * client that is creating a poll cannot know their ids yet — it can only say
 * *which* option it means, by its position. The route accepted
 * `correctOptionIndex` in the request body and then dropped it on the floor,
 * so every quiz the browser created was published with **no correct answer
 * at all**: `correct_option_id` was NULL, and the poll claimed to be a quiz
 * while nothing about it could be answered correctly.
 *
 * These checks drive the real route over HTTP:
 *
 *  - an index names the option it points at,
 *  - the row in the database agrees with the response,
 *  - an index outside the option list is refused instead of publishing a
 *    quiz that cannot be answered,
 *  - a quiz with no answer at all is refused,
 *  - a plain poll still needs no answer,
 *  - the id form still works for a client that does know the ids.
 *
 * Run: npm run test:poll
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-poll-'));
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

async function call(url: string, token?: string, body?: unknown, method = body ? 'POST' : 'GET') {
    const response = await fetch(base + url, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    return {
        status: response.status,
        body: (await response.json().catch(() => null)) as any,
    };
}

try {
    const login = await call('/auth/demo-login', undefined, { userId: 'usr_alice_001' });
    const token = login.body.accessToken ?? login.body.token;
    assert.ok(token, 'demo login must return a token');

    // The seeded direct chat Alice and Bob share.
    const CHAT = 'chat_alice_bob_101';
    const OPTIONS = ['first', 'second', 'third'];

    // --- the index names the option it points at ---------------------------
    const quiz = await call('/polls/create', token, {
        chatId: CHAT,
        question: 'Which one?',
        options: OPTIONS,
        isQuiz: true,
        correctOptionIndex: 1,
    });
    assert.equal(quiz.status, 200, `quiz creation failed: ${JSON.stringify(quiz.body)}`);
    const poll = quiz.body.message?.poll;
    assert.ok(poll, 'the created message must carry the poll');
    check('the quiz is marked as a quiz', poll.is_quiz === true);
    check(
        'the correct option is the one the index pointed at',
        poll.correct_option_id === poll.options[1].id,
    );
    check('the correct option is not one of the others', poll.correct_option_id !== poll.options[0].id && poll.correct_option_id !== poll.options[2].id);

    // --- the database agrees with the response -----------------------------
    const row = db
        .prepare('SELECT correct_option_id FROM polls WHERE id = ?')
        .get(poll.id) as { correct_option_id: string | null } | undefined;
    check('the stored poll carries the same correct option', row?.correct_option_id === poll.options[1].id);

    // --- the first option works too ----------------------------------------
    const first = await call('/polls/create', token, {
        chatId: CHAT,
        question: 'Which one?',
        options: OPTIONS,
        isQuiz: true,
        correctOptionIndex: 0,
    });
    assert.equal(first.status, 200);
    check(
        'index 0 names the first option',
        first.body.message.poll.correct_option_id === first.body.message.poll.options[0].id,
    );

    // --- an index outside the option list is refused ------------------------
    const outside = await call('/polls/create', token, {
        chatId: CHAT,
        question: 'Which one?',
        options: OPTIONS,
        isQuiz: true,
        correctOptionIndex: 7,
    });
    check('an index past the last option is refused', outside.status === 400);
    check('the refusal says why', typeof outside.body?.error === 'string' && outside.body.error.length > 0);

    const negative = await call('/polls/create', token, {
        chatId: CHAT,
        question: 'Which one?',
        options: OPTIONS,
        isQuiz: true,
        correctOptionIndex: -1,
    });
    check('a negative index is refused', negative.status === 400);

    // --- a quiz with no answer at all is refused ----------------------------
    const noAnswer = await call('/polls/create', token, {
        chatId: CHAT,
        question: 'Which one?',
        options: OPTIONS,
        isQuiz: true,
    });
    check('a quiz without an answer is refused', noAnswer.status === 400);

    // --- a plain poll still needs no answer ---------------------------------
    const plain = await call('/polls/create', token, {
        chatId: CHAT,
        question: 'Free choice?',
        options: OPTIONS,
    });
    assert.equal(plain.status, 200, `plain poll creation failed: ${JSON.stringify(plain.body)}`);
    check('a plain poll is created', plain.body.message?.poll?.id);
    check('a plain poll has no correct option', !plain.body.message.poll.correct_option_id);

    // --- the id form still works for a client that knows the ids ------------
    const byId = await call('/polls/create', token, {
        chatId: CHAT,
        question: 'Which one?',
        options: OPTIONS,
        isQuiz: true,
        correctOptionId: poll.options[2].id,
    });
    assert.equal(byId.status, 200, `quiz by id failed: ${JSON.stringify(byId.body)}`);
    check(
        'a correct option named by id is honoured',
        byId.body.message.poll.correct_option_id === poll.options[2].id,
    );

    // --- a non-member cannot create a poll ---------------------------------
    const outsider = await call('/auth/demo-login', undefined, { userId: 'usr_charlie_003' });
    const outsiderToken = outsider.body.accessToken ?? outsider.body.token;
    const forbidden = await call('/polls/create', outsiderToken, {
        chatId: CHAT,
        question: 'Which one?',
        options: OPTIONS,
    });
    check('a non-member cannot create a poll', forbidden.status === 403);

    console.log(`\n${checks} checks passed`);
} finally {
    server.close();
    db.close?.();
}

process.exit(0);
