import type { Chat, Message } from '../types';

interface Inbox {
  user: { id: string } | null;
  activeChatId: string | null;
  chats: Chat[];
  messages: Record<string, Message[]>;
  retiredMessageIds: ReadonlyMap<string, string>;
  lastIncomingMessageId: Record<string, string | null>;
}

const deliveryKey = (chatId: string, id: string) => JSON.stringify([chatId, id]);

export function hasDelivery(state: Inbox, message: Message): boolean {
  return state.retiredMessageIds.has(deliveryKey(message.chat_id, message.id)) ||
    !!state.messages[message.chat_id]?.some(item => item.id === message.id);
}

// A refresh can replace a long conversation with just its latest page.
// Retain only IDs of displaced messages. Explicit history paging remains
// independent of this filter, which applies only to live socket deliveries.
export function replaceMessages<T extends Inbox>(state: T, chatId: string, messages: Message[]): T {
  const previous = state.messages[chatId] ?? [];
  const retained = new Set(messages.map(item => item.id));
  let retired: Map<string, string> | undefined;
  for (const item of previous) {
    if (retained.has(item.id)) continue;
    retired ??= new Map(state.retiredMessageIds);
    const key = deliveryKey(chatId, item.id);
    retired.delete(key);
    retired.set(key, chatId);
    if (retired.size > 2048) retired.delete(retired.keys().next().value!);
  }
  return {
    ...state,
    retiredMessageIds: retired ?? state.retiredMessageIds,
    messages: { ...state.messages, [chatId]: messages },
  };
}

// Decide once for the bubble, badge, preview and quick replies. Two socket
// callbacks can finish opening their messages before React renders either.
export function receiveMessage<T extends Inbox>(state: T, message: Message): T {
  const id = message.chat_id;
  const existing = state.messages[id] ?? [];
  if (hasDelivery(state, message)) return state;

  const chat = state.chats.find(item => item.id === id);
  const previous = chat?.last_message;
  // The list may already include this delivery before history is loaded.
  const known = previous?.id === message.id;
  const older = previous && Date.parse(message.created_at) < Date.parse(previous.created_at);
  const incoming = state.user?.id !== message.sender_id;
  const active = state.activeChatId === id;
  const messages = [...existing, message];
  if (existing.length && Date.parse(message.created_at) < Date.parse(existing[existing.length - 1].created_at)) {
    messages.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  }
  return {
    ...state,
    messages: { ...state.messages, [id]: messages },
    chats: !chat || known ? state.chats : state.chats.map(item => item !== chat ? item : {
      ...item,
      last_message: older ? previous : message,
      unread_count: active ? 0 : (item.unread_count ?? 0) + (incoming ? 1 : 0),
    }),
    lastIncomingMessageId: known || older || !incoming ? state.lastIncomingMessageId :
      { ...state.lastIncomingMessageId, [id]: message.id },
  };
}
