import api from './api';
import OfflineStorageService, { isPlaceholderBody } from './offlineStorage';
import { messageHasExpired, parseServerTimestamp } from './messageExpiry';
import type { Message } from '../types';

// Only fetch ordinary history. The query and opened bodies stay on this device.
// A cache entry alone is insufficient because access, edits and deletions can
// change while the phone is disconnected.
export async function searchableHistory(userId: string, chatId: string, current: () => boolean,
  opened: Message[] = [], extended = false) {
  const cached = await OfflineStorageService.getLocalMessages(userId, chatId);
  const key = (row: Pick<Message, 'sender_id' | 'ciphertext_payload'>) =>
    JSON.stringify([row.sender_id, row.ciphertext_payload]);
  const bodies = new Map([...cached, ...opened.filter(row => !row.is_deleted)].filter(row => row.chat_id === chatId && row.ciphertext_payload &&
    !isPlaceholderBody(row.content_text))
    .map(row => [key(row), row]));
  const messages: Message[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  const cursors = new Set<string>();
  for (let page = 0; page < (extended ? 30 : 6) && current() && bodies.size; page++) {
    const history = await api.getMessagePage(chatId, 50, cursor);
    if (!current()) return [];
    for (const message of [...history.messages].reverse()) {
      if (message.chat_id !== chatId || message.is_deleted || messageHasExpired(message) ||
          !message.ciphertext_payload || seen.has(message.id)) continue;
      const row = bodies.get(key(message));
      if (!row || (row.id !== message.id && !row.id.startsWith('temp_')) || messageHasExpired(row)) continue;
      const text = row.content_text;
      if (isPlaceholderBody(text)) continue;
      seen.add(message.id);
      bodies.delete(key(message));
      const cacheExpiry = parseServerTimestamp(row.expires_at);
      const expiry = parseServerTimestamp(message.expires_at);
      const expires_at = cacheExpiry !== null && (expiry === null || cacheExpiry < expiry)
        ? row.expires_at : message.expires_at;
      messages.push({...message, content_text:text, expires_at});
    }
    if (!history.has_more || !history.next_cursor || cursors.has(history.next_cursor)) break;
    cursors.add(history.next_cursor);
    cursor = history.next_cursor;
  }
  return messages;
}
