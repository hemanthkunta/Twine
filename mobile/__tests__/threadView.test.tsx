import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import ThreadView from '../src/components/ThreadView';
import api from '../src/services/api';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

/** The Signal module is replaced by a stand-in — see `threadService.test.ts`. */
jest.mock('../src/services/e2ee', () => ({
  __esModule: true,
  default: {
    decryptIncoming: jest.fn(async (message: any) => {
      if (!message.ciphertext_payload || message.content_text) return;
      message.content_text = `opened:${message.ciphertext_payload}`;
    }),
  },
}));

const CHAT = 'chat_alice_bob_101';
const ALICE = 'usr_alice_001';
const PARENT_ID = 'msg_parent_1';

const chat: any = {
  id: CHAT,
  type: 'DIRECT',
  is_e2ee: true,
  created_at: '2026-11-29T10:00:00.000Z',
  updated_at: '2026-11-29T10:00:00.000Z',
};

const parent: any = {
  id: PARENT_ID,
  chat_id: CHAT,
  sender_id: ALICE,
  type: 'TEXT',
  content_text: 'The deploy plan is ready',
  is_edited: false,
  is_deleted: false,
  status: 'SENT',
  created_at: '2026-11-29T10:00:00.000Z',
  updated_at: '2026-11-29T10:00:00.000Z',
  sender: { id: ALICE, username: 'alice', display_name: 'Alice' },
};

function reply(overrides: Record<string, unknown> = {}) {
  return {
    ...parent,
    id: 'msg_reply_1',
    content_text: 'On it',
    sender: { id: 'usr_bob_002', username: 'bob', display_name: 'Bob' },
    ...overrides,
  };
}

/**
 * The thread view has to keep three facts apart, because they look the same
 * on a screen and mean very different things:
 *
 *  - the thread is still being fetched,
 *  - the server refused (or the network is down),
 *  - the server answered and nobody has replied.
 *
 * A failure that rendered as "No replies yet" would tell the user that a
 * conversation has no replies when in fact the app simply could not ask.
 */
describe('mobile thread view', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('shows a loading state while the thread is being fetched', async () => {
    server.on('GET', `/threads/${PARENT_ID}`, () => new Promise(() => {}));

    const screen = await render(
      <ThreadView
        visible
        parentMessage={parent}
        chat={chat}
        currentUserId={ALICE}
        deviceId={2}
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('thread-loading')).toBeTruthy();
    expect(screen.queryByTestId('thread-error')).toBeNull();
    expect(screen.queryByTestId('thread-empty')).toBeNull();
  });

  it('renders the parent and the replies', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, {
      parent,
      messages: [
        reply(),
        reply({ id: 'msg_reply_2', content_text: 'Shipping now' }),
      ],
    });

    const screen = await render(
      <ThreadView
        visible
        parentMessage={parent}
        chat={chat}
        currentUserId={ALICE}
        deviceId={2}
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('thread-reply-msg_reply_1')).toBeTruthy();
    });

    expect(screen.getByTestId('thread-parent')).toHaveTextContent(
      /The deploy plan is ready/,
    );
    expect(screen.getByTestId('thread-reply-msg_reply_1')).toHaveTextContent(
      /On it/,
    );
    expect(screen.getByTestId('thread-reply-msg_reply_2')).toHaveTextContent(
      /Shipping now/,
    );
    expect(screen.getByTestId('thread-reply-count')).toHaveTextContent(/2 replies/);
    expect(screen.queryByTestId('thread-empty')).toBeNull();
  });

  it('shows the server’s reason when the thread could not be loaded', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 403, {
      error: 'You are not a member of this chat',
    });

    const screen = await render(
      <ThreadView
        visible
        parentMessage={parent}
        chat={chat}
        currentUserId={ALICE}
        deviceId={2}
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('thread-error')).toBeTruthy();
    });

    expect(screen.getByTestId('thread-error')).toHaveTextContent(
      /You are not a member of this chat/,
    );
    // A failed load is not an empty thread.
    expect(screen.queryByTestId('thread-empty')).toBeNull();
    expect(screen.queryByTestId('thread-reply-count')).toBeNull();
  });

  it('shows an empty state only when the server said there are no replies', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, {
      parent,
      messages: [],
    });

    const screen = await render(
      <ThreadView
        visible
        parentMessage={parent}
        chat={chat}
        currentUserId={ALICE}
        deviceId={2}
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('thread-empty')).toBeTruthy();
    });

    expect(screen.getByTestId('thread-empty')).toHaveTextContent(/No replies yet/);
    expect(screen.queryByTestId('thread-error')).toBeNull();
    expect(screen.getByTestId('thread-reply-count')).toHaveTextContent(/0 replies/);
  });

  it('hands the reply to the caller, which owns the socket', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, {
      parent,
      messages: [],
    });

    const onReply = jest.fn(async (_payload: any) => {});
    const screen = await render(
      <ThreadView
        visible
        parentMessage={parent}
        chat={chat}
        currentUserId={ALICE}
        deviceId={2}
        onClose={() => {}}
        onReply={onReply}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('thread-empty')).toBeTruthy();
    });

    await fireEvent.changeText(screen.getByTestId('thread-reply-input'), 'on it');
    await fireEvent.press(screen.getByTestId('thread-reply-send'));

    await waitFor(() => {
      expect(onReply).toHaveBeenCalledTimes(1);
    });
    expect(onReply).toHaveBeenCalledWith({
      replyToId: PARENT_ID,
      content: 'on it',
    });
  });

  it('keeps the text and shows the reason when the reply could not be sent', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, {
      parent,
      messages: [],
    });

    const onReply = jest.fn(async (_payload: any) => {
      throw new Error('The socket is closed');
    });

    const screen = await render(
      <ThreadView
        visible
        parentMessage={parent}
        chat={chat}
        currentUserId={ALICE}
        deviceId={2}
        onClose={() => {}}
        onReply={onReply}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('thread-empty')).toBeTruthy();
    });

    await fireEvent.changeText(screen.getByTestId('thread-reply-input'), 'on it');
    await fireEvent.press(screen.getByTestId('thread-reply-send'));

    await waitFor(() => {
      expect(screen.getByTestId('thread-reply-error')).toBeTruthy();
    });
    expect(screen.getByTestId('thread-reply-error')).toHaveTextContent(
      /The socket is closed/,
    );
    // The text is still there — a failed send must not eat what was typed.
    expect(screen.getByTestId('thread-reply-input').props.value).toBe('on it');
  });
});
