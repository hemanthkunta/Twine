import api, { ApiError } from './api';
import type { Chat } from '../types';

/**
 * The largest disappearing-message TTL the backend accepts: one year.
 *
 * The server refuses anything above it with `400 TTL cannot exceed one year`,
 * so the phone refuses it first — a request that cannot succeed does not
 * leave the device.
 */
export const MAX_DISAPPEARING_TTL_SECONDS = 31536000;

/**
 * The machine-readable codes this service raises.
 *
 * They exist so the UI can tell the refusals apart:
 *
 *  - `CHAT_SETTINGS_INVALID_CHAT_ID` — there is no chat to change.
 *  - `CHAT_SETTINGS_INVALID_TTL` — the timer is not a whole number of
 *    seconds in the range the server accepts. Nothing was sent.
 *  - `CHAT_SETTINGS_RESPONSE_INVALID` — a 2xx answer that carried no value
 *    the client can use (no confirmed TTL, no `success`, no `is_muted`).
 */
export const CHAT_SETTINGS_ERROR_CODES = {
  invalidChatId: 'CHAT_SETTINGS_INVALID_CHAT_ID',
  invalidTtl: 'CHAT_SETTINGS_INVALID_TTL',
  responseInvalid: 'CHAT_SETTINGS_RESPONSE_INVALID',
} as const;

/**
 * The chat as the settings sheet needs it.
 *
 * The shared `Chat` type now declares the disappearing-message timer (the
 * server sends it on every chat row and the browser's type declares it), so
 * this is only an alias that names the sheet's intent. It is kept because
 * the sheet's signature says what it wants from a chat.
 */
export interface ChatWithSettings extends Chat {
  /** The chat's disappearing-message timer, in seconds. `0` means "off". */
  disappearing_ttl_seconds?: number | null;
}

/** The label of the "no timer" choice. */
export const TTL_LABEL_OFF = 'Off';
/** The label of a timer the client cannot make sense of. */
export const TTL_LABEL_UNKNOWN = 'Unknown';

const SECOND = 1;
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;
const WEEK = 604800;

/**
 * Every spelling of a time unit the label helper accepts.
 *
 * The helper has to read back a label it wrote itself, and people write
 * "30s" as readily as "30 seconds" — so both are understood.
 */
const LABEL_UNITS: Record<string, number> = {
  second: SECOND,
  seconds: SECOND,
  sec: SECOND,
  secs: SECOND,
  s: SECOND,
  minute: MINUTE,
  minutes: MINUTE,
  min: MINUTE,
  mins: MINUTE,
  m: MINUTE,
  hour: HOUR,
  hours: HOUR,
  hr: HOUR,
  hrs: HOUR,
  h: HOUR,
  day: DAY,
  days: DAY,
  d: DAY,
  week: WEEK,
  weeks: WEEK,
  w: WEEK,
};

/**
 * A timer the sheet offers.
 *
 * `seconds` is what the server is told; `label` is the canonical, readable
 * form; `shortLabel` is the compact form the button shows.
 */
export interface TtlPreset {
  seconds: number;
  label: string;
  shortLabel: string;
}

/**
 * The timers the sheet offers.
 *
 * They are the ones a conversation is actually used with. The server accepts
 * *any* whole number of seconds up to a year, so a chat whose timer is
 * something else (set from another client) is shown with its own value in the
 * "current" line rather than being rounded to the nearest preset.
 */
export const DISAPPEARING_TTL_PRESETS: readonly TtlPreset[] = [
  { seconds: 0, label: TTL_LABEL_OFF, shortLabel: 'Off' },
  { seconds: 30, label: '30 seconds', shortLabel: '30s' },
  { seconds: 60, label: '1 minute', shortLabel: '1m' },
  { seconds: HOUR, label: '1 hour', shortLabel: '1h' },
  { seconds: DAY, label: '1 day', shortLabel: '1d' },
  { seconds: WEEK, label: '1 week', shortLabel: '1w' },
];

/**
 * A TTL in seconds as a human label.
 *
 * The server is the authority on what it accepts (whole seconds, `0` for
 * "off", at most a year), so the label is built from the seconds and never
 * the other way round. The label it produces maps back to exactly those
 * seconds — see `ttlSecondsFromLabel`.
 */
export function formatTtlLabel(ttlSeconds: number): string {
  if (typeof ttlSeconds !== 'number' || !Number.isFinite(ttlSeconds) || ttlSeconds < 0) {
    // A value the server could never have produced. It is shown as unknown
    // rather than as "off", because "off" is a claim about the chat.
    return TTL_LABEL_UNKNOWN;
  }
  if (ttlSeconds === 0) return TTL_LABEL_OFF;

  const seconds = Math.floor(ttlSeconds);
  const units: Array<[number, string]> = [
    [WEEK, 'week'],
    [DAY, 'day'],
    [HOUR, 'hour'],
    [MINUTE, 'minute'],
  ];
  for (const [size, name] of units) {
    if (seconds % size === 0) {
      const count = seconds / size;
      return count === 1 ? `1 ${name}` : `${count} ${name}s`;
    }
  }
  return seconds === 1 ? '1 second' : `${seconds} seconds`;
}

/**
 * A label back to the seconds it stands for.
 *
 * `null` means "this is not a timer label" — the caller must not turn an
 * unreadable label into a request.
 *
 * The round trip holds for every value the server accepts:
 * `ttlSecondsFromLabel(formatTtlLabel(n)) === n`.
 */
export function ttlSecondsFromLabel(label: string): number | null {
  if (typeof label !== 'string') return null;
  const normalized = label.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'off' || normalized === 'never' || normalized === 'none') return 0;

  const match = /^(\d+)\s*([a-z]+)$/.exec(normalized);
  if (!match) return null;

  const count = Number(match[1]);
  const unit = LABEL_UNITS[match[2]];
  if (!unit) return null;

  const seconds = count * unit;
  if (!Number.isSafeInteger(seconds)) return null;
  return seconds;
}

/**
 * The timer the chat carries.
 *
 * A chat without the field (the shared `Chat` type does not declare it, and
 * an older server may not send it) has no timer: `0`, which is "off".
 */
export function readChatTtl(chat: ChatWithSettings | Chat | null | undefined): number {
  const raw = (chat as ChatWithSettings | null | undefined)?.disappearing_ttl_seconds;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return 0;
  return Math.floor(raw);
}

/**
 * Chat settings — the mobile client's side of the backend's three chat
 * settings routes.
 *
 * The service goes through `ApiService.call`, so every request carries the
 * access token, is renewed once when the server answers `419`, and every
 * failure arrives as an `ApiError` carrying the server's status and its
 * message. The UI shows that message; it never invents one.
 *
 * What the service refuses *before* the request:
 *
 *  - A timer that is not a whole number of seconds, is negative, or is above
 *    the server's one-year limit. The server would answer `400` anyway; the
 *    phone does not ask.
 *
 * What the service deliberately does *not* do:
 *
 *  - It does not handle the `chat:updated` WebSocket frame the disappearing
 *    timer route broadcasts to every member. The socket belongs to the shell
 *    (`AppContext`), and the shell is the one that refreshes the chat list —
 *    the sheet only reports what *this* client changed.
 *  - It does not turn a failure into a success. A 2xx answer without the
 *    value the caller needs throws: a timer that was not confirmed is not a
 *    timer that was set.
 */
export class ChatSettingsService {
  /**
   * Set the chat's disappearing-message timer.
   *
   * The server answers `{ success: true, ttlSeconds }` and broadcasts
   * `chat:updated` to every member. The returned value is the TTL the server
   * confirmed — not the one that was asked for.
   */
  static async setDisappearingTtl(chatId: string, ttlSeconds: number): Promise<number> {
    const id = normalizeChatId(chatId);

    if (typeof ttlSeconds !== 'number' || !Number.isInteger(ttlSeconds)) {
      throw new ApiError(
        'The timer must be a whole number of seconds',
        undefined,
        CHAT_SETTINGS_ERROR_CODES.invalidTtl,
      );
    }
    if (ttlSeconds < 0) {
      throw new ApiError(
        'The timer cannot be negative',
        undefined,
        CHAT_SETTINGS_ERROR_CODES.invalidTtl,
      );
    }
    if (ttlSeconds > MAX_DISAPPEARING_TTL_SECONDS) {
      throw new ApiError(
        'The timer cannot be longer than one year',
        undefined,
        CHAT_SETTINGS_ERROR_CODES.invalidTtl,
      );
    }

    const response = await api.call<{ success?: boolean; ttlSeconds?: number }>(
      'PUT',
      `/chats/${encodeURIComponent(id)}/disappearing`,
      { ttlSeconds },
    );

    const confirmed = response?.ttlSeconds;
    if (typeof confirmed !== 'number' || !Number.isInteger(confirmed)) {
      // A 2xx without a timer is not a timer. Reporting the requested value
      // as if it had been confirmed would be a claim the server never made.
      throw new ApiError(
        'The server did not confirm the new timer',
        undefined,
        CHAT_SETTINGS_ERROR_CODES.responseInvalid,
      );
    }
    return confirmed;
  }

  /**
   * Clear the chat's history.
   *
   * This is **not** a local "hide it on this phone" action: the server marks
   * *every* message in the chat as deleted, for every member and on every
   * device. The caller has to say so before the user does it.
   */
  static async clearHistory(chatId: string): Promise<boolean> {
    const id = normalizeChatId(chatId);

    const response = await api.call<{ success?: boolean; message?: string }>(
      'POST',
      `/chats/${encodeURIComponent(id)}/clear`,
    );

    if (!response?.success) {
      throw new ApiError(
        'The server did not clear the chat history',
        undefined,
        CHAT_SETTINGS_ERROR_CODES.responseInvalid,
      );
    }
    return true;
  }

  /**
   * Mute or unmute the chat **for this member**.
   *
   * Muting is per member (`chat_members.is_muted`), not a chat-wide setting:
   * the other members keep their notifications.
   *
   * The two paths are written out rather than assembled from a variable. The
   * backend's route-contract guard resolves a literal path and refuses to
   * guess at a runtime one — a built path (`/chats/${id}/${action}`) would
   * leave the mute and unmute routes **unchecked**, so a route the backend
   * had dropped would have been noticed in the browser and not here.
   */
  static async setMuted(chatId: string, muted: boolean): Promise<boolean> {
    const id = normalizeChatId(chatId);

    const response = muted
      ? await api.call<{ success?: boolean; is_muted?: boolean }>(
          'POST',
          `/chats/${encodeURIComponent(id)}/mute`,
        )
      : await api.call<{ success?: boolean; is_muted?: boolean }>(
          'POST',
          `/chats/${encodeURIComponent(id)}/unmute`,
        );

    if (!response?.success || typeof response.is_muted !== 'boolean') {
      throw new ApiError(
        muted
          ? 'The server did not confirm the mute'
          : 'The server did not confirm the unmute',
        undefined,
        CHAT_SETTINGS_ERROR_CODES.responseInvalid,
      );
    }
    return response.is_muted;
  }
}

/** The chat id, or a refusal that names the problem. */
function normalizeChatId(chatId: string): string {
  const id = typeof chatId === 'string' ? chatId.trim() : '';
  if (!id) {
    throw new ApiError(
      'There is no chat to change',
      undefined,
      CHAT_SETTINGS_ERROR_CODES.invalidChatId,
    );
  }
  return id;
}

export default ChatSettingsService;
