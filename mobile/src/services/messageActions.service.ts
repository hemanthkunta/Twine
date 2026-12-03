import type { Chat, Message, Reaction } from '../types';

/**
 * The function a caller hands to the service to put a frame on the wire.
 *
 * The service knows nothing about the WebSocket — the caller adapts its own
 * sender to this shape. `WebSocketService.send` already has the right
 * signature (`(type: string, payload?: any, correlation_id?: string) => void`),
 * so it can be handed over directly:
 *
 * ```ts
 * MessageActionsService.react((type, payload) => ws.send(type, payload), {
 *   messageId: message.id,
 *   chatId: message.chat_id,
 *   emoji: '👍',
 * });
 * ```
 *
 * The payload is typed `unknown` on purpose: the service owns the shape of
 * every frame it builds, so a caller cannot widen it into something the
 * backend does not understand.
 */
export type FrameSender = (type: string, payload: unknown) => void;

/**
 * The machine-readable codes this service raises.
 *
 * They exist so the UI can tell the refusals apart:
 *
 *  - `MESSAGE_ACTION_INVALID_MESSAGE_ID` — there is no message to act on.
 *  - `MESSAGE_ACTION_INVALID_CHAT_ID` — there is no chat to act in.
 *  - `MESSAGE_ACTION_INVALID_EMOJI` — there is no emoji to react with.
 *  - `MESSAGE_ACTION_EMPTY_CONTENT` — the new text of an edit is empty.
 *
 * A refusal is raised **before** anything leaves the device: the server
 * would refuse the same frame, and a frame that cannot succeed is a frame
 * that should not be sent.
 */
export const MESSAGE_ACTION_ERROR_CODES = {
  invalidMessageId: 'MESSAGE_ACTION_INVALID_MESSAGE_ID',
  invalidChatId: 'MESSAGE_ACTION_INVALID_CHAT_ID',
  invalidEmoji: 'MESSAGE_ACTION_INVALID_EMOJI',
  emptyContent: 'MESSAGE_ACTION_EMPTY_CONTENT',
} as const;

/** One of the codes above. */
export type MessageActionErrorCode =
  (typeof MESSAGE_ACTION_ERROR_CODES)[keyof typeof MESSAGE_ACTION_ERROR_CODES];

/**
 * An `Error` that carries one of the codes above.
 *
 * It is a plain `Error` (not a subclass) so that `instanceof Error` and the
 * `code` property both work, whatever the build target does to classes.
 */
export interface MessageActionFailure extends Error {
  code: MessageActionErrorCode;
}

/**
 * The reactions the action menu offers.
 *
 * The set is fixed and small on purpose: a phone screen has room for six
 * buttons, and a free-text emoji picker is a much bigger surface than this
 * feature needs. The backend accepts any emoji, so the list is a *client*
 * choice — it is the set of one-tap reactions, not the set of possible ones.
 */
export const MESSAGE_ACTION_EMOJIS = ['👍', '❤️', '😂', '🎉', '😮', '😢'] as const;

/** The parameters of a reaction. */
export interface ReactMessageParams {
  /** The message that is reacted to. */
  messageId: string;
  /** The chat the message lives in. */
  chatId: string;
  /** The emoji that is added — or removed, if the user already used it. */
  emoji: string;
}

/** The parameters of an edit. */
export interface EditMessageParams {
  /** The message that is edited. */
  messageId: string;
  /** The chat the message lives in. */
  chatId: string;
  /** The new text. */
  content: string;
}

/** The parameters of a delete. */
export interface RemoveMessageParams {
  /** The message that is deleted. */
  messageId: string;
  /** The chat the message lives in. */
  chatId: string;
}

/** The parameters of a pin. */
export interface PinMessageParams {
  /** The message that is pinned (or unpinned). */
  messageId: string;
  /** The chat the message lives in. */
  chatId: string;
  /** `true` pins the message, `false` unpins it. */
  isPinned: boolean;
}

/** The reaction list as the server sends it, or as the mobile client keeps it. */
export type ReactionSource = Reaction[] | Record<string, string[]>;

function refuse(message: string, code: MessageActionErrorCode): never {
  const failure = new Error(message) as MessageActionFailure;
  failure.code = code;
  throw failure;
}

/** A trimmed, non-empty string — or a refusal. */
function requireText(value: unknown, code: MessageActionErrorCode, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) {
    refuse(`${label} is required`, code);
  }
  return text;
}

/** The new text of an edit — it has to say something. */
function requireContent(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) {
    refuse('The new text of a message cannot be empty', MESSAGE_ACTION_ERROR_CODES.emptyContent);
  }
  return text;
}

/** The emoji of a reaction — it has to be an emoji and not a space. */
function requireEmoji(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) {
    refuse('A reaction needs an emoji', MESSAGE_ACTION_ERROR_CODES.invalidEmoji);
  }
  return text;
}

/** Put one frame on the wire. Called exactly once per action. */
function sendFrame(sender: FrameSender, type: string, payload: unknown): void {
  if (typeof sender !== 'function') {
    throw new Error('A frame sender is required to send a message action');
  }
  sender(type, payload);
}

/**
 * Message actions — the mobile client's side of the backend's four
 * "act on a message" WebSocket frames.
 *
 * The backend's rules, which this service mirrors:
 *
 *  - `chat:react` — anybody who is a member of the chat may react. The same
 *    emoji twice removes the reaction again, so one frame adds *and* removes
 *    (`MessageService.toggleReaction`).
 *  - `chat:edit_message` — only the **sender** may edit their own message,
 *    and the body has to be non-empty.
 *  - `chat:delete_message` — only the **sender** may delete their own
 *    message.
 *  - `chat:pin_message` — **any member** may pin a message; one chat has at
 *    most one pinned message, so pinning another one replaces it.
 *
 * The service is transport-agnostic on purpose: it builds the frame and hands
 * it to the `FrameSender` it was given. It never opens a socket, never waits
 * for an answer and never pretends that an action happened — the server
 * broadcasts the result to every member of the chat, and the client applies
 * that broadcast with the `apply*` helpers below.
 *
 * Two things it deliberately does *not* do:
 *
 *  - It does not decide who may edit or delete. That is the sender's rule and
 *    it is answered by `canEditMessage` / `canDeleteMessage` — but the server
 *    checks it again, and a frame that the server refuses is answered with an
 *    `error` frame, not with a change.
 *  - It does not treat an edit as an encryption operation. The backend's edit
 *    frame carries `content_text` — a **plaintext** body — so editing a
 *    message in an end-to-end encrypted chat would put that plaintext on the
 *    server. The browser client has the same gap; until the protocol carries
 *    a sealed edit, the caller should decide what to do about encrypted
 *    chats (see `docs/APP_GAP_PLAN.md`, P5.11).
 */
export class MessageActionsService {
  /**
   * Add a reaction — or remove it, if this user already used this emoji.
   *
   * The frame is `chat:react` with `{ message_id, chat_id, emoji }`.
   */
  static react(sender: FrameSender, params: ReactMessageParams): void {
    const messageId = requireText(
      params?.messageId,
      MESSAGE_ACTION_ERROR_CODES.invalidMessageId,
      'A message id',
    );
    const chatId = requireText(
      params?.chatId,
      MESSAGE_ACTION_ERROR_CODES.invalidChatId,
      'A chat id',
    );
    const emoji = requireEmoji(params?.emoji);

    sendFrame(sender, 'chat:react', {
      message_id: messageId,
      chat_id: chatId,
      emoji,
    });
  }

  /**
   * Edit a message.
   *
   * The frame is `chat:edit_message` with
   * `{ message_id, chat_id, content_text }`. The text is trimmed before it
   * is sent: the server refuses an empty body, and leading or trailing
   * spaces are not part of what the user wrote.
   *
   * Only the sender may edit — see `canEditMessage`.
   */
  static edit(sender: FrameSender, params: EditMessageParams): void {
    const messageId = requireText(
      params?.messageId,
      MESSAGE_ACTION_ERROR_CODES.invalidMessageId,
      'A message id',
    );
    const chatId = requireText(
      params?.chatId,
      MESSAGE_ACTION_ERROR_CODES.invalidChatId,
      'A chat id',
    );
    const content = requireContent(params?.content);

    sendFrame(sender, 'chat:edit_message', {
      message_id: messageId,
      chat_id: chatId,
      content_text: content,
    });
  }

  /**
   * Delete a message.
   *
   * The frame is `chat:delete_message` with `{ message_id, chat_id }`.
   *
   * Only the sender may delete — see `canDeleteMessage`.
   */
  static remove(sender: FrameSender, params: RemoveMessageParams): void {
    const messageId = requireText(
      params?.messageId,
      MESSAGE_ACTION_ERROR_CODES.invalidMessageId,
      'A message id',
    );
    const chatId = requireText(
      params?.chatId,
      MESSAGE_ACTION_ERROR_CODES.invalidChatId,
      'A chat id',
    );

    sendFrame(sender, 'chat:delete_message', {
      message_id: messageId,
      chat_id: chatId,
    });
  }

  /**
   * Pin a message — or unpin it.
   *
   * The frame is `chat:pin_message` with
   * `{ message_id, chat_id, is_pinned }`.
   *
   * Any member of the chat may pin — see `canPinMessage`.
   */
  static pin(sender: FrameSender, params: PinMessageParams): void {
    const messageId = requireText(
      params?.messageId,
      MESSAGE_ACTION_ERROR_CODES.invalidMessageId,
      'A message id',
    );
    const chatId = requireText(
      params?.chatId,
      MESSAGE_ACTION_ERROR_CODES.invalidChatId,
      'A chat id',
    );
    if (typeof params?.isPinned !== 'boolean') {
      throw new Error('isPinned has to say whether the message is pinned or unpinned');
    }

    sendFrame(sender, 'chat:pin_message', {
      message_id: messageId,
      chat_id: chatId,
      is_pinned: params.isPinned,
    });
  }
}

/**
 * May this account edit the message?
 *
 * Only the sender may edit their own message — the server checks the same
 * thing (`Not authorized to edit this message`), and a deleted message can
 * be edited by nobody.
 */
export function canEditMessage(message: Message, currentUserId: string): boolean {
  if (!message || message.is_deleted) return false;
  if (!currentUserId) return false;
  return message.sender_id === currentUserId;
}

/**
 * May this account delete the message?
 *
 * The sender may always delete their own message — the server checks the
 * same thing (`Not authorized to delete this message`).
 *
 * A **moderator** may also delete somebody else's message: the owner or an
 * admin of a group or a channel can remove a message that breaks the rules.
 * That is a different privilege from "being a member", so it is a different
 * argument: `canModerate` is the caller's role in the chat (`OWNER` or
 * `ADMIN`), and the server checks the role again on every frame, so this
 * only decides whether the action is offered.
 *
 * Membership is not ownership, and it is not moderation either.
 */
export function canDeleteMessage(
  message: Message,
  currentUserId: string,
  canModerate = false,
): boolean {
  if (!message || message.is_deleted) return false;
  if (!currentUserId) return false;
  if (message.sender_id === currentUserId) return true;
  return canModerate;
}

/**
 * May this account pin the message?
 *
 * Pinning is not the sender's privilege — any member of the chat may pin a
 * message, because a pinned message is a property of the *chat* (one pinned
 * message per chat), not of the message's author.
 *
 * A deleted message cannot be pinned, and the message has to exist at all.
 */
export function canPinMessage(message: Message, currentUserId: string): boolean {
  if (!message || !message.id || !message.chat_id) return false;
  if (message.is_deleted) return false;
  return Boolean(currentUserId);
}

/**
 * Bring the reactions into the shape the mobile client keeps them in.
 *
 * The server stores and broadcasts reactions as `Record<string, string[]>`
 * (emoji → the ids of the users who used it), while the mobile `Reaction`
 * type is `{ emoji, count, users }`. Both shapes are accepted, so a caller
 * can hand the broadcast payload straight in.
 */
export function normalizeReactions(
  source: ReactionSource | null | undefined,
): Reaction[] {
  if (!source) return [];

  if (Array.isArray(source)) {
    return source
      .filter((reaction) => Boolean(reaction && reaction.emoji))
      .map((reaction) => {
        const users = Array.isArray(reaction.users) ? [...reaction.users] : [];
        const count = Math.max(reaction.count ?? 0, users.length);
        return { emoji: reaction.emoji, count, users };
      });
  }

  return Object.keys(source).map((emoji) => {
    const raw = source[emoji];
    const users = Array.isArray(raw) ? [...raw] : [];
    return { emoji, count: users.length, users };
  });
}

/**
 * Add or remove this user's reaction.
 *
 * The server's rule is the same one: the same emoji twice removes the
 * reaction again. A reaction that nobody uses any more disappears from the
 * list instead of staying behind with a count of zero.
 *
 * The input is never changed — a new list is returned.
 */
export function toggleReaction(
  reactions: Reaction[] | null | undefined,
  emoji: string,
  userId: string,
): Reaction[] {
  const current = normalizeReactions(reactions);
  const key = typeof emoji === 'string' ? emoji.trim() : '';
  if (!key || !userId) return current;

  const index = current.findIndex((reaction) => reaction.emoji === key);
  if (index === -1) {
    return [...current, { emoji: key, count: 1, users: [userId] }];
  }

  const target = current[index];
  const users = target.users.includes(userId)
    ? target.users.filter((user) => user !== userId)
    : [...target.users, userId];

  if (users.length === 0) {
    return current.filter((_, position) => position !== index);
  }

  const next = [...current];
  next[index] = { emoji: target.emoji, count: users.length, users };
  return next;
}

/**
 * A one-line summary of the reactions — `"👍 2 · 🎉 1"`.
 *
 * It is used as the accessibility label of the reaction bar, so a screen
 * reader says what the bubbles are instead of reading a list of emoji.
 */
export function summarizeReactions(
  reactions: Reaction[] | null | undefined,
): string {
  const current = normalizeReactions(reactions).filter(
    (reaction) => reaction.count > 0,
  );
  if (current.length === 0) return '';
  return current.map((reaction) => `${reaction.emoji} ${reaction.count}`).join(' · ');
}

/**
 * Apply a `chat:reaction_updated` broadcast to a list of messages.
 *
 * The broadcast carries the **whole** reaction set of the message, so the
 * old set is replaced — not merged. A new list is returned; the input is not
 * changed.
 */
export function applyReactionUpdate(
  messages: Message[],
  messageId: string,
  reactions: ReactionSource | null | undefined,
): Message[] {
  const list = Array.isArray(messages) ? messages : [];
  const normalized = normalizeReactions(reactions);

  return list.map((message) =>
    message && message.id === messageId ? { ...message, reactions: normalized } : message,
  );
}

/**
 * Apply a `chat:message_edited` broadcast to a list of messages.
 *
 * The broadcast carries the edited message, and it replaces the old one —
 * the same thing the browser client does. A new list is returned; the input
 * is not changed.
 */
export function applyMessageEdited(messages: Message[], edited: Message): Message[] {
  const list = Array.isArray(messages) ? messages : [];
  if (!edited || !edited.id) return [...list];

  return list.map((message) =>
    message && message.id === edited.id ? { ...edited } : message,
  );
}

/**
 * Apply a `chat:message_deleted` broadcast to a list of messages.
 *
 * The broadcast carries no body — only the id of the message that is gone —
 * so the message is removed from the list, the way the browser client
 * removes it. A new list is returned; the input is not changed.
 */
export function applyMessageDeleted(messages: Message[], messageId: string): Message[] {
  const list = Array.isArray(messages) ? messages : [];
  if (!messageId) return [...list];

  return list.filter((message) => !message || message.id !== messageId);
}

/**
 * Apply a `chat:message_pinned` broadcast to a list of chats.
 *
 * The broadcast carries the pinned message — or `null`, when the chat has no
 * pinned message any more. A new list is returned; the input is not changed.
 */
export function applyPinnedMessage(
  chats: Chat[],
  chatId: string,
  pinnedMessage: Message | null | undefined,
): Chat[] {
  const list = Array.isArray(chats) ? chats : [];
  if (!chatId) return [...list];

  return list.map((chat) =>
    chat && chat.id === chatId
      ? { ...chat, pinned_message: pinnedMessage ?? undefined }
      : chat,
  );
}
