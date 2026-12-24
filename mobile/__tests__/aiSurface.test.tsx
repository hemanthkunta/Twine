import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { ActionSheetIOS, Alert } from 'react-native';
import api from '../src/services/api';
import AIService, { AI_ERROR_CODES } from '../src/services/ai.service';
import AIAssistantBar from '../src/components/AIAssistantBar';
import AISummarySheet from '../src/components/AISummarySheet';
import AIModerationSheet from '../src/components/AIModerationSheet';
import AITranslateSheet from '../src/components/AITranslateSheet';
import AITopicBar from '../src/components/AITopicBar';
import MessageInput from '../src/components/MessageInput';
import SearchScreen from '../src/components/SearchScreen';
import ChatScreen from '../src/screens/ChatScreen';
import { useApp } from '../src/context/AppContext';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { Chat, Message } from '../src/types';

/**
 * The phone's AI surface.
 *
 * The backend already served eight AI routes and the browser already used six
 * of them. The phone used **none** — the whole surface was missing here, which
 * is how the phone came to be the only client that could not summarise a
 * conversation, could not run the content classifier, could not ask for a
 * translation, could not search by meaning and could not get a quick reply.
 *
 * The phone also found three things the shared server code got wrong:
 *
 *  - the **quick reply was appended** to whatever the user had already typed,
 *    so the composer ended up holding two sentences welded together;
 *  - the **translate sheet opened empty**, although its own text promised that
 *    "the line above is the server's own answer";
 *  - both clients **misdescribed the moderation sensitivities** — "Spam +
 *    Toxicity" and "Zero links" are not what the server does.
 *
 * These checks drive the real service and the real components against the
 * fake server, so the request building, the error mapping (`ApiError` with
 * status and code) and the response parsing are all exercised for real.
 */

jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/** A direct conversation with a peer — the phone can seal it. */
const DIRECT: Chat = {
  id: 'chat_alice_bob_101',
  type: 'DIRECT',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
  peer_user: { id: BOB, username: 'bob', display_name: 'Bob Vance' },
} as unknown as Chat;

/** The account's own conversation — nothing in it is encrypted. */
const SAVED: Chat = {
  id: 'chat_saved_1',
  type: 'DIRECT',
  is_e2ee: false,
  is_saved_messages: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
} as unknown as Chat;

/** A group — the phone can seal it, and it has topics. */
const GROUP: Chat = {
  id: 'chat_group_1',
  type: 'GROUP',
  title: 'Team',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
} as unknown as Chat;

/**
 * The assistant's own conversation.
 *
 * The assistant is a service account: no device, no key material on any
 * client, so its conversation is spoken in the clear. A question asked in a
 * sealed conversation is routed here, because the server can only answer
 * what it can read.
 */
const ASSISTANT_CHAT: Chat = {
  id: 'chat_alice_bot_1',
  type: 'DIRECT',
  is_e2ee: false,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
  peer_user: {
    id: 'usr_ai_bot',
    username: 'aether_ai',
    display_name: 'Aether AI',
    is_bot: true,
  },
} as unknown as Chat;

function message(overrides: Record<string, unknown> = {}): Message {
  return {
    id: 'msg_1',
    chat_id: DIRECT.id,
    sender_id: ALICE,
    type: 'TEXT',
    content_text: 'The deploy plan is ready',
    is_edited: false,
    is_deleted: false,
    status: 'SENT',
    created_at: '2026-12-04T10:00:00.000Z',
    updated_at: '2026-12-04T10:00:00.000Z',
    sender: { id: ALICE, username: 'alice', display_name: 'Alice' },
    ...overrides,
  } as unknown as Message;
}

describe('mobile AI service contract', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  it('reads the quick replies and the reason from the server answer', async () => {
    server.reply('GET', `/ai/smart-replies/${DIRECT.id}`, 200, {
      replies: ['Sounds good', 'On it'],
      reason: 'available',
    });

    const answer = await AIService.getSmartReplies(DIRECT.id);

    expect(answer.replies).toEqual(['Sounds good', 'On it']);
    expect(answer.reason).toBe('available');
    expect(server.requestsFor('GET', `/ai/smart-replies/${DIRECT.id}`)).toHaveLength(1);
  });

  it('still reads a legacy bare-array answer, but claims no reason', async () => {
    // The route used to answer a bare array. Such an answer carries no
    // reason, so the phone must not make one up — it says nothing about why
    // the list is empty.
    server.reply('GET', `/ai/smart-replies/${DIRECT.id}`, 200, ['Sounds good']);

    const answer = await AIService.getSmartReplies(DIRECT.id);

    expect(answer.replies).toEqual(['Sounds good']);
    expect(answer.reason).toBe('unknown');
  });

  it('treats an empty quick-reply list as an honest answer', async () => {
    server.reply('GET', `/ai/smart-replies/${DIRECT.id}`, 200, {
      replies: [],
      reason: 'own_message',
    });

    const answer = await AIService.getSmartReplies(DIRECT.id);

    expect(answer.replies).toEqual([]);
    expect(answer.reason).toBe('own_message');
  });

  it('refuses a quick-reply answer that is not a list', async () => {
    server.reply('GET', `/ai/smart-replies/${DIRECT.id}`, 200, { nope: true });

    await expect(AIService.getSmartReplies(DIRECT.id)).rejects.toMatchObject({
      code: AI_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('summarises a conversation through the member route', async () => {
    server.reply('POST', '/ai/summarize', 200, {
      summary: 'Three readable messages about the pipeline.',
      keyPoints: ['Alice Walker: deploy the pipeline'],
      actionItems: [],
      sentiment: 'neutral',
    });

    const summary = await AIService.summarizeChat(DIRECT.id);

    expect(summary.summary).toMatch(/pipeline/);
    expect(summary.keyPoints).toHaveLength(1);
    expect(server.requestsFor('POST', '/ai/summarize')[0].body).toEqual({
      chatId: DIRECT.id,
    });
  });

  it('refuses a summary answer that is missing its parts', async () => {
    server.reply('POST', '/ai/summarize', 200, { summary: 'only a sentence' });

    await expect(AIService.summarizeChat(DIRECT.id)).rejects.toMatchObject({
      code: AI_ERROR_CODES.RESPONSE_INVALID,
    });
  });

  it('refuses a blank translation before it reaches the server', async () => {
    await expect(AIService.translateMessage('   ', 'es')).rejects.toMatchObject({
      code: AI_ERROR_CODES.REQUEST_INVALID,
    });
    // Nothing was sent: there was nothing to ask about.
    expect(server.requests).toHaveLength(0);
  });

  it('asks the server to label the text in the chosen language', async () => {
    server.reply('POST', '/ai/translate', 200, {
      original: 'Hello',
      translated: '🇪🇸 [ES] Hello',
      targetLang: 'es',
    });

    const answer = await AIService.translateMessage('Hello', 'es');

    expect(answer.translated).toBe('🇪🇸 [ES] Hello');
    expect(server.requestsFor('POST', '/ai/translate')[0].body).toEqual({
      text: 'Hello',
      targetLang: 'es',
    });
  });

  it('searches by meaning across the account and inside one conversation', async () => {
    server.reply('POST', '/ai/semantic-search', 200, {
      results: [
        {
          message: message(),
          score: 0.99,
          matchReason: 'Exact phrase match',
        },
      ],
    });

    const hits = await AIService.semanticSearch('call', DIRECT.id);

    expect(hits).toHaveLength(1);
    expect(hits[0].score).toBeCloseTo(0.99);
    expect(hits[0].matchReason).toMatch(/Exact phrase/);
    expect(server.requestsFor('POST', '/ai/semantic-search')[0].body).toEqual({
      query: 'call',
      chatId: DIRECT.id,
    });

    await AIService.semanticSearch('call');
    expect(server.requestsFor('POST', '/ai/semantic-search')[1].body).toEqual({
      query: 'call',
    });
  });

  it('runs the classifier with the chosen sensitivity', async () => {
    server.reply('POST', '/ai/moderate', 200, {
      flagged: true,
      reason: 'Phishing lure',
      action: 'DELETE',
      category: 'PHISHING',
    });

    const verdict = await AIService.moderateContent('Click here to win a prize', 'LOW');

    expect(verdict.flagged).toBe(true);
    expect(verdict.action).toBe('DELETE');
    expect(server.requestsFor('POST', '/ai/moderate')[0].body).toEqual({
      text: 'Click here to win a prize',
      sensitivity: 'LOW',
    });
  });

  it('asks for the topics of a group with its title', async () => {
    server.reply('POST', '/ai/suggest-topics', 200, {
      suggestedTopics: ['#Pipeline'],
      activitySummary: '3 readable messages',
    });

    const topics = await AIService.suggestGroupTopics(GROUP.id, GROUP.title);

    expect(topics.suggestedTopics).toEqual(['#Pipeline']);
    expect(server.requestsFor('POST', '/ai/suggest-topics')[0].body).toEqual({
      chatId: GROUP.id,
      chatTitle: GROUP.title,
    });
  });
});

describe('mobile AI components', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
  });

  // The first assistant bar render includes lazy native component loading in Jest.
  it('shows exactly the quick replies the server sent', async () => {
    const onSelectReply = jest.fn();
    const onOpenSummary = jest.fn();

    const screen = await render(
      <AIAssistantBar
        smartReplies={['Sounds good', 'On it']}
        onSelectReply={onSelectReply}
        onOpenSummary={onOpenSummary}
      />,
    );

    expect(screen.getByTestId('ai-smart-reply-0')).toHaveTextContent('Sounds good');
    expect(screen.getByTestId('ai-smart-reply-1')).toHaveTextContent('On it');
    expect(screen.queryByTestId('ai-no-replies')).toBeNull();

    await fireEvent.press(screen.getByTestId('ai-smart-reply-0'));
    expect(onSelectReply).toHaveBeenCalledWith('Sounds good');

    await fireEvent.press(screen.getByTestId('ai-open-summary'));
    expect(onOpenSummary).toHaveBeenCalled();
  }, 15000);

  it('says there is nothing to suggest instead of inventing a reply', async () => {
    const screen = await render(
      <AIAssistantBar
        smartReplies={[]}
        onSelectReply={jest.fn()}
        onOpenSummary={jest.fn()}
      />,
    );

    // Without a reason from the server the bar claims **nothing**: it does
    // not say "the server cannot read this conversation", because the phone
    // cannot know that — a chat the phone seals can still hold an older
    // plaintext history the server reads perfectly well.
    expect(screen.getByTestId('ai-no-replies')).toHaveTextContent(
      /no suggestions for now/i,
    );
    expect(screen.getByTestId('ai-no-replies')).not.toHaveTextContent(
      /cannot read this conversation/,
    );
    expect(screen.queryByTestId('ai-smart-reply-0')).toBeNull();
  });

  it('explains an empty suggestion list with the reason the server gave', async () => {
    const cases: { reason: string; caption: RegExp }[] = [
      {
        reason: 'unreadable',
        caption: /the server cannot read this conversation/,
      },
      { reason: 'own_message', caption: /the last message is yours/ },
      { reason: 'no_human_message', caption: /nobody has said anything yet/ },
      { reason: 'no_messages', caption: /there is nothing here yet/ },
    ];

    for (const { reason, caption } of cases) {
      const screen = await render(
        <AIAssistantBar
          smartReplies={[]}
          onSelectReply={jest.fn()}
          onOpenSummary={jest.fn()}
          reason={reason as never}
        />,
      );

      expect(screen.getByTestId('ai-no-replies')).toHaveTextContent(caption);

      // Only the `unreadable` case may claim the server cannot read the
      // conversation. Every other case is a different truth, and the old
      // blanket claim was the falsehood this suite is about.
      if (reason !== 'unreadable') {
        expect(screen.getByTestId('ai-no-replies')).not.toHaveTextContent(
          /cannot read this conversation/,
        );
      }
    }
  });

  it('shows private excerpts without asking the server', async () => {
    const local = {summary:'Latest · Offline',keyPoints:['Offline'],actionItems:[],replies:[]};
    const view = await render(<AISummarySheet visible chatId="private" local={local} onClose={jest.fn()} />);
    expect(view.getByTestId('ai-summary-text')).toHaveTextContent(/Latest · Offline/);
    expect(server.requests).toHaveLength(0);
  });

  it("shows the server's own summary and the note about encrypted chats", async () => {
    server.reply('POST', '/ai/summarize', 200, {
      summary: 'Three readable messages about the pipeline.',
      keyPoints: ['Alice Walker: deploy the pipeline'],
      actionItems: ['Deploy the pipeline'],
      sentiment: 'neutral',
    });

    const screen = await render(
      <AISummarySheet visible chatId={DIRECT.id} chatTitle="Bob Vance" onClose={jest.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ai-summary-text')).toHaveTextContent(/pipeline/);
    });

    expect(screen.getByTestId('ai-summary-note')).toHaveTextContent(
      /end-to-end encrypted chat the server never sees the text/,
    );
    expect(screen.getByTestId('ai-summary-sentiment')).toHaveTextContent('neutral');
  });

  it('shows the summary the server sends for a conversation it cannot read', async () => {
    server.reply('POST', '/ai/summarize', 200, {
      summary: 'The server cannot read this conversation.',
      keyPoints: [],
      actionItems: [],
      sentiment: 'neutral',
    });

    const screen = await render(
      <AISummarySheet visible chatId={DIRECT.id} onClose={jest.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ai-summary-text')).toHaveTextContent(
        /cannot read this conversation/,
      );
    });
    expect(screen.getByTestId('ai-summary-no-key-points')).toBeTruthy();
    expect(screen.getByTestId('ai-summary-no-action-items')).toBeTruthy();
  });

  it('describes the moderation sensitivities the way the server behaves', async () => {
    const screen = await render(
      <AIModerationSheet visible chatTitle="Bob Vance" onClose={jest.fn()} />,
    );

    // The sheet says what it is not: no bot, no automatic deletion, no log.
    expect(screen.getByTestId('ai-moderation-disclosure')).toHaveTextContent(
      /Nothing here runs automatically/,
    );
    expect(screen.getByTestId('ai-moderation-disclosure')).toHaveTextContent(
      /does not delete\s+messages/,
    );

    // The three levels say what they actually do.
    expect(screen.getByTestId('ai-moderation-sensitivity-LOW')).toHaveTextContent(
      /Phishing only/,
    );
    expect(screen.getByTestId('ai-moderation-sensitivity-MEDIUM')).toHaveTextContent(
      /Phishing \+ toxic language/,
    );
    expect(screen.getByTestId('ai-moderation-sensitivity-STRICT')).toHaveTextContent(
      /Every link, strict tone/,
    );
    // The old wording claimed the server looked for spam at MEDIUM and
    // rejected every link at STRICT. It does neither.
    expect(screen.queryByText(/Spam \+ Toxicity/)).toBeNull();
    expect(screen.queryByText(/Zero links/)).toBeNull();
  });

  it('runs the classifier on the typed text and shows its verdict', async () => {
    server.reply('POST', '/ai/moderate', 200, {
      flagged: true,
      reason: 'Phishing lure: a prize claim with a link.',
      action: 'DELETE',
      category: 'PHISHING',
    });

    const screen = await render(
      <AIModerationSheet visible chatTitle="Bob Vance" onClose={jest.fn()} />,
    );

    await fireEvent.changeText(
      screen.getByTestId('ai-moderation-text'),
      'Click here to win a free prize',
    );
    await fireEvent.press(screen.getByTestId('ai-moderation-run'));

    await waitFor(() => {
      expect(screen.getByTestId('ai-moderation-result')).toBeTruthy();
    });

    expect(server.requestsFor('POST', '/ai/moderate')[0].body).toEqual({
      text: 'Click here to win a free prize',
      sensitivity: 'MEDIUM',
    });
    expect(screen.getByTestId('ai-moderation-action')).toHaveTextContent(/DELETE/);
  });

  it('opens the translate sheet with an answer instead of an empty card', async () => {
    server.reply('POST', '/ai/translate', 200, {
      original: 'Hello',
      translated: '🇪🇸 [ES] Hello',
      targetLang: 'es',
    });

    const screen = await render(
      <AITranslateSheet visible text="Hello" onClose={jest.fn()} />,
    );

    // The sheet's own promise is that the line above is the server's answer.
    await waitFor(() => {
      expect(screen.getByTestId('ai-translate-result')).toBeTruthy();
    });
    expect(screen.getByTestId('ai-translate-result')).toHaveTextContent(/🇪🇸 \[ES\] Hello/);
    expect(server.requestsFor('POST', '/ai/translate')).toHaveLength(1);
    expect(server.requestsFor('POST', '/ai/translate')[0].body).toEqual({
      text: 'Hello',
      targetLang: 'es',
    });
  });

  it('asks again when the user picks another language', async () => {
    server.reply('POST', '/ai/translate', 200, {
      original: 'Hello',
      translated: '🇪🇸 [ES] Hello',
      targetLang: 'es',
    });

    const screen = await render(
      <AITranslateSheet visible text="Hello" onClose={jest.fn()} />,
    );

    await waitFor(() => {
      expect(server.requestsFor('POST', '/ai/translate')).toHaveLength(1);
    });

    server.reply('POST', '/ai/translate', 200, {
      original: 'Hello',
      translated: '🇫🇷 [FR] Hello',
      targetLang: 'fr',
    });

    await fireEvent.press(screen.getByTestId('ai-translate-lang-fr'));

    await waitFor(() => {
      expect(screen.getByTestId('ai-translate-result')).toHaveTextContent(
        /🇫🇷 \[FR\] Hello/,
      );
    });
    expect(server.requestsFor('POST', '/ai/translate')[1].body).toEqual({
      text: 'Hello',
      targetLang: 'fr',
    });
  });

  it('shows the topics the server derived and nothing else', async () => {
    server.reply('POST', '/ai/suggest-topics', 200, {
      suggestedTopics: ['#Pipeline', '#Deploy'],
      activitySummary: '3 readable messages',
    });

    const onSelectTopic = jest.fn();
    const screen = await render(
      <AITopicBar
        visible
        chatId={GROUP.id}
        chatTitle={GROUP.title}
        onSelectTopic={onSelectTopic}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ai-topic-#Pipeline')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('ai-topic-#Pipeline'));
    expect(onSelectTopic).toHaveBeenCalledWith('#Pipeline');
  });

  it('hides the topic bar when the server has no topic to offer', async () => {
    server.reply('POST', '/ai/suggest-topics', 200, {
      suggestedTopics: [],
      activitySummary: '',
    });

    const screen = await render(
      <AITopicBar visible chatId={GROUP.id} chatTitle={GROUP.title} />,
    );

    await waitFor(() => {
      expect(server.requestsFor('POST', '/ai/suggest-topics')).toHaveLength(1);
    });
    expect(screen.queryByTestId('ai-topic-bar')).toBeNull();
  });

  it('searches by meaning in the semantic mode and says why a row matched', async () => {
    server.reply('POST', '/ai/semantic-search', 200, {
      results: [
        {
          message: message(),
          score: 0.99,
          matchReason: 'Match 99% — Exact phrase match • Matched concept: "call" (webrtc)',
        },
      ],
    });

    const screen = await render(<SearchScreen scopeChatId={DIRECT.id} />);

    await fireEvent.press(screen.getByTestId('search-mode-semantic'));
    await fireEvent.changeText(screen.getByTestId('search-input'), 'call');

    await waitFor(() => {
      expect(screen.getByTestId('search-result-msg_1')).toBeTruthy();
    });

    expect(screen.getByTestId('search-match-reason-msg_1')).toHaveTextContent(/Match 99%/);
    expect(server.requestsFor('POST', '/ai/semantic-search')[0].body).toEqual({
      query: 'call',
      chatId: DIRECT.id,
    });
  });
});

describe('mobile AI composer semantics', () => {
  beforeEach(() => {
    api.setToken('token-1');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('replaces the composer with a whole message', async () => {
    const onSend = jest.fn(async () => true);
    const screen = await render(<MessageInput onSend={onSend} />);

    await fireEvent.changeText(screen.getByTestId('message-input'), 'half a sentence');
    await screen.rerender(
      <MessageInput
        onSend={onSend}
        composerInsert={{ value: 'Sounds good', nonce: 1, mode: 'replace' }}
      />,
    );

    expect(screen.getByTestId('message-input').props.value).toBe('Sounds good');
  });

  it('appends a fragment to what the user is writing', async () => {
    const onSend = jest.fn(async () => true);
    const screen = await render(<MessageInput onSend={onSend} />);

    await fireEvent.changeText(screen.getByTestId('message-input'), 'half a sentence');
    await screen.rerender(
      <MessageInput
        onSend={onSend}
        composerInsert={{ value: '#Pipeline', nonce: 1, mode: 'append' }}
      />,
    );

    expect(screen.getByTestId('message-input').props.value).toBe(
      'half a sentence #Pipeline',
    );
  });

  it('inserts the same words twice when the parent asks twice', async () => {
    const onSend = jest.fn(async () => true);
    const screen = await render(<MessageInput onSend={onSend} />);

    await screen.rerender(
      <MessageInput
        onSend={onSend}
        composerInsert={{ value: 'Sounds good', nonce: 1, mode: 'replace' }}
      />,
    );
    expect(screen.getByTestId('message-input').props.value).toBe('Sounds good');

    await screen.rerender(
      <MessageInput
        onSend={onSend}
        composerInsert={{ value: 'Sounds good', nonce: 2, mode: 'replace' }}
      />,
    );
    expect(screen.getByTestId('message-input').props.value).toBe('Sounds good');
  });
});

describe('mobile AI in the conversation', () => {
  let server: FakeServer;

  const context = {
    state: {
      user: { id: ALICE, username: 'alice', display_name: 'Alice' },
      messages: { [DIRECT.id]: [message()] },
      chats: [],
      typingUsers: {},
      onlineUsers: new Set<string>(),
      e2eeDeviceId: 0,
      e2eeError: null,
      sendError: null,
      wsError: null,
      authError: null,
      blockedUserIds: [],
      /** A failed load is reported per chat; none failed here. */
      messageErrors: {},
      chatsError: null,
    },
    dispatch: jest.fn(),
    loadMessages: jest.fn(async (_chatId: string) => {}),
    loadOlderMessages: jest.fn(async (_chatId: string) => {}),
    hasOlderMessages: jest.fn((_chatId: string) => false),
    loadingOlderMessages: jest.fn((_chatId: string) => false),
    markRead: jest.fn(async (_chatId: string) => {}),
    sendMessage: jest.fn(async () => true),
    /**
     * The routed question: it leaves the sealed conversation and travels
     * to the assistant's own conversation.
     */
    routeAssistantQuestion: jest.fn(async (_sourceChatId: string, _prompt: string) => ASSISTANT_CHAT),
    sendMediaMessage: jest.fn(async () => {}),
    sendVoiceNote: jest.fn(async () => {}),
    sendTyping: jest.fn(),
    clearE2eeError: jest.fn(),
    clearWsError: jest.fn(),
    reactToMessage: jest.fn(),
    editMessage: jest.fn(),
    deleteMessage: jest.fn(),
    pinMessage: jest.fn(),
    blockUser: jest.fn(async () => {}),
  };

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('puts a quick reply in the composer instead of sending it', async () => {
    server.reply('GET', `/ai/smart-replies/${DIRECT.id}`, 200, {
      replies: ['Sounds good'],
      reason: 'available',
    });

    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('ai-smart-reply-0')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('ai-smart-reply-0'));

    await waitFor(() => {
      expect(screen.getByTestId('message-input').props.value).toBe('Sounds good');
    });

    // The suggestion was not sent: the user reads it before it goes out.
    expect(context.sendMessage).not.toHaveBeenCalled();
  });

  it('replaces the half-written sentence with the quick reply', async () => {
    server.reply('GET', `/ai/smart-replies/${DIRECT.id}`, 200, {
      replies: ['Sounds good'],
      reason: 'available',
    });

    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('ai-smart-reply-0')).toBeTruthy();
    });

    await fireEvent.changeText(screen.getByTestId('message-input'), 'half a sentence');
    await fireEvent.press(screen.getByTestId('ai-smart-reply-0'));

    await waitFor(() => {
      expect(screen.getByTestId('message-input').props.value).toBe('Sounds good');
    });
  });

  it('routes the @ai question out of an encrypted conversation', async () => {
    // The server never sees a sealed body, so a trigger typed in a sealed
    // conversation would never reach it — the old behaviour put a marker
    // in the composer that nothing answered, and the phone refused with an
    // alert. Now the question is **routed** to the assistant's own
    // conversation: the sealed conversation receives nothing at all — not
    // even the question — and the reader is taken to the answer.
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const sheetSpy = jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation(() => {});
    const onOpenAssistantChat = jest.fn();

    const screen = await render(
      <ChatScreen
        chat={DIRECT}
        onBack={jest.fn()}
        onOpenAssistantChat={onOpenAssistantChat}
      />,
    );

    // The menu is built by the platform; drive the "Ask Aether AI" entry.
    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    const call = sheetSpy.mock.calls[0];
    const index = call[0].options.indexOf('Ask Aether AI');
    await act(async () => {
      call[1](index);
    });

    await waitFor(() => {
      expect(context.routeAssistantQuestion).toHaveBeenCalledWith(
        DIRECT.id,
        'summarize this thread',
      );
    });

    // The question went to the assistant's own conversation, and the
    // reader was taken there to read the answer.
    expect(onOpenAssistantChat).toHaveBeenCalledWith(ASSISTANT_CHAT);
    expect(onOpenAssistantChat.mock.calls[0][0]).toMatchObject({ id: ASSISTANT_CHAT.id });

    // Nothing went into the sealed conversation: no trigger in the
    // composer, and no message sent to it.
    expect(screen.getByTestId('message-input').props.value).toBe('');
    expect(context.sendMessage).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('offers the @ai trigger in a conversation the server can read', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const sheetSpy = jest
      .spyOn(ActionSheetIOS, 'showActionSheetWithOptions')
      .mockImplementation(() => {});
    const onOpenAssistantChat = jest.fn();

    const screen = await render(
      <ChatScreen
        chat={SAVED}
        onBack={jest.fn()}
        onOpenAssistantChat={onOpenAssistantChat}
      />,
    );

    await fireEvent.press(screen.getByTestId('open-attach-menu'));
    const call = sheetSpy.mock.calls[0];
    const index = call[0].options.indexOf('Ask Aether AI');
    await act(async () => {
      call[1](index);
    });

    expect(alertSpy).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByTestId('message-input').props.value).toBe(
        '🤖 @ai summarize this thread',
      );
    });

    // The server can read this conversation, so the trigger reaches it and
    // the assistant answers **here**. Routing it to the assistant's own
    // conversation would take the question away from the people who were
    // talking.
    expect(context.routeAssistantQuestion).not.toHaveBeenCalled();
    expect(onOpenAssistantChat).not.toHaveBeenCalled();
  });

  it('asks again when a message arrives, so the suggestions answer it', async () => {
    // The suggestions answer the **newest** message. A bar that was
    // computed for the previous one offers a reply to something the peer
    // has already moved past — the browser refetches on the same event.
    let answer = 0;
    server.on('GET', `/ai/smart-replies/${DIRECT.id}`, () => {
      answer += 1;
      return {
        status: 200,
        body: {
          replies: answer === 1 ? ['First'] : ['Second'],
          reason: 'available',
        },
      };
    });

    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('ai-smart-reply-0')).toHaveTextContent('First');
    });

    // A message arrives in the conversation.
    mockedUseApp.mockReturnValue({
      ...context,
      state: {
        ...context.state,
        lastIncomingMessageId: { [DIRECT.id]: 'msg_arrived' },
      },
    } as unknown as ReturnType<typeof useApp>);
    await screen.rerender(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('ai-smart-reply-0')).toHaveTextContent('Second');
    });
    expect(answer).toBe(2);
  });
});
