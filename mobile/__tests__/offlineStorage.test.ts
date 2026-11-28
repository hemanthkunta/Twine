import { beforeEach, describe, expect, it } from '@jest/globals';
import OfflineStorageService from '../src/services/offlineStorage';
import { Message } from '../src/types';
import { countWrites, resetAsyncStorage } from '../test/mocks/async-storage';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg_1',
    chat_id: 'chat_alice_bob',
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

/**
 * The local cache of the conversations.
 *
 * A Signal message key is single-use, so the body of a message that was
 * opened once can never be read again — the local cache is the only place it
 * survives. These checks pin down the rules that keep it from destroying the
 * bodies it already holds.
 */
describe('mobile offline cache', () => {
  beforeEach(() => {
    resetAsyncStorage();
    OfflineStorageService.dropMemoryCache();
  });

  it('keeps a body and finds it again', async () => {
    await OfflineStorageService.saveMessageLocally(
      ALICE,
      message({ content_text: 'hello there' }),
    );

    const cached = await OfflineStorageService.getLocalMessages(
      ALICE,
      'chat_alice_bob',
    );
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

    const cached = await OfflineStorageService.getLocalMessages(
      ALICE,
      'chat_alice_bob',
    );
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
    const cached = await OfflineStorageService.getLocalMessages(
      ALICE,
      'chat_alice_bob',
    );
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
  });
});
