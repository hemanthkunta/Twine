import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppState } from 'react-native';
import api from '../src/services/api';
import ChatScreen from '../src/screens/ChatScreen';
import { useApp } from '../src/context/AppContext';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { Chat, Message } from '../src/types';

/**
 * The phone could only ever show the newest 50 messages of a conversation.
 *
 * The backend hands out an opaque cursor for the page *before* the one the
 * client holds; the phone never asked for it, so a chat with more than 50
 * messages simply ended there. These checks pin down the contract:
 *
 *  - the cursor is passed back **verbatim** (the phone must not build one:
 *    the token encodes the server's real ordering key, `created_at` *and* the
 *    rowid tie-break, and a phone-built cursor skips messages that share a
 *    second),
 *  - the page is fetched only when the reader asks for it,
 *  - the "load older" affordance is only there when there is something older.
 */
jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const CHAT: Chat = {
  id: 'chat_group_1',
  type: 'GROUP',
  title: 'Team',
  is_e2ee: false,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
};

function message(id: string, createdAt: string): Message {
  return {
    id,
    chat_id: CHAT.id,
    sender_id: 'usr_alice_001',
    type: 'TEXT',
    content_text: id,
    created_at: createdAt,
    sender: { id: 'usr_alice_001', username: 'alice', display_name: 'Alice' },
  } as unknown as Message;
}

describe('mobile history paging', () => {
  let server: FakeServer;

  const context = {
    state: {
      user: { id: 'usr_alice_001', username: 'alice', display_name: 'Alice' },
      messages: { [CHAT.id]: [message('msg_3', '2026-01-01 00:00:03')] },
      typingUsers: {},
      onlineUsers: new Set<string>(),
      e2eeDeviceId: 0,
      e2eeError: null,
      sendError: null,
      authError: null,
      blockedUserIds: [],
      /** A failed load is reported per chat; none failed here. */
      messageErrors: {},
      chatsError: null,
    },
    dispatch: jest.fn(),
    loadMessages: jest.fn(async (_chatId: string) => {}),
    loadOlderMessages: jest.fn(async (_chatId: string) => {}),
    hasOlderMessages: jest.fn((_chatId: string) => true),
    loadingOlderMessages: jest.fn((_chatId: string) => false),
    markRead: jest.fn(async (_chatId: string) => {}),
    sendMessage: jest.fn(async () => {}),
    sendMediaMessage: jest.fn(async () => {}),
    sendVoiceNote: jest.fn(async () => {}),
    sendTyping: jest.fn(),
    clearE2eeError: jest.fn(),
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

  it('holds read receipts while backgrounded and resumes on returning to the chat', async () => {
    const original = AppState.currentState;
    const events = jest.spyOn(AppState, 'addEventListener');
    const show = (id: string, activeChatId: string | null = CHAT.id) => {
      const state = { ...context.state, activeChatId, lastIncomingMessageId: { [CHAT.id]: id } };
      mockedUseApp.mockReturnValue({ ...context, state } as unknown as ReturnType<typeof useApp>);
      return <ChatScreen chat={CHAT} onBack={() => {}} />;
    };
    try {
      AppState.currentState = 'active';
      const screen = await render(show('one'));
      await waitFor(() => expect(context.markRead).toHaveBeenCalledWith(CHAT.id));
      const change = events.mock.calls.find(([type]) => type === 'change')![1] as (status: string) => void;
      AppState.currentState = 'background';
      change('background');
      expect(context.dispatch).toHaveBeenCalledWith({ type: 'SET_ACTIVE_CHAT', chatId: null });
      // Even before the context receives the blur action, a delivery is unread.
      await screen.rerender(show('two'));
      await screen.rerender(show('two', null));
      expect(context.markRead).toHaveBeenCalledTimes(1);
      AppState.currentState = 'active';
      change('active');
      expect(context.dispatch).toHaveBeenLastCalledWith({ type: 'SET_ACTIVE_CHAT', chatId: CHAT.id });
      await screen.rerender(show('two'));
      await screen.rerender(show('three'));
      await waitFor(() => expect(context.markRead).toHaveBeenCalledTimes(2));
    } finally {
      AppState.currentState = original;
    }
  });

  it('asks the server for the page before the one on screen, cursor and all', async () => {
    server.reply('GET', '/chats/chat_group_1/messages?limit=50&cursor=c%20ursor%2F%2B', 200, {
      messages: [],
      has_more: false,
      next_cursor: null,
    });

    const page = await api.getMessagePage(CHAT.id, 50, 'c ursor/+');

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].path).toBe(
      '/chats/chat_group_1/messages?limit=50&cursor=c%20ursor%2F%2B',
    );
    expect(page.messages).toEqual([]);
    expect(page.has_more).toBe(false);
    expect(page.next_cursor).toBeNull();
  });

  it('offers the older history and asks for it when the reader taps', async () => {
    const screen = await render(
      <ChatScreen chat={CHAT} onBack={() => {}} />,
    );

    const button = screen.getByTestId('load-older-messages');
    expect(button).toBeTruthy();

    fireEvent.press(button);

    await waitFor(() => {
      expect(context.loadOlderMessages).toHaveBeenCalledWith(CHAT.id);
    });
  });

  it('does not offer the older history when there is none', async () => {
    (context.hasOlderMessages as jest.Mock).mockReturnValue(false);

    const screen = await render(
      <ChatScreen chat={CHAT} onBack={() => {}} />,
    );

    expect(screen.queryByTestId('load-older-messages')).toBeNull();
  });
});
