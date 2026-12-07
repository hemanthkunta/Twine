/**
 * One field, two channels.
 *
 * The sign-in flow used to take a **phone number** and nothing else, so the
 * only way to get a one-time code was an SMS gateway — and every commercial
 * SMS gateway (Twilio, Vonage) charges per message. That made "let people sign
 * in without a password" a *paid* feature, which is the opposite of what this
 * project wants.
 *
 * A **mailbox** is free: every hosting account has one, every free mailbox
 * provider has an SMTP endpoint, and a self-hosted mail server costs nothing
 * but a disk. So the code route now accepts one identifier that can be either
 * a phone number or an email address, and the server decides which channel it
 * is:
 *
 *  - an address with an `@` is an **email** — the code goes out by SMTP,
 *  - anything else is a **phone number** — the code goes out by SMS.
 *
 * The classification lives here, in one place, because the server, the browser
 * and the phone all have to agree on it: the same string must mean the same
 * channel and the same stored account on every side.
 *
 * Two rules keep the account lookup honest:
 *
 *  - an **email** is canonicalised to lower case. `Alice@Example.com` and
 *    `alice@example.com` are the same mailbox, and they must not become two
 *    accounts.
 *  - a **phone number** is kept exactly as it was typed (trimmed only). The
 *    server has never normalised punctuation or country codes, and inventing a
 *    normalisation here would make a number that is "the same" to a human
 *    silently fail to find its own code.
 */

export type IdentifierChannel = 'sms' | 'email';

export interface ClassifiedIdentifier {
    /** Which channel the code is delivered over. */
    channel: IdentifierChannel;
    /**
     * The canonical value. This is the key the code is stored under **and**
     * the value written to the account row, so the two can never drift.
     */
    value: string;
}

/**
 * A deliberately small email pattern.
 *
 * It is not RFC 5322 — nothing is — but it refuses the mistakes that would
 * make a delivery fail anyway: a missing `@`, a missing domain, a missing
 * dot in the domain, and whitespace.
 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * A phone number as people type it: an optional leading `+`, digits, and the
 * punctuation a phone keypad offers (space, dot, dash, parentheses).
 *
 * The digit count is checked separately, because the punctuation pattern
 * alone would accept `+1-2-3`.
 */
const PHONE_PATTERN = /^\+?[0-9][0-9\s().-]{4,24}$/;

/** The shortest and longest phone number this server accepts. */
const MIN_PHONE_DIGITS = 5;
const MAX_PHONE_DIGITS = 15;

export function isEmailAddress(value: string): boolean {
    return EMAIL_PATTERN.test((value ?? '').trim());
}

/**
 * The canonical form of an email address: trimmed and lower case.
 *
 * The whole address is lower-cased, local part included. That is stricter
 * than RFC 5321 (which says the local part is case-sensitive) and slightly
 * wrong for the rare mailbox that cares — but it is what every mainstream
 * provider does, and the alternative (a case-sensitive local part) would let
 * one mailbox become two accounts.
 */
export function normaliseEmail(value: string): string {
    return (value ?? '').trim().toLowerCase();
}

/**
 * Classify an identifier, or refuse it.
 *
 * The refusal messages are the user's sentences: the caller shows them
 * verbatim, so they must say what is wrong rather than "invalid input".
 */
export function classifyIdentifier(raw: string): ClassifiedIdentifier {
    const trimmed = (raw ?? '').trim();

    if (!trimmed) {
        throw new Error('Enter your phone number or email address');
    }

    if (trimmed.includes('@')) {
        if (!EMAIL_PATTERN.test(trimmed)) {
            throw new Error('That does not look like an email address');
        }
        return { channel: 'email', value: normaliseEmail(trimmed) };
    }

    const digits = trimmed.replace(/\D/g, '');
    if (!PHONE_PATTERN.test(trimmed) || digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS) {
        throw new Error('Enter a valid phone number or email address');
    }

    return { channel: 'sms', value: trimmed };
}

/**
 * The name a fresh account gets from its identifier.
 *
 * An email contributes the part before the `@` — that is what a person wants
 * to see in their own chat list — and a phone number contributes itself.
 */
export function displayNameFor(identifier: ClassifiedIdentifier): string {
    if (identifier.channel === 'email') {
        const local = identifier.value.split('@')[0];
        return local || identifier.value;
    }
    return identifier.value;
}
