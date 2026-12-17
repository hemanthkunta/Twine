/**
 * The description of every request body the server accepts.
 *
 * The routes used to check their bodies with an ad-hoc `if (!field)` test —
 * one per route, each with its own wording, and **none** of them checking a
 * type. A number where a string was expected reached the service, and a
 * service that called `.trim()` on it answered with an internal error message
 * instead of a refusal.
 *
 * Every schema here names the wording the route used to answer with, so a
 * client that shows the server's own words sees exactly what it saw before,
 * and a client that branches on the machine-readable `code` keeps branching on
 * the same code. Two kinds of message live side by side:
 *
 *  - a **missing** value keeps the route's exact wording — the combined
 *    wording of a route that checked several fields in one `if` is kept by
 *    an `allOf` group;
 *  - a value of the **wrong type** gets a precise wording of its own
 *    ("phoneNumber must be a string"), because the old path answered
 *    "is required" about a value that was there, or leaked an internal error
 *    message.
 *
 * The order of the fields is the order the route used to check them in: the
 * first problem wins, so a body that is wrong in two ways is refused for the
 * same reason as before.
 */

import { CHAT_ADMIN_ERROR_CODES } from '../services/chatAdmin.service.js';
import type { BodySchema } from './validation.js';

// ── Authentication ─────────────────────────────────────────────────────

/**
 * Registration.
 *
 * The four required fields were checked in one `if`, so their refusal named
 * all four at once.
 */
export const REGISTER_BODY: BodySchema = {
    code: 'VALIDATION_001',
    allOf: [
        {
            fields: ['phoneNumber', 'username', 'displayName', 'password'],
            message: 'phoneNumber, username, displayName, and password are required',
            code: 'VALIDATION_001',
        },
    ],
    fields: {
        otp: {kind:'string',maxLength:6},
        phoneNumber: {
            kind: 'string',
            required: true,
            requiredMessage: 'phoneNumber, username, displayName, and password are required',
            typeMessage: 'phoneNumber must be a string',
            maxLength: 64,
        },
        username: {
            kind: 'string',
            required: true,
            requiredMessage: 'phoneNumber, username, displayName, and password are required',
            typeMessage: 'username must be a string',
            maxLength: 64,
        },
        displayName: {
            kind: 'string',
            required: true,
            requiredMessage: 'phoneNumber, username, displayName, and password are required',
            typeMessage: 'displayName must be a string',
            maxLength: 128,
        },
        password: {
            kind: 'string',
            required: true,
            requiredMessage: 'phoneNumber, username, displayName, and password are required',
            typeMessage: 'password must be a string',
            // The service hashes the password with bcrypt, which silently
            // ignores everything past 72 bytes. A cap of 1024 characters keeps
            // a body from carrying a megabyte of password without changing
            // what any real password may be.
            maxLength: 1024,
        },
        bio: { kind: 'string', maxLength: 2000 },
        avatarUrl: { kind: 'string', maxLength: 2048 },
    },
};

export const LOGIN_BODY: BodySchema = {
    code: 'VALIDATION_002',
    allOf: [
        {
            fields: ['identifier', 'password'],
            message: 'identifier and password are required',
            code: 'VALIDATION_002',
        },
    ],
    fields: {
        identifier: {
            kind: 'string',
            required: true,
            requiredMessage: 'identifier and password are required',
            typeMessage: 'identifier must be a string',
            maxLength: 320,
        },
        password: {
            kind: 'string',
            required: true,
            requiredMessage: 'identifier and password are required',
            typeMessage: 'password must be a string',
            maxLength: 1024,
        },
    },
};

/**
 * The refresh.
 *
 * The old check was one `if` over both the presence and the type, so both
 * refusals carried the same wording.
 */
export const REFRESH_BODY: BodySchema = {
    code: 'VALIDATION_003',
    fields: {
        refreshToken: {
            kind: 'string',
            required: true,
            requiredMessage: 'refreshToken is required',
            typeMessage: 'refreshToken is required',
            maxLength: 4096,
        },
    },
};

export const DEMO_LOGIN_BODY: BodySchema = {
    fields: {
        userId: {
            kind: 'string',
            required: true,
            requiredMessage: 'userId is required',
            typeMessage: 'userId must be a string',
            maxLength: 64,
        },
    },
};

/**
 * The one-time code request.
 *
 * The identifier may arrive under the legacy name `phoneNumber`; the alias
 * resolves it before the required check, so an older client keeps working.
 */
export const REQUEST_OTP_BODY: BodySchema = {
    fields: {
        identifier: {
            kind: 'string',
            required: true,
            alias: 'phoneNumber',
            requiredMessage: 'identifier is required (a phone number or an email address)',
            typeMessage: 'identifier must be a string',
            maxLength: 320,
        },
    },
};

export const VERIFY_OTP_BODY: BodySchema = {
    allOf: [
        {
            fields: ['identifier', 'otp'],
            message: 'identifier and otp are required',
        },
    ],
    fields: {
        identifier: {
            kind: 'string',
            required: true,
            alias: 'phoneNumber',
            requiredMessage: 'identifier and otp are required',
            typeMessage: 'identifier must be a string',
            maxLength: 320,
        },
        otp: {
            kind: 'string',
            required: true,
            requiredMessage: 'identifier and otp are required',
            typeMessage: 'otp must be a string',
            maxLength: 16,
        },
    },
};

export const TWO_FACTOR_VERIFY_BODY: BodySchema = {
    fields: {
        token: {
            kind: 'string',
            required: true,
            requiredMessage: 'token is required',
            typeMessage: 'token must be a string',
            maxLength: 128,
        },
    },
};

export const TWO_FACTOR_CHALLENGE_BODY: BodySchema = {
    allOf: [
        {
            fields: ['challengeId', 'token'],
            message: 'challengeId and token are required',
        },
    ],
    fields: {
        challengeId: {
            kind: 'string',
            required: true,
            requiredMessage: 'challengeId and token are required',
            typeMessage: 'challengeId must be a string',
            maxLength: 64,
        },
        token: {
            kind: 'string',
            required: true,
            requiredMessage: 'challengeId and token are required',
            typeMessage: 'token must be a string',
            maxLength: 128,
        },
    },
};

export const TWO_FACTOR_DISABLE_BODY: BodySchema = {
    fields: {
        token: {
            kind: 'string',
            required: true,
            requiredMessage: 'token (TOTP or backup code) is required',
            typeMessage: 'token must be a string',
            maxLength: 128,
        },
    },
};

export const TWO_FACTOR_BACKUP_CODES_BODY: BodySchema = {
    fields: {
        token: {
            kind: 'string',
            required: true,
            requiredMessage: 'token is required',
            typeMessage: 'token must be a string',
            maxLength: 128,
        },
    },
};

/**
 * The profile.
 *
 * Only the four fields the service reads are described; every other key is
 * ignored, exactly as before.
 */
export const PROFILE_BODY: BodySchema = {
    fields: {
        displayName: { kind: 'string', maxLength: 128 },
        username: { kind: 'string', maxLength: 64 },
        bio: { kind: 'string', maxLength: 2000 },
        avatarUrl: { kind: 'string', maxLength: 2048 },
    },
};

// ── Chats, groups and administration ───────────────────────────────────

export const DIRECT_CHAT_BODY: BodySchema = {
    fields: {
        targetUserId: {
            kind: 'string',
            required: true,
            requiredMessage: 'targetUserId is required',
            typeMessage: 'targetUserId must be a string',
            maxLength: 64,
        },
    },
};

export const GROUP_CREATE_BODY: BodySchema = {
    fields: {
        title: {
            kind: 'string',
            required: true,
            requiredMessage: 'Title is required',
            typeMessage: 'Title must be a string',
            maxLength: 128,
        },
        description: { kind: 'string', maxLength: 2000 },
        avatarUrl: { kind: 'string', maxLength: 2048 },
        type: {
            kind: 'string',
            enum: ['GROUP', 'SUPERGROUP', 'CHANNEL'],
            enumMessage: 'type must be one of GROUP, SUPERGROUP, CHANNEL',
        },
        memberIds: {
            kind: 'array',
            typeMessage: 'memberIds must hold user ids',
            items: {
                kind: 'string',
                required: true,
                requiredMessage: 'memberIds must hold user ids',
                typeMessage: 'memberIds must hold user ids',
            },
        },
    },
};

/**
 * Adding members.
 *
 * An empty selection is **not** refused here: the administration service owns
 * that rule ("No user was given"), so the body may name nobody at all.
 */
export const ADD_MEMBERS_BODY: BodySchema = {
    fields: {
        userIds: {
            kind: 'array',
            typeMessage: 'userIds must hold user ids',
            items: {
                kind: 'string',
                required: true,
                requiredMessage: 'userIds must hold user ids',
                typeMessage: 'userIds must hold user ids',
            },
        },
        userId: {
            kind: 'string',
            typeMessage: 'userId must be a string',
            maxLength: 64,
        },
    },
};

/**
 * A role change.
 *
 * The wording and the code are the administration service's own, because the
 * service raised them for a role it does not accept.
 */
export const SET_ROLE_BODY: BodySchema = {
    fields: {
        role: {
            kind: 'string',
            required: true,
            requiredMessage: 'Role must be OWNER, ADMIN or MEMBER',
            typeMessage: 'Role must be OWNER, ADMIN or MEMBER',
            enum: ['OWNER', 'ADMIN', 'MEMBER'],
            enumMessage: 'Role must be OWNER, ADMIN or MEMBER',
            code: CHAT_ADMIN_ERROR_CODES.invalidRole,
        },
    },
};

export const BAN_BODY: BodySchema = {
    fields: {
        userId: {
            kind: 'string',
            required: true,
            requiredMessage: 'userId is required',
            typeMessage: 'userId must be a string',
            maxLength: 64,
            code: CHAT_ADMIN_ERROR_CODES.userNotFound,
        },
        reason: { kind: 'string', maxLength: 500 },
    },
};

// ── Messages ───────────────────────────────────────────────────────────

export const FORWARD_BODY: BodySchema = {
    fields: {
        messageId: {
            kind: 'string',
            required: true,
            requiredMessage: 'messageId is required',
            typeMessage: 'messageId is required',
            nonBlank: true,
            blankMessage: 'messageId is required',
            maxLength: 64,
        },
        targetChatIds: {
            kind: 'array',
            required: true,
            requiredMessage: 'targetChatIds must be a non-empty array',
            typeMessage: 'targetChatIds must be a non-empty array',
            minItems: 1,
            itemsMessage: 'targetChatIds must be a non-empty array',
            items: {
                kind: 'string',
                required: true,
                requiredMessage: 'targetChatIds must be a non-empty array',
                typeMessage: 'targetChatIds must be a non-empty array',
            },
        },
        hideAttribution: { kind: 'boolean', typeMessage: 'hideAttribution must be a boolean' },
        // The per-destination ciphertext of a sealed forward. It is an opaque
        // blob the server relays, so it is passed through untouched.
        destinationPayloads: { kind: 'any' },
    },
};

export const SCHEDULE_BODY: BodySchema = {
    fields: {
        content: {
            kind: 'string',
            required: true,
            requiredMessage: 'content is required',
            typeMessage: 'content is required',
            nonBlank: true,
            blankMessage: 'content is required',
            maxLength: 10000,
            // The service refuses a longer text with this exact wording.
            lengthMessage: 'Message text must be 1-10000 characters',
        },
        type: { kind: 'string', maxLength: 32 },
        replyToMessageId: { kind: 'string', maxLength: 64 },
        mediaUrl: { kind: 'string', maxLength: 2048 },
        mediaMetadata: { kind: 'any' },
        scheduledAt: {
            kind: 'any',
            required: true,
            requiredMessage: 'scheduledAt must be a valid ISO timestamp',
            check: (value) =>
                isNaN(new Date(value as any).getTime())
                    ? 'scheduledAt must be a valid ISO timestamp'
                    : null,
        },
    },
};

export const DISAPPEARING_BODY: BodySchema = {
    fields: {
        ttlSeconds: {
            kind: 'number',
            required: true,
            requiredMessage: 'ttlSeconds must be a non-negative integer (0 = off)',
            typeMessage: 'ttlSeconds must be a non-negative integer (0 = off)',
            integer: true,
            integerMessage: 'ttlSeconds must be a non-negative integer (0 = off)',
            min: 0,
            minMessage: 'ttlSeconds must be a non-negative integer (0 = off)',
            max: 31536000,
            maxMessage: 'TTL cannot exceed one year',
        },
    },
};

// ── Media ──────────────────────────────────────────────────────────────

export const MEDIA_UPLOAD_BODY: BodySchema = {
    allOf: [
        {
            fields: ['base64Data', 'fileName', 'mimeType'],
            message: 'base64Data, fileName, and mimeType are required',
        },
    ],
    fields: {
        base64Data: {
            kind: 'string',
            required: true,
            requiredMessage: 'base64Data, fileName, and mimeType are required',
            typeMessage: 'base64Data must be a string',
            // 50 MB of bytes is about 70 million base64 characters. The
            // server's own JSON body limit is smaller than that, so the cap
            // only bites if that limit is ever raised.
            maxLength: 70_000_000,
            lengthMessage: 'File exceeds the 50 MB upload limit',
        },
        fileName: {
            kind: 'string',
            required: true,
            requiredMessage: 'base64Data, fileName, and mimeType are required',
            typeMessage: 'fileName must be a string',
            maxLength: 512,
        },
        mimeType: {
            kind: 'string',
            required: true,
            requiredMessage: 'base64Data, fileName, and mimeType are required',
            typeMessage: 'mimeType must be a string',
            maxLength: 255,
        },
        waveform: { kind: 'any' },
    },
};

// ── AI ─────────────────────────────────────────────────────────────────

export const AI_SUMMARIZE_BODY: BodySchema = {
    fields: {
        chatId: {
            kind: 'string',
            required: true,
            requiredMessage: 'chatId is required',
            typeMessage: 'chatId must be a string',
            maxLength: 64,
        },
    },
};

export const AI_TRANSLATE_BODY: BodySchema = {
    allOf: [
        {
            fields: ['text', 'targetLang'],
            message: 'text and targetLang are required',
        },
    ],
    fields: {
        text: {
            kind: 'string',
            required: true,
            requiredMessage: 'text and targetLang are required',
            typeMessage: 'text must be a string',
            maxLength: 20000,
        },
        targetLang: {
            kind: 'string',
            required: true,
            requiredMessage: 'text and targetLang are required',
            typeMessage: 'targetLang must be a string',
            maxLength: 32,
        },
    },
};

export const AI_SEMANTIC_SEARCH_BODY: BodySchema = {
    fields: {
        query: {
            kind: 'string',
            required: true,
            requiredMessage: 'query is required',
            typeMessage: 'query must be a string',
            maxLength: 2000,
        },
        chatId: { kind: 'string', maxLength: 64 },
    },
};

export const AI_TRANSCRIBE_VOICE_BODY: BodySchema = {
    fields: {
        audioUrl: {
            kind: 'string',
            required: true,
            requiredMessage: 'audioUrl is required',
            typeMessage: 'audioUrl must be a string',
            maxLength: 2048,
        },
        duration: { kind: 'number', typeMessage: 'duration must be a number' },
    },
};

export const AI_MODERATE_BODY: BodySchema = {
    fields: {
        text: {
            kind: 'string',
            required: true,
            requiredMessage: 'text is required',
            typeMessage: 'text must be a string',
            maxLength: 20000,
        },
        sensitivity: {
            kind: 'string',
            enum: ['LOW', 'MEDIUM', 'STRICT'],
            enumMessage: 'sensitivity must be one of LOW, MEDIUM, STRICT',
        },
    },
};

export const AI_SUGGEST_TOPICS_BODY: BodySchema = {
    fields: {
        chatId: {
            kind: 'string',
            required: true,
            requiredMessage: 'chatId is required',
            typeMessage: 'chatId must be a string',
            maxLength: 64,
        },
        chatTitle: { kind: 'string', maxLength: 128 },
    },
};

// ── Polls ──────────────────────────────────────────────────────────────

export const POLL_CREATE_BODY: BodySchema = {
    allOf: [
        {
            fields: ['chatId', 'question', 'options'],
            message: 'chatId, question, and at least 2 options are required',
        },
    ],
    fields: {
        chatId: {
            kind: 'string',
            required: true,
            requiredMessage: 'chatId, question, and at least 2 options are required',
            typeMessage: 'chatId must be a string',
            maxLength: 64,
        },
        question: {
            kind: 'string',
            required: true,
            requiredMessage: 'chatId, question, and at least 2 options are required',
            typeMessage: 'question must be a string',
            maxLength: 1000,
        },
        options: {
            kind: 'array',
            required: true,
            requiredMessage: 'chatId, question, and at least 2 options are required',
            typeMessage: 'chatId, question, and at least 2 options are required',
            minItems: 2,
            itemsMessage: 'chatId, question, and at least 2 options are required',
            items: {
                kind: 'string',
                required: true,
                requiredMessage: 'chatId, question, and at least 2 options are required',
                typeMessage: 'chatId, question, and at least 2 options are required',
            },
        },
        isAnonymous: { kind: 'boolean', typeMessage: 'isAnonymous must be a boolean' },
        isQuiz: { kind: 'boolean', typeMessage: 'isQuiz must be a boolean' },
        correctOptionId: { kind: 'string', maxLength: 64 },
        // The index is resolved against the option ids the server mints, so it
        // is checked by the quiz branch of the route, not here.
        correctOptionIndex: { kind: 'any' },
        explanation: { kind: 'string', maxLength: 2000 },
    },
};

export const POLL_VOTE_BODY: BodySchema = {
    allOf: [
        {
            fields: ['pollId', 'optionId'],
            message: 'pollId and optionId are required',
        },
    ],
    fields: {
        pollId: {
            kind: 'string',
            required: true,
            requiredMessage: 'pollId and optionId are required',
            typeMessage: 'pollId must be a string',
            maxLength: 64,
        },
        optionId: {
            kind: 'string',
            required: true,
            requiredMessage: 'pollId and optionId are required',
            typeMessage: 'optionId must be a string',
            maxLength: 64,
        },
    },
};

// ── Push ───────────────────────────────────────────────────────────────

export const PUSH_SUBSCRIBE_BODY: BodySchema = {
    fields: {
        subscription: {
            kind: 'object',
            required: true,
            requiredMessage: 'Invalid push subscription',
            typeMessage: 'Invalid push subscription',
        },
    },
};

export const PUSH_UNSUBSCRIBE_BODY: BodySchema = {
    fields: {
        endpoint: {
            kind: 'string',
            required: true,
            requiredMessage: 'endpoint is required',
            typeMessage: 'endpoint must be a string',
            maxLength: 2048,
        },
    },
};

// ── E2EE key directory ─────────────────────────────────────────────────

export const KEY_PUBLISH_BODY: BodySchema = {
    fields: {
        publicKey: {
            kind: 'string',
            required: true,
            requiredMessage: 'Invalid public key format',
            typeMessage: 'Invalid public key format',
            minLength: 40,
            maxLength: 512,
            lengthMessage: 'Invalid public key format',
            code: 'KEYS_001',
        },
    },
};

/**
 * The pre-key bundle.
 *
 * The eight required fields were checked in one `if`, so their refusal named
 * the whole set; the device id was then checked on its own.
 */
export const KEY_BUNDLE_BODY: BodySchema = {
    allOf: [
        {
            fields: [
                'registrationId',
                'deviceId',
                'preKeyId',
                'preKeyPublic',
                'signedPreKeyId',
                'signedPreKeyPublic',
                'signedPreKeySignature',
                'identityKey',
            ],
            message: 'Missing required pre-key bundle fields',
            code: 'KEYS_002',
        },
    ],
    fields: {
        registrationId: {
            kind: 'number',
            required: true,
            requiredMessage: 'Missing required pre-key bundle fields',
            typeMessage: 'registrationId must be a number',
            integer: true,
            integerMessage: 'Missing required pre-key bundle fields',
            min: 1,
            minMessage: 'Missing required pre-key bundle fields',
            code: 'KEYS_002',
        },
        deviceId: {
            kind: 'number',
            required: true,
            requiredMessage: 'Missing required pre-key bundle fields',
            typeMessage: 'Invalid deviceId',
            integer: true,
            integerMessage: 'Invalid deviceId',
            min: 1,
            minMessage: 'Invalid deviceId',
            max: Number.MAX_SAFE_INTEGER,
            maxMessage: 'Invalid deviceId',
            code: 'KEYS_001',
        },
        preKeyId: {
            kind: 'number',
            required: true,
            requiredMessage: 'Missing required pre-key bundle fields',
            typeMessage: 'preKeyId must be a number',
            integer: true,
            integerMessage: 'Missing required pre-key bundle fields',
            min: 1,
            minMessage: 'Missing required pre-key bundle fields',
            code: 'KEYS_002',
        },
        preKeyPublic: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required pre-key bundle fields',
            typeMessage: 'preKeyPublic must be a string',
            code: 'KEYS_002',
        },
        signedPreKeyId: {
            kind: 'number',
            required: true,
            requiredMessage: 'Missing required pre-key bundle fields',
            typeMessage: 'signedPreKeyId must be a number',
            integer: true,
            integerMessage: 'Missing required pre-key bundle fields',
            min: 1,
            minMessage: 'Missing required pre-key bundle fields',
            code: 'KEYS_002',
        },
        signedPreKeyPublic: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required pre-key bundle fields',
            typeMessage: 'signedPreKeyPublic must be a string',
            code: 'KEYS_002',
        },
        signedPreKeySignature: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required pre-key bundle fields',
            typeMessage: 'signedPreKeySignature must be a string',
            code: 'KEYS_002',
        },
        identityKey: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required pre-key bundle fields',
            typeMessage: 'identityKey must be a string',
            code: 'KEYS_002',
        },
        oneTimePreKeys: {
            kind: 'array',
            items: {
                kind: 'object',
                fields: {
                    id: {
                        kind: 'number',
                        required: true,
                        requiredMessage: 'oneTimePreKeys must carry { id, publicKey }',
                        typeMessage: 'oneTimePreKeys must carry { id, publicKey }',
                        integer: true,
                        integerMessage: 'oneTimePreKeys must carry { id, publicKey }',
                        min: 0,
                        minMessage: 'oneTimePreKeys must carry { id, publicKey }',
                    },
                    publicKey: {
                        kind: 'string',
                        required: true,
                        requiredMessage: 'oneTimePreKeys must carry { id, publicKey }',
                        typeMessage: 'oneTimePreKeys must carry { id, publicKey }',
                    },
                },
            },
        },
    },
};

/**
 * A device registration.
 *
 * `deviceName` and `installId` may be `null` — the client sends them before
 * it knows them — and `deviceId` and `publicKey` may be absent, because the
 * server allocates the id and the bundle publish fills the key in.
 */
export const DEVICE_REGISTER_BODY: BodySchema = {
    fields: {
        deviceId: {
            kind: 'number',
            allowNull: false,
            typeMessage: 'Invalid deviceId',
            integer: true,
            integerMessage: 'Invalid deviceId',
            min: 1,
            minMessage: 'Invalid deviceId',
            max: Number.MAX_SAFE_INTEGER,
            maxMessage: 'Invalid deviceId',
            code: 'DEVICE_001',
        },
        deviceName: {
            kind: 'string',
            allowNull: true,
            typeMessage: 'deviceName must be a string',
            maxLength: 255,
        },
        installId: {
            kind: 'string',
            allowNull: true,
            typeMessage: 'installId must be a string',
            maxLength: 255,
        },
        publicKey: {
            kind: 'string',
            allowNull: true,
            typeMessage: 'Invalid public key format',
            code: 'DEVICE_002',
        },
    },
};

/**
 * The wrapped group sender keys.
 *
 * The shape of every entry is the service's business — it knows what a sealed
 * `{n,c}` payload is — so this schema only says that the body carries a
 * non-empty list.
 */
export const SENDER_KEYS_BODY: BodySchema = {
    fields: {
        keys: {
            kind: 'array',
            required: true,
            requiredMessage: 'At least one wrapped key is required',
            typeMessage: 'At least one wrapped key is required',
            minItems: 1,
            itemsMessage: 'At least one wrapped key is required',
            code: 'KEYS_002',
        },
    },
};

// ── Link preview ───────────────────────────────────────────────────────

export const LINK_PREVIEW_BODY: BodySchema = {
    fields: {
        url: {
            kind: 'string',
            required: true,
            requiredMessage: 'URL is required',
            typeMessage: 'URL is required',
            maxLength: 2048,
            code: 'VALIDATION_001',
        },
    },
};

// ── History transfer ───────────────────────────────────────────────────

export const HISTORY_TRANSFER_INITIATE_BODY: BodySchema = {
    allOf: [
        {
            fields: ['sourceDeviceId', 'destDeviceId', 'destUserId'],
            message: 'Missing required fields: sourceDeviceId, destDeviceId, destUserId',
            code: 'TRANSFER_001',
        },
    ],
    fields: {
        sourceDeviceId: {
            kind: 'number',
            required: true,
            requiredMessage: 'Missing required fields: sourceDeviceId, destDeviceId, destUserId',
            typeMessage: 'Invalid deviceId',
            integer: true,
            integerMessage: 'Invalid deviceId',
            min: 1,
            minMessage: 'Invalid deviceId',
            code: 'TRANSFER_002',
        },
        destDeviceId: {
            kind: 'number',
            required: true,
            requiredMessage: 'Missing required fields: sourceDeviceId, destDeviceId, destUserId',
            typeMessage: 'Invalid deviceId',
            integer: true,
            integerMessage: 'Invalid deviceId',
            min: 1,
            minMessage: 'Invalid deviceId',
            code: 'TRANSFER_002',
        },
        destUserId: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required fields: sourceDeviceId, destDeviceId, destUserId',
            typeMessage: 'destUserId must be a string',
            maxLength: 64,
            code: 'TRANSFER_001',
        },
        // The source's ephemeral X25519 public key travels with the request:
        // the server keeps the public half only, so a server-generated key
        // would leave the source unable to derive the transfer key. A key
        // that is not 32 bytes is refused here, exactly as the route did.
        sourceEphemeralPubKey: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required fields: sourceEphemeralPubKey',
            typeMessage: 'sourceEphemeralPubKey must be a string',
            check: (value) =>
                Buffer.from(String(value), 'base64').length === 32
                    ? null
                    : 'Invalid sourceEphemeralPubKey',
            code: 'TRANSFER_011',
        },
        // The export policy travels as it is; the route falls back to its own
        // default when it is not sent.
        policy: {
            kind: 'object',
            typeMessage: 'policy must be an object',
        },
    },
};

export const HISTORY_TRANSFER_AUTHORIZE_BODY: BodySchema = {
    allOf: [
        {
            fields: ['transferId', 'signature'],
            message: 'Missing required fields: transferId, signature',
            code: 'TRANSFER_001',
        },
    ],
    fields: {
        transferId: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required fields: transferId, signature',
            typeMessage: 'transferId must be a string',
            maxLength: 64,
            code: 'TRANSFER_001',
        },
        signature: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required fields: transferId, signature',
            typeMessage: 'signature must be a string',
            maxLength: 1024,
            code: 'TRANSFER_001',
        },
        // The destination's own ephemeral key. The service checks that it is
        // 32 bytes; this only makes sure a value of another kind is refused
        // as a bad request instead of reaching the decoder.
        destEphemeralPubKey: {
            kind: 'string',
            typeMessage: 'destEphemeralPubKey must be a string',
            maxLength: 512,
            code: 'TRANSFER_012',
        },
    },
};

export const HISTORY_TRANSFER_SIGN_BODY: BodySchema = {
    allOf: [
        {
            fields: ['transferId', 'signature'],
            message: 'Missing required fields: transferId, signature',
            code: 'TRANSFER_001',
        },
    ],
    fields: {
        transferId: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required fields: transferId, signature',
            typeMessage: 'transferId must be a string',
            maxLength: 64,
            code: 'TRANSFER_001',
        },
        signature: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing required fields: transferId, signature',
            typeMessage: 'signature must be a string',
            maxLength: 1024,
            code: 'TRANSFER_001',
        },
    },
};

export const HISTORY_TRANSFER_BATCH_BODY: BodySchema = {
    fields: {
        batchSeq: {
            kind: 'number',
            required: true,
            requiredMessage: 'Invalid batchSeq',
            typeMessage: 'Invalid batchSeq',
            integer: true,
            integerMessage: 'Invalid batchSeq',
            min: 0,
            minMessage: 'Invalid batchSeq',
            code: 'TRANSFER_007',
        },
        envelope: {
            kind: 'string',
            required: true,
            requiredMessage: 'Missing envelope',
            typeMessage: 'Missing envelope',
            minLength: 1,
            lengthMessage: 'Missing envelope',
            code: 'TRANSFER_008',
        },
        messageCount: {
            kind: 'number',
            allowNull: false,
            typeMessage: 'Invalid messageCount',
            integer: true,
            integerMessage: 'Invalid messageCount',
            min: 0,
            minMessage: 'Invalid messageCount',
            code: 'TRANSFER_007',
        },
        totalBatches: {
            kind: 'number',
            allowNull: false,
            typeMessage: 'Invalid totalBatches',
            integer: true,
            integerMessage: 'Invalid totalBatches',
            min: 0,
            minMessage: 'Invalid totalBatches',
            code: 'TRANSFER_007',
        },
    },
};

export const HISTORY_TRANSFER_ACK_BODY: BodySchema = {
    fields: {
        batchSeq: {
            kind: 'number',
            required: true,
            requiredMessage: 'Invalid batchSeq',
            typeMessage: 'Invalid batchSeq',
            integer: true,
            integerMessage: 'Invalid batchSeq',
            min: 0,
            minMessage: 'Invalid batchSeq',
            code: 'TRANSFER_007',
        },
        success: { kind: 'boolean', typeMessage: 'success must be a boolean' },
    },
};
