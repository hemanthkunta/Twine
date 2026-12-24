import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import NewChatModal, { type NewChatGroupParams } from '../src/components/NewChatModal';
import { useApp } from '../src/context/AppContext';
import api from '../src/services/api';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import type { Chat, User } from '../src/types';

/**
 * The "new chat" sheet on the phone.
 *
 * The sheet creates three kinds of chat: a direct chat, a group (everybody
 * may post) and a **channel** (broadcast-only — the admins post, everybody
 * else reads). The backend takes the last two through the same route
 * (`POST /groups/create`); the `type` in the body says which one it is, so
 * the phone has to send it.
 *
 * The checks below pin down that difference down to the wire: a channel is
 * created with `type: 'CHANNEL'`, the group keeps sending the title and the
 * members it always sent, the sheet says out loud that a channel is
 * broadcast-only, and the sheet refuses a chat that has no name or no member
 * before it asks the server anything.
 *
 * The app context is mocked here on purpose: the sheet is about the request
 * it builds and the choice it offers, not about the chat list (which has its
 * own suite).
 */
jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const BOB = 'usr_bob_002';

const BOB_USER: User = {
  id: BOB,
  phone_number: '+10000000002',
  username: 'bob',
  display_name: 'Bob',
  created_at: '2026-01-01 00:00:00',
};

function makeChat(id: string, type: Chat['type'], title: string): Chat {
  return {
    id,
    type,
    title,
    is_e2ee: true,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
  };
}

describe('mobile new chat sheet', () => {
  let server: FakeServer;

  const dispatch = jest.fn((_action: unknown) => {});
  const createDirectChat = jest.fn(async (_userId: string) =>
    makeChat('chat_direct_1', 'DIRECT', 'Bob'),
  );

  const onClose = jest.fn(() => {});
  const onOpenChat = jest.fn((_chat: Chat) => {});

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    server.reply('GET', '/users/search?q=', 200, { users: [BOB_USER] });
    mockedUseApp.mockReturnValue({
      createDirectChat,
      dispatch,
    } as unknown as ReturnType<typeof useApp>);
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.clearAllMocks();
  });

  /** Open the sheet and switch to one of the group / channel tabs. */
  async function openSheet(
    tab: 'group' | 'channel',
    options: { onCreateGroup?: (params: NewChatGroupParams) => Promise<Chat> } = {},
  ) {
    const screen = await render(
      React.createElement(NewChatModal, {
        visible: true,
        onClose,
        onOpenChat,
        onCreateGroup: options.onCreateGroup,
      }),
    );
    await fireEvent.press(screen.getByTestId(`new-chat-tab-${tab}`));
    await screen.findByTestId(`new-chat-member-${BOB}`);
    return screen;
  }

  it('keeps selected members when a search fails and is retried', async () => {
    const screen = await openSheet('group');
    await fireEvent.press(screen.getByTestId(`new-chat-member-${BOB}`));
    const search = jest.spyOn(api, 'searchUsers')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ users: [BOB_USER] });
    try {
      await fireEvent.changeText(screen.getByLabelText('Search members'), 'bob');
      await fireEvent.press(await screen.findByText('Retry search'));
      await screen.findByTestId(`new-chat-member-${BOB}`);
      expect(search.mock.calls).toEqual([['bob'], ['bob']]);
      expect(screen.getByText('1 selected')).toBeTruthy();
    } finally {
      search.mockRestore();
    }
  }, 30000); // Includes the first native list render in a cold Jest worker.

  it('offers a channel next to the group', async () => {
    const screen = await render(
      React.createElement(NewChatModal, { visible: true, onClose, onOpenChat }),
    );

    expect(screen.getByTestId('new-chat-tab-direct')).toBeTruthy();
    expect(screen.getByTestId('new-chat-tab-group')).toBeTruthy();
    expect(screen.getByTestId('new-chat-tab-channel')).toBeTruthy();
  });

  it('says that a channel is broadcast-only', async () => {
    const screen = await openSheet('channel');

    expect(screen.getByTestId('new-chat-channel-hint')).toHaveTextContent(
      /broadcast-only/i,
    );
  });

  it('does not call a group a broadcast', async () => {
    const screen = await openSheet('group');

    expect(screen.queryByTestId('new-chat-channel-hint')).toBeNull();
    expect(screen.getByTestId('new-chat-create-button')).toHaveTextContent(
      /Create Group/,
    );
  });

  it('creates a channel with type CHANNEL', async () => {
    server.reply('POST', '/groups/create', 201, {
      chat: makeChat('chat_channel_1', 'CHANNEL', 'News'),
    });

    const screen = await openSheet('channel');
    await fireEvent.changeText(screen.getByTestId('new-chat-title-input'), 'News');
    await fireEvent.press(screen.getByTestId(`new-chat-member-${BOB}`));
    await fireEvent.press(screen.getByTestId('new-chat-create-button'));

    await waitFor(() => expect(onOpenChat).toHaveBeenCalledTimes(1));
    const requests = server.requestsFor('POST', '/groups/create');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({
      title: 'News',
      type: 'CHANNEL',
      memberIds: [BOB],
    });
    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'chat_channel_1', type: 'CHANNEL' }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('creates a group the way it always did', async () => {
    server.reply('POST', '/groups/create', 201, {
      chat: makeChat('chat_group_1', 'GROUP', 'Team'),
    });

    const screen = await openSheet('group');
    await fireEvent.changeText(screen.getByTestId('new-chat-title-input'), 'Team');
    await fireEvent.press(screen.getByTestId(`new-chat-member-${BOB}`));
    await fireEvent.press(screen.getByTestId('new-chat-create-button'));

    await waitFor(() => expect(onOpenChat).toHaveBeenCalledTimes(1));
    const requests = server.requestsFor('POST', '/groups/create');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({
      title: 'Team',
      type: 'GROUP',
      memberIds: [BOB],
    });
    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'chat_group_1', type: 'GROUP' }),
    );
  });

  it('adds the created chat to the list', async () => {
    server.reply('POST', '/groups/create', 201, {
      chat: makeChat('chat_channel_1', 'CHANNEL', 'News'),
    });

    const screen = await openSheet('channel');
    await fireEvent.changeText(screen.getByTestId('new-chat-title-input'), 'News');
    await fireEvent.press(screen.getByTestId(`new-chat-member-${BOB}`));
    await fireEvent.press(screen.getByTestId('new-chat-create-button'));

    await waitFor(() => expect(dispatch).toHaveBeenCalled());
    expect(dispatch).toHaveBeenCalledWith({
      type: 'ADD_CHAT',
      chat: expect.objectContaining({ id: 'chat_channel_1' }),
    });
  });

  it('hands the creation to a caller that owns it', async () => {
    const onCreateGroup = jest.fn(async (_params: NewChatGroupParams) =>
      makeChat('chat_channel_9', 'CHANNEL', 'News'),
    );

    const screen = await openSheet('channel', { onCreateGroup });
    await fireEvent.changeText(screen.getByTestId('new-chat-title-input'), 'News');
    await fireEvent.press(screen.getByTestId(`new-chat-member-${BOB}`));
    await fireEvent.press(screen.getByTestId('new-chat-create-button'));

    await waitFor(() => expect(onOpenChat).toHaveBeenCalledTimes(1));
    expect(onCreateGroup).toHaveBeenCalledWith({
      title: 'News',
      memberIds: [BOB],
      type: 'CHANNEL',
    });
    // The caller owns the creation, so the sheet did not ask the server itself.
    expect(server.requestsFor('POST', '/groups/create')).toHaveLength(0);
  });

  it('refuses a channel without a name', async () => {
    const screen = await openSheet('channel');
    await fireEvent.press(screen.getByTestId(`new-chat-member-${BOB}`));
    await fireEvent.press(screen.getByTestId('new-chat-create-button'));

    expect(screen.getByTestId('new-chat-error')).toHaveTextContent(
      'Channel name is required',
    );
    expect(server.requestsFor('POST', '/groups/create')).toHaveLength(0);
  });

  it('refuses a chat without a member', async () => {
    const screen = await openSheet('group');
    await fireEvent.changeText(screen.getByTestId('new-chat-title-input'), 'Team');
    await fireEvent.press(screen.getByTestId('new-chat-create-button'));

    expect(screen.getByTestId('new-chat-error')).toHaveTextContent(
      'Select at least one member',
    );
    expect(server.requestsFor('POST', '/groups/create')).toHaveLength(0);
  });

  it("shows the server's refusal", async () => {
    server.reply('POST', '/groups/create', 400, { error: 'Title is required' });

    const screen = await openSheet('channel');
    await fireEvent.changeText(screen.getByTestId('new-chat-title-input'), 'News');
    await fireEvent.press(screen.getByTestId(`new-chat-member-${BOB}`));
    await fireEvent.press(screen.getByTestId('new-chat-create-button'));

    await waitFor(() =>
      expect(screen.getByTestId('new-chat-error')).toHaveTextContent(
        'Title is required',
      ),
    );
    expect(onOpenChat).not.toHaveBeenCalled();
  });

  it('still opens a direct chat', async () => {
    const screen = await render(
      React.createElement(NewChatModal, { visible: true, onClose, onOpenChat }),
    );

    await fireEvent.press(await screen.findByText('Bob'));

    await waitFor(() => expect(createDirectChat).toHaveBeenCalledWith(BOB));
    expect(onOpenChat).toHaveBeenCalledTimes(1);
  });
});
