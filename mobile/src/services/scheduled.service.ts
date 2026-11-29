import api, { ApiError } from './api';

/**
 * A message the server has queued for later.
 *
 * The row comes straight out of the `scheduled_messages` table, so it carries
 * the server's own column names. The index signature keeps the type tolerant:
 * the table has more columns than the client needs (`reply_to_message_id`,
 * `media_url`, `media_metadata`, `sent_message_id`, …) and the server may add
 * more. The client reads the few it shows and ignores the rest — it must not
 * crash because the server sent a field it has never heard of.
 */
export interface ScheduledMessage {
  id: string;
  chat_id: string;
  sender_id: string;
  content_text: string;
  type?: string;
  scheduled_at: string;
  created_at?: string;
  [key: string]: unknown;
}

/**
 * What the caller asks the server to queue.
 *
 * `isE2ee` is *not* part of the request body — it is a client-side statement
 * about the chat, used to refuse a request the server would happily accept
 * but should not have received. See `ScheduledMessageService.schedule`.
 */
export interface ScheduleRequest {
  chatId: string;
  content: string;
  /** When the message should go out, as an ISO timestamp. */
  scheduledAt: string;
  type?: string;
  replyToMessageId?: string;
  mediaUrl?: string;
  mediaMetadata?: unknown;
  /** Whether the chat is end-to-end encrypted. */
  isE2ee?: boolean;
}

/**
 * The machine-readable codes this service raises.
 *
 * They exist so the UI can tell the refusals apart:
 *
 *  - `SCHEDULE_REQUIRES_PLAINTEXT` — the chat is encrypted, and the server
 *    would store the body in plaintext. Nothing is sent.
 *  - `SCHEDULE_CONTENT_REQUIRED` — there is no text to send.
 *  - `SCHEDULE_INVALID_TIME` — the timestamp is not a date.
 *  - `SCHEDULE_TIME_IN_PAST` — the timestamp is behind us.
 *  - `SCHEDULE_TOO_FAR_AHEAD` — beyond the server's one-year horizon.
 *  - `SCHEDULE_RESPONSE_INVALID` — a 2xx answer that carried no scheduled
 *    message (or no list of them).
 */
export const SCHEDULE_ERROR_CODES = {
  requiresPlaintext: 'SCHEDULE_REQUIRES_PLAINTEXT',
  contentRequired: 'SCHEDULE_CONTENT_REQUIRED',
  invalidTime: 'SCHEDULE_INVALID_TIME',
  timeInPast: 'SCHEDULE_TIME_IN_PAST',
  tooFarAhead: 'SCHEDULE_TOO_FAR_AHEAD',
  responseInvalid: 'SCHEDULE_RESPONSE_INVALID',
} as const;

/**
 * The explanation the user gets when an encrypted chat is refused.
 *
 * This is the whole point of the refusal, so it says what actually happens:
 * the server stores the scheduled body as plaintext (`content_text` in the
 * `scheduled_messages` table) and the sweep sends it through the ordinary
 * send path, which does not encrypt anything. Scheduling into an encrypted
 * chat would therefore put the plaintext of the message on the server — the
 * exact thing end-to-end encryption promises never happens.
 */
export const E2EE_SCHEDULING_REFUSAL =
  'This chat is end-to-end encrypted, but a scheduled message is stored on the server in plaintext — scheduling here would break the E2EE promise. Send it now instead, or schedule it in a chat that is not encrypted.';

/** How far ahead a message may be scheduled (1 year) — the server's rule. */
const MAX_SCHEDULE_HORIZON_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Read the server's `scheduled_at` as a date.
 *
 * The server stores the column as `YYYY-MM-DD HH:MM:SS` in **UTC** (it is an
 * `toISOString()` with the `T` and the `Z` cut off), so a bare timestamp is
 * read as UTC. A full ISO string with a zone (`2026-12-01T09:00:00.000Z`) is
 * read as it is.
 *
 * Returns `null` for a value that is not a date — the caller shows the raw
 * value then instead of pretending it is a time.
 */
export function parseScheduledAt(value: string): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const sql = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(trimmed);
  if (sql) {
    const [, y, mo, d, h, mi, s] = sql;
    return new Date(
      Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)),
    );
  }

  const parsed = new Date(trimmed);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Scheduled messages — the mobile client's side of the backend's three
 * scheduled-message routes.
 *
 * The service goes through `ApiService.call`, so every request carries the
 * access token, is renewed once when the server answers `419`, and every
 * failure arrives as an `ApiError` with the server's status and its message.
 *
 * Two things it deliberately does *not* do:
 *
 *  - It never turns a failure into an empty list. A list that failed throws;
 *    a list that is empty answers with `[]`. The two are told apart by the
 *    caller, and only the second one means "nothing is scheduled".
 *  - It never pretends the scheduled body is private. The backend stores it
 *    in plaintext, so scheduling into an encrypted chat is refused here
 *    rather than quietly breaking the E2EE promise (see `schedule`).
 */
export class ScheduledMessageService {
  /**
   * Queue a message for later.
   *
   * The server answers with the row it created: `{ scheduled }`.
   *
   * The client refuses a request before it leaves the phone when the server
   * would refuse it anyway, or when the server would accept it but should not
   * have received it:
   *
   *  - A message whose time has already passed — the server refuses it too
   *    (`scheduledAt must be in the future`), but there is no reason to make
   *    the round trip.
   *  - A time beyond the server's one-year horizon, and a timestamp that is
   *    not a date, and an empty body — the same refusals, for the same
   *    reason.
   *  - A message for an encrypted chat. The backend does *not* refuse this:
   *    it stores the body in plaintext and the sweep sends it unencrypted.
   *    The phone says no instead of breaking the promise the user believes
   *    the chat makes. The caller states the chat's nature through
   *    `isE2ee`; the flag is never sent to the server, because the server
   *    does not know about it.
   *
   * The timestamp is normalised to a UTC ISO string before it is sent. The
   * server parses it with `new Date(...)` on *its* machine, so a local
   * timestamp without a zone would be read in the server's timezone — which
   * is not necessarily the phone's.
   */
  static async schedule(req: ScheduleRequest): Promise<ScheduledMessage> {
    if (req.isE2ee) {
      throw new ApiError(
        E2EE_SCHEDULING_REFUSAL,
        undefined,
        SCHEDULE_ERROR_CODES.requiresPlaintext,
      );
    }

    const content = typeof req.content === 'string' ? req.content.trim() : '';
    if (!content) {
      throw new ApiError(
        'Write the message before scheduling it',
        undefined,
        SCHEDULE_ERROR_CODES.contentRequired,
      );
    }

    const when = new Date(req.scheduledAt);
    if (isNaN(when.getTime())) {
      throw new ApiError(
        'Pick a valid date and time for the message',
        undefined,
        SCHEDULE_ERROR_CODES.invalidTime,
      );
    }

    const now = Date.now();
    if (when.getTime() <= now) {
      throw new ApiError(
        'The scheduled time is in the past — pick a time in the future',
        undefined,
        SCHEDULE_ERROR_CODES.timeInPast,
      );
    }
    if (when.getTime() > now + MAX_SCHEDULE_HORIZON_MS) {
      throw new ApiError(
        'Messages cannot be scheduled more than a year ahead',
        undefined,
        SCHEDULE_ERROR_CODES.tooFarAhead,
      );
    }

    const body: Record<string, unknown> = {
      content,
      scheduledAt: when.toISOString(),
    };
    // The optional fields are only sent when the caller set them.
    if (req.type !== undefined) body.type = req.type;
    if (req.replyToMessageId !== undefined) body.replyToMessageId = req.replyToMessageId;
    if (req.mediaUrl !== undefined) body.mediaUrl = req.mediaUrl;
    if (req.mediaMetadata !== undefined) body.mediaMetadata = req.mediaMetadata;

    const response = await api.call<{ scheduled?: ScheduledMessage }>(
      'POST',
      `/chats/${encodeURIComponent(req.chatId)}/schedule`,
      body,
    );

    const scheduled = response?.scheduled;
    if (!scheduled || typeof scheduled.id !== 'string') {
      // A 2xx without a scheduled message is not a scheduled message. Handing
      // it to the caller would look like a message that is queued when it is
      // not.
      throw new ApiError(
        'The server did not return the scheduled message',
        undefined,
        SCHEDULE_ERROR_CODES.responseInvalid,
      );
    }
    return scheduled;
  }

  /**
   * The caller's pending scheduled messages in a chat, earliest first.
   *
   * The server answers `{ scheduled }` with the rows it still has to send
   * for *this* user in *this* chat (`sent_message_id IS NULL`), ordered by
   * `scheduled_at`.
   */
  static async listPending(chatId: string): Promise<ScheduledMessage[]> {
    const response = await api.call<{ scheduled?: ScheduledMessage[] }>(
      'GET',
      `/chats/${encodeURIComponent(chatId)}/scheduled`,
    );

    const scheduled = response?.scheduled;
    if (!Array.isArray(scheduled)) {
      // A 2xx without a list is not an empty list: it is an answer the client
      // cannot read. Reporting it as "nothing is scheduled" would hide a
      // broken server behind a reassuring empty screen.
      throw new ApiError(
        'The server did not return the scheduled messages',
        undefined,
        SCHEDULE_ERROR_CODES.responseInvalid,
      );
    }
    return scheduled;
  }

  /**
   * Cancel a scheduled message that has not been sent yet.
   *
   * The server deletes the row and answers `{ success: true }`. A message
   * that does not exist answers `404`, one that belongs to somebody else
   * `403`, one that has already gone out `400` — all of them arrive as an
   * `ApiError` with the server's message.
   */
  static async cancel(id: string): Promise<void> {
    await api.call<{ success?: boolean }>(
      'DELETE',
      `/scheduled-messages/${encodeURIComponent(id)}`,
    );
  }
}

export default ScheduledMessageService;
