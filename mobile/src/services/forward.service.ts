import api, { ApiError } from './api';
import E2EEService, { PLAINTEXT_MARKER } from './e2ee';
import { DeviceService } from './device';
import type { Chat, Message } from '../types';

/**
 * A body that could not be opened is rendered as a bracketed placeholder.
 *
 * The pattern is the one the Signal layer uses (`e2ee.ts`): a body that starts
 * with `[Encrypted`, `[Unable`, `[Untrusted` or `[No envelope` is not a
 * message — it is the client's way of saying "I could not open this".
 *
 * Forwarding such a body would put the placeholder into the destination chat,
 * so a forward always refuses it.
 */
const PLACEHOLDER_PATTERN = /^\[(Encrypted|Unable|Untrusted|No envelope)/;

/** The server's cap for one destination payload. */
const MAX_DESTINATION_PAYLOAD_LENGTH = 1_000_000;

/** What the browser client answers for a message that is still sealed. */
export const UNDECRYPTED_SOURCE_MESSAGE =
  'Open and decrypt this message before forwarding it.';

/** What the browser client answers for a destination that cannot be sealed. */
export const UNSEALABLE_DESTINATION_MESSAGE =
  'This destination cannot receive encrypted forwards.';

/** What the browser client answers when a usable copy could not be sealed. */
export const UNUSABLE_ENCRYPTED_COPY_MESSAGE =
  'A fresh encrypted copy could not be prepared for this destination.';

/** Is this body a placeholder the client could not open? */
export function isPlaceholderBody(text: string | null | undefined): boolean {
  return typeof text === 'string' && PLACEHOLDER_PATTERN.test(text);
}

/** The request the backend's `POST /messages/forward` accepts. */
export interface ForwardRequest {
  /** The message that is forwarded. */
  message: Message;
  /** The chat the message lives in — it carries the peer and the chat type. */
  sourceChat?: Chat | null;
  /** The chats the message is forwarded to. */
  targetChats: Chat[];
  /** The account that forwards the message. */
  currentUserId: string;
  /** This installation's Signal device id. */
  deviceId: number;
  /** Drop the original sender's name from the forwarded copies. */
  hideAttribution?: boolean;
}

/** What a forward produced. */
export interface ForwardOutcome {
  /** The messages the server created — one per destination. */
  messages: Message[];
  /** The chats the message was forwarded to. */
  targetChatIds: string[];
  /** The fresh ciphertext per destination (empty for a plaintext-only forward). */
  destinationPayloads: Record<string, string>;
  /** The plaintext that was forwarded. */
  plaintext: string;
}

/**
 * Forwarding a message — the mobile client's side of `POST /messages/forward`.
 *
 * The service is the place where the two rules of the feature live, because
 * both of them are about *honesty* and neither of them may be decided by a
 * screen:
 *
 *  1. **A message that could not be opened is never forwarded.** The browser
 *     refuses it with "Open and decrypt this message before forwarding it.",
 *     and so does this service: forwarding the placeholder
 *     ("[Unable to decrypt this message]") would put a broken message into
 *     somebody else's chat and look like a successful forward.
 *
 *  2. **An encrypted message is never downgraded to plaintext.** The backend
 *     refuses an encrypted forward without a fresh ciphertext per destination
 *     ("Encrypted forwards require fresh destination ciphertext"), and this
 *     service seals the source body again for every destination instead. A
 *     destination that cannot be sealed aborts the whole forward — silently
 *     sending the body in the clear would be exactly the leak the encryption
 *     was meant to prevent.
 *
 * A failure is never dressed up as a success: the server's own message is
 * thrown (as an `ApiError`), and a 2xx without messages is a failure too.
 */
export class ForwardService {
  /**
   * Forward a message into one or more chats.
   *
   * @throws when the source cannot be opened, when a destination cannot
   *         receive an encrypted copy of it, or when the server refuses.
   */
  static async forward(request: ForwardRequest): Promise<ForwardOutcome> {
    const {
      message,
      sourceChat,
      targetChats,
      currentUserId,
      deviceId,
      hideAttribution,
    } = request;

    if (!message || typeof message.id !== 'string' || message.id.trim() === '') {
      throw new Error('There is no message to forward.');
    }
    if (!Array.isArray(targetChats) || targetChats.length === 0) {
      throw new Error('Choose at least one chat to forward to.');
    }

    const resolvedDeviceId = await ForwardService.resolveDeviceId(
      currentUserId,
      deviceId,
    );

    // Open the source first. A *copy* is opened: the caller's message must
    // not be changed by a forward, and the copy is what the payload is sealed
    // from.
    const source: Message = { ...message };
    const peerUserId = sourceChat?.peer_user?.id ?? null;
    await E2EEService.decryptIncoming(
      source,
      currentUserId,
      resolvedDeviceId,
      peerUserId,
      sourceChat ?? null,
    );

    const plaintext = source.content_text ?? '';
    if (isPlaceholderBody(plaintext)) {
      throw new Error(UNDECRYPTED_SOURCE_MESSAGE);
    }
    if (source.ciphertext_payload && plaintext.length === 0) {
      // A sealed message whose body could not be recovered — forwarding it
      // would forward nothing.
      throw new Error(UNDECRYPTED_SOURCE_MESSAGE);
    }

    const sourceIsEncrypted = Boolean(source.ciphertext_payload);
    const destinationPayloads: Record<string, string> = {};
    const targetChatIds: string[] = [];

    for (const chat of targetChats) {
      if (!chat || typeof chat.id !== 'string' || chat.id.trim() === '') {
        throw new Error('Destination chat is unavailable.');
      }
      // The server de-duplicates the targets too, so the client does not send
      // the same chat twice.
      if (targetChatIds.includes(chat.id)) continue;

      const sealable = E2EEService.canSeal(chat);
      if (sourceIsEncrypted && !sealable) {
        // The body would have to travel in the clear to reach this chat.
        throw new Error(UNSEALABLE_DESTINATION_MESSAGE);
      }

      if (sealable && plaintext.length > 0) {
        const sealed = await E2EEService.sealForChat(
          plaintext,
          chat,
          currentUserId,
          resolvedDeviceId,
        );
        if (sealed === PLAINTEXT_MARKER) {
          if (sourceIsEncrypted) {
            throw new Error(UNSEALABLE_DESTINATION_MESSAGE);
          }
        } else if (!sealed || sealed.length > MAX_DESTINATION_PAYLOAD_LENGTH) {
          // The server refuses an empty or oversized payload
          // ("Invalid destination ciphertext"), so the copy is never sent.
          throw new Error(UNUSABLE_ENCRYPTED_COPY_MESSAGE);
        } else if (source.ciphertext_payload && sealed === source.ciphertext_payload) {
          // The server refuses a payload that repeats the source ciphertext —
          // the copy has to be sealed again for this destination.
          throw new Error(UNUSABLE_ENCRYPTED_COPY_MESSAGE);
        } else {
          destinationPayloads[chat.id] = sealed;
        }
      }

      targetChatIds.push(chat.id);
    }

    if (targetChatIds.length === 0) {
      throw new Error('Choose at least one chat to forward to.');
    }

    const response = await api.call<{ messages?: Message[] }>(
      'POST',
      '/messages/forward',
      {
        messageId: source.id,
        targetChatIds,
        hideAttribution: Boolean(hideAttribution),
        destinationPayloads,
      },
    );

    const created = response?.messages;
    if (!Array.isArray(created) || created.length !== targetChatIds.length) {
      // A 2xx without one message per destination is not a forward. Handing
      // it to the caller would look like a message that was delivered.
      throw new ApiError(
        'The server did not return the forwarded messages',
        undefined,
        'FORWARD_INCOMPLETE',
      );
    }

    const messages = created.map((forwarded) => ({
      ...forwarded,
      // The server cannot know the body of an encrypted forward — it stores
      // an empty text next to the fresh ciphertext. The body is the source's,
      // and this device is the one that has it.
      content_text: forwarded.content_text || plaintext,
    }));

    return { messages, targetChatIds, destinationPayloads, plaintext };
  }

  /**
   * The Signal device id this forward is sealed with.
   *
   * The id the server confirmed for the account wins: a stale id makes the
   * envelope look like it was sealed for somebody else. The id the caller
   * passes is the fallback, and the server is only asked when neither is
   * known.
   */
  private static async resolveDeviceId(
    currentUserId: string,
    deviceId: number | undefined,
  ): Promise<number> {
    const resolved = DeviceService.getResolvedDeviceId(currentUserId);
    if (resolved && resolved > 0) return resolved;
    if (typeof deviceId === 'number' && deviceId > 0) return deviceId;
    return DeviceService.ensureE2eeDeviceId(currentUserId);
  }
}

export default ForwardService;
