import type { Message } from '../types';

/**
 * The disappearing timer — when a message is due to disappear.
 *
 * The backend stamps `messages.expires_at` with SQLite's `datetime('now')`,
 * which is **UTC** and is written as `YYYY-MM-DD HH:MM:SS` without a zone.
 * `Date.parse` reads that string as *local* time, so on a phone that is not
 * on UTC the message would vanish hours late (or hours early). The backend
 * reads its own stamps the same way — `historyTransfer.service.ts` appends
 * a `Z` after replacing the space with a `T` — so the phone does the same.
 *
 * A stamp that carries a zone (an ISO string, or a `+02:00` offset) is read
 * as it is.
 */
export function parseServerTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;

  // A plain `YYYY-MM-DD HH:MM:SS` is UTC.
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    const parsed = Date.parse(raw.replace(' ', 'T') + 'Z');
    return Number.isNaN(parsed) ? null : parsed;
  }

  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Has this message reached its expiry?
 *
 * A message without an expiry never disappears. A message whose stamp
 * cannot be read is **not** treated as expired: the server is the authority
 * on that, and a stamp the phone cannot parse is no reason to hide a
 * message the server still has.
 */
export function messageHasExpired(
  message: Pick<Message, 'expires_at'> | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!message?.expires_at) return false;
  const expiry = parseServerTimestamp(message.expires_at);
  if (expiry === null) return false;
  return expiry <= now;
}

/**
 * Drop the messages that have reached their expiry.
 *
 * The server already leaves expired messages out of the history it sends,
 * but the phone keeps a local copy of every body it ever decrypted — and
 * that copy has to disappear with the message.
 */
export function filterExpiredMessages<T extends Pick<Message, 'expires_at'>>(
  messages: T[] | null | undefined,
  now: number = Date.now(),
): T[] {
  if (!messages || messages.length === 0) return [];
  return messages.filter((message) => !messageHasExpired(message, now));
}
