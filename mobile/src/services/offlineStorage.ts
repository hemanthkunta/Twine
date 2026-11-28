import AsyncStorage from '@react-native-async-storage/async-storage';
import { Message } from '../types';

/**
 * The local copy of the conversations.
 *
 * A Signal message key is single-use: once a message has been opened, its key
 * is spent and the body can never be read again. The mobile client therefore
 * has to keep the *body* — not just the ratchet state — or every restart
 * turns the conversation into placeholders ("[Unable to decrypt this
 * message]"), because the server only ever holds the ciphertext.
 *
 * The browser client solves this with an IndexedDB cache
 * (`client/src/services/storage.ts`); this is the mobile's counterpart. The
 * rules are the same:
 *
 *  - A **real** body always wins. A placeholder ("[Unable to decrypt this
 *    message]", "[No envelope for this device]", ...) must never overwrite a
 *    body that is already known — that body is the only copy there will ever
 *    be.
 *  - A message can reach the cache under two ids (the server's and the
 *    temporary one of a queued send). The body recovered for one of them
 *    belongs to the other as well, so the lookup also matches on the
 *    ciphertext.
 *  - The cache is namespaced by account, so a second account signing in on the
 *    same phone never sees the first one's messages.
 */
const KEY_PREFIX = 'offline.messages.v1:';

/** How many messages are kept per chat. */
const MAX_MESSAGES_PER_CHAT = 300;

/**
 * How long writes are batched.
 *
 * A history page is opened in one go, and every message that is opened asks
 * for a write. Batching them into one write per chat keeps the bridge traffic
 * down without losing anything: the write still completes before the caller
 * continues, so the body is durable before the ratchet that spends its key is
 * committed.
 */
const FLUSH_DELAY_MS = 50;

/**
 * A body that could not be opened is rendered as a bracketed placeholder. The
 * pattern tells an opened body apart from a placeholder.
 */
const PLACEHOLDER_PATTERN = /^\[(Encrypted|Unable|Untrusted|No envelope)/;

function isPlaceholderBody(text: string | null | undefined): boolean {
  return typeof text !== 'string' || text.length === 0 || PLACEHOLDER_PATTERN.test(text);
}

/** The part of a message the cache keeps. */
export interface CachedMessage {
  id: string;
  chat_id: string;
  sender_id: string;
  ciphertext_payload?: string;
  content_text: string;
  created_at: string;
  type?: Message['type'];
}

function isCachedMessage(value: unknown): value is CachedMessage {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<CachedMessage>;
  return typeof row.id === 'string' && typeof row.chat_id === 'string';
}

function byCreatedAt(a: CachedMessage, b: CachedMessage): number {
  const left = Date.parse(a.created_at ?? '') || 0;
  const right = Date.parse(b.created_at ?? '') || 0;
  return left - right;
}

export class OfflineStorageService {
  /** The cached messages, per chat. Loaded lazily from disk. */
  private static cache = new Map<string, CachedMessage[]>();

  /** The chats whose cache has to be written. */
  private static dirty = new Set<string>();

  /** The pending write. */
  private static timer: ReturnType<typeof setTimeout> | null = null;

  /** Everyone waiting for the pending write. */
  private static waiters: Array<{
    resolve: () => void;
    reject: (err: unknown) => void;
  }> = [];

  private static key(userId: string, chatId: string): string {
    return `${KEY_PREFIX}${userId}:${chatId}`;
  }

  /**
   * The cached messages of one chat, oldest first.
   */
  static async getLocalMessages(
    userId: string,
    chatId: string,
  ): Promise<CachedMessage[]> {
    if (!userId || !chatId) return [];
    const list = await OfflineStorageService.load(userId, chatId);
    return list.slice().sort(byCreatedAt);
  }

  /**
   * The body of a message, if this device already opened it.
   *
   * The message is matched by its id, or — for a message that reached the
   * cache under a different id (a queued send that the server later gave a
   * real id to) — by its ciphertext and sender.
   */
  static async findKnownBody(
    userId: string,
    message: Message,
  ): Promise<string | null> {
    if (!userId || !message.chat_id) return null;
    const list = await OfflineStorageService.load(userId, message.chat_id);
    const cached = list.find(
      (row) =>
        row.id === message.id ||
        (Boolean(message.ciphertext_payload) &&
          row.ciphertext_payload === message.ciphertext_payload &&
          row.sender_id === message.sender_id),
    );
    if (!cached) return null;
    if (isPlaceholderBody(cached.content_text)) return null;
    return cached.content_text;
  }

  /** Keep one message. */
  static async saveMessageLocally(userId: string, message: Message): Promise<void> {
    await OfflineStorageService.saveMessagesLocally(userId, [message]);
  }

  /**
   * Keep a batch of messages.
   *
   * The returned promise resolves once the messages are on disk: a body that
   * is only in memory would be lost if the app died before the ratchet that
   * spends its key became durable.
   */
  static async saveMessagesLocally(
    userId: string,
    messages: Message[],
  ): Promise<void> {
    if (!userId) return;

    const chats = new Set<string>();
    for (const message of messages) {
      if (!message.chat_id) continue;
      const list = await OfflineStorageService.load(userId, message.chat_id);
      OfflineStorageService.merge(list, message);
      chats.add(message.chat_id);
    }
    if (chats.size === 0) return;

    for (const chatId of chats) {
      OfflineStorageService.dirty.add(OfflineStorageService.cacheKey(userId, chatId));
    }
    await OfflineStorageService.scheduleFlush();
  }

  /** Forget the cached messages of one chat. */
  static async clearMessagesForChat(
    userId: string,
    chatId: string,
  ): Promise<void> {
    if (!userId || !chatId) return;
    OfflineStorageService.cache.delete(OfflineStorageService.cacheKey(userId, chatId));
    OfflineStorageService.dirty.delete(OfflineStorageService.cacheKey(userId, chatId));
    try {
      await AsyncStorage.removeItem(OfflineStorageService.key(userId, chatId));
    } catch (err) {
      console.warn('Offline cache could not be cleared for', chatId, err);
    }
  }

  /** Forget every cached message (used when the account changes). */
  static async clearAll(): Promise<void> {
    OfflineStorageService.cache.clear();
    OfflineStorageService.dirty.clear();
    try {
      const keys = await AsyncStorage.getAllKeys();
      const ours = keys.filter((key) => key.startsWith(KEY_PREFIX));
      if (ours.length > 0) await AsyncStorage.multiRemove(ours as string[]);
    } catch (err) {
      console.warn('Offline cache could not be cleared', err);
    }
  }

  /**
   * Forget the in-memory index, but keep what is on the device.
   *
   * This is what an app restart looks like to the cache: the stored messages
   * are still there, the process that had them in memory is gone.
   */
  static dropMemoryCache(): void {
    OfflineStorageService.cache.clear();
  }

  /** Write the pending changes now (used by the tests and on teardown). */
  static async flush(): Promise<void> {
    if (OfflineStorageService.timer) {
      clearTimeout(OfflineStorageService.timer);
      OfflineStorageService.timer = null;
    }

    const chats = Array.from(OfflineStorageService.dirty);
    OfflineStorageService.dirty.clear();
    const waiters = OfflineStorageService.waiters;
    OfflineStorageService.waiters = [];

    try {
      for (const cacheKey of chats) {
        const list = OfflineStorageService.cache.get(cacheKey) ?? [];
        const separator = cacheKey.indexOf(':');
        const userId = separator < 0 ? cacheKey : cacheKey.slice(0, separator);
        const chatId = separator < 0 ? '' : cacheKey.slice(separator + 1);
        await AsyncStorage.setItem(
          OfflineStorageService.key(userId, chatId),
          JSON.stringify(list),
        );
      }
      for (const waiter of waiters) waiter.resolve();
    } catch (err) {
      for (const waiter of waiters) waiter.reject(err);
      throw err;
    }
  }

  /**
   * Merge one message into a cached chat.
   *
   * A real body always wins: the placeholder may be the only thing left of a
   * message whose key has already been spent.
   */
  private static merge(list: CachedMessage[], message: Message): void {
    const incomingBody = message.content_text ?? '';
    const incomingIsReal = !isPlaceholderBody(incomingBody);

    let index = list.findIndex((row) => row.id === message.id);
    if (index < 0 && message.ciphertext_payload) {
      index = list.findIndex(
        (row) =>
          row.ciphertext_payload === message.ciphertext_payload &&
          row.sender_id === message.sender_id,
      );
    }

    if (index < 0) {
      list.push({
        id: message.id,
        chat_id: message.chat_id,
        sender_id: message.sender_id,
        ciphertext_payload: message.ciphertext_payload,
        content_text: incomingBody,
        created_at: message.created_at,
        type: message.type,
      });
      OfflineStorageService.trim(list);
      return;
    }

    const existing = list[index];
    const existingIsReal = !isPlaceholderBody(existing.content_text);
    const body = incomingIsReal
      ? incomingBody
      : existingIsReal
        ? existing.content_text
        : incomingBody;

    // The server's id is the durable one; a temporary id (a send that is
    // still in flight) must not replace it.
    const keepExistingId =
      message.id.startsWith('temp_') && !existing.id.startsWith('temp_');

    list[index] = {
      ...existing,
      id: keepExistingId ? existing.id : message.id,
      chat_id: message.chat_id,
      sender_id: message.sender_id,
      ciphertext_payload: message.ciphertext_payload ?? existing.ciphertext_payload,
      content_text: body,
      created_at: message.created_at || existing.created_at,
      type: message.type ?? existing.type,
    };
    OfflineStorageService.trim(list);
  }

  /** Drop the oldest messages when a chat grows past the cap. */
  private static trim(list: CachedMessage[]): void {
    if (list.length <= MAX_MESSAGES_PER_CHAT) return;
    list.sort(byCreatedAt);
    list.splice(0, list.length - MAX_MESSAGES_PER_CHAT);
  }

  /** The cached messages of one chat, loaded on first use. */
  private static async load(
    userId: string,
    chatId: string,
  ): Promise<CachedMessage[]> {
    const cacheKey = OfflineStorageService.cacheKey(userId, chatId);
    const cached = OfflineStorageService.cache.get(cacheKey);
    if (cached) return cached;

    let list: CachedMessage[] = [];
    try {
      const raw = await AsyncStorage.getItem(OfflineStorageService.key(userId, chatId));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) list = parsed.filter(isCachedMessage);
      }
    } catch (err) {
      console.warn('Offline cache could not be read for', chatId, err);
      list = [];
    }

    OfflineStorageService.cache.set(cacheKey, list);
    return list;
  }

  private static cacheKey(userId: string, chatId: string): string {
    return `${userId}:${chatId}`;
  }

  private static scheduleFlush(): Promise<void> {
    const promise = new Promise<void>((resolve, reject) => {
      OfflineStorageService.waiters.push({ resolve, reject });
    });
    if (OfflineStorageService.timer) return promise;

    OfflineStorageService.timer = setTimeout(() => {
      OfflineStorageService.timer = null;
      void OfflineStorageService.flush().catch(() => {
        // The waiters were rejected by `flush`.
      });
    }, FLUSH_DELAY_MS);
    return promise;
  }
}

export default OfflineStorageService;
