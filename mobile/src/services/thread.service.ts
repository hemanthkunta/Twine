import api, { ApiError } from './api';
import E2EEService from './e2ee';
import type { Chat, Message } from '../types';

/**
 * A message as the backend hands it out, plus the two fields the thread
 * route adds to it.
 *
 * The backend's `formatMessageRow` puts the number of replies on every
 * message (`thread_message_count`). The shared `Message` type does not carry
 * it yet — the field is declared here so this module owns it and the shared
 * type can adopt it when the shell is wired up.
 */
export interface ThreadMessage extends Message {
  /** How many messages reply to this one. */
  thread_message_count?: number;
}

/**
 * Everything the service needs to open a sealed message.
 *
 * A thread is a slice of a conversation, so it carries the same decryption
 * context the conversation pane uses: who we are, which installation we are,
 * who the peer is and which chat the messages belong to.
 */
export interface ThreadContext {
  /** The account the thread is being read as. */
  currentUserId: string;
  /** This installation's Signal device id. */
  deviceId: number;
  /** The other party of a direct chat; unused for groups. */
  peerUserId?: string | null;
  /** The chat the thread belongs to. */
  chat?: Chat | null;
}

/** A parent message and the replies hanging off it. */
export interface Thread {
  parent: ThreadMessage;
  messages: ThreadMessage[];
}

/**
 * What a reply to a thread has to carry.
 *
 * The reply itself is an ordinary message: it goes out as the same
 * `chat:send_message` frame every other message uses, with `reply_to_id`
 * pointing at the parent. This service does not send it — it builds the
 * payload and hands it to the caller, which owns the socket.
 */
export interface ThreadReplyPayload {
  /** The message the reply hangs off. */
  replyToId: string;
  /** The body of the reply. */
  content: string;
}

/**
 * ThreadService — reading a conversation's side branch.
 *
 * The backend has had `GET /threads/:parentMessageId` for a while: it answers
 * the parent and the replies (every message whose `reply_to_message_id` is
 * the parent). The phone could not reach it.
 *
 * Two things this service is careful about:
 *
 *  - **A failure is a failure.** The route answers `404 "Message not found"`
 *    and `403 "You are not a member of this chat"`, and the service lets the
 *    server's own words through. A thread that could not be loaded is never
 *    dressed up as a thread with no replies.
 *  - **A sealed reply is opened, or it says it could not be.** The replies
 *    are ciphertext like any other message. They are opened with the same
 *    `E2EEService.decryptIncoming` the conversation pane uses; a message that
 *    cannot be opened keeps the placeholder body, so the user sees that it
 *    is encrypted rather than seeing an empty bubble.
 */
export class ThreadService {
  /**
   * Load a thread: the parent and every reply to it.
   *
   * @param parentMessageId the message the thread hangs off
   * @param context the decryption context of the conversation
   */
  static async getThread(
    parentMessageId: string,
    context: ThreadContext,
  ): Promise<Thread> {
    const id = (parentMessageId ?? '').trim();
    if (!id) {
      throw new Error('A thread needs a parent message');
    }

    const response = await api.call<{
      parent?: ThreadMessage;
      messages?: ThreadMessage[];
    }>('GET', `/threads/${encodeURIComponent(id)}`);

    if (!response || !response.parent) {
      // A 2xx without the parent is not an empty thread — it is a server
      // that answered something else. Say so rather than showing an empty
      // screen that looks like an honest answer.
      throw new ApiError(
        'The server answered the thread without the parent message',
        500,
      );
    }
    if (!Array.isArray(response.messages)) {
      throw new ApiError(
        'The server answered the thread without a reply list',
        500,
      );
    }

    const parent = response.parent;
    const messages = response.messages;

    await Promise.all([
      ThreadService.open(parent, context),
      ...messages.map((message) => ThreadService.open(message, context)),
    ]);

    return { parent, messages };
  }

  /**
   * Open a message in place.
   *
   * A message that is not sealed is left alone. A message that cannot be
   * opened keeps the placeholder body — the failure is visible, not hidden
   * behind an empty bubble.
   */
  private static async open(
    message: ThreadMessage,
    context: ThreadContext,
  ): Promise<void> {
    try {
      await E2EEService.decryptIncoming(
        message,
        context.currentUserId,
        context.deviceId,
        context.peerUserId ?? null,
        context.chat ?? null,
      );
    } catch (err: any) {
      console.warn(
        `[ThreadService] could not open message ${message.id}:`,
        err?.message ?? err,
      );
      if (!message.content_text) {
        message.content_text = '[Unable to decrypt this message]';
      }
    }
  }

  /**
   * How many replies a message has.
   *
   * The backend counts them (`thread_message_count`). A message that carries
   * no count — because it came from a route that does not count, or because
   * the count is not a number — has no known replies, and the caller is told
   * "zero", not "some".
   */
  static replyCount(message: Message | null | undefined): number {
    const count = (message as ThreadMessage | null | undefined)
      ?.thread_message_count;
    if (typeof count !== 'number' || !isFinite(count) || count <= 0) return 0;
    return Math.floor(count);
  }

  /**
   * Build the payload of a reply.
   *
   * Returns `null` for an empty body: there is nothing to send, and the
   * caller is better served by a "no reply" than by a frame carrying a blank
   * message.
   */
  static buildReplyPayload(
    parentMessageId: string,
    content: string,
  ): ThreadReplyPayload | null {
    const id = (parentMessageId ?? '').trim();
    const body = (content ?? '').trim();
    if (!id || !body) return null;
    return { replyToId: id, content: body };
  }
}

export default ThreadService;
