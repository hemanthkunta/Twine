import { readHistory } from '../src/services/historyCacheCipher';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import OfflineStorageService from '../src/services/offlineStorage';
import { Message } from '../src/types';
import { countWrites, peekAsyncStorage, resetAsyncStorage } from '../test/mocks/async-storage';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';
const CHAT = 'chat_alice_bob';

/** The key the cache keeps the messages of a chat under. */
function storageKey(userId: string, chatId: string): string {
  return `offline.messages.v1:${userId}:${chatId}`;
}

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg_1',
    chat_id: CHAT,
    sender_id: ALICE,
    type: 'TEXT',
    content_text: '',
    ciphertext_payload: 'ciphertext-1',
    is_deleted: false,
    is_edited: false,
    status: 'SENT',
    created_at: '2026-11-28T10:00:00.000Z',
    updated_at: '2026-11-28T10:00:00.000Z',
    ...overrides,
  };
}

/** What the cache kept for a chat. */
async function stored(userId: string, chatId: string): Promise<Array<{ content_text: string }>> {
  const raw = peekAsyncStorage(storageKey(userId, chatId));
  return raw ? readHistory(storageKey(userId, chatId),raw) : [];
}

/**
 * The local cache of the conversations.
 *
 * A Signal message key is single-use, so the body of a message that was
 * opened once can never be read again — the local cache is the only place it
 * survives. These checks pin down the rules that keep it from destroying the
 * bodies it already holds, and the races that could lose them.
 */
describe('mobile offline cache', () => {
  it('binds a cached outgoing body to the recovered id only once after restart', async () => {
    const row = message({id:'temp_123',content_text:'saved locally'});
    await AsyncStorage.setItem(storageKey(ALICE, CHAT), JSON.stringify([row]));
    const ack = {temp_id:row.id, chat_id:CHAT, message_id:'msg_confirmed', status:'READ' as const};
    await OfflineStorageService.confirmCachedSend(ALICE, ack);
    await OfflineStorageService.confirmCachedSend(ALICE, ack);
    const protectedRow = peekAsyncStorage(storageKey(ALICE, CHAT))!;
    expect(protectedRow).not.toContain('saved locally');
    await expect(readHistory(storageKey(BOB, CHAT),protectedRow)).rejects.toThrow();
    expect((await stored(ALICE, CHAT))).toEqual([expect.objectContaining({
      id:'msg_confirmed',content_text:'saved locally',
    })]);
  });

  beforeEach(() => {
    resetAsyncStorage();
    OfflineStorageService.dropMemoryCache();
    jest.restoreAllMocks();
  });

  it('can confirm a queued delivery older than a full cached history page', async () => {
    const page = Array.from({length:300},(_,i)=>message({id:'history-'+i,ciphertext_payload:'sealed-'+i}));
    await OfflineStorageService.saveMessagesLocally(BOB,page);
    const late=message({id:'delayed',created_at:'2020-01-01T00:00:00.000Z'});
    await OfflineStorageService.saveMessageLocally(BOB,late,true);
    expect(await OfflineStorageService.persistedDelivery(BOB,late)).toBe(true);
    expect(await OfflineStorageService.persistedDelivery(BOB,{...late,ciphertext_payload:'other'})).toBe(false);
    expect((await stored(BOB,CHAT))).toHaveLength(300);
  });

  it('recognises socket replays after restart without suppressing history-only deliveries', async () => {
    const msg = message({ content_text: 'opened' });
    await OfflineStorageService.saveMessageLocally(BOB, msg);
    OfflineStorageService.dropMemoryCache();
    expect(await OfflineStorageService.wasDelivered(BOB, msg)).toBe(false);
    await OfflineStorageService.saveMessageLocally(BOB, msg, true);
    await OfflineStorageService.saveMessageLocally(BOB, msg);
    OfflineStorageService.dropMemoryCache();
    expect(await OfflineStorageService.wasDelivered(BOB, msg)).toBe(true);
    expect(await OfflineStorageService.wasDelivered(ALICE, msg)).toBe(false);
    expect(await OfflineStorageService.wasDelivered(BOB, { ...msg, chat_id: 'other' })).toBe(false);
    expect(await OfflineStorageService.wasDelivered(BOB, { ...msg, id: 'new' })).toBe(false);
    await OfflineStorageService.clearMessagesForChat(BOB, CHAT);
    OfflineStorageService.dropMemoryCache();
    expect(await OfflineStorageService.wasDelivered(BOB, msg)).toBe(false);
  });

  it('keeps a body and finds it again', async () => {
    await OfflineStorageService.saveMessageLocally(
      ALICE,
      message({ content_text: 'hello there' }),
    );

    const cached = await OfflineStorageService.getLocalMessages(ALICE, CHAT);
    expect(cached).toHaveLength(1);
    expect(cached[0].content_text).toBe('hello there');
  });

  it('never lets a placeholder overwrite a body it already holds', async () => {
    await OfflineStorageService.saveMessageLocally(
      ALICE,
      message({ content_text: 'the real body' }),
    );

    // A later open that failed must not destroy the body.
    await OfflineStorageService.saveMessageLocally(
      ALICE,
      message({ content_text: '[Unable to decrypt this message]' }),
    );

    const cached = await OfflineStorageService.getLocalMessages(ALICE, CHAT);
    expect(cached[0].content_text).toBe('the real body');
  });

  it('finds a body that was cached under another id', async () => {
    // A send that is still in flight carries a temporary id; the server gives
    // it a real one later. The body belongs to both.
    await OfflineStorageService.saveMessageLocally(
      ALICE,
      message({ id: 'temp_123', content_text: 'sent from this phone' }),
    );

    const known = await OfflineStorageService.findKnownBody(
      ALICE,
      message({ id: 'msg_real', content_text: '' }),
    );
    expect(known).toBe('sent from this phone');
  });

  it('keeps the accounts apart', async () => {
    await OfflineStorageService.saveMessageLocally(
      ALICE,
      message({ content_text: 'alice sees this' }),
    );

    const known = await OfflineStorageService.findKnownBody(
      BOB,
      message({ content_text: '' }),
    );
    expect(known).toBeNull();
    expect((await stored(BOB, CHAT))).toHaveLength(0);
  });

  it('survives a restart', async () => {
    await OfflineStorageService.saveMessageLocally(
      ALICE,
      message({ content_text: 'still here after a restart' }),
    );

    // The app restarts: the in-memory index is gone, the device still has
    // the messages.
    OfflineStorageService.dropMemoryCache();

    const known = await OfflineStorageService.findKnownBody(
      ALICE,
      message({ content_text: '' }),
    );
    expect(known).toBe('still here after a restart');
  });

  it('writes a page of messages in one go', async () => {
    const page = Array.from({ length: 10 }, (_, index) =>
      message({
        id: `msg_${index}`,
        ciphertext_payload: `ciphertext-${index}`,
        content_text: `body ${index}`,
      }),
    );

    await OfflineStorageService.saveMessagesLocally(ALICE, page);

    expect(countWrites()).toBe(1);
    const cached = await OfflineStorageService.getLocalMessages(ALICE, CHAT);
    expect(cached).toHaveLength(10);
  });

  it('forgets everything on request', async () => {
    await OfflineStorageService.saveMessageLocally(
      ALICE,
      message({ content_text: 'secret' }),
    );
    await OfflineStorageService.clearAll();

    const known = await OfflineStorageService.findKnownBody(
      ALICE,
      message({ content_text: '' }),
    );
    expect(known).toBeNull();
    expect(peekAsyncStorage(storageKey(ALICE, CHAT))).toBeNull();
  });

  /**
   * A history page is opened with `Promise.all`: every message asks for the
   * chat at the same time. The reads must be shared — one read, one array —
   * or the array that holds a recovered body is replaced by a later read and
   * the body is dropped for good.
   */
  describe('concurrent reads of one chat', () => {
    it('shares one read and one array between the callers', async () => {
      const reads = jest.spyOn(AsyncStorage, 'getItem');

      const first = OfflineStorageService['load'](ALICE, CHAT);
      const second = OfflineStorageService['load'](ALICE, CHAT);
      const [one, two] = await Promise.all([first, second]);

      // One read for the whole page...
      expect(reads).toHaveBeenCalledTimes(1);
      // ...and one array, so a body that is merged into it is seen by
      // everybody who waits for the same chat.
      expect(one).toBe(two);
    });

    it('keeps every body when a page is opened at once', async () => {
      // Two messages of one page, opened at the same time: each of them
      // loads the chat and merges its body into the array it got.
      await Promise.all([
        OfflineStorageService.saveMessagesLocally(ALICE, [
          message({ id: 'msg_1', ciphertext_payload: 'ciphertext-1', content_text: 'body one' }),
        ]),
        OfflineStorageService.saveMessagesLocally(ALICE, [
          message({ id: 'msg_2', ciphertext_payload: 'ciphertext-2', content_text: 'body two' }),
        ]),
      ]);

      expect((await stored(ALICE, CHAT)).map((row) => row.content_text).sort()).toEqual([
        'body one',
        'body two',
      ]);
    });

    it('keeps a body that was merged through one of the readers', async () => {
      const [one, two] = await Promise.all([
        OfflineStorageService['load'](ALICE, CHAT),
        OfflineStorageService['load'](ALICE, CHAT),
      ]);

      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ content_text: 'the only copy' }),
      );

      // The body is in the array everybody shares...
      expect(one.map((row) => row.content_text)).toEqual(['the only copy']);
      expect(two.map((row) => row.content_text)).toEqual(['the only copy']);
      // ...and it reached the device.
      expect((await stored(ALICE, CHAT)).map((row) => row.content_text)).toEqual([
        'the only copy',
      ]);
    });
  });

  /**
   * A sign-out drops the cache. A decrypt that is still running must not put
   * the body it recovered back into the storage: the bodies of the account
   * that was signed out do not survive the sign-out.
   */
  describe('a sign-out during a decrypt', () => {
    it('does not write a body back when the write is in flight', async () => {
      // The decrypt is in flight: it is reading the chat when the user signs
      // out.
      const save = OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ content_text: 'the only copy' }),
      );

      await OfflineStorageService.clearAll();
      await save;
      await OfflineStorageService.flush();

      expect(peekAsyncStorage(storageKey(ALICE, CHAT))).toBeNull();
    });

    it('does not write a body back when the cache is cleared between the read and the write', async () => {
      // The decrypt opens the message: the cache is read first...
      await OfflineStorageService.findKnownBody(ALICE, message({ content_text: '' }));

      // ...the user signs out...
      await OfflineStorageService.clearAll();

      // ...and the decrypt finishes and keeps the body it recovered.
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ content_text: 'the only copy' }),
      );
      await OfflineStorageService.flush();

      expect(peekAsyncStorage(storageKey(ALICE, CHAT))).toBeNull();
    });

    it('does not resurrect the cache of the signed-out account', async () => {
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ content_text: 'secret' }),
      );

      await OfflineStorageService.clearAll();

      // The in-memory index is empty as well.
      const cached = await OfflineStorageService.getLocalMessages(ALICE, CHAT);
      expect(cached).toHaveLength(0);
      expect(peekAsyncStorage(storageKey(ALICE, CHAT))).toBeNull();
    });

    it('keeps the other chats of a batch', async () => {
      const other = 'chat_other';

      // The chat was read before the sign-out...
      await OfflineStorageService.findKnownBody(ALICE, message({ content_text: '' }));
      await OfflineStorageService.clearAll();

      // ...the other chat was never read at all...
      await OfflineStorageService.saveMessagesLocally(ALICE, [
        message({ chat_id: CHAT, content_text: 'from the old session' }),
        message({ id: 'msg_2', chat_id: other, ciphertext_payload: 'ciphertext-2', content_text: 'from the new session' }),
      ]);

      expect(peekAsyncStorage(storageKey(ALICE, CHAT))).toBeNull();
      expect((await stored(ALICE, other)).map((row) => row.content_text)).toEqual([
        'from the new session',
      ]);
    });

    it('writes again once the account reads the chat in the new session', async () => {
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ content_text: 'secret' }),
      );
      await OfflineStorageService.clearAll();

      // The new session reads the chat...
      await OfflineStorageService.findKnownBody(ALICE, message({ content_text: '' }));
      // ...and the cache works again.
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ id: 'msg_2', ciphertext_payload: 'ciphertext-2', content_text: 'body two' }),
      );

      expect((await stored(ALICE, CHAT)).map((row) => row.content_text)).toEqual(['body two']);
    });

    it('writes again once the chat is open in the new session', async () => {
      // The chat was read in the old session...
      await OfflineStorageService.findKnownBody(ALICE, message({ content_text: '' }));
      await OfflineStorageService.clearAll();

      // ...the user opens it again and sends a message straight away, before
      // anything of the chat was read: the chat belongs to the new session.
      OfflineStorageService.markChatRead(ALICE, CHAT);
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ id: 'msg_2', ciphertext_payload: 'ciphertext-2', content_text: 'body two' }),
      );

      expect((await stored(ALICE, CHAT)).map((row) => row.content_text)).toEqual(['body two']);
    });

    it('still refuses the body of the session that ended', async () => {
      // The chat was read before the sign-out...
      await OfflineStorageService.findKnownBody(ALICE, message({ content_text: '' }));
      await OfflineStorageService.clearAll();

      // ...and nobody opened it again: the decrypt that was still running
      // must not put its body back.
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ content_text: 'the only copy' }),
      );
      await OfflineStorageService.flush();

      expect(peekAsyncStorage(storageKey(ALICE, CHAT))).toBeNull();
    });
  });

  /**
   * The disappearing timer reaches the cache too.
   *
   * The server deletes an expired message, but the phone keeps a copy of
   * every body it ever decrypted — and that copy has to disappear with the
   * message. A body that outlives its message is a body the server does not
   * have any more.
   */
  describe('a message that has disappeared', () => {
    it('is not handed out any more', async () => {
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({
          content_text: 'a secret',
          expires_at: '2000-01-01 00:00:00',
        }),
      );

      const cached = await OfflineStorageService.getLocalMessages(ALICE, CHAT);
      expect(cached).toHaveLength(0);
    });

    it('keeps a message that has not expired yet', async () => {
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({
          content_text: 'a secret',
          expires_at: '2999-01-01 00:00:00',
        }),
      );

      const cached = await OfflineStorageService.getLocalMessages(ALICE, CHAT);
      expect(cached).toHaveLength(1);
      expect(cached[0].content_text).toBe('a secret');
    });

    it('keeps a message without an expiry', async () => {
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({ content_text: 'a secret', expires_at: null }),
      );

      const cached = await OfflineStorageService.getLocalMessages(ALICE, CHAT);
      expect(cached).toHaveLength(1);
    });

    it('is not found as a known body either', async () => {
      await OfflineStorageService.saveMessageLocally(
        ALICE,
        message({
          content_text: 'a secret',
          expires_at: '2000-01-01 00:00:00',
        }),
      );

      const known = await OfflineStorageService.findKnownBody(
        ALICE,
        message({ content_text: '', expires_at: '2000-01-01 00:00:00' }),
      );
      expect(known).toBeNull();
    });
  });
});
