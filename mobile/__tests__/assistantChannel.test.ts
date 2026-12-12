import { describe, expect, it } from '@jest/globals';
import {
  AI_BOT_USER_ID,
  assistantPrompt,
  isAssistantTrigger,
  planAssistantRoute,
} from '../src/services/assistantChannel';
import E2EEService from '../src/services/e2ee';
import type { Chat } from '../src/types';

/**
 * The phone's half of the assistant's channel.
 *
 * The assistant (Aether AI) is a **service account**: no device, no
 * password, no key material on any client. There is nobody on the other end
 * to hold a private key, so a conversation with it cannot be sealed — and a
 * sealed question would never be answered, because the assistant's answers
 * are produced *by the server* and it can only read what the server can see.
 *
 * A question asked in a sealed conversation is therefore **routed** to the
 * assistant's own conversation: the sealed conversation never receives the
 * plaintext — not even the question — and the assistant answers there,
 * honestly saying that it cannot read the conversation the question came
 * from.
 *
 * The rule that decides all of this is the trigger rule. It used to live in
 * one place only (the websocket handler) and only matched text that
 * **started** with `@ai`, so the "Ask Aether AI" button — which inserts
 * `🤖 @ai …` — inserted a marker nothing answered. These checks pin the
 * rule the phone and the browser share with the server.
 */

describe('the assistant trigger', () => {
  it('recognises a bare trigger', () => {
    expect(isAssistantTrigger('@ai')).toBe(true);
  });

  it('recognises a trigger with a question', () => {
    expect(isAssistantTrigger('@ai summarize this thread')).toBe(true);
  });

  it('recognises the robot emoji the button inserts', () => {
    // The "Ask Aether AI" button inserts exactly this. The old rule
    // (`startsWith('@ai')`) never matched it, so the button inserted a
    // marker nothing answered.
    expect(isAssistantTrigger('🤖 @ai summarize this thread')).toBe(true);
  });

  it('does not care about the case', () => {
    expect(isAssistantTrigger('@AI summarize')).toBe(true);
    expect(isAssistantTrigger('@Ai summarize')).toBe(true);
  });

  it('ignores a trigger in the middle of a sentence', () => {
    // A trigger is a command, not a word. "Ask @ai about this" is a
    // message to a person.
    expect(isAssistantTrigger('ask @ai about this')).toBe(false);
  });

  it('ignores a word that merely begins with the trigger', () => {
    expect(isAssistantTrigger('@aider would help')).toBe(false);
  });

  it('ignores an ordinary message', () => {
    expect(isAssistantTrigger('the deploy plan is ready')).toBe(false);
    expect(isAssistantTrigger('')).toBe(false);
  });
});

describe('the question inside the trigger', () => {
  it('removes the trigger', () => {
    expect(assistantPrompt('@ai summarize this thread')).toBe(
      'summarize this thread',
    );
  });

  it('removes the robot emoji and the trigger together', () => {
    expect(assistantPrompt('🤖 @ai summarize this thread')).toBe(
      'summarize this thread',
    );
  });

  it('leaves an empty question empty', () => {
    // "@ai" on its own asks the assistant what it can do. The caller
    // decides what to do with an empty remainder.
    expect(assistantPrompt('@ai')).toBe('');
    expect(assistantPrompt('🤖 @ai')).toBe('');
  });

  it('trims the whitespace around the question', () => {
    expect(assistantPrompt('@ai   summarize this thread  ')).toBe(
      'summarize this thread',
    );
  });
});

describe('routing a question to the assistant', () => {
  it('routes a question asked in a sealed conversation', () => {
    // The sealed body never reaches the server — not the trigger and not
    // the question — so the trigger cannot fire where it was asked.
    const plan = planAssistantRoute({
      text: '@ai summarize this thread',
      bodyWillBeSealed: true,
    });
    expect(plan).not.toBeNull();
  });

  it('carries the question without the trigger', () => {
    const plan = planAssistantRoute({
      text: '🤖 @ai summarize this thread',
      bodyWillBeSealed: true,
    });
    expect(plan?.prompt).toBe('summarize this thread');
  });

  it('does not route a question the server can read', () => {
    // The trigger reaches the server in the clear, so the assistant
    // answers in the conversation it was asked in. Routing it elsewhere
    // would take the question away from the people who were talking.
    const plan = planAssistantRoute({
      text: '@ai summarize this thread',
      bodyWillBeSealed: false,
    });
    expect(plan).toBeNull();
  });

  it('does not route a question asked in the assistant conversation itself', () => {
    const plan = planAssistantRoute({
      text: '@ai summarize this thread',
      bodyWillBeSealed: true,
      alreadyWithAssistant: true,
    });
    expect(plan).toBeNull();
  });

  it('does not route an ordinary message', () => {
    const plan = planAssistantRoute({
      text: 'the deploy plan is ready',
      bodyWillBeSealed: true,
    });
    expect(plan).toBeNull();
  });

  it('does not route an empty message', () => {
    const plan = planAssistantRoute({
      text: '',
      bodyWillBeSealed: true,
    });
    expect(plan).toBeNull();
  });

  it('keeps the original text when the question is empty', () => {
    // A bare "@ai" asks the assistant what it can do. The routed
    // message must still say something, so the whole text travels.
    const plan = planAssistantRoute({
      text: '@ai',
      bodyWillBeSealed: true,
    });
    expect(plan?.prompt).toBe('@ai');
  });
});

describe('the assistant account', () => {
  it('is the account the server answers as', () => {
    // The backend's `AI_BOT_USER_ID` and the clients' must be the same
    // string: a routed question is addressed to this account.
    expect(AI_BOT_USER_ID).toBe('usr_ai_bot');
  });

  it('has a conversation that is not sealed', () => {
    // The assistant holds no key material on any client, so a sealed
    // message to it could never be opened — and its answers are produced
    // by the server, which has to read the conversation to answer at all.
    const assistantChat = {
      id: 'chat_alice_bot_1',
      type: 'DIRECT',
      peer_user: {
        id: AI_BOT_USER_ID,
        username: 'aether_ai',
        display_name: 'Aether AI',
        is_bot: true,
      },
      is_e2ee: false,
    } as unknown as Chat;
    expect(E2EEService.isSealable(assistantChat)).toBe(false);
  });

  it('still seals a conversation with a person', () => {
    // The bot is the only account excluded: a conversation with a human
    // is encrypted exactly as it was before.
    const humanChat = {
      id: 'chat_alice_bob_101',
      type: 'DIRECT',
      peer_user: {
        id: 'usr_bob_002',
        username: 'bob',
        display_name: 'Bob',
      },
    } as unknown as Chat;
    expect(E2EEService.isSealable(humanChat)).toBe(true);
  });
});
