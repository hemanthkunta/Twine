/**
 * Request-body validation (#42).
 *
 * Every route used to check its body with its own ad-hoc `if (!field)` test:
 * one per route, each with its own wording, and **none** of them checking a
 * type. A number where a string was expected reached the service, and a
 * service that called `.trim()` on it answered with an internal error message
 * ("params.phoneNumber.trim is not a function") instead of a refusal.
 *
 * The body is now described once — `backend/src/http/bodySchemas.ts` — and
 * read by `backend/src/http/validation.ts`. This suite pins down both halves:
 *
 *  - the **helper**: what "required" means, what a refusal carries, which
 *    problem wins when a body is wrong in two ways, how a legacy alias is
 *    resolved, and that the request's own body is never touched;
 *  - the **routes**: that a bad body is refused with the wording and the code
 *    the route used, that a good body still works, and that the checks which
 *    are *not* about the body (membership, the administration rules) still
 *    come first.
 *
 * The wording of a refusal is a contract: both clients show the server's own
 * words and one of them branches on the machine-readable code, so a wording
 * that changes here is a client change.
 *
 * One route is deliberately left without a schema — `POST /ai/call-summary`,
 * which fills its own gaps — and the suite says so out loud instead of
 * leaving it to a comment.
 *
 * Run: npm run test:validation
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-validation-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';

const { initDatabase } = await import('../db/index.js');
const { router } = await import('../http/routes.js');
const { validateBody } = await import('../http/validation.js');
const { RateLimiter } = await import('../middleware/rateLimiter.js');
const S = await import('../http/bodySchemas.js');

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

/** The refusal a schema produces for a body — the assertion fails if it does not refuse. */
function refusal(schema: any, body: unknown): any {
    const result = validateBody(schema, body);
    assert.ok(!result.ok, `expected a refusal for ${JSON.stringify(body)}`);
    return result;
}

async function request(
    method: string,
    url: string,
    body: unknown,
    token?: string
): Promise<{ status: number; body: any }> {
    // Every rate limiter shares ONE bucket map, and the key does not name the
    // limiter — so the strict 2FA limiters (5 per minute, 3 per five minutes,
    // 5 per hour) cap the bucket for the whole API in a single process. This
    // suite is about the request body, not about the rate limit, so the
    // buckets are emptied before each call. The limiter itself is unchanged.
    (RateLimiter as any).buckets.clear();

    const response = await fetch(base + url, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body ?? {}),
    });
    return {
        status: response.status,
        body: (await response.json().catch(() => null)) as any,
    };
}

const post = (url: string, body: unknown, token?: string) => request('POST', url, body, token);
const put = (url: string, body: unknown, token?: string) => request('PUT', url, body, token);
const del = (url: string, body: unknown, token?: string) => request('DELETE', url, body, token);

async function login(userId: string): Promise<string> {
    const response = await post('/auth/demo-login', { userId });
    const token = response.body?.accessToken ?? response.body?.token;
    assert.ok(token, `demo login failed for ${userId}: ${JSON.stringify(response.body)}`);
    return token;
}

/**
 * A refusal with the exact wording the route used to answer with.
 *
 * The wording is the contract — a client shows it — and the code is the
 * machine-readable half of it.
 */
function refuses(
    name: string,
    response: { status: number; body: any },
    error: string,
    code?: string
): void {
    assert.equal(
        response.status,
        400,
        `${name} — refused with 400 (got ${response.status}: ${JSON.stringify(response.body)})`
    );
    checks++;
    console.log(`PASS ${name} — refused with 400`);
    assert.equal(
        response.body?.error,
        error,
        `${name} — the wording is the route's own (got ${JSON.stringify(response.body?.error)})`
    );
    checks++;
    console.log(`PASS ${name} — the wording is the route's own`);
    if (code) {
        assert.equal(
            response.body?.code,
            code,
            `${name} — the code is the route's own (got ${JSON.stringify(response.body?.code)})`
        );
        checks++;
        console.log(`PASS ${name} — the code is the route's own`);
    }
}

try {
    // ══════════════════════════════════════════════════════════════════════
    // Part A — the helper
    // ══════════════════════════════════════════════════════════════════════

    // --- a missing value ---------------------------------------------------
    const missing = refusal(S.REGISTER_BODY, {});
    check(
        'a missing required value is refused with the schema\'s wording',
        missing.error === 'phoneNumber, username, displayName, and password are required'
    );
    check('the refusal names the code the schema named', missing.code === 'VALIDATION_001');
    check('the refusal names the field it is about', missing.field === 'phoneNumber|username|displayName|password');

    // --- the order of the checks -------------------------------------------
    const bothWrong = refusal(S.FORWARD_BODY, { messageId: 42, targetChatIds: 'nope' });
    check(
        'the first problem wins',
        bothWrong.error === 'messageId is required' && bothWrong.field === 'messageId'
    );

    const combinedBeforeFields = refusal(S.MEDIA_UPLOAD_BODY, { base64Data: 42 });
    check(
        'the combined presence check comes before the single-field rules',
        combinedBeforeFields.error === 'base64Data, fileName, and mimeType are required'
    );
    check(
        'the combined check names every field of the group',
        combinedBeforeFields.field === 'base64Data|fileName|mimeType'
    );

    // --- what "sent" means -------------------------------------------------
    check(
        'the number 0 counts as sent',
        validateBody(S.HISTORY_TRANSFER_BATCH_BODY, { batchSeq: 0, envelope: 'x' }).ok
    );
    check(
        'the number 0 is not refused for being empty',
        validateBody(S.POLL_CREATE_BODY, {
            chatId: 'c',
            question: 'q',
            options: ['a', 'b'],
            correctOptionIndex: 0,
        }).ok
    );
    check(
        'an empty string does not count as sent',
        !validateBody(S.REQUEST_OTP_BODY, { identifier: '' }).ok
    );
    check(
        'a null does not count as sent',
        !validateBody(S.REQUEST_OTP_BODY, { identifier: null }).ok
    );
    check(
        'a null is refused when the rule says it is the wrong kind',
        !validateBody(S.DEVICE_REGISTER_BODY, { deviceId: null }).ok
    );
    check(
        'a null is allowed where the rule says so',
        validateBody(S.DEVICE_REGISTER_BODY, { deviceName: null, installId: null }).ok
    );

    // --- a value of the wrong kind -----------------------------------------
    const wrongType = refusal(S.REQUEST_OTP_BODY, { identifier: 12345 });
    check(
        'a number where a string was expected is refused as the wrong kind',
        wrongType.error === 'identifier must be a string'
    );
    check(
        'a wrong kind is not reported as a missing value',
        wrongType.error !== 'identifier is required (a phone number or an email address)'
    );

    const wrongKind = refusal(S.PUSH_SUBSCRIBE_BODY, { subscription: 'not-an-object' });
    check(
        'a string where an object was expected is refused',
        wrongKind.error === 'Invalid push subscription'
    );

    // --- a blank string ----------------------------------------------------
    const blank = refusal(S.FORWARD_BODY, { messageId: '   ', targetChatIds: ['c'] });
    check('a whitespace-only value is refused', blank.error === 'messageId is required');

    // --- the bounds --------------------------------------------------------
    const notWhole = refusal(S.DISAPPEARING_BODY, { ttlSeconds: 1.5 });
    check(
        'a number that is not a whole number is refused',
        notWhole.error === 'ttlSeconds must be a non-negative integer (0 = off)'
    );
    const below = refusal(S.DISAPPEARING_BODY, { ttlSeconds: -1 });
    check(
        'a number below the bound is refused',
        below.error === 'ttlSeconds must be a non-negative integer (0 = off)'
    );
    const above = refusal(S.DISAPPEARING_BODY, { ttlSeconds: 31536001 });
    check('a number above the bound is refused', above.error === 'TTL cannot exceed one year');
    check(
        'a number inside the bounds is accepted',
        validateBody(S.DISAPPEARING_BODY, { ttlSeconds: 0 }).ok
    );

    const tooLong = refusal(S.PROFILE_BODY, { displayName: 'x'.repeat(129) });
    check('a string longer than the limit is refused', tooLong.error === 'displayName must be at most 128 characters');

    const tooShort = refusal(S.KEY_PUBLISH_BODY, { publicKey: 'x'.repeat(39) });
    check('a string shorter than the limit is refused', tooShort.error === 'Invalid public key format');

    // --- the allowed values ------------------------------------------------
    const notAllowed = refusal(S.GROUP_CREATE_BODY, { title: 'x', type: 'FAMILY' });
    check(
        'a value outside the allowed set is refused',
        notAllowed.error === 'type must be one of GROUP, SUPERGROUP, CHANNEL'
    );

    // --- the arrays --------------------------------------------------------
    const tooFew = refusal(S.POLL_CREATE_BODY, { chatId: 'c', question: 'q', options: ['only'] });
    check(
        'an array with too few entries is refused',
        tooFew.error === 'chatId, question, and at least 2 options are required'
    );
    const empty = refusal(S.FORWARD_BODY, { messageId: 'm', targetChatIds: [] });
    check(
        'an empty array is refused',
        empty.error === 'targetChatIds must be a non-empty array'
    );
    const badEntry = refusal(S.FORWARD_BODY, { messageId: 'm', targetChatIds: ['ok', 42] });
    check(
        'an entry of the wrong kind is refused',
        badEntry.error === 'targetChatIds must be a non-empty array'
    );
    check(
        'the refusal of an entry names the entry',
        badEntry.field === 'targetChatIds[1]'
    );

    // --- the nested members ------------------------------------------------
    const badMember = refusal(S.KEY_BUNDLE_BODY, {
        registrationId: 1,
        deviceId: 1,
        preKeyId: 1,
        preKeyPublic: 'a',
        signedPreKeyId: 1,
        signedPreKeyPublic: 'b',
        signedPreKeySignature: 'c',
        identityKey: 'd',
        oneTimePreKeys: [{ id: 'not-a-number', publicKey: 'x' }],
    });
    check(
        'a nested member of the wrong kind is refused',
        badMember.error === 'oneTimePreKeys must carry { id, publicKey }'
    );
    check(
        'the refusal of a nested member names it',
        badMember.field === 'oneTimePreKeys[0].id'
    );

    // --- the legacy alias --------------------------------------------------
    const aliased = validateBody(S.REQUEST_OTP_BODY, { phoneNumber: '+15551234567' });
    check('a value under the legacy name is accepted', aliased.ok);
    check(
        'the value is written back under the field\'s own name',
        aliased.ok && aliased.body.identifier === '+15551234567'
    );
    const bothNames = validateBody(S.REQUEST_OTP_BODY, {
        identifier: 'new@example.com',
        phoneNumber: '+15551234567',
    });
    check(
        'the field wins when both names are sent',
        bothNames.ok && bothNames.body.identifier === 'new@example.com'
    );
    const raw: Record<string, any> = { phoneNumber: '+15551234567' };
    validateBody(S.REQUEST_OTP_BODY, raw);
    check(
        'the request\'s own body is never touched',
        raw.identifier === undefined && raw.phoneNumber === '+15551234567'
    );

    // --- the extra keys ----------------------------------------------------
    const extra = validateBody(S.PROFILE_BODY, { displayName: 'Alice', somethingElse: 42 });
    check('the extra keys of a body are left alone', extra.ok && extra.body.somethingElse === 42);

    // --- a schema with no code ---------------------------------------------
    const noCode = refusal(S.PROFILE_BODY, { displayName: 42 });
    check('a schema that names no code carries none', noCode.code === undefined);
    check(
        'a schema that names no code still refuses',
        noCode.error === 'displayName must be a string'
    );

    // ══════════════════════════════════════════════════════════════════════
    // Part B — the routes
    // ══════════════════════════════════════════════════════════════════════

    const alice = await login('usr_alice_001');
    const bob = await login('usr_bob_002');
    const diana = await login('usr_diana_004');

    // --- the authentication routes -----------------------------------------
    refuses(
        'a registration with no body',
        await post('/auth/register', {}),
        'phoneNumber, username, displayName, and password are required',
        'VALIDATION_001'
    );
    refuses(
        'a registration whose phone number is a number',
        await post('/auth/register', {
            phoneNumber: 15551234567,
            username: 'x',
            displayName: 'X',
            password: 'password123',
        }),
        'phoneNumber must be a string'
    );
    const {OTPService} = await import('../services/otp.service.js');
    OTPService.storeOTP('+15550000001','135246');
    const registered = await post('/auth/register', {
        otp:'135246',
        phoneNumber: '+15550000001',
        username: 'validation-user',
        displayName: 'Validation User',
        password: 'password123',
    });
    check(
        'a good registration still works',
        registered.status === 201 && (registered.body?.token || registered.body?.accessToken)
    );

    refuses(
        'a login with no body',
        await post('/auth/login', {}),
        'identifier and password are required',
        'VALIDATION_002'
    );
    refuses(
        'a login whose identifier is a number',
        await post('/auth/login', { identifier: 42, password: 'password123' }),
        'identifier must be a string'
    );
    refuses(
        'a refresh with no body',
        await post('/auth/refresh', {}),
        'refreshToken is required',
        'VALIDATION_003'
    );
    refuses(
        'a demo login with no body',
        await post('/auth/demo-login', {}),
        'userId is required'
    );
    refuses(
        'a one-time-code request whose legacy name holds a number',
        await post('/auth/request-otp', { phoneNumber: 15551234567 }),
        'identifier must be a string'
    );
    refuses(
        'a one-time-code verification with no body',
        await post('/auth/verify-otp', {}),
        'identifier and otp are required'
    );
    refuses(
        'a two-factor verification with no body',
        await post('/auth/2fa/verify', {}, alice),
        'token is required'
    );
    refuses(
        'a two-factor challenge with no body',
        await post('/auth/2fa/challenge', {}),
        'challengeId and token are required'
    );
    refuses(
        'a two-factor disable with no body',
        await post('/auth/2fa/disable', {}, alice),
        'token (TOTP or backup code) is required'
    );
    refuses(
        'a two-factor backup-code request with no body',
        await post('/auth/2fa/backup-codes', {}, alice),
        'token is required'
    );

    // --- the profile -------------------------------------------------------
    refuses(
        'a profile whose display name is a number',
        await put('/users/profile', { displayName: 42 }, alice),
        'displayName must be a string'
    );
    const profile = await put('/users/profile', { displayName: 'Alice Validated' }, alice);
    check('a good profile still works', profile.status === 200);

    // --- the chats ---------------------------------------------------------
    refuses(
        'a direct chat with no body',
        await post('/chats/direct', {}, alice),
        'targetUserId is required'
    );
    refuses(
        'a direct chat whose target is a number',
        await post('/chats/direct', { targetUserId: 42 }, alice),
        'targetUserId must be a string'
    );
    refuses(
        'a group with no body',
        await post('/groups/create', {}, alice),
        'Title is required'
    );
    refuses(
        'a group whose title is a number',
        await post('/groups/create', { title: 42 }, alice),
        'Title must be a string'
    );
    refuses(
        'a group of a type the server does not know',
        await post('/groups/create', { title: 'Validation Group', type: 'FAMILY' }, alice),
        'type must be one of GROUP, SUPERGROUP, CHANNEL'
    );
    const group = await post(
        '/groups/create',
        { title: 'Validation Group', memberIds: ['usr_bob_002'] },
        alice
    );
    check('a good group still works', group.status === 201 && group.body?.chat?.id);
    const groupId = group.body?.chat?.id as string;

    // --- the administration: the rules come before the body ----------------
    const memberWithBadBody = await post(`/chats/${groupId}/members`, { userIds: 'not-an-array' }, bob);
    check(
        'a member who may not administer the chat is told that, not told about the body',
        memberWithBadBody.status === 403
    );
    refuses(
        'an administrator whose member list is not an array',
        await post(`/chats/${groupId}/members`, { userIds: 'not-an-array' }, alice),
        'userIds must hold user ids'
    );
    const roleWithBadBody = await put(`/chats/${groupId}/members/usr_bob_002`, { role: 'OWNER' }, bob);
    check(
        'a member who may not change a role is told that, not told about the body',
        roleWithBadBody.status === 403
    );
    refuses(
        'an administrator who names a role the server does not know',
        await put(`/chats/${groupId}/members/usr_bob_002`, { role: 'SUPERUSER' }, alice),
        'Role must be OWNER, ADMIN or MEMBER'
    );
    refuses(
        'a ban with no body',
        await post(`/chats/${groupId}/bans`, {}, alice),
        'userId is required'
    );

    // --- the messages ------------------------------------------------------
    refuses(
        'a forward with no body',
        await post('/messages/forward', {}, alice),
        'messageId is required'
    );
    refuses(
        'a forward whose message id is only whitespace',
        await post('/messages/forward', { messageId: '   ', targetChatIds: [groupId] }, alice),
        'messageId is required'
    );
    refuses(
        'a forward without a destination',
        await post('/messages/forward', { messageId: 'msg_x' }, alice),
        'targetChatIds must be a non-empty array'
    );
    refuses(
        'a forward whose destinations are not an array',
        await post('/messages/forward', { messageId: 'msg_x', targetChatIds: 'nope' }, alice),
        'targetChatIds must be a non-empty array'
    );

    // --- the scheduled messages --------------------------------------------
    refuses(
        'a scheduled message with no body',
        await post(`/chats/${groupId}/schedule`, {}, alice),
        'content is required'
    );
    refuses(
        'a scheduled message whose timestamp is not a date',
        await post(
            `/chats/${groupId}/schedule`,
            { content: 'later', scheduledAt: 'whenever' },
            alice
        ),
        'scheduledAt must be a valid ISO timestamp'
    );

    // --- the disappearing timer --------------------------------------------
    const strangerTimer = await put(`/chats/${groupId}/disappearing`, {}, diana);
    check(
        'somebody who is not a member is told that, not told about the body',
        strangerTimer.status === 403
    );
    refuses(
        'a disappearing timer with no body',
        await put(`/chats/${groupId}/disappearing`, {}, alice),
        'ttlSeconds must be a non-negative integer (0 = off)'
    );
    refuses(
        'a negative disappearing timer',
        await put(`/chats/${groupId}/disappearing`, { ttlSeconds: -1 }, alice),
        'ttlSeconds must be a non-negative integer (0 = off)'
    );
    const timer = await put(`/chats/${groupId}/disappearing`, { ttlSeconds: 0 }, alice);
    check('a timer of zero turns the timer off', timer.status === 200 && timer.body?.ttlSeconds === 0);

    // --- the media ---------------------------------------------------------
    refuses(
        'an upload with no body',
        await post('/media/upload', {}, alice),
        'base64Data, fileName, and mimeType are required'
    );
    refuses(
        'an upload whose payload is not a string',
        await post('/media/upload', { base64Data: 42, fileName: 'a.txt', mimeType: 'text/plain' }, alice),
        'base64Data must be a string'
    );

    // --- the assistant -----------------------------------------------------
    refuses(
        'a moderation with no body',
        await post('/ai/moderate', {}, alice),
        'text is required'
    );
    refuses(
        'a moderation whose sensitivity the server does not know',
        await post('/ai/moderate', { text: 'hello', sensitivity: 'PARANOID' }, alice),
        'sensitivity must be one of LOW, MEDIUM, STRICT'
    );
    const moderated = await post('/ai/moderate', { text: 'hello', sensitivity: 'LOW' }, alice);
    check('a good moderation still works', moderated.status === 200);

    // --- the polls ---------------------------------------------------------
    refuses(
        'a poll with no body',
        await post('/polls/create', {}, alice),
        'chatId, question, and at least 2 options are required'
    );
    refuses(
        'a poll with one option',
        await post('/polls/create', { chatId: groupId, question: 'q', options: ['only'] }, alice),
        'chatId, question, and at least 2 options are required'
    );
    refuses(
        'a vote with no body',
        await post('/polls/vote', {}, alice),
        'pollId and optionId are required'
    );

    // --- the key directory -------------------------------------------------
    refuses(
        'a key publish with no body',
        await post('/keys/publish', {}, alice),
        'Invalid public key format',
        'KEYS_001'
    );
    refuses(
        'a pre-key bundle with no body',
        await post('/keys/bundle', {}, alice),
        'Missing required pre-key bundle fields',
        'KEYS_002'
    );
    const zeroDevice = await post(
        '/keys/bundle',
        {
            registrationId: 1,
            deviceId: 0,
            preKeyId: 1,
            preKeyPublic: 'a',
            signedPreKeyId: 1,
            signedPreKeyPublic: 'b',
            signedPreKeySignature: 'c',
            identityKey: 'd',
        },
        alice
    );
    check(
        'a device id of zero is refused as a bad device id',
        zeroDevice.status === 400 && zeroDevice.body?.error === 'Invalid deviceId'
    );
    check(
        'a device id of zero carries the device code',
        zeroDevice.body?.code === 'KEYS_001'
    );

    // --- the devices -------------------------------------------------------
    refuses(
        'a device registration whose device id is null',
        await post('/devices', { deviceId: null }, alice),
        'Invalid deviceId',
        'DEVICE_001'
    );
    const device = await post(
        '/devices',
        { deviceName: null, installId: null },
        alice
    );
    check(
        'a device registration without a name still works',
        device.status === 200 && device.body?.device?.deviceId
    );

    // --- the group sender keys --------------------------------------------
    const strangerKeys = await post(`/chats/${groupId}/sender-keys`, {}, diana);
    check(
        'somebody who is not a member is told that, not told about the body',
        strangerKeys.status === 403 && strangerKeys.body?.code === 'KEYS_403'
    );
    refuses(
        'a sender-key publish without a key',
        await post(`/chats/${groupId}/sender-keys`, {}, alice),
        'At least one wrapped key is required',
        'KEYS_002'
    );

    // --- the link preview --------------------------------------------------
    refuses(
        'a link preview with no body',
        await post('/links/preview', {}, alice),
        'URL is required',
        'VALIDATION_001'
    );

    // --- the push notifications --------------------------------------------
    refuses(
        'a push subscription with no body',
        await post('/push/subscribe', {}, alice),
        'Invalid push subscription'
    );
    const unsubscribe = await del('/push/subscribe', {}, alice);
    check('a push removal with no body is refused', unsubscribe.status === 400);
    check(
        'a push removal with no body keeps its plain wording',
        unsubscribe.body?.error === 'endpoint is required'
    );
    check(
        'a route that never named a code does not gain one',
        unsubscribe.body?.code === undefined
    );

    // --- the history transfer ----------------------------------------------
    refuses(
        'a history transfer with no body',
        await post('/history-transfer/initiate', {}, alice),
        'Missing required fields: sourceDeviceId, destDeviceId, destUserId',
        'TRANSFER_001'
    );
    refuses(
        'a history transfer whose device id is zero',
        await post(
            '/history-transfer/initiate',
            { sourceDeviceId: 0, destDeviceId: 2, destUserId: 'usr_bob_002' },
            alice
        ),
        'Invalid deviceId',
        'TRANSFER_002'
    );
    refuses(
        'a history transfer without an ephemeral key',
        await post(
            '/history-transfer/initiate',
            { sourceDeviceId: 1, destDeviceId: 2, destUserId: 'usr_bob_002' },
            alice
        ),
        'Missing required fields: sourceEphemeralPubKey',
        'TRANSFER_011'
    );
    refuses(
        'a history transfer whose ephemeral key is not 32 bytes',
        await post(
            '/history-transfer/initiate',
            {
                sourceDeviceId: 1,
                destDeviceId: 2,
                destUserId: 'usr_bob_002',
                sourceEphemeralPubKey: Buffer.from('too short').toString('base64'),
            },
            alice
        ),
        'Invalid sourceEphemeralPubKey',
        'TRANSFER_011'
    );
    refuses(
        'a history transfer authorization with no body',
        await post('/history-transfer/authorize', {}, alice),
        'Missing required fields: transferId, signature',
        'TRANSFER_001'
    );
    refuses(
        'a history transfer signature with no body',
        await post('/history-transfer/sign', {}, alice),
        'Missing required fields: transferId, signature',
        'TRANSFER_001'
    );
    refuses(
        'a history batch whose sequence is not a whole number',
        await post('/history-transfer/batch/tr_x', { batchSeq: 1.5, envelope: 'e' }, alice),
        'Invalid batchSeq',
        'TRANSFER_007'
    );
    refuses(
        'a history batch without an envelope',
        await post('/history-transfer/batch/tr_x', { batchSeq: 0 }, alice),
        'Missing envelope',
        'TRANSFER_008'
    );
    refuses(
        'a history acknowledgement whose sequence is not a whole number',
        await post('/history-transfer/ack/tr_x', { batchSeq: -1 }, alice),
        'Invalid batchSeq',
        'TRANSFER_007'
    );

    // --- the one route without a schema ------------------------------------
    const callSummary = await post('/ai/call-summary', { anything: 'at all' }, alice);
    check(
        'the call summary is deliberately unvalidated and fills its own gaps',
        callSummary.status === 200
    );
    const emptyCallSummary = await post('/ai/call-summary', {}, alice);
    check(
        'the call summary answers even with no body at all',
        emptyCallSummary.status === 200
    );

    console.log('\n===============================================================');
    console.log(`Total checks: ${checks} | Failed: 0`);
    console.log('===============================================================');
    server.close();
    process.exit(0);
} catch (error) {
    console.error('Fatal request-validation failure:', error);
    server.close();
    process.exit(1);
}
