import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import ChatScreen from '../src/screens/ChatScreen';
import ChatSettingsSheet from '../src/components/ChatSettingsSheet';
import SettingsScreen from '../src/screens/SettingsScreen';
import { useApp } from '../src/context/AppContext';
import { CallsService } from '../src/services/calls.service';
import { PushService } from '../src/services/push.service';
import type { Chat } from '../src/types';

/**
 * The honest states have to be **reachable**.
 *
 * The phone shipped a call notice and a push notice in November 2026, and
 * the docs said the phone "shows an honest 'not available in Expo Go' state"
 * — but nothing in the app ever mounted them. The components were dead: a
 * user looking for a call found no button and no explanation, and a user
 * who muted a chat was told "notifications muted for you" by a build that
 * never shows a notification at all.
 *
 * These checks pin down that the answer is now somewhere the user can
 * reach:
 *
 *  - a direct chat offers a call button, and pressing it opens the notice
 *    (which is deliberately **not** a call screen — there is no call to hang
 *    up);
 *  - a group and a bot get no call button;
 *  - the chat settings state the push limitation next to the mute switch;
 *  - the settings offer the push notice where notification settings live.
 */

jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/** A direct chat with a person (not a bot). */
function directChat(overrides: Partial<Chat> = {}): Chat {
  return {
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
    ...overrides,
  } as unknown as Chat;
}

/** The context the screens read — only the parts they touch. */
function makeContext(overrides: Record<string, any> = {}) {
  const { state: stateOverrides, ...rest } = overrides;
  return {
    state: {
      user: { id: ALICE, username: 'alice', display_name: 'Alice' },
      chats: [] as Chat[],
      messages: {},
      typingUsers: {},
      onlineUsers: new Set<string>(),
      isConnected: true,
      e2eeDeviceId: 3,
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
    logout: jest.fn(),
    updateProfile: jest.fn(async () => {}),
    unblockUser: jest.fn(async () => {}),
    ...rest,
  };
}

beforeEach(() => {
  mockedUseApp.mockReturnValue(makeContext() as unknown as ReturnType<typeof useApp>);
});

describe('the call entry point', () => {
  it('offers a call in a direct chat', async () => {
    const screen = await render(
      <ChatScreen chat={directChat()} onBack={jest.fn()} />,
    );

    expect(screen.getByTestId('open-call-notice')).toBeTruthy();
  });

  it('opens the honest answer, not a call screen', async () => {
    const screen = await render(
      <ChatScreen chat={directChat()} onBack={jest.fn()} />,
    );

    await fireEvent.press(screen.getByTestId('open-call-notice'));

    expect(screen.getByTestId('call-notice')).toBeTruthy();
    expect(screen.getByTestId('call-notice-reason')).toHaveTextContent(
      /custom development build/i,
    );
    // A notice is not a call screen: there is nothing to hang up.
    expect(screen.queryByTestId('call-hangup')).toBeNull();
  });

  it('says why in the service\'s own words', async () => {
    const capability = CallsService.capability();

    const screen = await render(
      <ChatScreen chat={directChat()} onBack={jest.fn()} />,
    );
    await fireEvent.press(screen.getByTestId('open-call-notice'));

    expect(screen.getByTestId('call-notice-reason')).toHaveTextContent(
      capability.reason as string,
    );
  });

  it('closes the notice again', async () => {
    const screen = await render(
      <ChatScreen chat={directChat()} onBack={jest.fn()} />,
    );
    await fireEvent.press(screen.getByTestId('open-call-notice'));
    await fireEvent.press(screen.getByTestId('call-notice-close'));

    // The notice is gone; the conversation is still there.
    expect(screen.queryByTestId('call-notice')).toBeNull();
    expect(screen.getByTestId('open-call-notice')).toBeTruthy();
  });

  it('offers no call in a group — there is nobody to call', async () => {
    const group = directChat({ id: 'chat_group_1', type: 'GROUP', title: 'Team' });

    const screen = await render(<ChatScreen chat={group} onBack={jest.fn()} />);

    expect(screen.queryByTestId('open-call-notice')).toBeNull();
  });

  it('offers no call for a bot', async () => {
    const bot = directChat({
      peer_user: {
        id: 'usr_ai_bot',
        username: 'ai_bot',
        display_name: 'AI Bot',
        is_bot: true,
      },
    } as unknown as Partial<Chat>);

    const screen = await render(<ChatScreen chat={bot} onBack={jest.fn()} />);

    expect(screen.queryByTestId('open-call-notice')).toBeNull();
  });
});

describe('the mute switch does not promise a notification this build cannot deliver', () => {
  it('states the limitation next to the switch', async () => {
    const screen = await render(
      <ChatSettingsSheet visible chat={directChat()} onClose={() => {}} />,
    );

    expect(screen.getByTestId('chat-settings-push-note')).toHaveTextContent(
      /cannot deliver notifications/i,
    );
    // The mute itself still says what it does.
    expect(screen.getByTestId('chat-settings-mute-note')).toHaveTextContent(
      /other members still get their notifications/i,
    );
  });

  it('uses the service\'s own answer', async () => {
    const capability = PushService.capability();

    expect(capability.available).toBe(false);
    expect(capability.reason).toMatch(/cannot be delivered/i);
  });
});

describe('the push entry point', () => {
  it('offers the notice where notification settings live', async () => {
    const screen = await render(<SettingsScreen />);

    expect(screen.getByTestId('open-push-notice')).toBeTruthy();
  });

  it('opens the honest answer, and it promises nothing', async () => {
    const screen = await render(<SettingsScreen />);

    await fireEvent.press(screen.getByTestId('open-push-notice'));

    expect(screen.getByTestId('push-notice')).toBeTruthy();
    expect(screen.getByTestId('push-notice-reason')).toHaveTextContent(
      /cannot be delivered/i,
    );
  });

  it('closes the notice again', async () => {
    const screen = await render(<SettingsScreen />);
    await fireEvent.press(screen.getByTestId('open-push-notice'));
    await fireEvent.press(screen.getByTestId('push-notice-close'));

    expect(screen.queryByTestId('push-notice')).toBeNull();
  });
});
