import { clearHistoryKey, protectHistory, readHistory } from './historyCacheCipher';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Message } from '../types';
import type { HistoryTransferRecord } from '../types';
import { messageHasExpired } from './messageExpiry';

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
 *
 * Two races decide whether a body survives, and both are handled here:
 *
 *  - **One read per chat.** Everybody who asks for a chat that is not in the
 *    cache yet shares the same read, and therefore the same array. Two cold
 *    reads of one chat would each parse their own copy, and the one that
 *    lands last would replace the other's array — taking the body that was
 *    merged into it along. A history page is opened with `Promise.all`, so
 *    that race is the normal case, not the exception.
 *  - **An epoch per sign-out.** `clearAll` drops the cache; a read or a write
 *    that started before the drop must not seed the cache and must not write
 *    any more. Otherwise a decrypt that is still running when the user signs
 *    out puts the body it just recovered back into the storage, after
 *    `clearAll` deleted it.
 */
const KEY_PREFIX = 'offline.messages.v1:';

/**
 * The history-transfer records live under their **own** prefix.
 *
 * They are not messages: a record holds ids, roles and counters, never a body
 * and never a key. A separate prefix keeps the two namespaces apart, so
 * clearing the message cache cannot sweep a transfer record up by accident —
 * and clearing a transfer record cannot touch a cached body.
 */
const HISTORY_TRANSFER_KEY_PREFIX = 'history.transfer.v1:';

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

export function isPlaceholderBody(text: string | null | undefined): boolean {
  return typeof text !== 'string' || text.length === 0 || PLACEHOLDER_PATTERN.test(text);
}

/** The part of a message the cache keeps. */
export interface CachedMessage {
  /** Only a live socket delivery counts. History and preview reads also cache bodies. */
  receivedLive?: true;
  id: string;
  chat_id: string;
  sender_id: string;
  ciphertext_payload?: string;
  content_text: string;
  created_at: string;
  type?: Message['type'];
  /** When the message disappears — the cache honours it too. */
  expires_at?: string | null;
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

/**
 * The state a read was started in.
 *
 * It is compared with the state of the cache when the read is over: if the
 * cache was dropped in between, the read is stale and its result may not
 * touch the cache any more.
 */
interface CacheStamp {
  /** The epoch of the whole cache — bumped by `clearAll` (a sign-out). */
  epoch: number;
  /** The epoch of one chat — bumped by `clearMessagesForChat`. */
  chat: number;
}

/** A read that is in flight. Everybody who joins it gets the same array. */
interface InFlightRead {
  /** The state the read was started in. */
  stamp: CacheStamp;
  /** The read itself. */
  promise: Promise<CachedMessage[]>;
}

export class OfflineStorageService {
  /** The cached messages, per chat. Loaded lazily from disk. */
  private static cache = new Map<string, CachedMessage[]>();

  /**
   * The reads that are in flight, per chat.
   *
   * One read per chat: everybody who asks for a chat that is not in the cache
   * yet shares this promise, and therefore the same array. Without it, N
   * concurrent opens of a history page would each read the chat, each parse
   * their own array and each overwrite the cache entry — the last one to
   * land wins, and the bodies that were merged into the arrays that lost are
   * gone for good.
   */
  private static inFlight = new Map<string, InFlightRead>();

  /**
   * The state the last read of every chat was started in.
   *
   * A read that was started before the cache was dropped is stale, and the
   * chat it belongs to counts as read in the *old* epoch: a write that
   * follows it belongs to the session that ended.
   */
  private static loadStamp = new Map<string, CacheStamp>();

  /** The chats whose cache has to be written. */
  private static dirty = new Set<string>();

  /** The pending write. */
  private static timer: ReturnType<typeof setTimeout> | null = null;

  /** Everyone waiting for the pending write. */
  private static waiters: Array<{
    resolve: () => void;
    reject: (err: unknown) => void;
  }> = [];

  /** The write that is running right now (if any). */
  private static writing: Promise<void> | null = null;

  /**
   * The epoch of the cache.
   *
   * `clearAll` — a sign-out — bumps it. A read or a write that was started
   * before the bump is stale: it must not seed the cache and it must not
   * write. Otherwise a decrypt that is still running when the user signs out
   * writes the body it just recovered back into the storage, after
   * `clearAll` deleted it, and the body survives the sign-out it was supposed
   * to disappear with.
   */
  private static epoch = 0;

  /** The epoch of every chat that was cleared on its own. */
  private static chatEpoch = new Map<string, number>();

  /**
   * The epoch in which a chat was last read (`getLocalMessages` or
   * `findKnownBody`), or opened (`markChatRead`).
   *
   * A write is only accepted for a chat that was read in the current epoch.
   * A chat that was read before the sign-out and has not been read since
   * belongs to the session that ended: the decrypt that opened it is still
   * running, and its body must not come back. A chat that was never read is
   * not restricted — there is no session of its own that could leak.
   *
   * A write that belongs to the session that is running says so: the call
   * site marks the chat as open (`markChatRead`) before it writes. That is
   * what the optimistic copy of a message the user has just sent does — it
   * is written before anything of that chat was read.
   */
  private static readEpoch = new Map<string, number>();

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
    OfflineStorageService.markRead(OfflineStorageService.cacheKey(userId, chatId));
    // A message that has reached its expiry is gone — the server has deleted
    // it, and the copy this device kept must go with it. The cache entry
    // itself is left alone: the row is dropped from the device on the next
    // write, and a message that is read again from the server arrives with
    // a fresh stamp.
    const alive = list.filter((row) => !messageHasExpired(row));
    return alive.slice().sort(byCreatedAt);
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
    const cacheKey = OfflineStorageService.cacheKey(userId, message.chat_id);
    const list = await OfflineStorageService.load(userId, message.chat_id);
    OfflineStorageService.markRead(cacheKey);
    const cached = list.find(
      (row) =>
        (!message.ciphertext_payload && !row.ciphertext_payload && row.id === message.id) ||
        (Boolean(message.ciphertext_payload) &&
          row.ciphertext_payload === message.ciphertext_payload &&
          row.sender_id === message.sender_id),
    );
    if (!cached) return null;
    if (isPlaceholderBody(cached.content_text)) return null;
    // A message that has reached its expiry is gone: the server deleted it,
    // so its body must not be handed out any more.
    if (messageHasExpired(cached)) return null;
    return cached.content_text;
  }

  /**
   * Remember that the account has this chat open in the current session.
   *
   * A write is only accepted for a chat that was read in the current epoch.
   * A chat that is *open* belongs to the session that is running, so this is
   * what makes a later write to it acceptable — the optimistic save of a
   * message the user has just typed, for example, which is written before
   * anything of that chat was read.
   *
   * It marks the chat as read in the **current** epoch, not in the epoch of
   * an older read: a chat that was read before the last sign-out and has not
   * been read since still belongs to the session that ended, and the write
   * that follows it is refused (see `saveMessagesLocally`).
   */
  static markChatRead(userId: string, chatId: string): void {
    if (!userId || !chatId) return;
    OfflineStorageService.readEpoch.set(
      OfflineStorageService.cacheKey(userId, chatId),
      OfflineStorageService.epoch,
    );
  }

  /** Keep one message. */
  static async saveMessageLocally(userId: string, message: Message, receivedLive = false): Promise<void> {
    await OfflineStorageService.saveMessagesLocally(userId, [message], receivedLive);
  }

  static async confirmCachedSend(userId: string, ack: import('../types').WsMessageAck): Promise<void> {
    if (!ack.temp_id?.startsWith('temp_') || !ack.message_id || !ack.chat_id) return;
    const key = this.cacheKey(userId, ack.chat_id);
    const epoch = this.epoch;
    const list = await this.load(userId, ack.chat_id);
    if (epoch !== this.epoch || this.cache.get(key) !== list) return;
    const i = list.findIndex(row => row.id === ack.temp_id && row.sender_id === userId);
    if (i < 0) return;
    if (messageHasExpired(list[i]) || list.some(row => row.id === ack.message_id)) {
      list.splice(i, 1);
    } else {
      list[i] = { ...list[i], id: ack.message_id, created_at: ack.created_at || list[i].created_at };
    }
    this.dirty.add(key);
    await this.scheduleFlush();
  }

  static async wasDelivered(userId: string, message: Message): Promise<boolean> {
    if (!userId || !message.chat_id || !message.id) return false;
    const list = await OfflineStorageService.load(userId, message.chat_id);
    return list.some(row => row.receivedLive === true && row.id === message.id &&
      row.chat_id === message.chat_id && row.sender_id === message.sender_id);
  }

  // The in-memory cache is updated before the batched write. It cannot prove
  // that a previous delivery survived a failed write or process restart.
  static async persistedDelivery(userId: string, message: Message): Promise<boolean> {
    const raw = await AsyncStorage.getItem(this.key(userId, message.chat_id));
    if (!raw) return false;
    const rows: unknown = await readHistory(this.key(userId, message.chat_id), raw);
    return Array.isArray(rows) && rows.some(row =>
      isCachedMessage(row) && row.receivedLive === true && row.id === message.id &&
      row.chat_id === message.chat_id && row.sender_id === message.sender_id &&
      (!message.ciphertext_payload || row.ciphertext_payload === message.ciphertext_payload));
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
    receivedLive = false,
  ): Promise<void> {
    if (!userId) return;

    // The epoch is captured before the first await: a sign-out that happens
    // while this write is in flight must not be undone by it.
    const epoch = OfflineStorageService.epoch;

    const chats = new Set<string>();
    for (const message of messages) {
      if (!message.chat_id) continue;
      const cacheKey = OfflineStorageService.cacheKey(userId, message.chat_id);

      // The chat was read before the last sign-out and has not been read
      // since: this write belongs to the session that ended, and the body it
      // carries must not survive the sign-out. Only this chat is dropped —
      // the other chats of the batch are still saved.
      const readAt = OfflineStorageService.readEpoch.get(cacheKey);
      if (readAt !== undefined && readAt !== epoch) continue;

      const list = await OfflineStorageService.load(userId, message.chat_id);

      // A sign-out happened while the read was in flight.
      if (OfflineStorageService.epoch !== epoch) return;
      // The chat was dropped while the read was in flight: the array we hold
      // is no longer the cache entry, so a body merged into it would never
      // reach the device.
      if (OfflineStorageService.cache.get(cacheKey) !== list) return;

      OfflineStorageService.merge(list, message, receivedLive);
      if (receivedLive) {
        const row = list.find(item => item.id === message.id);
        if (row) row.receivedLive = true;
      }
      chats.add(message.chat_id);
    }
    if (chats.size === 0) return;
    if (OfflineStorageService.epoch !== epoch) return;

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
    const cacheKey = OfflineStorageService.cacheKey(userId, chatId);
    // The chat gets its own epoch: a read that is in flight must not seed the
    // entry again, and a write that is in flight must not put it back.
    OfflineStorageService.chatEpoch.set(
      cacheKey,
      (OfflineStorageService.chatEpoch.get(cacheKey) ?? 0) + 1,
    );
    OfflineStorageService.cache.delete(cacheKey);
    OfflineStorageService.dirty.delete(cacheKey);
    try {
      await AsyncStorage.removeItem(OfflineStorageService.key(userId, chatId));
    } catch (err) {
      console.warn('Offline cache could not be cleared for', chatId, err);
    }
  }

  /** Forget every cached message (used when the account changes). */
  static async clearAll(): Promise<void> {
    // Everything that was read or written before this point belongs to the
    // session that is ending: an in-flight decrypt must not put its body back.
    OfflineStorageService.epoch += 1;
    OfflineStorageService.cache.clear();
    OfflineStorageService.dirty.clear();
    try {
      // A write that is already running must not land after the removal.
      await OfflineStorageService.writing;
      await clearHistoryKey();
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
    OfflineStorageService.inFlight.clear();
    OfflineStorageService.loadStamp.clear();
    OfflineStorageService.readEpoch.clear();
  }

  /** Write the pending changes now (used by the tests and on teardown). */
  static async flush(): Promise<void> {
    const promise = OfflineStorageService.writeDirty();
    OfflineStorageService.writing = promise;
    try {
      await promise;
    } finally {
      if (OfflineStorageService.writing === promise) OfflineStorageService.writing = null;
    }
  }

  /**
   * Merge one message into a cached chat.
   *
   * A real body always wins: the placeholder may be the only thing left of a
   * message whose key has already been spent.
   */
  private static merge(list: CachedMessage[], message: Message, receivedLive: boolean): void {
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
        expires_at: message.expires_at ?? null,
      });
      // A delayed queued message may predate the whole cached page. Keep it
      // through the write or it could never be confirmed to the gateway.
      OfflineStorageService.trim(list, receivedLive ? message.id : undefined);
      return;
    }

    const existing = list[index];
    const existingIsReal = existing.ciphertext_payload === message.ciphertext_payload &&
      !isPlaceholderBody(existing.content_text);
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
      expires_at: message.expires_at ?? existing.expires_at ?? null,
    };
    OfflineStorageService.trim(list);
  }

  /** Drop the oldest messages when a chat grows past the cap. */
  private static trim(list: CachedMessage[], preserve?: string): void {
    if (list.length <= MAX_MESSAGES_PER_CHAT) return;
    list.sort(byCreatedAt);
    while (list.length > MAX_MESSAGES_PER_CHAT) list.splice(list[0].id === preserve ? 1 : 0, 1);
  }

  /**
   * The cached messages of one chat, loaded on first use.
   *
   * One read per chat: everybody who asks for a chat that is not in the cache
   * yet gets the same array, so a body that is merged into it is seen by
   * everybody and survives the write.
   */
  private static async load(userId: string, chatId: string): Promise<CachedMessage[]> {
    const cacheKey = OfflineStorageService.cacheKey(userId, chatId);

    const cached = OfflineStorageService.cache.get(cacheKey);
    if (cached) {
      OfflineStorageService.loadStamp.set(
        cacheKey,
        OfflineStorageService.currentStamp(cacheKey),
      );
      return cached;
    }

    // A read is already on its way: join it instead of starting a second one.
    // The array it produces is the array everybody gets.
    const pending = OfflineStorageService.inFlight.get(cacheKey);
    if (pending) {
      const list = await pending.promise;
      OfflineStorageService.loadStamp.set(cacheKey, pending.stamp);
      return list;
    }

    const stamp = OfflineStorageService.currentStamp(cacheKey);
    const promise = OfflineStorageService.readChat(userId, chatId, cacheKey, stamp);
    OfflineStorageService.inFlight.set(cacheKey, { stamp, promise });
    try {
      const list = await promise;
      OfflineStorageService.loadStamp.set(cacheKey, stamp);
      return list;
    } finally {
      // The read is over: the next one starts from scratch.
      const current = OfflineStorageService.inFlight.get(cacheKey);
      if (current?.promise === promise) OfflineStorageService.inFlight.delete(cacheKey);
    }
  }

  /**
   * Read one chat from the device.
   *
   * The read is only seeded into the cache if the cache was not dropped while
   * it was running: a sign-out that happened in between must not be undone by
   * the entry this read would create.
   */
  private static async readChat(
    userId: string,
    chatId: string,
    cacheKey: string,
    stamp: CacheStamp,
  ): Promise<CachedMessage[]> {
    let list: CachedMessage[] = [];
    try {
      const raw = await AsyncStorage.getItem(OfflineStorageService.key(userId, chatId));
      if (raw) {
        const storageKey = OfflineStorageService.key(userId, chatId);
        const legacy = raw.trimStart().startsWith('[');
        const parsed = legacy ? JSON.parse(raw) : await readHistory(storageKey,raw);
        if (legacy && Array.isArray(parsed)) {
          const sealed = await protectHistory(storageKey, parsed);
          if (OfflineStorageService.isStale(stamp,cacheKey)) return [];
          await AsyncStorage.setItem(storageKey, sealed);
        }
        if (Array.isArray(parsed)) list = parsed.filter(isCachedMessage);
      }
    } catch (err) {
      console.warn('Offline cache could not be read for', chatId, err);
      list = [];
    }

    if (OfflineStorageService.isStale(stamp, cacheKey)) return [];

    OfflineStorageService.cache.set(cacheKey, list);
    return list;
  }

  /** The state of the cache right now. */
  private static currentStamp(cacheKey: string): CacheStamp {
    return {
      epoch: OfflineStorageService.epoch,
      chat: OfflineStorageService.chatEpoch.get(cacheKey) ?? 0,
    };
  }

  /** Whether the cache was dropped after the stamp was taken. */
  private static isStale(stamp: CacheStamp, cacheKey: string): boolean {
    return (
      stamp.epoch !== OfflineStorageService.epoch ||
      stamp.chat !== (OfflineStorageService.chatEpoch.get(cacheKey) ?? 0)
    );
  }

  /**
   * Remember that a chat was read.
   *
   * A read that was started before the cache was dropped belongs to the old
   * session: the epoch of that read is the one that is remembered, so the
   * write that follows it is refused.
   */
  private static markRead(cacheKey: string): void {
    const stamp = OfflineStorageService.loadStamp.get(cacheKey);
    OfflineStorageService.readEpoch.set(cacheKey, stamp?.epoch ?? OfflineStorageService.epoch);
  }

  private static cacheKey(userId: string, chatId: string): string {
    return `${userId}:${chatId}`;
  }

  // ── History transfers ──────────────────────────────────────────────────────

  /**
   * Remember a transfer this device takes part in.
   *
   * The record is bookkeeping only: ids, roles, counters and the policy. It
   * never holds a body and it never holds a key — the ephemeral private key
   * and the transfer key live in memory for the duration of the transfer and
   * are gone when it ends.
   */
  static async saveHistoryTransfer(record: HistoryTransferRecord): Promise<void> {
    if (!record?.transferId) return;
    await AsyncStorage.setItem(
      `${HISTORY_TRANSFER_KEY_PREFIX}${record.transferId}`,
      JSON.stringify(record),
    );
  }

  /** The record of one transfer, or `null` when there is none. */
  static async getHistoryTransfer(
    transferId: string,
  ): Promise<HistoryTransferRecord | null> {
    if (!transferId) return null;
    try {
      const raw = await AsyncStorage.getItem(
        `${HISTORY_TRANSFER_KEY_PREFIX}${transferId}`,
      );
      if (!raw) return null;
      const parsed = JSON.parse(raw) as HistoryTransferRecord;
      if (!parsed || typeof parsed !== 'object') return null;
      if (typeof parsed.transferId !== 'string') return null;
      return parsed;
    } catch (err) {
      console.warn('History transfer record could not be read', err);
      return null;
    }
  }

  /** Every transfer of one account, newest first. */
  static async getHistoryTransfersByUser(
    userId: string,
  ): Promise<HistoryTransferRecord[]> {
    if (!userId) return [];
    try {
      const keys = await AsyncStorage.getAllKeys();
      const ours = keys.filter((key) =>
        key.startsWith(HISTORY_TRANSFER_KEY_PREFIX),
      );
      const records: HistoryTransferRecord[] = [];
      for (const key of ours) {
        const raw = await AsyncStorage.getItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as HistoryTransferRecord;
          if (parsed && parsed.userId === userId) records.push(parsed);
        } catch {
          // A record that cannot be read is not a record.
        }
      }
      records.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
      return records;
    } catch (err) {
      console.warn('History transfer records could not be listed', err);
      return [];
    }
  }

  /** Forget one transfer. */
  static async deleteHistoryTransfer(transferId: string): Promise<void> {
    if (!transferId) return;
    try {
      await AsyncStorage.removeItem(
        `${HISTORY_TRANSFER_KEY_PREFIX}${transferId}`,
      );
    } catch (err) {
      console.warn('History transfer record could not be deleted', err);
    }
  }

  /**
   * Forget every transfer of one account.
   *
   * The records of *other* accounts are left alone — the prefix is shared by
   * every account on the phone, so the account id is checked before a record
   * is removed.
   */
  static async clearHistoryTransfers(userId: string): Promise<void> {
    if (!userId) return;
    try {
      const keys = await AsyncStorage.getAllKeys();
      const ours = keys.filter((key) =>
        key.startsWith(HISTORY_TRANSFER_KEY_PREFIX),
      );
      for (const key of ours) {
        const raw = await AsyncStorage.getItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as HistoryTransferRecord;
          if (parsed?.userId === userId) {
            await AsyncStorage.removeItem(key);
          }
        } catch {
          // A record that cannot be read cannot belong to this account.
        }
      }
    } catch (err) {
      console.warn('History transfer records could not be cleared', err);
    }
  }

  /** Write the chats whose cache changed. */
  private static async writeDirty(): Promise<void> {
    if (OfflineStorageService.timer) {
      clearTimeout(OfflineStorageService.timer);
      OfflineStorageService.timer = null;
    }

    const chats = Array.from(OfflineStorageService.dirty);
    OfflineStorageService.dirty.clear();
    const waiters = OfflineStorageService.waiters;
    OfflineStorageService.waiters = [];

    // A sign-out that happens while the write is running must not be undone
    // by it.
    const epoch = OfflineStorageService.epoch;

    try {
      for (const cacheKey of chats) {
        if (OfflineStorageService.epoch !== epoch) break;
        const list = OfflineStorageService.cache.get(cacheKey) ?? [];
        const separator = cacheKey.indexOf(':');
        const userId = separator < 0 ? cacheKey : cacheKey.slice(0, separator);
        const chatId = separator < 0 ? '' : cacheKey.slice(separator + 1);
        const key = OfflineStorageService.key(userId, chatId);
        const sealed = await protectHistory(key, list);
        if (OfflineStorageService.epoch !== epoch || OfflineStorageService.cache.get(cacheKey) !== list) continue;
        await AsyncStorage.setItem(key, sealed);
      }
      for (const waiter of waiters) waiter.resolve();
    } catch (err) {
      for (const waiter of waiters) waiter.reject(err);
      throw err;
    }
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
