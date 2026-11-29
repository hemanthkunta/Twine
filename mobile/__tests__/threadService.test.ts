import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import api from '../src/services/api';
import E2EEService from '../src/services/e2ee';
import { ThreadService } from '../src/services/thread.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

/**
 * The Signal module is replaced by a stand-in: the checks here are about the
 * thread route and the way a sealed reply is handed to the decryptor, not
 * about the Signal protocol itself (that is covered by the E2EE suites).
 */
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
const BOB = 'usr_bob_002';
const PARENT_ID = 'msg_parent_1';

function message(overrides: Record<string, unknown> = {}): any {
  return {
    id: 'msg_1',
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
    ...overrides,
  };
}

/**
 * The thread route talks to the backend through `ApiService.call`, so the
 * request building, the error mapping (`ApiError` with the server's status
 * and message) and the response parsing are all exercised for real against a
 * fake server.
 *
 * The checks pin down the contract the backend actually has — the route, the
 * response shape and the three ways it can refuse — and the way a sealed
 * reply is handed to the decryptor.
 */
describe('mobile thread service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    (E2EEService.decryptIncoming as unknown as jest.Mock).mockClear();
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('loads the parent and the replies', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, {
      parent: message({ id: PARENT_ID, thread_message_count: 2 }),
      messages: [
        message({ id: 'msg_reply_1', content_text: 'On it' }),
        message({ id: 'msg_reply_2', content_text: 'Shipping now' }),
      ],
    });

    const thread = await ThreadService.getThread(PARENT_ID, {
      currentUserId: ALICE,
      deviceId: 2,
      peerUserId: BOB,
      chat: { id: CHAT, type: 'DIRECT', is_e2ee: true } as any,
    });

    expect(thread.parent.id).toBe(PARENT_ID);
    expect(thread.messages).toHaveLength(2);
    expect(thread.messages.map((m) => m.content_text)).toEqual([
      'On it',
      'Shipping now',
    ]);
    expect(server.requestsFor('GET', `/threads/${PARENT_ID}`)).toHaveLength(1);
  });

  it('asks the server about the parent and not about a chat', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, {
      parent: message({ id: PARENT_ID }),
      messages: [],
    });

    await ThreadService.getThread(PARENT_ID, {
      currentUserId: ALICE,
      deviceId: 2,
    });

    // The route is keyed by the parent message, not by the chat.
    expect(server.requests[0].path).toBe(`/threads/${PARENT_ID}`);
  });

  it('opens a sealed reply with the conversation’s decryption context', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, {
      parent: message({ id: PARENT_ID, content_text: 'the parent' }),
      messages: [
        message({
          id: 'msg_reply_1',
          content_text: '',
          ciphertext_payload: 'envelope-1',
        }),
      ],
    });

    const chat = { id: CHAT, type: 'DIRECT', is_e2ee: true } as any;
    const thread = await ThreadService.getThread(PARENT_ID, {
      currentUserId: ALICE,
      deviceId: 2,
      peerUserId: BOB,
      chat,
    });

    expect(thread.messages[0].content_text).toBe('opened:envelope-1');

    const decrypt = E2EEService.decryptIncoming as unknown as jest.Mock;
    expect(decrypt).toHaveBeenCalledTimes(2); // the parent and the reply
    const [target, myUserId, myDeviceId, peerUserId, passedChat] =
      decrypt.mock.calls[1] as any[];
    expect(target.id).toBe('msg_reply_1');
    expect(myUserId).toBe(ALICE);
    expect(myDeviceId).toBe(2);
    expect(peerUserId).toBe(BOB);
    expect(passedChat).toBe(chat);
  });

  it('surfaces "Message not found" when the parent does not exist', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 404, {
      error: 'Message not found',
    });

    await expect(
      ThreadService.getThread(PARENT_ID, { currentUserId: ALICE, deviceId: 2 }),
    ).rejects.toThrow('Message not found');
  });

  it('surfaces "You are not a member of this chat" when the caller may not read it', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 403, {
      error: 'You are not a member of this chat',
    });

    await expect(
      ThreadService.getThread(PARENT_ID, { currentUserId: ALICE, deviceId: 2 }),
    ).rejects.toThrow('You are not a member of this chat');
  });

  it('throws when the server is unreachable instead of returning an empty thread', async () => {
    server.fail('GET', `/threads/${PARENT_ID}`, 'fetch failed');

    await expect(
      ThreadService.getThread(PARENT_ID, { currentUserId: ALICE, deviceId: 2 }),
    ).rejects.toThrow();
  });

  it('refuses to call a thread without a parent', async () => {
    await expect(
      ThreadService.getThread('   ', { currentUserId: ALICE, deviceId: 2 }),
    ).rejects.toThrow(/parent message/i);
    expect(server.requests).toHaveLength(0);
  });

  it('does not read a 200 without a reply list as "no replies"', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, {
      parent: message({ id: PARENT_ID }),
    });

    await expect(
      ThreadService.getThread(PARENT_ID, { currentUserId: ALICE, deviceId: 2 }),
    ).rejects.toThrow(/without a reply list/i);
  });

  it('does not read a 200 without a parent as an empty thread', async () => {
    server.reply('GET', `/threads/${PARENT_ID}`, 200, { messages: [] });

    await expect(
      ThreadService.getThread(PARENT_ID, { currentUserId: ALICE, deviceId: 2 }),
    ).rejects.toThrow(/without the parent message/i);
  });

  it('counts the replies the backend counted', () => {
    expect(ThreadService.replyCount(message({ thread_message_count: 3 }))).toBe(3);
    expect(ThreadService.replyCount(message({ thread_message_count: 0 }))).toBe(0);
    expect(ThreadService.replyCount(message())).toBe(0);
    expect(ThreadService.replyCount(null)).toBe(0);
    expect(
      ThreadService.replyCount(message({ thread_message_count: -2 })),
    ).toBe(0);
  });

  it('builds the payload of a reply and refuses an empty body', () => {
    expect(ThreadService.buildReplyPayload(PARENT_ID, '  on it  ')).toEqual({
      replyToId: PARENT_ID,
      content: 'on it',
    });
    expect(ThreadService.buildReplyPayload(PARENT_ID, '   ')).toBeNull();
    expect(ThreadService.buildReplyPayload('', 'on it')).toBeNull();
  });
});
