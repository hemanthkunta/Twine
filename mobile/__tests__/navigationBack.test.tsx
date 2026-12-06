import { beforeEach, afterEach, describe, expect, it, jest } from '@jest/globals';
import { BackHandler } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import AppNavigator from '../src/navigation/AppNavigator';
import SettingsScreen from '../src/screens/SettingsScreen';
import { useApp } from '../src/context/AppContext';

/**
 * The phone's screens are a flat stack, and every one of them has to be
 * **leavable**.
 *
 * The settings screen was a dead end: it replaced the whole screen, it
 * carried no back control, and the Android back gesture left the **app**
 * entirely — so the user who opened the settings had to sign out or kill
 * the app to get back to their conversations. The conversation screen had
 * the same problem for the same reason.
 *
 * These checks pin down:
 *
 *  - the settings carry a back control, and pressing it goes back;
 *  - the Android back gesture returns to the chat list from a nested
 *    screen, and is left to the platform at the root;
 *  - the chat list can reach the settings and come back.
 */

jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const ALICE = 'usr_alice_001';

function makeContext() {
  return {
    state: {
      user: { id: ALICE, username: 'alice', display_name: 'Alice' },
      chats: [],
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
    },
    dispatch: jest.fn(),
    loadChats: jest.fn(async () => {}),
    loadMessages: jest.fn(async (_chatId: string) => {}),
    loadOlderMessages: jest.fn(async (_chatId: string) => {}),
    hasOlderMessages: jest.fn(() => false),
    loadingOlderMessages: jest.fn(() => false),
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
  };
}

beforeEach(() => {
  mockedUseApp.mockReturnValue(makeContext() as unknown as ReturnType<typeof useApp>);
});

describe('the settings screen is not a dead end', () => {
  it('carries a back control', async () => {
    const screen = await render(
      <SettingsScreen onBack={() => {}} />,
    );

    expect(screen.getByTestId('settings-back')).toBeTruthy();
  });

  it('goes back when the control is pressed', async () => {
    let wentBack = false;
    const screen = await render(
      <SettingsScreen onBack={() => (wentBack = true)} />,
    );

    await fireEvent.press(screen.getByTestId('settings-back'));

    expect(wentBack).toBe(true);
  });

  it('has no back control when there is nowhere to go back to', async () => {
    const screen = await render(<SettingsScreen />);

    expect(screen.queryByTestId('settings-back')).toBeNull();
  });
});

describe('the Android back gesture goes back', () => {
  /** The callback the navigator registered with the platform. */
  let handler: (() => boolean) | undefined;

  beforeEach(() => {
    handler = undefined;
    jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((event: string, callback: unknown) => {
        if (event === 'hardwareBackPress') {
          handler = callback as () => boolean;
        }
        return { remove: jest.fn() } as never;
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is registered with the platform', async () => {
    await render(<AppNavigator />);

    expect(handler).toBeDefined();
  });

  it('returns to the chat list from the settings, instead of leaving the app', async () => {
    const screen = await render(<AppNavigator />);

    // Into the settings.
    await fireEvent.press(screen.getByTestId('open-settings'));
    expect(screen.getByText('Settings')).toBeTruthy();

    // The gesture is handled by the app, not by the platform.
    let handled = false;
    await act(async () => {
      handled = handler ? handler() : false;
    });
    expect(handled).toBe(true);

    // And the user is back where they started.
    expect(screen.queryByText('Settings')).toBeNull();
    expect(screen.getByText('Chats')).toBeTruthy();
  });

  it('is left to the platform at the chat list', async () => {
    await render(<AppNavigator />);

    let handled = true;
    await act(async () => {
      handled = handler ? handler() : true;
    });

    // `false` means "not handled" — the platform closes the app at the root,
    // which is the expected behaviour there.
    expect(handled).toBe(false);
  });
});
