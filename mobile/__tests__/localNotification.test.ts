import { expect, it } from '@jest/globals';
import type { Chat } from '../src/types';
import { liveAlertCount } from '../src/services/localNotification';

const chat = { id: 'chat', unread_count: 2, last_message: { id: 'new', sender_id: 'peer' } } as Chat;
const current = { chat: 'new' };

it('counts an incoming delivery once and ignores replays and history', () => {
  expect(liveAlertCount([chat], {}, current, 'me', [])).toBe(2);
  expect(liveAlertCount([chat], current, current, 'me', [])).toBe(0);
  expect(liveAlertCount([chat], {}, {}, 'me', [])).toBe(0);
});

it('keeps muted, blocked, already-read and own messages silent', () => {
  expect(liveAlertCount([{ ...chat, is_muted: true }], {}, current, 'me', [])).toBe(0);
  expect(liveAlertCount([chat], {}, current, 'me', ['peer'])).toBe(0);
  expect(liveAlertCount([{ ...chat, unread_count: 0 }], {}, current, 'me', [])).toBe(0);
  expect(liveAlertCount([chat], {}, current, 'peer', [])).toBe(0);
});

it('aggregates unread messages across eligible conversations', () => {
  const other = { ...chat, id: 'other', unread_count: 5 };
  expect(liveAlertCount([chat, other], {}, current, 'me', [])).toBe(7);
  expect(liveAlertCount([chat, { ...other, is_muted: true }], {}, current, 'me', [])).toBe(2);
});
