import { expect, it } from '@jest/globals';
import { receiveMessage, replaceMessages } from '../src/services/incomingMessage';
import type { Chat, Message } from '../src/types';

function inbox(): Parameters<typeof receiveMessage>[0] {
  return {
    user: { id: 'me' }, activeChatId: null, messages: {}, lastIncomingMessageId: {},
    retiredMessageIds: new Map(),
    chats: [{ id: 'chat', unread_count: 0 } as Chat],
  };
}
const first = { id: 'a', chat_id: 'chat', sender_id: 'peer', created_at: new Date(1000).toISOString() } as Message;
const second = { ...first, id: 'b', created_at: new Date(2000).toISOString() };

it('ignores socket replays outside the current history page without blocking history reads', () => {
  const full = receiveMessage(receiveMessage(inbox(), first), second);
  const page = replaceMessages(full, 'chat', [second]);
  expect(receiveMessage(page, first)).toBe(page);
  expect(page.chats[0]).toMatchObject({ unread_count: 2, last_message: second });
  expect(replaceMessages(page, 'chat', [first, second]).messages.chat).toEqual([first, second]);
  expect(full.retiredMessageIds.size).toBe(0);
  expect(receiveMessage(page, { ...first, chat_id: 'other' }).messages.other).toHaveLength(1);
});

it('bounds displaced IDs across the account and retains the latest entries', () => {
  const items = Array.from({ length: 2050 }, (_, i) => ({ ...first, id: String(i) }));
  const page = replaceMessages(replaceMessages(inbox(), 'chat', items), 'chat', []);
  expect(page.retiredMessageIds.size).toBe(2048);
  expect(receiveMessage(page, items[2049])).toBe(page);
  expect(receiveMessage(page, items[0])).not.toBe(page);
});

it('counts distinct deliveries once and keeps the newest preview and quick replies', () => {
  const one = receiveMessage(inbox(), first);
  expect(receiveMessage(one, { ...first })).toBe(one);
  const two = receiveMessage(one, second);
  expect(receiveMessage(two, first)).toBe(two);
  expect(two.messages.chat).toEqual([first, second]);
  expect(two.chats[0]).toMatchObject({ unread_count: 2, last_message: second });
  expect(two.lastIncomingMessageId.chat).toBe('b');
});

it('orders late arrivals without moving the preview backwards', () => {
  const state = receiveMessage(receiveMessage(inbox(), second), first);
  expect(state.messages.chat).toEqual([first, second]);
  expect(state.chats[0]).toMatchObject({ unread_count: 2, last_message: second });
  expect(state.lastIncomingMessageId.chat).toBe('b');
});

it('does not recount a message already represented in the chat list', () => {
  const state = inbox();
  state.chats[0] = { ...state.chats[0], last_message: first, unread_count: 3 };
  const next = receiveMessage(state, first);
  expect(next.chats[0].unread_count).toBe(3);
  expect(next.messages.chat).toEqual([first]);
});

it('excludes the open conversation and messages from another device of this account', () => {
  expect(receiveMessage({ ...inbox(), activeChatId: 'chat' }, first).chats[0].unread_count).toBe(0);
  const next = receiveMessage(receiveMessage(inbox(), first), { ...second, sender_id: 'me' });
  expect(next.chats[0].unread_count).toBe(1);
  expect(next.lastIncomingMessageId.chat).toBe('a');
});
