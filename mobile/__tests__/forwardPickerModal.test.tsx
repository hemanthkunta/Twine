import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import ForwardPickerModal from '../src/components/ForwardPickerModal';
import api from '../src/services/api';
import E2EEService from '../src/services/e2ee';
import type { Chat, Message } from '../src/types';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';
import { resetAsyncStorage } from '../test/mocks/async-storage';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/** A direct chat with Bob — sealable. */
const BOB_CHAT: Chat = {
  id: 'chat_alice_bob_101',
  type: 'DIRECT',
  is_e2ee: true,
  peer_user: { id: BOB, username: 'bob', display_name: 'Bob' },
  created_at: '2026-11-29T10:00:00.000Z',
  updated_at: '2026-11-29T10:00:00.000Z',
};

/** A group chat — sealable through the sender-key chain. */
const GROUP_CHAT: Chat = {
  id: 'chat_group_1',
  type: 'GROUP',
  title: 'Team',
  is_e2ee: true,
  created_at: '2026-11-29T10:00:00.000Z',
  updated_at: '2026-11-29T10:00:00.000Z',
};

/** A channel — broadcast only, so it cannot be sealed. */
const CHANNEL_CHAT: Chat = {
  id: 'chat_channel_1',
  type: 'CHANNEL',
  title: 'News',
  is_e2ee: false,
  created_at: '2026-11-29T10:00:00.000Z',
  updated_at: '2026-11-29T10:00:00.000Z',
};

const CHATS = [BOB_CHAT, GROUP_CHAT, CHANNEL_CHAT];
const DEVICE_ID = 7;

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg_1',
    chat_id: BOB_CHAT.id,
    sender_id: BOB,
    type: 'TEXT',
    content_text: 'Deploy at noon?',
    is_edited: false,
    is_deleted: false,
    status: 'SENT',
    created_at: '2026-11-29T10:00:00.000Z',
    updated_at: '2026-11-29T10:00:00.000Z',
    ...overrides,
  };
}

/** The message the backend answers a forward with. */
function forwarded(
  id: string,
  chatId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    chat_id: chatId,
    sender_id: ALICE,
    type: 'TEXT',
    content_text: '',
    is_edited: false,
    is_deleted: false,
    status: 'SENT',
    created_at: '2026-11-29T10:01:00.000Z',
    updated_at: '2026-11-29T10:01:00.000Z',
    forwardedFrom: { messageId: 'msg_1', senderId: BOB, senderName: 'Bob' },
    ...overrides,
  };
}

/**
 * The picker is where the user decides where a message goes, so the sheet has
 * to tell the truth about three things: what is being forwarded, which
 * destinations can receive it, and what the server answered.
 *
 * The checks below drive the real sheet, the real service and the real API
 * client against the fake backend — only the Signal sealing itself is
 * stubbed, because the cipher is not what this sheet is about.
 */
describe('mobile forward picker', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    resetAsyncStorage();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    uninstallFakeServer();
  });

  function stubSealing(payloadFor: (chat: Chat) => string) {
    return jest
      .spyOn(E2EEService, 'sealForChat')
      .mockImplementation(async (_text: string, chat: Chat | null | undefined) => {
        return payloadFor(chat as Chat);
      });
  }

  it('forwards the message to the chats the user picked', async () => {
    server.reply('POST', '/messages/forward', 200, {
      messages: [
        forwarded('msg_fwd_1', BOB_CHAT.id),
        forwarded('msg_fwd_2', GROUP_CHAT.id),
      ],
    });
    stubSealing((chat) => `sealed-${chat.id}`);
    const onForwarded = jest.fn();
    const onClose = jest.fn();

    const screen = await render(
      <ForwardPickerModal
        visible
        message={message()}
        sourceChat={BOB_CHAT}
        chats={CHATS}
        currentUserId={ALICE}
        deviceId={DEVICE_ID}
        onClose={onClose}
        onForwarded={onForwarded}
      />,
    );

    await fireEvent.press(screen.getByTestId(`forward-chat-${BOB_CHAT.id}`));
    await fireEvent.press(screen.getByTestId(`forward-chat-${GROUP_CHAT.id}`));

    expect(screen.getByTestId('forward-selected-count')).toHaveTextContent('2 selected');

    await act(async () => {
      await fireEvent.press(screen.getByTestId('forward-submit'));
    });

    await waitFor(() => {
      expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(1);
    });

    const body = server.requestsFor('POST', '/messages/forward')[0].body;
    expect(body.messageId).toBe('msg_1');
    expect(body.targetChatIds).toEqual([BOB_CHAT.id, GROUP_CHAT.id]);
    expect(body.destinationPayloads).toEqual({
      [BOB_CHAT.id]: `sealed-${BOB_CHAT.id}`,
      [GROUP_CHAT.id]: `sealed-${GROUP_CHAT.id}`,
    });

    expect(onForwarded).toHaveBeenCalledTimes(1);
    const handedOverIds = onForwarded.mock.calls[0][0] as string[];
    const handedOverMessages = onForwarded.mock.calls[0][1] as Message[];
    expect(handedOverIds).toEqual([BOB_CHAT.id, GROUP_CHAT.id]);
    expect(handedOverMessages.map((m) => m.id)).toEqual(['msg_fwd_1', 'msg_fwd_2']);
    // The body of a sealed copy is only known on this device.
    expect(handedOverMessages[0].content_text).toBe('Deploy at noon?');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the message that is going to be forwarded', async () => {
    const screen = await render(
      <ForwardPickerModal
        visible
        message={message()}
        sourceChat={BOB_CHAT}
        chats={CHATS}
        currentUserId={ALICE}
        deviceId={DEVICE_ID}
        onClose={() => {}}
        onForwarded={() => {}}
      />,
    );

    expect(screen.getByTestId('forward-preview')).toHaveTextContent('Deploy at noon?');
    // The row carries the chat's name and its type.
    expect(screen.getByTestId('forward-chat-chat_alice_bob_101')).toHaveTextContent(/Bob/);
    expect(screen.getByTestId('forward-chat-chat_group_1')).toHaveTextContent(/Team/);
  });

  it('reports the error the server answered with and keeps the sheet open', async () => {
    server.reply('POST', '/messages/forward', 400, {
      error: 'Encrypted forwards require fresh destination ciphertext',
    });
    stubSealing((chat) => `sealed-${chat.id}`);
    const onForwarded = jest.fn();
    const onClose = jest.fn();

    const screen = await render(
      <ForwardPickerModal
        visible
        message={message()}
        sourceChat={BOB_CHAT}
        chats={CHATS}
        currentUserId={ALICE}
        deviceId={DEVICE_ID}
        onClose={onClose}
        onForwarded={onForwarded}
      />,
    );

    await fireEvent.press(screen.getByTestId(`forward-chat-${BOB_CHAT.id}`));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('forward-submit'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('forward-error')).toBeTruthy();
    });
    expect(screen.getByTestId('forward-error')).toHaveTextContent(
      'Encrypted forwards require fresh destination ciphertext',
    );
    // A failed forward is not a forward: nothing is handed over and the sheet
    // stays open.
    expect(onForwarded).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('reports a refusal the service made and sends nothing', async () => {
    jest
      .spyOn(E2EEService, 'decryptIncoming')
      .mockImplementation(async (target: Message) => {
        target.content_text = '[Unable to decrypt this message]';
      });
    const onForwarded = jest.fn();

    const screen = await render(
      <ForwardPickerModal
        visible
        message={message({ ciphertext_payload: 'source-ciphertext', content_text: '' })}
        sourceChat={BOB_CHAT}
        chats={CHATS}
        currentUserId={ALICE}
        deviceId={DEVICE_ID}
        onClose={() => {}}
        onForwarded={onForwarded}
      />,
    );

    expect(screen.getByTestId('forward-source-warning')).toHaveTextContent(
      /has not been opened on this device/i,
    );

    await fireEvent.press(screen.getByTestId(`forward-chat-${BOB_CHAT.id}`));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('forward-submit'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('forward-error')).toBeTruthy();
    });
    expect(screen.getByTestId('forward-error')).toHaveTextContent(
      'Open and decrypt this message before forwarding it.',
    );
    expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(0);
    expect(onForwarded).not.toHaveBeenCalled();
  });

  it('marks a destination that cannot receive an encrypted forward and refuses to pick it', async () => {
    const screen = await render(
      <ForwardPickerModal
        visible
        message={message({ ciphertext_payload: 'source-ciphertext' })}
        sourceChat={BOB_CHAT}
        chats={CHATS}
        currentUserId={ALICE}
        deviceId={DEVICE_ID}
        onClose={() => {}}
        onForwarded={() => {}}
      />,
    );

    expect(screen.getByTestId('forward-encrypted-note')).toHaveTextContent(
      /sealed again for every destination/i,
    );
    // The channel cannot be sealed, and the sheet says so instead of quietly
    // sending the body in the clear.
    expect(
      screen.getByTestId(`forward-chat-${CHANNEL_CHAT.id}-unavailable`),
    ).toHaveTextContent('Cannot receive encrypted forwards');
    // A chat that can be sealed carries no such warning.
    expect(
      screen.queryByTestId(`forward-chat-${BOB_CHAT.id}-unavailable`),
    ).toBeNull();

    await fireEvent.press(screen.getByTestId(`forward-chat-${CHANNEL_CHAT.id}`));
    expect(screen.getByTestId('forward-selected-count')).toHaveTextContent('0 selected');

    await act(async () => {
      await fireEvent.press(screen.getByTestId('forward-submit'));
    });

    // Nothing was sent: the unusable destination was never selected.
    expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(0);
  });

  it('sends nothing while no destination is selected', async () => {
    const onForwarded = jest.fn();

    const screen = await render(
      <ForwardPickerModal
        visible
        message={message()}
        sourceChat={BOB_CHAT}
        chats={CHATS}
        currentUserId={ALICE}
        deviceId={DEVICE_ID}
        onClose={() => {}}
        onForwarded={onForwarded}
      />,
    );

    await act(async () => {
      await fireEvent.press(screen.getByTestId('forward-submit'));
    });

    expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(0);
    expect(onForwarded).not.toHaveBeenCalled();
  });

  it('hides the sender name when the user asks for it', async () => {
    server.reply('POST', '/messages/forward', 200, {
      messages: [forwarded('msg_fwd_1', BOB_CHAT.id)],
    });
    stubSealing((chat) => `sealed-${chat.id}`);

    const screen = await render(
      <ForwardPickerModal
        visible
        message={message()}
        sourceChat={BOB_CHAT}
        chats={CHATS}
        currentUserId={ALICE}
        deviceId={DEVICE_ID}
        onClose={() => {}}
        onForwarded={() => {}}
      />,
    );

    await fireEvent(
      screen.getByTestId('forward-hide-attribution'),
      'valueChange',
      true,
    );
    await fireEvent.press(screen.getByTestId(`forward-chat-${BOB_CHAT.id}`));
    await act(async () => {
      await fireEvent.press(screen.getByTestId('forward-submit'));
    });

    await waitFor(() => {
      expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(1);
    });
    expect(server.requestsFor('POST', '/messages/forward')[0].body.hideAttribution).toBe(
      true,
    );
  });
});
