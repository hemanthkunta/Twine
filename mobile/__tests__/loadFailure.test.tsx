import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import {
  ApiError,
  NETWORK_ERROR_CODE,
  describeLoadFailure,
  isTransportFailure,
} from '../src/services/api';
import LoadFailureNotice from '../src/components/LoadFailureNotice';
import ChatListScreen from '../src/screens/ChatListScreen';
import ChatScreen from '../src/screens/ChatScreen';
import { useApp } from '../src/context/AppContext';
import type { Chat, Message } from '../src/types';

/**
 * The phone must not invent an empty list.
 *
 * Found on the device: the adb reverse tunnel dropped, the backend was
 * unreachable, and the phone answered "No chats yet" and "No messages yet" —
 * two claims about the user's data that were simply false. The user could not
 * tell "you have no conversations" from "the server is down", and the only
 * way out was to pull the plug and hope.
 *
 * The browser already told the two apart ("Connection lost" + "Retry" when
 * the session cannot be restored). The phone now does the same, and the
 * checks below pin down the part that is easy to get wrong: **only** a
 * request that never reached the server may be called a connection problem.
 * A refusal is shown in the server's own words, and any other failure (a
 * decrypt error, a broken answer) is not blamed on the network.
 */

jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/** The error a request that never reached the server raises. */
function networkError(): ApiError {
  return new ApiError(
    'Could not reach the server — check the connection and try again.',
    undefined,
    NETWORK_ERROR_CODE,
    'Network request failed',
  );
}

const DIRECT: Chat = {
  id: 'chat_alice_bob_101',
  type: 'DIRECT',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
  peer_user: {
    id: BOB,
    username: 'bob',
    display_name: 'Bob Vance',
  },
} as unknown as Chat;

const MESSAGE: Message = {
  id: 'msg_1',
  chat_id: DIRECT.id,
  sender_id: BOB,
  type: 'TEXT',
  content_text: 'hello',
  created_at: '2026-01-01 00:00:00',
} as unknown as Message;

/**
 * The context the screens read. Only the parts the screens touch are here —
 * the rest of the app is not under test.
 */
function makeContext(overrides: Record<string, any> = {}) {
  const { state: stateOverrides, ...rest } = overrides;
  return {
    state: {
      user: { id: ALICE, username: 'alice', display_name: 'Alice' },
      chats: [] as Chat[],
      messages: {} as Record<string, Message[]>,
      typingUsers: {},
      onlineUsers: new Set<string>(),
      e2eeDeviceId: 0,
      e2eeError: null,
      sendError: null,
      wsError: null,
      authError: null,
      blockedUserIds: [],
      chatsError: null,
      messageErrors: {},
      historyCursor: {},
      hasOlderMessages: {},
      loadingOlderMessages: {},
      lastIncomingMessageId: {},
      ...(stateOverrides ?? {}),
    },
    dispatch: jest.fn(),
    loadChats: jest.fn(async () => {}),
    loadMessages: jest.fn(async (_chatId: string) => {}),
    loadOlderMessages: jest.fn(async (_chatId: string) => {}),
    hasOlderMessages: jest.fn((_chatId: string) => false),
    loadingOlderMessages: jest.fn((_chatId: string) => false),
    markRead: jest.fn(async (_chatId: string) => {}),
    sendMessage: jest.fn(async () => true),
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
    ...rest,
  };
}

beforeEach(() => {
  mockedUseApp.mockReturnValue(makeContext() as unknown as ReturnType<typeof useApp>);
});

describe('telling a failed load from an empty one', () => {
  it('calls a request that never arrived a transport failure', () => {
    expect(isTransportFailure(networkError())).toBe(true);
  });

  it('does not call a refusal a transport failure', () => {
    expect(isTransportFailure(new ApiError('Forbidden', 403, 'X'))).toBe(false);
  });

  it('does not blame the network for a failure of another kind', () => {
    // A Signal failure (a spent message key, a padding error) is neither a
    // refusal nor a connection problem.
    expect(isTransportFailure(new Error('Message key not found'))).toBe(false);
  });

  it('says the server could not be reached when it could not', () => {
    const failure = describeLoadFailure(networkError());
    expect(failure.offline).toBe(true);
    expect(failure.message).toMatch(/reach the server/i);
  });

  it("shows a refusal in the server's own words", () => {
    const failure = describeLoadFailure(
      new ApiError('You are not a member of this chat', 403, 'CHAT_403'),
    );
    expect(failure.offline).toBe(false);
    expect(failure.message).toBe('You are not a member of this chat');
  });

  it('does not blame the network for a failure it knows nothing about', () => {
    const failure = describeLoadFailure(new Error('boom'));
    expect(failure.offline).toBe(false);
    expect(failure.message).toBe('Could not load this.');
  });
});

describe('the failure notice', () => {
  it('says the connection was lost and offers another attempt', async () => {
    const onRetry = jest.fn();
    const screen = await render(
      <LoadFailureNotice failure={describeLoadFailure(networkError())} onRetry={onRetry} />,
    );

    expect(screen.getByTestId('load-failure-title')).toHaveTextContent(
      'Connection lost',
    );
    expect(screen.getByTestId('load-failure-message')).toHaveTextContent(
      /reach the server/i,
    );

    await fireEvent.press(screen.getByTestId('load-failure-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('does not claim the connection was lost when the server refused', async () => {
    const screen = await render(
      <LoadFailureNotice
        failure={describeLoadFailure(new ApiError('Not a member', 403))}
        onRetry={jest.fn()}
      />,
    );

    expect(screen.getByTestId('load-failure-title')).toHaveTextContent(
      'Could not load',
    );
    expect(screen.getByTestId('load-failure-message')).toHaveTextContent(
      'Not a member',
    );
  });
});

describe('the chat list', () => {
  it('says the list could not be loaded instead of "No chats yet"', async () => {
    const context = makeContext({
      state: { chatsError: describeLoadFailure(networkError()) },
    });
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);

    const screen = await render(
      <ChatListScreen onChatPress={jest.fn()} onSettings={jest.fn()} onSearch={jest.fn()} />,
    );

    expect(screen.getByTestId('chats-load-failure')).toBeTruthy();
    expect(screen.queryByText('No chats yet')).toBeNull();

    // The screen loads the list when it mounts; the press is one more try.
    const before = context.loadChats.mock.calls.length;
    await fireEvent.press(screen.getByTestId('load-failure-retry'));
    expect(context.loadChats.mock.calls.length).toBe(before + 1);
  });

  it('still says "No chats yet" when there really are none', async () => {
    const screen = await render(
      <ChatListScreen onChatPress={jest.fn()} onSettings={jest.fn()} onSearch={jest.fn()} />,
    );

    expect(screen.getByText('No chats yet')).toBeTruthy();
    expect(screen.queryByTestId('chats-load-failure')).toBeNull();
  });

  it('keeps the conversations and states the reason when a refresh fails', async () => {
    const context = makeContext({
      state: {
        chats: [DIRECT],
        chatsError: describeLoadFailure(networkError()),
      },
    });
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);

    const screen = await render(
      <ChatListScreen onChatPress={jest.fn()} onSettings={jest.fn()} onSearch={jest.fn()} />,
    );

    // The conversation is still there — the list is not wiped by a failed
    // refresh — and the reason it may be out of date is stated above it.
    expect(screen.getByText('Bob Vance')).toBeTruthy();
    expect(screen.getByTestId('chats-failure-banner')).toHaveTextContent(
      /Connection lost/i,
    );
  });
});

describe('the conversation', () => {
  it('says the history could not be loaded instead of "No messages yet"', async () => {
    const context = makeContext({
      state: {
        messageErrors: { [DIRECT.id]: describeLoadFailure(networkError()) },
      },
    });
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);

    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    expect(screen.getByTestId('messages-load-failure')).toBeTruthy();
    expect(screen.queryByText('No messages yet')).toBeNull();

    const before = context.loadMessages.mock.calls.length;
    await fireEvent.press(screen.getByTestId('load-failure-retry'));
    expect(context.loadMessages.mock.calls.length).toBe(before + 1);
    expect(context.loadMessages.mock.calls[before][0]).toBe(DIRECT.id);
  });

  it('keeps the messages and states the reason when a refresh fails', async () => {
    const context = makeContext({
      state: {
        messages: { [DIRECT.id]: [MESSAGE] },
        messageErrors: { [DIRECT.id]: describeLoadFailure(networkError()) },
      },
    });
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);

    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    expect(screen.getByTestId('messages-failure-banner')).toHaveTextContent(
      /Connection lost/i,
    );
    expect(screen.getByText('hello')).toBeTruthy();
  });
});
