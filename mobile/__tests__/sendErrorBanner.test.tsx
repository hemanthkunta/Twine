import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import React from 'react';
import api from '../src/services/api';
import ChatScreen from '../src/screens/ChatScreen';
import { useApp } from '../src/context/AppContext';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { Chat, Message } from '../src/types';

/**
 * The reason a message was refused has to be the reason that is **shown**.
 *
 * The phone was caught on a real device showing "Encryption keys could not
 * be published: Cannot read property 'reload' of undefined" where the truth
 * was "Message not sent: you are offline". Two things had gone wrong:
 *
 *  - the encryption subsystem and the send path shared **one** error slot, so
 *    a failure in the background took the place of the reason the user's own
 *    message was refused;
 *  - the background failure carried a **raw exception message** into the
 *    banner, which is not something a person can act on.
 *
 * The two now have their own slots and their own banners, and the checks
 * below pin that down: the refusal is visible, the background failure does
 * not hide it, both can be on screen at once, and each is dismissed on its
 * own.
 */

jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/** A direct conversation with a peer. */
const DIRECT: Chat = {
  id: 'chat_alice_bob_101',
  type: 'DIRECT',
  is_e2ee: true,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
  peer_user: { id: BOB, username: 'bob', display_name: 'Bob Vance' },
} as unknown as Chat;

function message(): Message {
  return {
    id: 'msg_1',
    chat_id: DIRECT.id,
    sender_id: ALICE,
    type: 'TEXT',
    content_text: 'The deploy plan is ready',
    is_edited: false,
    is_deleted: false,
    status: 'SENT',
    created_at: '2026-12-06T10:00:00.000Z',
    updated_at: '2026-12-06T10:00:00.000Z',
    sender: { id: ALICE, username: 'alice', display_name: 'Alice' },
  } as unknown as Message;
}

const OFFLINE_REFUSAL =
  'Message not sent: you are offline. Check the connection and try again.';

describe('the reason a refused send is shown', () => {
  let server: FakeServer;

  const context = {
    state: {
      user: { id: ALICE, username: 'alice', display_name: 'Alice' },
      messages: { [DIRECT.id]: [message()] },
      chats: [],
      typingUsers: {},
      onlineUsers: new Set<string>(),
      e2eeDeviceId: 0,
      /** The encryption subsystem has nothing to say. */
      e2eeError: null as string | null,
      /** The user's own message was refused. */
      sendError: OFFLINE_REFUSAL as string | null,
      wsError: null,
      authError: null,
      blockedUserIds: [],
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
    sendMediaMessage: jest.fn(async () => {}),
    sendVoiceNote: jest.fn(async () => {}),
    sendTyping: jest.fn(),
    clearE2eeError: jest.fn(),
    clearSendError: jest.fn(),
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

  it('keeps the message field inside the keyboard and bottom inset boundaries', async () => {
    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);
    const chat = screen.getByTestId('chat-keyboard');
    const composer = within(chat).getByTestId('composer-safe-area');
    expect(composer.props.edges).toEqual({
      top: 'off', left: 'off', right: 'off', bottom: 'additive',
    });
    expect(within(composer).getByLabelText('Message')).toBeTruthy();
  });

  it('shows the refusal in the send banner', async () => {
    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('send-error-banner')).toBeTruthy();
    });
    expect(screen.getByTestId('send-error-banner').props.children).toContain(
      'you are offline',
    );
  });

  it('keeps the encryption failure in its own banner', async () => {
    context.state.e2eeError =
      'Encryption keys could not be published — this device may not be able to encrypt messages. Try again.';

    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('e2ee-error-banner')).toBeTruthy();
    });
    // The two reasons are visible at once: the background failure does not
    // take the place of the reason the message was refused.
    expect(screen.getByTestId('send-error-banner')).toBeTruthy();
    expect(screen.getByTestId('e2ee-error-banner').props.children).toContain(
      'Encryption keys could not be published',
    );
  });

  it('shows no encryption banner when the subsystem has nothing to say', async () => {
    context.state.e2eeError = null;

    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('send-error-banner')).toBeTruthy();
    });
    expect(screen.queryByTestId('e2ee-error-banner')).toBeNull();
  });

  it('dismisses the send refusal on its own', async () => {
    const screen = await render(<ChatScreen chat={DIRECT} onBack={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('send-error-banner')).toBeTruthy();
    });

    await fireEvent.press(screen.getByText('✕'));

    expect(context.clearSendError).toHaveBeenCalled();
    // The encryption failure is not dismissed with it.
    expect(context.clearE2eeError).not.toHaveBeenCalled();
  });
});
