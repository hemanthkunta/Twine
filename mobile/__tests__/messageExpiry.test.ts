import { describe, expect, it } from '@jest/globals';
import {
  filterExpiredMessages,
  messageHasExpired,
  parseServerTimestamp,
} from '../src/services/messageExpiry';

/**
 * The disappearing timer — the phone has to honour it.
 *
 * The backend stamps `messages.expires_at` with SQLite's `datetime('now')`:
 * a **UTC** timestamp written as `YYYY-MM-DD HH:MM:SS`, without a zone.
 * `Date.parse` reads that string as *local* time, so on a phone that is not
 * on UTC a message would vanish hours late — or hours early, on the other
 * side of the date line.
 *
 * The backend reads its own stamps the same way
 * (`historyTransfer.service.ts` appends a `Z` after replacing the space
 * with a `T`), so the phone does the same.
 */
describe('the server timestamp', () => {
  it('reads a plain SQLite stamp as UTC', () => {
    const parsed = parseServerTimestamp('2026-11-29 12:00:00');
    expect(parsed).toBe(Date.UTC(2026, 10, 29, 12, 0, 0));
  });

  it('reads a stamp that carries a zone as it is', () => {
    const iso = '2026-11-29T12:00:00.000Z';
    expect(parseServerTimestamp(iso)).toBe(Date.parse(iso));
  });

  it('has no answer for an empty or unreadable stamp', () => {
    expect(parseServerTimestamp(null)).toBeNull();
    expect(parseServerTimestamp(undefined)).toBeNull();
    expect(parseServerTimestamp('')).toBeNull();
    expect(parseServerTimestamp('   ')).toBeNull();
    expect(parseServerTimestamp('not a date')).toBeNull();
  });
});

describe('the disappearing timer', () => {
  it('does not expire a message without an expiry', () => {
    expect(messageHasExpired({ expires_at: null })).toBe(false);
    expect(messageHasExpired({ expires_at: undefined })).toBe(false);
    expect(messageHasExpired({})).toBe(false);
    expect(messageHasExpired(null)).toBe(false);
  });

  it('expires a message whose stamp has passed', () => {
    const now = Date.UTC(2026, 10, 29, 12, 0, 0);
    expect(messageHasExpired({ expires_at: '2026-11-29 11:59:59' }, now)).toBe(true);
  });

  it('keeps a message whose stamp is still ahead', () => {
    const now = Date.UTC(2026, 10, 29, 12, 0, 0);
    expect(messageHasExpired({ expires_at: '2026-11-29 12:00:01' }, now)).toBe(false);
  });

  it('keeps a message whose stamp it cannot read', () => {
    // The server is the authority on the expiry. A stamp the phone cannot
    // parse is no reason to hide a message the server still has.
    const now = Date.UTC(2026, 10, 29, 12, 0, 0);
    expect(messageHasExpired({ expires_at: 'whenever' }, now)).toBe(false);
  });

  it('expires exactly at the stamp', () => {
    const now = Date.UTC(2026, 10, 29, 12, 0, 0);
    expect(messageHasExpired({ expires_at: '2026-11-29 12:00:00' }, now)).toBe(true);
  });
});

describe('the expired messages of a conversation', () => {
  const now = Date.UTC(2026, 10, 29, 12, 0, 0);

  it('drops the expired ones and keeps the rest', () => {
    const kept = filterExpiredMessages(
      [
        { id: 'a', expires_at: '2026-11-29 11:00:00' },
        { id: 'b', expires_at: '2026-11-29 13:00:00' },
        { id: 'c', expires_at: null },
      ],
      now,
    );
    expect(kept.map((m) => m.id)).toEqual(['b', 'c']);
  });

  it('keeps the order it was given', () => {
    const kept = filterExpiredMessages(
      [
        { id: 'a', expires_at: null },
        { id: 'b', expires_at: null },
      ],
      now,
    );
    expect(kept.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('copes with an empty or missing list', () => {
    expect(filterExpiredMessages([], now)).toEqual([]);
    expect(filterExpiredMessages(null, now)).toEqual([]);
    expect(filterExpiredMessages(undefined, now)).toEqual([]);
  });
});
