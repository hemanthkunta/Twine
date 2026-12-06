import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import api, { ApiError, NETWORK_ERROR_CODE } from '../src/services/api';
import E2EEService from '../src/services/e2ee';
import ForwardService from '../src/services/forward.service';
import type { Chat, Message } from '../src/types';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/** A direct chat with Bob — the one kind of chat that is always sealable. */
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
 * Forwarding is the one place where the client can be *quietly* wrong: a
 * placeholder that is forwarded looks like a message, a failed call that is
 * swallowed looks like a delivery, and an encrypted message that is
 * downgraded to plaintext leaks the body the user thought was protected.
 *
 * The checks below drive the real service and the real API client against the
 * fake backend, so the request body and the failures are the ones the server
 * would actually see.
 */
describe('mobile forward service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    uninstallFakeServer();
  });

  /** Pretend the destination could be sealed, without the Signal machinery. */
  function stubSealing(payloadFor: (chat: Chat) => string) {
    return jest
      .spyOn(E2EEService, 'sealForChat')
      .mockImplementation(async (_text: string, chat: Chat | null | undefined) => {
        return payloadFor(chat as Chat);
      });
  }

  it('forwards a plaintext message with the body the backend expects', async () => {
    server.reply('POST', '/messages/forward', 200, {
      messages: [
        forwarded('msg_fwd_1', BOB_CHAT.id),
        forwarded('msg_fwd_2', CHANNEL_CHAT.id, { content_text: 'Deploy at noon?' }),
      ],
    });
    stubSealing((chat) => `sealed-${chat.id}`);

    const outcome = await ForwardService.forward({
      message: message(),
      sourceChat: BOB_CHAT,
      targetChats: [BOB_CHAT, CHANNEL_CHAT],
      currentUserId: ALICE,
      deviceId: DEVICE_ID,
    });

    const requests = server.requestsFor('POST', '/messages/forward');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({
      messageId: 'msg_1',
      targetChatIds: [BOB_CHAT.id, CHANNEL_CHAT.id],
      hideAttribution: false,
      // The sealable chat gets a fresh ciphertext; the channel cannot be
      // sealed, so the server copies the plaintext there.
      destinationPayloads: { [BOB_CHAT.id]: `sealed-${BOB_CHAT.id}` },
    });
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');

    expect(outcome.targetChatIds).toEqual([BOB_CHAT.id, CHANNEL_CHAT.id]);
    expect(outcome.messages.map((m) => m.id)).toEqual(['msg_fwd_1', 'msg_fwd_2']);
    // The server cannot know the body of a sealed copy — this device can.
    expect(outcome.messages[0].content_text).toBe('Deploy at noon?');
    expect(outcome.messages[1].content_text).toBe('Deploy at noon?');
  });

  it('seals the source again for every destination of an encrypted message', async () => {
    server.reply('POST', '/messages/forward', 200, {
      messages: [
        forwarded('msg_fwd_1', BOB_CHAT.id),
        forwarded('msg_fwd_2', GROUP_CHAT.id),
      ],
    });
    const seal = stubSealing((chat) => `sealed-${chat.id}`);

    await ForwardService.forward({
      message: message({ ciphertext_payload: 'source-ciphertext' }),
      sourceChat: BOB_CHAT,
      targetChats: [BOB_CHAT, GROUP_CHAT],
      currentUserId: ALICE,
      deviceId: DEVICE_ID,
    });

    const body = server.requestsFor('POST', '/messages/forward')[0].body;
    expect(body.destinationPayloads).toEqual({
      [BOB_CHAT.id]: `sealed-${BOB_CHAT.id}`,
      [GROUP_CHAT.id]: `sealed-${GROUP_CHAT.id}`,
    });
    // The source ciphertext is never copied into a destination.
    expect(Object.values(body.destinationPayloads)).not.toContain('source-ciphertext');
    // The plaintext is what is sealed — never the ciphertext.
    expect(seal).toHaveBeenCalledTimes(2);
    expect(seal.mock.calls[0][0]).toBe('Deploy at noon?');
    expect(seal.mock.calls[1][0]).toBe('Deploy at noon?');
  });

  it('refuses a copy that repeats the source ciphertext, and sends nothing', async () => {
    // The server rejects a destination payload that is the source ciphertext
    // ("Encrypted forwards require fresh destination ciphertext"). The client
    // refuses it before the request instead of letting the server say no.
    stubSealing(() => 'source-ciphertext');

    await expect(
      ForwardService.forward({
        message: message({ ciphertext_payload: 'source-ciphertext' }),
        sourceChat: BOB_CHAT,
        targetChats: [BOB_CHAT],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      }),
    ).rejects.toThrow(
      'A fresh encrypted copy could not be prepared for this destination.',
    );

    expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(0);
  });

  it('refuses an encrypted message for a destination that cannot be sealed, and sends nothing', async () => {
    stubSealing((chat) => `sealed-${chat.id}`);

    await expect(
      ForwardService.forward({
        message: message({ ciphertext_payload: 'source-ciphertext' }),
        sourceChat: BOB_CHAT,
        targetChats: [BOB_CHAT, CHANNEL_CHAT],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      }),
    ).rejects.toThrow('This destination cannot receive encrypted forwards.');

    // Nothing was sent: the whole forward is refused, not downgraded.
    expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(0);
  });

  it('refuses a message that could not be opened on this device', async () => {
    jest
      .spyOn(E2EEService, 'decryptIncoming')
      .mockImplementation(async (target: Message) => {
        target.content_text = '[Unable to decrypt this message]';
      });

    await expect(
      ForwardService.forward({
        message: message({ ciphertext_payload: 'source-ciphertext', content_text: '' }),
        sourceChat: BOB_CHAT,
        targetChats: [BOB_CHAT],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      }),
    ).rejects.toThrow('Open and decrypt this message before forwarding it.');

    expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(0);
  });

  it('refuses a placeholder body even when the message carries no ciphertext', async () => {
    await expect(
      ForwardService.forward({
        message: message({ content_text: '[No envelope for this device]' }),
        sourceChat: BOB_CHAT,
        targetChats: [BOB_CHAT],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      }),
    ).rejects.toThrow('Open and decrypt this message before forwarding it.');

    expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(0);
  });

  it('does not change the message it was given', async () => {
    server.reply('POST', '/messages/forward', 200, {
      messages: [forwarded('msg_fwd_1', BOB_CHAT.id)],
    });
    const source = message({ ciphertext_payload: 'source-ciphertext', content_text: '' });
    jest.spyOn(E2EEService, 'decryptIncoming').mockImplementation(async (target: Message) => {
      target.content_text = 'Deploy at noon?';
    });
    stubSealing((chat) => `sealed-${chat.id}`);

    await ForwardService.forward({
      message: source,
      sourceChat: BOB_CHAT,
      targetChats: [BOB_CHAT],
      currentUserId: ALICE,
      deviceId: DEVICE_ID,
    });

    // The caller's message is untouched — the forward opens a copy.
    expect(source.content_text).toBe('');
  });

  it('reports the refusal the server answered with', async () => {
    server.reply('POST', '/messages/forward', 403, {
      error: 'You are not a member of chat chat_channel_1',
    });

    let caught: unknown = null;
    try {
      await ForwardService.forward({
        message: message(),
        sourceChat: BOB_CHAT,
        targetChats: [CHANNEL_CHAT],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(403);
    expect((caught as ApiError).message).toBe('You are not a member of chat chat_channel_1');
  });

  it('reports the refusal to forward a message that does not exist', async () => {
    server.reply('POST', '/messages/forward', 404, { error: 'Message not found' });
    stubSealing((chat) => `sealed-${chat.id}`);

    let caught: unknown = null;
    try {
      await ForwardService.forward({
        message: message(),
        sourceChat: BOB_CHAT,
        targetChats: [BOB_CHAT],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(404);
    expect((caught as ApiError).message).toBe('Message not found');
  });

  it('treats a 2xx without messages as a failure, not as a forward', async () => {
    server.reply('POST', '/messages/forward', 200, { messages: [] });
    stubSealing((chat) => `sealed-${chat.id}`);

    let caught: unknown = null;
    try {
      await ForwardService.forward({
        message: message(),
        sourceChat: BOB_CHAT,
        targetChats: [BOB_CHAT],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('FORWARD_INCOMPLETE');
  });

  it('treats a network failure as a failure, not as a forward', async () => {
    server.fail('POST', '/messages/forward');
    stubSealing((chat) => `sealed-${chat.id}`);

    // The request never reached the server: the failure carries the
    // transport code and **no** HTTP status.
    await expect(
      ForwardService.forward({
        message: message(),
        sourceChat: BOB_CHAT,
        targetChats: [BOB_CHAT],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      }),
    ).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });
  });

  it('sends the attribution flag the user chose', async () => {
    server.reply('POST', '/messages/forward', 200, {
      messages: [forwarded('msg_fwd_1', BOB_CHAT.id)],
    });
    stubSealing((chat) => `sealed-${chat.id}`);

    await ForwardService.forward({
      message: message(),
      sourceChat: BOB_CHAT,
      targetChats: [BOB_CHAT],
      currentUserId: ALICE,
      deviceId: DEVICE_ID,
      hideAttribution: true,
    });

    expect(server.requestsFor('POST', '/messages/forward')[0].body.hideAttribution).toBe(true);
  });

  it('refuses a forward without a destination and sends nothing', async () => {
    await expect(
      ForwardService.forward({
        message: message(),
        sourceChat: BOB_CHAT,
        targetChats: [],
        currentUserId: ALICE,
        deviceId: DEVICE_ID,
      }),
    ).rejects.toThrow('Choose at least one chat to forward to.');

    expect(server.requestsFor('POST', '/messages/forward')).toHaveLength(0);
  });
});
