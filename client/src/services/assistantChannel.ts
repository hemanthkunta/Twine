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
 * The assistant answers such a question honestly: it says that it cannot
 * read the conversation the question came from. It never invents a summary
 * of a thread it has never seen.
 */

/** The account the assistant answers as. */
export const AI_BOT_USER_ID = 'usr_ai_bot';

/**
 * The trigger, recognised the same way everywhere.
 *
 * The trigger used to be recognised in one place only — the websocket
 * handler — and only when the text **started** with `@ai`. Both clients'
 * "Ask Aether AI" button inserted `🤖 @ai …`, which that test never
 * matched, so the button inserted a marker nothing answered. An optional
 * leading robot emoji is part of the trigger now.
 *
 * The backend recognises the same rule (`backend/src/services/ai.service.ts`).
 * The two are kept in step by a contract test.
 */
const ASSISTANT_TRIGGER = /^\s*(?:🤖\s*)?@ai\b/i;
const ASSISTANT_TRIGGER_PREFIX = /^\s*(?:🤖\s*)?@ai\s*/i;

/** Whether this text asks the assistant for something. */
export function isAssistantTrigger(text: string): boolean {
    return ASSISTANT_TRIGGER.test(text ?? '');
}

/**
 * The question inside a trigger.
 *
 * The trigger itself is removed: the assistant is asked a question, not
 * shown a command. An empty remainder is still a question ("@ai" on its
 * own asks the assistant what it can do).
 */
export function assistantPrompt(text: string): string {
    return (text ?? '').replace(ASSISTANT_TRIGGER_PREFIX, '').trim();
}

export interface AssistantRoutePlan {
    /** The question to ask, with the trigger removed. */
    prompt: string;
}

export interface AssistantRouteOptions {
    /** What the user wrote. */
    text: string;
    /**
     * Whether the body will travel as ciphertext.
     *
     * When it does, the server never sees the text — not the trigger and
     * not the question — so the trigger cannot fire **here**. The question
     * is then routed to the assistant's own conversation, where the server
     * can read it.
     *
     * When the body travels in the clear, the trigger reaches the server
     * and the assistant answers in the conversation it was asked in. Routing
     * it elsewhere would take the question away from the people who were
     * talking.
     */
    bodyWillBeSealed: boolean;
    /** Whether the conversation already *is* the assistant's own. */
    alreadyWithAssistant?: boolean;
}

/**
 * Whether this question has to be routed to the assistant's conversation.
 *
 * @returns the plan, or `null` when the question stays where it was asked.
 */
export function planAssistantRoute(options: AssistantRouteOptions): AssistantRoutePlan | null {
    const { text, bodyWillBeSealed, alreadyWithAssistant } = options;
    if (!text || !bodyWillBeSealed || alreadyWithAssistant) return null;
    if (!isAssistantTrigger(text)) return null;
    return { prompt: assistantPrompt(text) || text };
}
