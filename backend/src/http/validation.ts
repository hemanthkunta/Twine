/**
 * Declarative request-body validation.
 *
 * Every route used to check its body with its own ad-hoc `if (!field)` test:
 * one per route, each with its own wording, and **none** of them checking a
 * type. A number where a string was expected reached the service, and a
 * service that called `.trim()` on it answered with an internal error message
 * ("params.phoneNumber.trim is not a function") instead of a refusal.
 *
 * This module is the one place where a request body is described. A schema
 * says what a field is, whether it is required, how long it may be and which
 * bounds it must respect; `validateBody` reads that description and answers
 * with the first problem it finds.
 *
 * The wording of a refusal is part of the route's contract — the clients show
 * the server's own words, and some of them branch on the machine-readable
 * `code` — so a schema carries the exact message (and the exact code) for
 * every way a field can be wrong. A schema that does not know a message falls
 * back to a generic one; the routes in `routes.ts` all name their own.
 *
 * Three details keep the old behaviour:
 *
 *  - an `allOf` group reproduces a check that looked at several fields at
 *    once, with the combined wording it used;
 *  - an `alias` lets a field arrive under a legacy name (`phoneNumber` for
 *    `identifier`) without the route having to know about it;
 *  - the fields are checked in the order the schema names them, which is the
 *    order the route used to check them in.
 */

import type { Response } from 'express';

/** The kinds of value a field can hold. */
export type FieldKind = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'any';

/** The ways a field can be wrong. Each one may carry its own error code. */
export type FailureKind =
    | 'required'
    | 'type'
    | 'blank'
    | 'integer'
    | 'min'
    | 'max'
    | 'enum'
    | 'items'
    | 'check';

/** The description of one field of a request body. */
export interface FieldRule {
    /** The kind of value the field holds. `any` accepts whatever arrives. */
    kind?: FieldKind;

    /** The field must be sent. */
    required?: boolean;

    /** The exact wording for a missing required value. */
    requiredMessage?: string;

    /** The exact wording for a value of the wrong kind. */
    typeMessage?: string;

    /** A string that is sent but holds nothing but whitespace. */
    nonBlank?: boolean;

    /** The exact wording for a blank string. */
    blankMessage?: string;

    /** The number must be a whole number. */
    integer?: boolean;

    /** The exact wording for a number that is not a whole number. */
    integerMessage?: string;

    /** The lowest number the field may hold (inclusive). */
    min?: number;

    /** The highest number the field may hold (inclusive). */
    max?: number;

    /** The exact wording for a number below `min`. */
    minMessage?: string;

    /** The exact wording for a number above `max`. */
    maxMessage?: string;

    /** The shortest string the field may hold. */
    minLength?: number;

    /** The longest string the field may hold. */
    maxLength?: number;

    /** The exact wording for a string outside its length bounds. */
    lengthMessage?: string;

    /** The values the field may hold. */
    enum?: readonly (string | number)[];

    /** The exact wording for a value outside the enum. */
    enumMessage?: string;

    /** The fewest entries an array may hold. */
    minItems?: number;

    /** The most entries an array may hold. */
    maxItems?: number;

    /** The exact wording for an array outside its size bounds. */
    itemsMessage?: string;

    /** The description of every entry of an array. */
    items?: FieldRule;

    /** The description of every member of an object. */
    fields?: Record<string, FieldRule>;

    /**
     * A legacy name the field may arrive under.
     *
     * The value is taken from the alias when the field itself was not sent,
     * and it is written back under the field's own name — so the rest of the
     * route sees one key and an older client keeps working. The field wins
     * when both are sent.
     */
    alias?: string;

    /**
     * `null` counts as "not sent" — unless this is `false`, which makes a
     * `null` a wrong kind of value.
     */
    allowNull?: boolean;

    /**
     * A rule of the route's own. It answers with the wording to use when the
     * value is wrong, or `null` when the value is fine.
     */
    check?: (value: unknown) => string | null;

    /** The code carried with every refusal of this field. */
    code?: string;

    /** A code per way of being wrong — used when one field answers with
     *  different codes depending on what is wrong with it. */
    codes?: Partial<Record<FailureKind, string>>;
}

/**
 * "All of these fields must be sent."
 *
 * A route that checked several fields in one `if` answered with one combined
 * message ("phoneNumber, username, displayName, and password are required").
 * The group keeps that wording — and its order — instead of splitting it into
 * one refusal per field.
 */
export interface AllOfRule {
    fields: string[];
    message: string;
    code?: string;
}

/** The description of a whole request body. */
export interface BodySchema {
    /** The fields, in the order they are checked. */
    fields: Record<string, FieldRule>;

    /**
     * Groups of fields of which **all** must be sent.
     *
     * They are checked before the single-field rules, which is the order the
     * old combined `if` used.
     */
    allOf?: AllOfRule[];

    /** The code carried with a refusal that names no field of its own. */
    code?: string;
}

export interface ValidationFailure {
    ok: false;
    /** The field that was wrong (an index or a dotted path for a nested one). */
    field: string;
    /** The wording to answer with. */
    error: string;
    /** The machine-readable code to answer with, when there is one. */
    code?: string;
}

export interface ValidationSuccess {
    ok: true;
    /** The body as it was sent — the extra keys are left alone. */
    body: Record<string, any>;
}

export type ValidationResult = ValidationSuccess | ValidationFailure;

/** One problem found in a value. */
interface FieldFailure {
    path: string;
    message: string;
    kind: FailureKind;
    code?: string;
}

/** The wording a rule falls back to when it does not name one of its own. */
function typeWording(path: string, kind: FieldKind): string {
    const article = kind === 'array' || kind === 'object' ? 'an' : 'a';
    return `${path} must be ${article} ${kind}`;
}

function kindOf(value: unknown): FieldKind {
    if (typeof value === 'string') return 'string';
    if (typeof value === 'number') return 'number';
    if (typeof value === 'boolean') return 'boolean';
    if (Array.isArray(value)) return 'array';
    if (value !== null && typeof value === 'object') return 'object';
    return 'any';
}

/** A value that was not sent at all. */
function isAbsent(value: unknown): boolean {
    return value === undefined || value === null;
}

/**
 * A value that counts as "sent" for a required field or an `allOf` group.
 *
 * An empty string is not sent: the one-time-code routes accept an identifier
 * or the legacy phone number, and an empty identifier is the same as none.
 * The number `0` **is** sent — a field that means a count may legitimately be
 * zero, and the old truthiness check was wrong about that.
 */
function isPresent(value: unknown): boolean {
    return !isAbsent(value) && value !== '';
}

function fail(
    rule: FieldRule,
    kind: FailureKind,
    message: string,
    fallbackCode: string | undefined,
    path: string
): FieldFailure {
    return {
        path,
        message,
        kind,
        code: rule.codes?.[kind] ?? rule.code ?? fallbackCode,
    };
}

/**
 * Check one value against one rule.
 *
 * The order of the checks is the order of the wording: a missing value is
 * reported as missing, a value of the wrong kind as the wrong kind, and only
 * then are the bounds and the route's own rule consulted.
 */
function validateField(
    rule: FieldRule,
    value: unknown,
    path: string,
    fallbackCode?: string
): FieldFailure | null {
    const kind = rule.kind ?? 'any';

    if (rule.required && !isPresent(value)) {
        return fail(
            rule,
            'required',
            rule.requiredMessage ?? `${path} is required`,
            fallbackCode,
            path
        );
    }

    if (isAbsent(value)) {
        // An optional field that was not sent is not a problem — unless the
        // route says that `null` is a wrong kind of value.
        if (value === null && rule.allowNull === false) {
            return fail(
                rule,
                'type',
                rule.typeMessage ?? typeWording(path, kind),
                fallbackCode,
                path
            );
        }
        return null;
    }

    if (kind !== 'any') {
        const actual = kindOf(value);
        const wrongNumber = actual === 'number' && !Number.isFinite(value as number);
        if (actual !== kind || wrongNumber) {
            return fail(
                rule,
                'type',
                rule.typeMessage ?? typeWording(path, kind),
                fallbackCode,
                path
            );
        }
    }

    if (kind === 'string') {
        const text = value as string;
        if (rule.nonBlank && text.trim().length === 0) {
            return fail(
                rule,
                'blank',
                rule.blankMessage ?? rule.requiredMessage ?? `${path} is required`,
                fallbackCode,
                path
            );
        }
        if (rule.minLength !== undefined && text.length < rule.minLength) {
            return fail(
                rule,
                'min',
                rule.lengthMessage ?? rule.minMessage ?? `${path} must be at least ${rule.minLength} characters`,
                fallbackCode,
                path
            );
        }
        if (rule.maxLength !== undefined && text.length > rule.maxLength) {
            return fail(
                rule,
                'max',
                rule.lengthMessage ?? rule.maxMessage ?? `${path} must be at most ${rule.maxLength} characters`,
                fallbackCode,
                path
            );
        }
    }

    if (kind === 'number') {
        const number = value as number;
        if (rule.integer && !Number.isInteger(number)) {
            return fail(
                rule,
                'integer',
                rule.integerMessage ?? `${path} must be an integer`,
                fallbackCode,
                path
            );
        }
        // The route's own rule runs before the bounds, so a route can name the
        // one value it wants to treat differently from the rest.
        if (rule.check) {
            const message = rule.check(number);
            if (message) {
                return fail(rule, 'check', message, fallbackCode, path);
            }
        }
        if (rule.min !== undefined && number < rule.min) {
            return fail(
                rule,
                'min',
                rule.minMessage ?? `${path} must be at least ${rule.min}`,
                fallbackCode,
                path
            );
        }
        if (rule.max !== undefined && number > rule.max) {
            return fail(
                rule,
                'max',
                rule.maxMessage ?? `${path} must be at most ${rule.max}`,
                fallbackCode,
                path
            );
        }
    } else if (rule.check) {
        const message = rule.check(value);
        if (message) {
            return fail(rule, 'check', message, fallbackCode, path);
        }
    }

    if (rule.enum && !rule.enum.includes(value as string | number)) {
        return fail(
            rule,
            'enum',
            rule.enumMessage ?? `${path} must be one of ${rule.enum.join(', ')}`,
            fallbackCode,
            path
        );
    }

    if (kind === 'array') {
        const entries = value as unknown[];
        if (rule.minItems !== undefined && entries.length < rule.minItems) {
            return fail(
                rule,
                'items',
                rule.itemsMessage ?? `${path} must have at least ${rule.minItems} entries`,
                fallbackCode,
                path
            );
        }
        if (rule.maxItems !== undefined && entries.length > rule.maxItems) {
            return fail(
                rule,
                'items',
                rule.itemsMessage ?? `${path} must have at most ${rule.maxItems} entries`,
                fallbackCode,
                path
            );
        }
        if (rule.items) {
            for (let index = 0; index < entries.length; index += 1) {
                const failure = validateField(
                    rule.items,
                    entries[index],
                    `${path}[${index}]`,
                    rule.items.code ?? rule.code ?? fallbackCode
                );
                if (failure) return failure;
            }
        }
    }

    if (kind === 'object' && rule.fields) {
        const members = value as Record<string, unknown>;
        for (const [name, member] of Object.entries(rule.fields)) {
            const failure = validateField(
                member,
                members[name],
                `${path}.${name}`,
                member.code ?? rule.code ?? fallbackCode
            );
            if (failure) return failure;
        }
    }

    return null;
}

/**
 * Check a request body against a schema.
 *
 * The first problem wins — the fields are checked in the order the schema
 * names them, which is the order the route used to check them in.
 */
export function validateBody(schema: BodySchema, raw: unknown): ValidationResult {
    // A copy: resolving a legacy alias writes the value back under the
    // field's own name, and the request's own body must not be touched.
    const body: Record<string, any> =
        raw !== null && typeof raw === 'object' && !Array.isArray(raw)
            ? { ...(raw as Record<string, any>) }
            : {};

    // A field may arrive under a legacy name. The value is taken from the
    // alias when the field itself was not sent, and it is written back under
    // the field's own name so the rest of the route sees one key.
    for (const [name, rule] of Object.entries(schema.fields)) {
        if (!rule.alias) continue;
        if (!isAbsent(body[name]) || isAbsent(body[rule.alias])) continue;
        body[name] = body[rule.alias];
    }

    // The combined presence checks come first: they were one `if` in front of
    // the per-field rules, and their wording named several fields at once.
    for (const group of schema.allOf ?? []) {
        if (!group.fields.every((name) => isPresent(body[name]))) {
            return {
                ok: false,
                field: group.fields.join('|'),
                error: group.message,
                code: group.code ?? schema.code,
            };
        }
    }

    for (const [name, rule] of Object.entries(schema.fields)) {
        const failure = validateField(rule, body[name], name, schema.code);
        if (failure) {
            return {
                ok: false,
                field: failure.path,
                error: failure.message,
                code: failure.code,
            };
        }
    }

    return { ok: true, body };
}

/**
 * Read a request body against a schema and answer the refusal itself.
 *
 * The helper is what the routes use: it validates the body, and when the body
 * is wrong it answers `400` with the wording and the code the schema named —
 * and returns `null`, so the route can stop there:
 *
 * ```ts
 * const body = readBody(res, REGISTER_BODY, req.body);
 * if (!body) return;
 * ```
 *
 * A route that never named a code gets no code: the answer carries the
 * `error` alone, exactly as it did before the schema existed. A route that
 * named one keeps it, so a client that branches on the code still works.
 */
export function readBody(
    res: Response,
    schema: BodySchema,
    raw: unknown
): Record<string, any> | null {
    const result = validateBody(schema, raw);

    if (result.ok) {
        return result.body;
    }

    const payload: { error: string; code?: string } = { error: result.error };
    if (result.code !== undefined) {
        payload.code = result.code;
    }
    res.status(400).json(payload);
    return null;
}
