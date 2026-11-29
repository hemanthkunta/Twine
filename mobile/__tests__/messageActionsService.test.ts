import { describe, expect, it, jest } from '@jest/globals';
import {
  MESSAGE_ACTION_ERROR_CODES,
  MessageActionsService,
  applyMessageDeleted,
  applyMessageEdited,
  applyPinnedMessage,
  applyReactionUpdate,
  canDeleteMessage,
  canEditMessage,
  canPinMessage,
  normalizeReactions,
  summarizeReactions,
  toggleReaction,
  type FrameSender,
  type MessageActionFailure,
} from '../src/services/messageActions.service';
import type { Chat, Message, Reaction } from '../src/types';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

const CHAT_ID = 'chat_alice_bob_101';
const MESSAGE_ID = 'msg_1';

/** A sender that records the frames it was given. */
function makeSender() {
  return jest.fn((_type: string, _payload: unknown) => {});
}

/** The error a refusal raised, or a loud failure when nothing was raised. */
function refusal(run: () => void): MessageActionFailure {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    const failure = err as MessageActionFailure;
    expect(typeof failure.message).toBe('string');
    expect(failure.message.length).toBeGreaterThan(0);
    return failure;
  }
  throw new Error('expected the service to refuse the request');
}

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: MESSAGE_ID,
    chat_id: CHAT_ID,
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

function makeChat(overrides: Partial<Chat> = {}): Chat {
  return {
    id: CHAT_ID,
    type: 'DIRECT',
    is_e2ee: true,
    created_at: '2026-11-29T10:00:00.000Z',
    updated_at: '2026-11-29T10:00:00.000Z',
    ...overrides,
  };
}

/**
 * The message actions — the frames the phone sends and the broadcasts it
 * applies.
 *
 * The checks below are about the *contract* with the backend: the frame
 * types and their snake_case payloads have to be exactly what the server's
 * handlers read, a refusal has to happen before anything is sent, and a
 * broadcast has to be applied without changing the state it was given.
 */
describe('mobile message actions service', () => {
  describe('frames the client sends', () => {
    it('sends chat:react with the snake_case payload', () => {
      const sender = makeSender();

      MessageActionsService.react(sender as FrameSender, {
        messageId: MESSAGE_ID,
        chatId: CHAT_ID,
        emoji: '👍',
      });

      expect(sender).toHaveBeenCalledTimes(1);
      expect(sender).toHaveBeenCalledWith('chat:react', {
        message_id: MESSAGE_ID,
        chat_id: CHAT_ID,
        emoji: '👍',
      });
    });

    it('sends chat:edit_message with the new text as content_text', () => {
      const sender = makeSender();

      MessageActionsService.edit(sender as FrameSender, {
        messageId: MESSAGE_ID,
        chatId: CHAT_ID,
        content: '  Deploy at eleven?  ',
      });

      expect(sender).toHaveBeenCalledTimes(1);
      expect(sender).toHaveBeenCalledWith('chat:edit_message', {
        message_id: MESSAGE_ID,
        chat_id: CHAT_ID,
        content_text: 'Deploy at eleven?',
      });
    });

    it('sends chat:delete_message with the message and the chat', () => {
      const sender = makeSender();

      MessageActionsService.remove(sender as FrameSender, {
        messageId: MESSAGE_ID,
        chatId: CHAT_ID,
      });

      expect(sender).toHaveBeenCalledTimes(1);
      expect(sender).toHaveBeenCalledWith('chat:delete_message', {
        message_id: MESSAGE_ID,
        chat_id: CHAT_ID,
      });
    });

    it('sends chat:pin_message with the next pinned state', () => {
      const sender = makeSender();

      MessageActionsService.pin(sender as FrameSender, {
        messageId: MESSAGE_ID,
        chatId: CHAT_ID,
        isPinned: true,
      });

      expect(sender).toHaveBeenCalledTimes(1);
      expect(sender).toHaveBeenCalledWith('chat:pin_message', {
        message_id: MESSAGE_ID,
        chat_id: CHAT_ID,
        is_pinned: true,
      });
    });

    it('unpins with is_pinned false', () => {
      const sender = makeSender();

      MessageActionsService.pin(sender as FrameSender, {
        messageId: MESSAGE_ID,
        chatId: CHAT_ID,
        isPinned: false,
      });

      expect(sender).toHaveBeenCalledWith('chat:pin_message', {
        message_id: MESSAGE_ID,
        chat_id: CHAT_ID,
        is_pinned: false,
      });
    });
  });

  describe('refusals', () => {
    it('refuses a reaction without a message id — and sends nothing', () => {
      const sender = makeSender();

      const failure = refusal(() =>
        MessageActionsService.react(sender as FrameSender, {
          messageId: '   ',
          chatId: CHAT_ID,
          emoji: '👍',
        }),
      );

      expect(failure.code).toBe(MESSAGE_ACTION_ERROR_CODES.invalidMessageId);
      expect(sender).not.toHaveBeenCalled();
    });

    it('refuses a reaction without a chat id — and sends nothing', () => {
      const sender = makeSender();

      const failure = refusal(() =>
        MessageActionsService.react(sender as FrameSender, {
          messageId: MESSAGE_ID,
          chatId: '',
          emoji: '👍',
        }),
      );

      expect(failure.code).toBe(MESSAGE_ACTION_ERROR_CODES.invalidChatId);
      expect(sender).not.toHaveBeenCalled();
    });

    it('refuses a reaction without an emoji — and sends nothing', () => {
      const sender = makeSender();

      const failure = refusal(() =>
        MessageActionsService.react(sender as FrameSender, {
          messageId: MESSAGE_ID,
          chatId: CHAT_ID,
          emoji: '  ',
        }),
      );

      expect(failure.code).toBe(MESSAGE_ACTION_ERROR_CODES.invalidEmoji);
      expect(sender).not.toHaveBeenCalled();
    });

    it('refuses an edit without a message id', () => {
      const sender = makeSender();

      const failure = refusal(() =>
        MessageActionsService.edit(sender as FrameSender, {
          messageId: '',
          chatId: CHAT_ID,
          content: 'hello',
        }),
      );

      expect(failure.code).toBe(MESSAGE_ACTION_ERROR_CODES.invalidMessageId);
      expect(sender).not.toHaveBeenCalled();
    });

    it('refuses an edit with an empty body', () => {
      const sender = makeSender();

      const failure = refusal(() =>
        MessageActionsService.edit(sender as FrameSender, {
          messageId: MESSAGE_ID,
          chatId: CHAT_ID,
          content: '   ',
        }),
      );

      expect(failure.code).toBe(MESSAGE_ACTION_ERROR_CODES.emptyContent);
      expect(sender).not.toHaveBeenCalled();
    });

    it('refuses a delete without a chat id', () => {
      const sender = makeSender();

      const failure = refusal(() =>
        MessageActionsService.remove(sender as FrameSender, {
          messageId: MESSAGE_ID,
          chatId: '',
        }),
      );

      expect(failure.code).toBe(MESSAGE_ACTION_ERROR_CODES.invalidChatId);
      expect(sender).not.toHaveBeenCalled();
    });

    it('refuses a pin without a message id', () => {
      const sender = makeSender();

      const failure = refusal(() =>
        MessageActionsService.pin(sender as FrameSender, {
          messageId: '',
          chatId: CHAT_ID,
          isPinned: true,
        }),
      );

      expect(failure.code).toBe(MESSAGE_ACTION_ERROR_CODES.invalidMessageId);
      expect(sender).not.toHaveBeenCalled();
    });

    it('refuses a pin that does not say what to do', () => {
      const sender = makeSender();

      const failure = refusal(() =>
        MessageActionsService.pin(sender as FrameSender, {
          messageId: MESSAGE_ID,
          chatId: CHAT_ID,
          isPinned: undefined as unknown as boolean,
        }),
      );

      expect(failure.message).toMatch(/isPinned/);
      expect(sender).not.toHaveBeenCalled();
    });
  });

  describe('who may do what', () => {
    it('lets the sender edit and delete their own message', () => {
      const message = makeMessage({ sender_id: BOB });

      expect(canEditMessage(message, BOB)).toBe(true);
      expect(canDeleteMessage(message, BOB)).toBe(true);
    });

    it('does not let anybody else edit or delete it', () => {
      const message = makeMessage({ sender_id: BOB });

      expect(canEditMessage(message, ALICE)).toBe(false);
      expect(canDeleteMessage(message, ALICE)).toBe(false);
    });

    it('does not let anybody edit or delete a deleted message', () => {
      const message = makeMessage({ sender_id: BOB, is_deleted: true });

      expect(canEditMessage(message, BOB)).toBe(false);
      expect(canDeleteMessage(message, BOB)).toBe(false);
    });

    it('lets any member pin a message', () => {
      const message = makeMessage({ sender_id: BOB });

      expect(canPinMessage(message, ALICE)).toBe(true);
      expect(canPinMessage(message, BOB)).toBe(true);
    });

    it('does not let anybody pin a deleted message', () => {
      const message = makeMessage({ sender_id: BOB, is_deleted: true });

      expect(canPinMessage(message, BOB)).toBe(false);
    });
  });

  describe('reactions', () => {
    it('turns the server shape into the mobile shape', () => {
      const reactions = normalizeReactions({ '👍': [ALICE, BOB], '🎉': [BOB] });

      expect(reactions).toEqual([
        { emoji: '👍', count: 2, users: [ALICE, BOB] },
        { emoji: '🎉', count: 1, users: [BOB] },
      ]);
    });

    it('adds the reaction of this user', () => {
      const reactions = toggleReaction([{ emoji: '👍', count: 1, users: [BOB] }], '👍', ALICE);

      expect(reactions).toEqual([{ emoji: '👍', count: 2, users: [BOB, ALICE] }]);
    });

    it('removes the reaction of this user when it is there already', () => {
      const reactions = toggleReaction([{ emoji: '👍', count: 2, users: [BOB, ALICE] }], '👍', ALICE);

      expect(reactions).toEqual([{ emoji: '👍', count: 1, users: [BOB] }]);
    });

    it('drops a reaction nobody uses any more', () => {
      const reactions = toggleReaction([{ emoji: '👍', count: 1, users: [ALICE] }], '👍', ALICE);

      expect(reactions).toEqual([]);
    });

    it('does not change the list it was given', () => {
      const original: Reaction[] = [{ emoji: '👍', count: 1, users: [BOB] }];
      const snapshot = JSON.stringify(original);

      toggleReaction(original, '👍', ALICE);

      expect(JSON.stringify(original)).toBe(snapshot);
    });

    it('summarizes the reactions for a screen reader', () => {
      const summary = summarizeReactions([
        { emoji: '👍', count: 2, users: [ALICE, BOB] },
        { emoji: '🎉', count: 1, users: [BOB] },
      ]);

      expect(summary).toBe('👍 2 · 🎉 1');
    });

    it('summarizes nothing when there is nothing', () => {
      expect(summarizeReactions([])).toBe('');
      expect(summarizeReactions(undefined)).toBe('');
    });
  });

  describe('broadcasts the client applies', () => {
    it('replaces the reactions of the message', () => {
      const messages = [makeMessage({ reactions: [{ emoji: '👍', count: 1, users: [BOB] }] })];

      const updated = applyReactionUpdate(messages, MESSAGE_ID, { '🎉': [ALICE] });

      expect(updated[0].reactions).toEqual([{ emoji: '🎉', count: 1, users: [ALICE] }]);
      expect(messages[0].reactions).toEqual([{ emoji: '👍', count: 1, users: [BOB] }]);
    });

    it('leaves the other messages alone', () => {
      const messages = [makeMessage({ id: 'msg_other' }), makeMessage()];

      const updated = applyReactionUpdate(messages, MESSAGE_ID, { '👍': [ALICE] });

      expect(updated[0].reactions).toBeUndefined();
      expect(updated[1].reactions).toEqual([{ emoji: '👍', count: 1, users: [ALICE] }]);
    });

    it('replaces an edited message', () => {
      const messages = [makeMessage()];
      const edited = makeMessage({
        content_text: 'Deploy at eleven?',
        is_edited: true,
      });

      const updated = applyMessageEdited(messages, edited);

      expect(updated[0].content_text).toBe('Deploy at eleven?');
      expect(updated[0].is_edited).toBe(true);
      expect(messages[0].content_text).toBe('Deploy at noon?');
    });

    it('removes a deleted message', () => {
      const messages = [makeMessage({ id: 'msg_other' }), makeMessage()];

      const updated = applyMessageDeleted(messages, MESSAGE_ID);

      expect(updated.map((message) => message.id)).toEqual(['msg_other']);
      expect(messages).toHaveLength(2);
    });

    it('sets the pinned message of the chat', () => {
      const chats = [makeChat()];
      const pinned = makeMessage({ is_pinned: true });

      const updated = applyPinnedMessage(chats, CHAT_ID, pinned);

      expect(updated[0].pinned_message?.id).toBe(MESSAGE_ID);
      expect(chats[0].pinned_message).toBeUndefined();
    });

    it('clears the pinned message when the chat has none', () => {
      const chats = [makeChat({ pinned_message: makeMessage({ is_pinned: true }) })];

      const updated = applyPinnedMessage(chats, CHAT_ID, null);

      expect(updated[0].pinned_message).toBeUndefined();
      expect(chats[0].pinned_message?.id).toBe(MESSAGE_ID);
    });
  });
});
