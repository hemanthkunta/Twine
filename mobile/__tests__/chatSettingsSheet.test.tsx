import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import ChatSettingsSheet from '../src/components/ChatSettingsSheet';
import api from '../src/services/api';
import type { Chat } from '../src/types';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const CHAT = 'chat_alice_bob_101';

function chat(overrides: Partial<Chat> = {}): Chat {
  return {
    id: CHAT,
    type: 'DIRECT',
    title: 'Bob',
    is_e2ee: true,
    created_at: '2026-11-29T10:00:00.000Z',
    updated_at: '2026-11-29T10:00:00.000Z',
    ...overrides,
  };
}

/** A chat that carries a disappearing timer the shared type does not declare. */
function chatWithTtl(ttlSeconds: number): Chat {
  return { ...chat(), disappearing_ttl_seconds: ttlSeconds } as unknown as Chat;
}

/**
 * The chat settings sheet is where three very different actions live, and the
 * checks below pin down the parts that must not go wrong:
 *
 *  - an action only reports success when the *server* confirmed it,
 *  - clearing the history asks first, and says that it clears it for
 *    everybody,
 *  - a refusal shows the server's own message instead of a made-up one.
 */
describe('mobile chat settings sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('shows the timer the chat carries', async () => {
    const screen = await render(
      <ChatSettingsSheet visible chat={chatWithTtl(3600)} onClose={() => {}} />,
    );

    expect(screen.getByTestId('chat-settings-ttl-current')).toHaveTextContent('1 hour');
  });

  it('changes the timer and reports the value the server confirmed', async () => {
    server.reply('PUT', `/chats/${CHAT}/disappearing`, 200, {
      success: true,
      ttlSeconds: 86400,
    });
    const onDisappearingTtlChanged = jest.fn();

    const screen = await render(
      <ChatSettingsSheet
        visible
        chat={chat()}
        onClose={() => {}}
        onDisappearingTtlChanged={onDisappearingTtlChanged}
      />,
    );

    await fireEvent.press(screen.getByTestId('chat-settings-ttl-86400'));

    await waitFor(() => {
      expect(server.requestsFor('PUT', `/chats/${CHAT}/disappearing`)).toHaveLength(1);
    });
    expect(
      server.requestsFor('PUT', `/chats/${CHAT}/disappearing`)[0].body,
    ).toEqual({ ttlSeconds: 86400 });

    await waitFor(() => {
      expect(onDisappearingTtlChanged).toHaveBeenCalledTimes(1);
    });
    // The *server's* value, not the one that was asked for.
    expect(onDisappearingTtlChanged.mock.calls[0][0]).toBe(86400);
    expect(screen.getByTestId('chat-settings-ttl-current')).toHaveTextContent('1 day');
  });

  it('mutes the chat and reports the state the server confirmed', async () => {
    server.reply('POST', `/chats/${CHAT}/mute`, 200, {
      success: true,
      is_muted: true,
    });
    const onMutedChanged = jest.fn();

    const screen = await render(
      <ChatSettingsSheet
        visible
        chat={chat()}
        onClose={() => {}}
        onMutedChanged={onMutedChanged}
      />,
    );

    await fireEvent(screen.getByTestId('chat-settings-mute-switch'), 'valueChange', true);

    await waitFor(() => {
      expect(server.requestsFor('POST', `/chats/${CHAT}/mute`)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(onMutedChanged).toHaveBeenCalledTimes(1);
    });
    expect(onMutedChanged.mock.calls[0][0]).toBe(true);
    expect(screen.getByTestId('chat-settings-mute-switch').props.value).toBe(true);
  });

  it('unmutes the chat', async () => {
    server.reply('POST', `/chats/${CHAT}/unmute`, 200, {
      success: true,
      is_muted: false,
    });
    const onMutedChanged = jest.fn();

    const screen = await render(
      <ChatSettingsSheet
        visible
        chat={chat({ is_muted: true })}
        onClose={() => {}}
        onMutedChanged={onMutedChanged}
      />,
    );

    await fireEvent(screen.getByTestId('chat-settings-mute-switch'), 'valueChange', false);

    await waitFor(() => {
      expect(server.requestsFor('POST', `/chats/${CHAT}/unmute`)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(onMutedChanged).toHaveBeenCalledWith(false);
    });
  });

  it('asks before it clears the history, and only then calls the server', async () => {
    server.reply('POST', `/chats/${CHAT}/clear`, 200, {
      success: true,
      message: 'Chat history cleared',
    });
    const onHistoryCleared = jest.fn();

    const screen = await render(
      <ChatSettingsSheet
        visible
        chat={chat()}
        onClose={() => {}}
        onHistoryCleared={onHistoryCleared}
      />,
    );

    await fireEvent.press(screen.getByTestId('chat-settings-clear-history'));

    // The first tap only asks.
    expect(server.requestsFor('POST', `/chats/${CHAT}/clear`)).toHaveLength(0);
    expect(onHistoryCleared).not.toHaveBeenCalled();
    expect(screen.getByTestId('chat-settings-clear-confirm-box')).toBeTruthy();
    // The confirmation says what the action really does.
    expect(screen.getByTestId('chat-settings-clear-warning')).toHaveTextContent(
      /every member/i,
    );

    await fireEvent.press(screen.getByTestId('chat-settings-clear-confirm'));

    await waitFor(() => {
      expect(server.requestsFor('POST', `/chats/${CHAT}/clear`)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(onHistoryCleared).toHaveBeenCalledTimes(1);
    });
  });

  it('cancels the confirmation without touching the server', async () => {
    const onHistoryCleared = jest.fn();

    const screen = await render(
      <ChatSettingsSheet
        visible
        chat={chat()}
        onClose={() => {}}
        onHistoryCleared={onHistoryCleared}
      />,
    );

    await fireEvent.press(screen.getByTestId('chat-settings-clear-history'));
    await fireEvent.press(screen.getByTestId('chat-settings-clear-cancel'));

    expect(server.requests).toHaveLength(0);
    expect(onHistoryCleared).not.toHaveBeenCalled();
    expect(screen.queryByTestId('chat-settings-clear-confirm-box')).toBeNull();
  });

  it('says before the fact that clearing the history is for everybody', async () => {
    const screen = await render(
      <ChatSettingsSheet visible chat={chat()} onClose={() => {}} />,
    );

    expect(screen.getByTestId('chat-settings-clear-note')).toHaveTextContent(/everyone/i);
    expect(screen.getByTestId('chat-settings-mute-note')).toHaveTextContent(
      /for you only/i,
    );
  });

  it('shows the server\'s message when a mute is refused, and reports no success', async () => {
    server.reply('POST', `/chats/${CHAT}/mute`, 403, {
      error: 'You are not a member of this chat',
    });
    const onMutedChanged = jest.fn();

    const screen = await render(
      <ChatSettingsSheet
        visible
        chat={chat()}
        onClose={() => {}}
        onMutedChanged={onMutedChanged}
      />,
    );

    await fireEvent(screen.getByTestId('chat-settings-mute-switch'), 'valueChange', true);

    await waitFor(() => {
      expect(screen.getByTestId('chat-settings-error')).toBeTruthy();
    });
    expect(screen.getByTestId('chat-settings-error')).toHaveTextContent(
      /You are not a member of this chat/,
    );
    // A refused mute is not a muted chat.
    expect(onMutedChanged).not.toHaveBeenCalled();
    expect(screen.getByTestId('chat-settings-mute-switch').props.value).toBe(false);
    expect(screen.queryByTestId('chat-settings-status')).toBeNull();
  });

  it('shows the server\'s message when the history cannot be cleared', async () => {
    server.reply('POST', `/chats/${CHAT}/clear`, 403, {
      error: 'You are not a member of this chat',
    });
    const onHistoryCleared = jest.fn();

    const screen = await render(
      <ChatSettingsSheet
        visible
        chat={chat()}
        onClose={() => {}}
        onHistoryCleared={onHistoryCleared}
      />,
    );

    await fireEvent.press(screen.getByTestId('chat-settings-clear-history'));
    await fireEvent.press(screen.getByTestId('chat-settings-clear-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-settings-error')).toBeTruthy();
    });
    expect(screen.getByTestId('chat-settings-error')).toHaveTextContent(
      /You are not a member of this chat/,
    );
    // The history was not cleared, so the shell is not told that it was.
    expect(onHistoryCleared).not.toHaveBeenCalled();
    expect(screen.queryByTestId('chat-settings-status')).toBeNull();
  });

  it('shows the server\'s message when the timer is refused', async () => {
    server.reply('PUT', `/chats/${CHAT}/disappearing`, 403, {
      error: 'Not a member of this chat',
    });
    const onDisappearingTtlChanged = jest.fn();

    const screen = await render(
      <ChatSettingsSheet
        visible
        chat={chat()}
        onClose={() => {}}
        onDisappearingTtlChanged={onDisappearingTtlChanged}
      />,
    );

    await fireEvent.press(screen.getByTestId('chat-settings-ttl-3600'));

    await waitFor(() => {
      expect(screen.getByTestId('chat-settings-error')).toBeTruthy();
    });
    expect(screen.getByTestId('chat-settings-error')).toHaveTextContent(
      /Not a member of this chat/,
    );
    expect(onDisappearingTtlChanged).not.toHaveBeenCalled();
    // The timer on screen is still the one the chat had.
    expect(screen.getByTestId('chat-settings-ttl-current')).toHaveTextContent('Off');
  });
});
