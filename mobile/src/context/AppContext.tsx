import React, { createContext, useContext, useReducer, useCallback, ReactNode } from 'react';
import { Alert, AppState as NativeAppState } from 'react-native';
import { androidAlerts, liveAlertCount } from '../services/localNotification';
import { User, Chat, Message, MessageType, MediaKind, WsFrame, ReceiptStatus, WsMessageAck, WsReceiptUpdate, WsNewMessagePayload, LoginSession, Reaction } from '../types';
import type {TransferControls} from '../services/largeDocument';
import { reactions as reactionPack } from '../services/reactionPack';
import WebSocketService from '../services/ws';
import api, {
  describeLoadFailure,
  isSessionGoneError,
  type LoadFailure,
} from '../services/api';
import * as ImagePicker from 'expo-image-picker';
import { qualities, readQuality } from '../services/photoQuality';
import { File } from 'expo-file-system';
import { DeviceService } from '../services/device';
import { SessionService } from '../services/session';
import { E2EEService, PLAINTEXT_MARKER } from '../services/e2ee';
import OfflineStorageService from '../services/offlineStorage';
import { resolveWsUrl } from '../services/endpoints';
import { TwoFactorService } from '../services/twoFactor.service';
import { ProfileService } from '../services/profile.service';
import { VoiceNoteService, type VoiceRecording } from '../services/voiceNote.service';
import FileAttachmentService from '../services/documentPicker.service';
import { BlockService } from '../services/block.service';
import AIService from '../services/ai.service';
import { AI_BOT_USER_ID } from '../services/assistantChannel';
import { filterExpiredMessages } from '../services/messageExpiry';
import { hasDelivery, receiveMessage, replaceMessages } from '../services/incomingMessage';
import {
  MessageActionsService,
  applyMessageDeleted,
  applyMessageEdited,
  applyPinnedMessage,
  applyReactionUpdate,
} from '../services/messageActions.service';

/**
 * How many messages one page of a chat's history holds.
 *
 * The server caps a page at 100. 50 keeps the first paint light while leaving
 * the next page a scroll away.
 */
const HISTORY_PAGE_SIZE = 50;

/**
 * How long a send may wait for the server's acknowledgement.
 *
 * The server answers a `chat:send_message` with a `chat:message_ack` that
 * carries the real message id. Without that answer the bubble would sit
 * there for ever, so it is marked as failed after ten seconds — the same
 * deadline the browser uses (`client/src/App.tsx`).
 */
const ACK_TIMEOUT_MS = 10_000;

/** The refusal for a send that was never attempted — the socket was closed. */
const OFFLINE_SEND_ERROR =
  'Message not sent: you are offline. Check the connection and try again.';

/** The refusal for a send whose frame never left the device. */
const DROPPED_SEND_ERROR =
  'Message not sent: the connection dropped. Check the connection and try again.';

/**
 * Fail a message that the server never acknowledged.
 *
 * The timer is `unref`'d where the runtime supports it, so a pending
 * acknowledgement cannot keep a test process alive.
 */
function scheduleAckTimeout(
  dispatch: (action: Action) => void,
  chatId: string,
  tempId: string,
) {
  const timer = setTimeout(() => {
    dispatch({
      type: 'UPDATE_MESSAGE',
      chatId,
      messageId: tempId,
      updates: { isSending: false, status: 'FAILED' },
    });
  }, ACK_TIMEOUT_MS);
  const maybeUnref = timer as unknown as { unref?: () => void };
  if (typeof maybeUnref?.unref === 'function') maybeUnref.unref();
}

function deriveMessageType(mimeType: string): MessageType {
  if (mimeType.startsWith('image/')) return 'IMAGE';
  if (mimeType.startsWith('video/')) return 'VIDEO';
  if (mimeType.startsWith('audio/')) return 'AUDIO';
  return 'FILE';
}

// ── State ────────────────────────────────────────────────────────────
interface AppState {
  user: User | null;
  token: string | null;
  chats: Chat[];
  activeChatId: string | null;
  messages: Record<string, Message[]>;
  retiredMessageIds: ReadonlyMap<string, string>;
  onlineUsers: Set<string>;
  typingUsers: Record<string, { user_id: string; display_name: string }[]>;
  isConnected: boolean;
  /** Numeric device id this installation publishes its pre-key bundle under. */
  e2eeDeviceId: number;
  /** Last E2EE failure, shown to the user. */
  e2eeError: string | null;
  /**
   * Why the last send was refused, shown to the user.
   *
   * This is a **separate** slot from `e2eeError` on purpose. The encryption
   * subsystem reports its own failures in the background (the key
   * publication, for instance), and a background failure must not overwrite
   * the reason the user's own message was refused — the phone was caught
   * showing "Encryption keys could not be published" where the truth was
   * "Message not sent: you are offline". Two slots, two banners, two
   * reasons.
   */
  sendError: string | null;
  /**
   * The last refusal the server sent over the WebSocket.
   *
   * The socket answers a refused frame with an `error` frame. Without a
   * place to put it the refusal would be **silent**: a moderator who tried
   * to remove a message and was refused would see nothing happen and no
   * reason. The phone's message list is server-driven — a message disappears
   * only when the server broadcasts `chat:message_deleted` — so the message
   * stays, but the user still has to be told *why*.
   */
  wsError: string | null;
  /** Why the session ended, shown on the sign-in screen. */
  authError: string | null;
  /**
   * The users this account has blocked.
   *
   * The conversations with them are hidden from the chat list and the phone
   * refuses to send to them: blocking is symmetric, so the other side would
   * not receive the message either.
   */
  blockedUserIds: string[];
  /**
   * Paging back through a chat's history.
   *
   * The server hands out an opaque cursor for the page *before* the one the
   * phone holds. `historyCursor` is that token and `hasOlderMessages` says
   * whether such a page exists at all — without them the conversation stopped
   * at the newest 50 messages.
   */
  historyCursor: Record<string, string | null>;
  hasOlderMessages: Record<string, boolean>;
  loadingOlderMessages: Record<string, boolean>;
  /**
   * The newest message that **arrived** in each conversation.
   *
   * The quick replies answer the newest message, so a conversation that
   * receives one needs its suggestions fetched again — the browser does the
   * same when a message arrives
   * (`client/src/hooks/useRealtimeSubscriptions.ts`). The phone's own
   * sends do not change it: the server answers "nothing" for a
   * conversation whose newest message is the user's own, and emptying the
   * bar would throw away the suggestions the user has not read yet.
   */
  /**
   * Why the chat list could not be loaded — or null when it could.
   *
   * A failed load is not an empty list: the screen must not answer "no chats
   * yet" when the server could not be reached.
   */
  chatsError: LoadFailure | null;
  /**
   * Why a conversation's history could not be loaded, per chat.
   *
   * The same rule as the chat list: a fetch that failed is not an empty
   * conversation.
   */
  messageErrors: Record<string, LoadFailure | null>;
  lastIncomingMessageId: Record<string, string | null>;
}

const initialState: AppState = {
  user: null,
  token: null,
  chats: [],
  activeChatId: null,
  messages: {},
  retiredMessageIds: new Map(),
  onlineUsers: new Set(),
  typingUsers: {},
  isConnected: false,
  e2eeDeviceId: 0,
  e2eeError: null,
  sendError: null,
  wsError: null,
  authError: null,
  blockedUserIds: [],
  historyCursor: {},
  hasOlderMessages: {},
  loadingOlderMessages: {},
  chatsError: null,
  messageErrors: {},
  lastIncomingMessageId: {},
};

// ── Actions ──────────────────────────────────────────────────────────
type Action =
  | { type: 'SET_USER'; user: User; token: string }
  | { type: 'LOGOUT' }
  | { type: 'SET_CHATS'; chats: Chat[] }
  | { type: 'ADD_CHAT'; chat: Chat }
  | { type: 'UPDATE_CHAT'; chat: Partial<Chat> & { id: string } }
  | { type: 'SET_ACTIVE_CHAT'; chatId: string | null }
  | { type: 'SET_MESSAGES'; chatId: string; messages: Message[] }
  | { type: 'ADD_MESSAGE'; chatId: string; message: Message }
  | { type: 'UPDATE_MESSAGE'; chatId: string; messageId: string; updates: Partial<Message> }
  | { type: 'REMOVE_MESSAGE'; chatId: string; messageId: string }
  | { type: 'SET_CONNECTED'; connected: boolean }
  | { type: 'SET_ONLINE'; userId: string; online: boolean }
  | { type: 'SET_TYPING'; chatId: string; users: { user_id: string; display_name: string }[] }
  | { type: 'CLEAR_TYPING'; chatId: string }
  | { type: 'SET_E2EE_DEVICE'; deviceId: number }
  | { type: 'SET_E2EE_ERROR'; error: string | null }
  | { type: 'SET_SEND_ERROR'; error: string | null }
  | { type: 'SET_WS_ERROR'; error: string | null }
  | { type: 'SET_AUTH_ERROR'; error: string | null }
  | { type: 'SET_BLOCKED_USER_IDS'; userIds: string[] }
  | { type: 'REMOVE_CHAT'; chatId: string }
  | { type: 'SET_HISTORY_PAGE'; chatId: string; cursor: string | null; hasMore: boolean }
  | { type: 'SET_LOADING_OLDER'; chatId: string; loading: boolean }
  | { type: 'RECEIVE_MESSAGE'; message: Message }
  | { type: 'SET_CHATS_ERROR'; error: LoadFailure | null }
  | { type: 'SET_MESSAGE_ERROR'; chatId: string; error: LoadFailure | null }
  | { type: 'PREPEND_MESSAGES'; chatId: string; messages: Message[] };

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'SET_USER':
      return { ...state, user: action.user, token: action.token,
        retiredMessageIds: state.user?.id === action.user.id ? state.retiredMessageIds : new Map() };
    case 'LOGOUT':
      return { ...initialState };
    case 'SET_CHATS':
      return { ...state, chats: action.chats };
    case 'ADD_CHAT':
      return { ...state, chats: [action.chat, ...state.chats] };
    case 'UPDATE_CHAT': {
      const chats = state.chats.map((c) =>
        c.id === action.chat.id ? { ...c, ...action.chat } : c,
      );
      return { ...state, chats };
    }
    case 'SET_ACTIVE_CHAT':
      return {
        ...state, activeChatId: action.chatId,
        chats: action.chatId ? state.chats.map(chat =>
          chat.id === action.chatId ? { ...chat, unread_count: 0 } : chat) : state.chats,
      };
    case 'REMOVE_CHAT': {
      // The account is no longer in this chat: the conversation, its
      // messages and its paging state all go with it.
      const messages = { ...state.messages };
      delete messages[action.chatId];
      const historyCursor = { ...state.historyCursor };
      delete historyCursor[action.chatId];
      const hasOlderMessages = { ...state.hasOlderMessages };
      delete hasOlderMessages[action.chatId];
      const loadingOlderMessages = { ...state.loadingOlderMessages };
      delete loadingOlderMessages[action.chatId];
      const lastIncomingMessageId = { ...state.lastIncomingMessageId };
      delete lastIncomingMessageId[action.chatId];
      const messageErrors = { ...state.messageErrors };
      delete messageErrors[action.chatId];
      return {
        ...state,
        chats: state.chats.filter((c) => c.id !== action.chatId),
        retiredMessageIds: new Map([...state.retiredMessageIds].filter(([, id]) => id !== action.chatId)),
        activeChatId:
          state.activeChatId === action.chatId ? null : state.activeChatId,
        messages,
        historyCursor,
        hasOlderMessages,
        loadingOlderMessages,
        lastIncomingMessageId,
        messageErrors,
      };
    }
    case 'SET_MESSAGES':
      return replaceMessages(state, action.chatId, action.messages);
    case 'SET_HISTORY_PAGE':
      return {
        ...state,
        historyCursor: { ...state.historyCursor, [action.chatId]: action.cursor },
        hasOlderMessages: { ...state.hasOlderMessages, [action.chatId]: action.hasMore },
      };
    case 'SET_LOADING_OLDER':
      return {
        ...state,
        loadingOlderMessages: {
          ...state.loadingOlderMessages,
          [action.chatId]: action.loading,
        },
      };
    case 'RECEIVE_MESSAGE':
      return receiveMessage(state, action.message);
    case 'SET_CHATS_ERROR':
      return { ...state, chatsError: action.error };
    case 'SET_MESSAGE_ERROR':
      return {
        ...state,
        messageErrors: { ...state.messageErrors, [action.chatId]: action.error },
      };
    case 'PREPEND_MESSAGES': {
      const existing = state.messages[action.chatId] || [];
      const known = new Set(existing.map((m) => m.id));
      const fresh = action.messages.filter((m) => !known.has(m.id));
      if (fresh.length === 0) return state;
      // The older page belongs **above** the messages already on screen.
      const merged = [...fresh, ...existing].sort((a, b) => {
        if (a.created_at === b.created_at) return a.id.localeCompare(b.id);
        return a.created_at.localeCompare(b.created_at);
      });
      return {
        ...state,
        messages: { ...state.messages, [action.chatId]: merged },
      };
    }
    case 'ADD_MESSAGE': {
      const existing = state.messages[action.chatId] || [];
      // Avoid duplicates
      if (existing.some((m) => m.id === action.message.id)) return state;
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.chatId]: [...existing, action.message],
        },
      };
    }
    case 'UPDATE_MESSAGE': {
      const msgs = state.messages[action.chatId];
      if (!msgs) return state;
      // History may already contain the confirmed message when a late ACK
      // arrives. Keep its position and edits, and discard the temporary copy.
      const confirmedId = action.updates.id;
      const rows = confirmedId && confirmedId !== action.messageId &&
        msgs.some(m => m.id === confirmedId)
        ? msgs.filter(m => m.id !== action.messageId) : msgs;
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.chatId]: rows.map((m) => {
            if (m.id !== action.messageId) return m;
            const updated = { ...m, ...action.updates };
            // A delayed ACK can carry an older receipt than history.
            if (m.status === 'READ' || (m.status === 'DELIVERED' && updated.status === 'SENT')) {
              updated.status = m.status;
            }
            return updated;
          }),
        },
      };
    }
    case 'REMOVE_MESSAGE': {
      // A message that never left the device must not stay on the screen:
      // the bubble would claim a delivery that never happened.
      const msgs = state.messages[action.chatId];
      if (!msgs) return state;
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.chatId]: msgs.filter((m) => m.id !== action.messageId),
        },
      };
    }
    case 'SET_CONNECTED':
      return { ...state, isConnected: action.connected };
    case 'SET_ONLINE': {
      const next = new Set(state.onlineUsers);
      if (action.online) next.add(action.userId);
      else next.delete(action.userId);
      return { ...state, onlineUsers: next };
    }
    case 'SET_TYPING':
      return {
        ...state,
        typingUsers: { ...state.typingUsers, [action.chatId]: action.users },
      };
    case 'CLEAR_TYPING':
      return {
        ...state,
        typingUsers: { ...state.typingUsers, [action.chatId]: [] },
      };
    case 'SET_E2EE_DEVICE':
      return { ...state, e2eeDeviceId: action.deviceId };
    case 'SET_E2EE_ERROR':
      return { ...state, e2eeError: action.error };
    case 'SET_SEND_ERROR':
      return { ...state, sendError: action.error };
    case 'SET_WS_ERROR':
      return { ...state, wsError: action.error };
    case 'SET_AUTH_ERROR':
      return { ...state, authError: action.error };
    case 'SET_BLOCKED_USER_IDS':
      return { ...state, blockedUserIds: action.userIds };
    default:
      return state;
  }
}

// ── Context ──────────────────────────────────────────────────────────
export interface TwoFactorPrompt {
  requiresTwoFactor: true;
  challengeId: string;
  method: 'totp' | 'backup';
}

interface AppContextType {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  ws: WebSocketService | null;
  loginDemo: (account: string) => Promise<void>;
  login: (identifier: string, password: string) => Promise<TwoFactorPrompt | null>;
  submitTwoFactorCode: (challengeId: string, token: string) => Promise<void>;
  /**
   * Adopt a session the shell was handed.
   *
   * The second-factor challenge is answered by `TwoFactorService`, which owns
   * the request; the **shell** owns the session. This is the door between the
   * two: it stores the session, resolves the Signal device and connects the
   * socket — exactly what an ordinary sign-in does.
   */
  adoptSession: (session: LoginSession) => Promise<void>;
  logout: () => void;
  loadChats: () => Promise<void>;
  loadMessages: (chatId: string) => Promise<void>;
  /**
   * Load the page of history before the one on screen.
   *
   * The older page is prepended, and the caller is expected to keep the
   * viewport where it was — the conversation grows *upwards*.
   */
  loadOlderMessages: (chatId: string) => Promise<void>;
  /** Is there a page before the one on screen? */
  hasOlderMessages: (chatId: string) => boolean;
  /** Is that page being fetched right now? */
  loadingOlderMessages: (chatId: string) => boolean;
  /**
   * Send a text message.
   *
   * The result says whether the message **went out**. A send that was
   * refused — the contact is blocked, the encryption keys are not ready, the
   * content check blocked the text — answers `false`, and the composer keeps
   * the words so the user can read them and try again.
   */
  sendMessage: (
    chatId: string,
    content: string,
    replyToId?: string,
  ) => Promise<boolean>;
  /**
   * Ask the assistant a question that belongs in another conversation.
   *
   * The assistant's keys live on the server, so it can only answer from
   * what the server can see. A question asked inside a sealed
   * conversation therefore travels to the assistant's own conversation
   * instead: the sealed conversation never sees the plaintext — not even
   * the question.
   *
   * @returns the assistant's conversation, so the reader can be taken to
   * the answer — or `null` when the question did not go out.
   */
  routeAssistantQuestion: (
    sourceChatId: string,
    prompt: string,
  ) => Promise<Chat | null>;
  sendImageMessage: (chatId: string) => Promise<void>;
  sendMediaMessage: (chatId: string, kind: MediaKind, controls?:TransferControls) => Promise<void>;
  /**
   * Upload a recording and send it as a voice note.
   *
   * The recording itself is a real file (`expo-audio`); the message carries
   * no text, so there is nothing to seal — the same rule every other
   * attachment follows, in the phone and in the browser alike.
   */
  sendVoiceNote: (chatId: string, recording: VoiceRecording) => Promise<void>;
  /**
   * Add a reaction to a message — or remove it, if this account already
   * used that emoji.
   */
  reactToMessage: (chatId: string, messageId: string, emoji: string) => void;
  /** Replace the text of a message the account sent. */
  editMessage: (chatId: string, messageId: string, content: string) => Promise<boolean>;
  /** Delete a message the account sent. */
  deleteMessage: (chatId: string, messageId: string) => void;
  /** Pin a message in the chat — or unpin it. */
  pinMessage: (chatId: string, messageId: string, isPinned: boolean) => void;
  updateProfile: (body: {
    displayName?: string;
    username?: string;
    bio?: string;
    avatarUrl?: string;
  }) => Promise<User>;
  sendTyping: (chatId: string, isTyping?: boolean) => void;
  markRead: (chatId: string) => Promise<void>;
  createDirectChat: (userId: string) => Promise<Chat>;
  /**
   * Block a contact.
   *
   * The conversation is hidden from the chat list — blocking is symmetric,
   * so neither side could send anyway — and the phone refuses to send to
   * the contact. The conversation itself is **not** deleted: it comes back
   * when the contact is unblocked.
   */
  blockUser: (userId: string) => Promise<void>;
  /**
   * Unblock a contact and bring the conversation back.
   */
  unblockUser: (userId: string) => Promise<void>;
  clearE2eeError: () => void;
  /**
   * Dismiss the reason the last send was refused.
   *
   * The send refusal lives in its own slot: a background failure of the
   * encryption subsystem must not take the place of the reason the user's
   * own message was refused.
   */
  clearSendError: () => void;
  /**
   * Dismiss the last refusal the server sent over the WebSocket.
   */
  clearWsError: () => void;
}

const AppContext = createContext<AppContextType | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const wsRef = React.useRef<WebSocketService | null>(null);
  const typingTimers = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const stateRef = React.useRef(state);
  stateRef.current = state;
  const previousIncoming = React.useRef(state.lastIncomingMessageId);
  React.useEffect(() => {
    if (!androidAlerts) return;
    const previous = previousIncoming.current;
    previousIncoming.current = state.lastIncomingMessageId;
    if (!state.user || !state.chats.some(chat => !chat.is_muted && chat.unread_count)) {
      void androidAlerts.clear().catch(() => {});
    } else if (NativeAppState.currentState === 'background' && previous !== state.lastIncomingMessageId) {
      const count = liveAlertCount(state.chats, previous, state.lastIncomingMessageId,
        state.user.id, state.blockedUserIds);
      if (count) void androidAlerts.message(state.user.id, count).catch(() => {});
    }
  }, [state.user, state.chats, state.lastIncomingMessageId, state.blockedUserIds]);

  // The socket's reconnect handler has to fetch the chat list and the open
  // conversation again (the messages that arrived during the outage were
  // never delivered). The callbacks that do that are declared further down,
  // so the handler reaches them through these refs instead of closing over
  // them — a `useCallback` dependency would be evaluated before they exist.
  const reloadChatsRef = React.useRef<() => Promise<void>>(async () => {});
  const reloadMessagesRef = React.useRef<(chatId: string) => void>(() => {});

  // Whether the chat list has ever been loaded successfully, and the load
  // that is currently running. The socket uses both to decide whether a
  // (re)connect has to fetch the list again: a socket that connects for the
  // first time after an outage has to, because the list it tried to fetch
  // while the backend was unreachable never arrived.
  const chatsLoadedRef = React.useRef(false);
  const chatsLoadRef = React.useRef<Promise<void> | null>(null);

  /**
   * The blocked conversations this device knows about: chat id → peer id.
   *
   * A blocked conversation is **not** in the chat list, so the send path
   * cannot look up the peer from it — a send to a blocked contact would be
   * dropped without a word. This map keeps the link, so the refusal can
   * name the reason: "you blocked this contact".
   */
  const blockedChatPeersRef = React.useRef<Map<string, string>>(new Map());

  // The account the session belongs to. The renewal callback needs it to
  // rewrite the stored session, and a renewal can happen before the reducer
  // has re-rendered — so the user is remembered here, synchronously.
  const sessionUserRef = React.useRef<User | null>(null);

  // Every path that ends a session goes through here, so the socket, the
  // in-memory session, the keystore and the UI are always torn down together.
  //
  // The WebSocket used to end the session on its own, and that path only
  // dispatched the logout: the dead session stayed in the keystore, so the
  // next launch restored a signed-in UI whose every request failed — an app
  // that looked signed in and could do nothing.
  const endSession = React.useCallback((reason: string) => {
    wsRef.current?.disconnect();
    wsRef.current = null;
    api.clearSession();
    sessionUserRef.current = null;
    void SessionService.clear();
    void androidAlerts?.stopChecks?.().catch(() => {});
    dispatch({ type: 'LOGOUT' });
    dispatch({
      type: 'SET_AUTH_ERROR',
      error: 'Your session ended — please sign in again.',
    });
    console.warn('Session ended:', reason);
  }, []);

  // A session that cannot be renewed ends the app session: the alternative
  // is a signed-in UI whose every request fails with "invalid or expired
  // token".
  React.useEffect(() => {
    api.onSessionExpired((reason) => {
      endSession(reason.message);
    });
    return () => api.onSessionExpired(null);
  }, [endSession]);

  // The server rotates the refresh token on every renewal, so the session in
  // the keystore has to be rewritten whenever the tokens change. Without
  // this the stored refresh token is the one that was just revoked, and the
  // next launch ends the session with "Invalid or revoked refresh token".
  React.useEffect(() => {
    api.onSessionRenewed((session) => {
      const user = sessionUserRef.current;
      if (!user) return;
      void SessionService.save({
        user,
        token: session.token,
        refreshToken: session.refreshToken,
      }).then((saved) => {
        if (!saved) {
          // The server revoked the old refresh token, so the keystore now
          // holds one that is already dead. The app keeps working, but the
          // next launch will end the session.
          console.warn(
            'Could not persist the renewed session — the next launch will need a new sign-in.',
          );
        }
      });
    });
    return () => api.onSessionRenewed(null);
  }, []);

  // The socket belongs to this provider. When the provider goes away, the
  // socket goes with it — otherwise its reconnect timer keeps running and
  // keeps opening connections to a backend nobody is looking at any more.
  React.useEffect(() => {
    return () => {
      wsRef.current?.disconnect();
      wsRef.current = null;
    };
  }, []);

  // ── E2EE helpers ───────────────────────────────────────────────────
  const chatFor = React.useCallback((chatId: string): Chat | undefined => {
    return stateRef.current.chats.find((chat) => chat.id === chatId);
  }, []);

  const decryptMessages = React.useCallback(
    async (messages: Message[], chatId: string) => {
      const user = stateRef.current.user;
      const deviceId = stateRef.current.e2eeDeviceId;
      if (!user || !deviceId) return;
      const chat = chatFor(chatId);
      await E2EEService.decryptAll(
        messages,
        user.id,
        deviceId,
        chat?.peer_user?.id ?? null,
        chat ?? null,
      );
    },
    [chatFor],
  );

  // ── Initialize WebSocket handlers ──────────────────────────────────
  const publishKeys = useCallback(async () => {
    const user = stateRef.current.user;
    if (!user) return;
    try {
      const deviceId = await DeviceService.ensureE2eeDeviceId(user.id);
      dispatch({ type: 'SET_E2EE_DEVICE', deviceId });
      await E2EEService.ensureIdentityPublished(user.id, deviceId);
    } catch (e) {
      // The technical reason stays in the console. A raw exception message
      // ("Cannot read property 'reload' of undefined") is not something a
      // person can act on — the phone was caught showing exactly that.
      console.warn('E2EE key publication failed:', e);
      dispatch({
        type: 'SET_E2EE_ERROR',
        error:
          'Encryption keys could not be published — this device may not be able to encrypt messages. Try again.',
      });
    }
  }, []);

  const initWs = React.useCallback(
    (token: string, wsDeviceId: string, e2eeDeviceId: number) => {
      if (wsRef.current) wsRef.current.disconnect();

      // The socket URL is resolved from the same setting the API uses, so the
      // two cannot end up on different hosts (on a phone, `localhost` is the
      // phone itself).
      const ws = new WebSocketService(resolveWsUrl());
      wsRef.current = ws;
      dispatch({ type: 'SET_CONNECTED', connected: false });

      // The access token is short-lived. The socket asks for a valid one
      // before every reconnect, so a client that was open longer than the
      // token lives does not reconnect with a dead token forever.
      ws.setTokenProvider(() => api.ensureFreshToken());

      // A session that cannot be renewed any more (revoked, or the refresh
      // token is gone) ends the app session instead of failing every call.
      // The teardown is the same one the API layer uses, so the keystore
      // cannot keep a session the server already refused.
      ws.onSessionExpired((reason) => {
        endSession(reason.message);
      });

      // A socket that comes back after an outage has missed every message
      // that arrived in between — the server does not replay them. The chat
      // list and the open conversation are therefore fetched again, so the
      // app comes back whole instead of showing an empty screen.
      //
      // The same is true for the *first* connect after a launch that could
      // not reach the backend: the chat list was never fetched, so it is
      // fetched now. A first connect after a healthy launch has nothing to
      // catch up on and is left alone.
      let hasConnectedBefore = false;
      ws.onConnect(() => {
        dispatch({ type: 'SET_CONNECTED', connected: true });

        // The Signal device id is allocated by the server. If the app started
        // while the backend was unreachable, the id could not be resolved
        // then — the network is back now, so it can be.
        const owner = stateRef.current.user;
        if (owner && !stateRef.current.e2eeDeviceId) {
          void DeviceService.ensureE2eeDeviceId(owner.id)
            .then((deviceId) => dispatch({ type: 'SET_E2EE_DEVICE', deviceId }))
            .catch((err) =>
              console.warn('Could not resolve the E2EE device id:', err),
            );
        }

        if (hasConnectedBefore || !chatsLoadedRef.current) {
          reloadChatsRef.current();
          const activeChatId = stateRef.current.activeChatId;
          if (activeChatId) reloadMessagesRef.current(activeChatId);
        }
        hasConnectedBefore = true;
      });
      ws.onDisconnect(() => dispatch({ type: 'SET_CONNECTED', connected: false }));

      // Handle incoming events (aligned with backend protocol)
      // A membership change can arrive after the current list request took
      // its snapshot. Share one follow-up read across that burst of events.
      let pendingMembershipRefresh: Promise<void> | undefined;
      ws.on('chat:created', (frame: WsFrame) => {
        const chatId = (frame.payload as {chat_id?: string})?.chat_id;
        if (!chatId || wsRef.current !== ws || chatFor(chatId)) return;
        if (!pendingMembershipRefresh) {
          const current = chatsLoadRef.current;
          pendingMembershipRefresh = Promise.resolve(current).then(() => {
            pendingMembershipRefresh = undefined;
            if (wsRef.current === ws && sessionUserRef.current && !chatFor(chatId)) {
              return reloadChatsRef.current();
            }
          });
        }
        return pendingMembershipRefresh;
      });
      ws.on('chat:new_message', async (frame: WsFrame) => {
        const payload = frame.payload as WsNewMessagePayload;
        const msg = payload.message;
        const owner = stateRef.current.user;
        if (!owner || !msg?.id || !msg.chat_id || !msg.sender_id || wsRef.current !== ws) return false;
        const active = () => sessionUserRef.current?.id === owner.id && wsRef.current === ws;
        if (payload.replay_id) {
          if (payload.chat_id !== msg.chat_id) return false;
          if (await OfflineStorageService.persistedDelivery(owner.id, msg)) return active();
        } else if (hasDelivery(stateRef.current, msg) ||
                   await OfflineStorageService.wasDelivered(owner.id, msg)) return false;
        if (!active()) return false;
        OfflineStorageService.markChatRead(owner.id, msg.chat_id);
        await decryptMessages([msg], msg.chat_id);
        if (!active()) return false;
        await OfflineStorageService.saveMessageLocally(owner.id, msg, true);
        if (!active()) return false;
        dispatch({ type: 'RECEIVE_MESSAGE', message: msg });
        if (!payload.replay_id) return false;
        return await OfflineStorageService.persistedDelivery(owner.id, msg) && active();
      });

      ws.on('chat:message_ack', (frame: WsFrame) => {
        const ack = frame.payload as WsMessageAck;
        const owner = sessionUserRef.current;
        if (ack.reconciled && owner && wsRef.current === ws) {
          void OfflineStorageService.confirmCachedSend(owner.id, ack).catch(() =>
            console.warn('Could not update the cached send identifier'));
        }
        // Update temp message with real id and status
        dispatch({
          type: 'UPDATE_MESSAGE',
          chatId: ack.chat_id,
          messageId: ack.temp_id,
          // The message is no longer on its way: the acknowledgement is the
          // server's proof that it arrived.
          updates: {
            id: ack.message_id,
            status: ack.status,
            created_at: ack.created_at,
            isSending: false,
          },
        });
        // Also update by real message id if temp_id didn't match
        if (ack.message_id) {
          dispatch({
            type: 'UPDATE_MESSAGE',
            chatId: ack.chat_id,
            messageId: ack.message_id,
            updates: { status: ack.status },
          });
        }
      });

      ws.on('chat:receipt_update', (frame: WsFrame) => {
        const receipt = frame.payload as WsReceiptUpdate;
        if (wsRef.current !== ws || !sessionUserRef.current || !receipt.chat_id || !receipt.message_id) return false;
        dispatch({
          type: 'UPDATE_MESSAGE',
          chatId: receipt.chat_id,
          messageId: receipt.message_id,
          updates: { status: receipt.status },
        });
        return !!receipt.replay_id && receipt.status === 'DELIVERED';
      });

      // The four "act on a message" broadcasts. The server owns the truth
      // in every case: the reaction set is replaced wholesale, the edited
      // message replaces the old one, a deleted message disappears and the
      // chat's pinned message is replaced.
      ws.on('chat:reaction_updated', (frame: WsFrame) => {
        const payload = frame.payload as {
          message_id: string;
          chat_id: string;
          reactions: Reaction[] | Record<string, string[]>;
        };
        const current = stateRef.current.messages[payload.chat_id];
        if (!current) return;
        dispatch({
          type: 'SET_MESSAGES',
          chatId: payload.chat_id,
          messages: applyReactionUpdate(current, payload.message_id, payload.reactions),
        });
      });

      ws.on('chat:message_edited', async (frame: WsFrame) => {
        const payload = frame.payload as { message: Message; chat_id: string };
        const owner = stateRef.current.user;
        if (!owner || !payload.message || wsRef.current !== ws) return;
        await decryptMessages([payload.message],payload.chat_id);
        if (wsRef.current !== ws || stateRef.current.user?.id !== owner.id) return;
        void OfflineStorageService.saveMessageLocally(owner.id,payload.message);
        if (chatFor(payload.chat_id)?.last_message?.id === payload.message.id) {
          dispatch({type:'UPDATE_CHAT',chat:{id:payload.chat_id,last_message:payload.message}});
        }
        const current = stateRef.current.messages[payload.chat_id];
        if (!current || !payload.message) return;
        dispatch({
          type: 'SET_MESSAGES',
          chatId: payload.chat_id,
          messages: applyMessageEdited(current, payload.message),
        });
      });

      ws.on('chat:message_deleted', (frame: WsFrame) => {
        const payload = frame.payload as { message_id: string; chat_id: string };
        const current = stateRef.current.messages[payload.chat_id];
        if (current) {
          dispatch({
            type: 'SET_MESSAGES',
            chatId: payload.chat_id,
            messages: applyMessageDeleted(current, payload.message_id),
          });
        }

        // The chat-list preview is the chat's **last message**. When the
        // removed message *was* that preview, the list would keep showing its
        // text — for a moderator's removal that means the content the
        // moderator just deleted is still readable in the list. The message
        // before it is not known here (the list is server-paged and the
        // conversation may not even be open), so the list is refetched instead
        // of guessed. The server's preview query already skips deleted rows.
        const chat = stateRef.current.chats.find((c) => c.id === payload.chat_id);
        if (chat?.last_message?.id === payload.message_id) {
          reloadChatsRef.current();
        }
      });

      ws.on('chat:message_pinned', (frame: WsFrame) => {
        const payload = frame.payload as { chat_id: string; pinned_message: Message | null };
        dispatch({
          type: 'SET_CHATS',
          chats: applyPinnedMessage(
            stateRef.current.chats,
            payload.chat_id,
            payload.pinned_message,
          ),
        });
      });

      /**
       * The member list of a group changed — somebody else added, re-roled or
       * removed a member.
       *
       * The backend sends the whole roster with the frame
       * (`broadcastMembersUpdated`), so the chat list's member count can be
       * kept in step without refetching every chat. Before this handler the
       * phone ignored the frame entirely, so a roster changed by somebody
       * else did not show up until the next fetch.
       */
      ws.on('chat:updated', (frame: WsFrame) => {
        const payload = frame.payload as {
          chat_id: string;
          disappearing_ttl_seconds?: number;
          members?: Array<{ user_id: string }>;
        };
        if (!payload?.chat_id) return;
        const members = Array.isArray(payload.members) ? payload.members : null;
        const hasTtl = typeof payload.disappearing_ttl_seconds === 'number';
        if (!members && !hasTtl) return;
        dispatch({
          type: 'UPDATE_CHAT',
          chat: {
            id: payload.chat_id,
            ...(members ? { member_count: members.length } : {}),
            ...(hasTtl
              ? { disappearing_ttl_seconds: payload.disappearing_ttl_seconds }
              : {}),
          },
        });
      });

      /**
       * The account is no longer in this chat.
       *
       * A removed member used to keep a conversation in the chat list that
       * they could no longer open; the backend now tells the account
       * directly, on every device it has open.
       */
      ws.on('chat:removed', (frame: WsFrame) => {
        const payload = frame.payload as {
          chat_id: string;
          reason?: 'removed' | 'left' | 'banned';
        };
        if (!payload?.chat_id) return;
        dispatch({ type: 'REMOVE_CHAT', chatId: payload.chat_id });
      });

      /**
       * The server refused a frame.
       *
       * The socket answers a refusal with an `error` frame carrying the
       * server's own message. Without a handler the refusal would be
       * **silent** — the user would tap "Remove" and see nothing happen,
       * with no reason. The phone's message list is server-driven, so the
       * message stays on screen; this is what tells the user why.
       */
      ws.on('error', (frame: WsFrame) => {
        const payload = frame.payload as { message?: string; code?: string };
        if (!payload?.message) return;
        dispatch({ type: 'SET_WS_ERROR', error: payload.message });
      });

      ws.on('presence:update', (frame: WsFrame) => {        const { user_id, status } = frame.payload as {
          user_id: string;
          status: 'online' | 'offline';
        };
        dispatch({ type: 'SET_ONLINE', userId: user_id, online: status === 'online' });
      });

      ws.on('chat:user_typing', (frame: WsFrame) => {
        const { chat_id, user_id, display_name, is_typing } = frame.payload as {
          chat_id: string;
          user_id: string;
          display_name: string;
          is_typing: boolean;
        };
        if (is_typing) {
          dispatch({
            type: 'SET_TYPING',
            chatId: chat_id,
            users: [{ user_id, display_name }],
          });
          // Clear typing after 4 seconds
          const timerKey = chat_id + ':' + user_id;
          const existing = typingTimers.current.get(timerKey);
          if (existing) clearTimeout(existing);
          typingTimers.current.set(
            timerKey,
            setTimeout(() => {
              dispatch({ type: 'CLEAR_TYPING', chatId: chat_id });
              typingTimers.current.delete(timerKey);
            }, 4000),
          );
        } else {
          dispatch({ type: 'CLEAR_TYPING', chatId: chat_id });
        }
      });

      ws.on('auth:ack', (frame: WsFrame) => {
        // Auth acknowledged - user is now fully connected
        console.log('Auth acknowledged:', frame.payload);
        void publishKeys();
      });

      ws.connect(token, wsDeviceId, e2eeDeviceId, true);
    },
    [decryptMessages, publishKeys, endSession],
  );

  // ── Actions ────────────────────────────────────────────────────────
  const startSession = useCallback(
    async (user: User, token: string, refreshToken?: string | null) => {
      // Both tokens are kept: the access token authenticates the calls, the
      // refresh token renews it when it expires.
      api.setSession(token, refreshToken ?? null);
      sessionUserRef.current = user;
      dispatch({ type: 'SET_USER', user, token });
      dispatch({ type: 'SET_AUTH_ERROR', error: null });
      // The session is remembered in the keystore, so an app restart resumes
      // it instead of leaving a signed-in UI that cannot call anything.
      await SessionService.save({ user, token, refreshToken: refreshToken ?? null });
      const device = await DeviceService.getDeviceRecord(user.id);
      const e2eeDeviceId = await DeviceService.ensureE2eeDeviceId(user.id);
      dispatch({ type: 'SET_E2EE_DEVICE', deviceId: e2eeDeviceId });
      initWs(token, device.wsDeviceId, e2eeDeviceId);
    },
    [initWs],
  );

  const loginDemo = useCallback(
    async (account: string) => {
      const res = await api.loginDemo(account);
      await startSession(res.user, res.token, res.refreshToken);
    },
    [startSession],
  );

  const login = useCallback(
    async (identifier: string, password: string): Promise<TwoFactorPrompt | null> => {
      const res = await api.login(identifier, password);
      if ((res as { requiresTwoFactor?: boolean }).requiresTwoFactor) {
        const challenge = res as TwoFactorPrompt;
        return {
          requiresTwoFactor: true,
          challengeId: challenge.challengeId,
          method: challenge.method,
        };
      }
      const session = res as { user: User; token: string; refreshToken?: string };
      await startSession(session.user, session.token, session.refreshToken);
      return null;
    },
    [startSession],
  );

  const submitTwoFactorCode = useCallback(
    async (challengeId: string, token: string) => {
      // The service normalises the code (a TOTP typed with a space, a backup
      // code copied in lower case) and refuses an empty one before it asks
      // the server.
      const session = await TwoFactorService.completeChallenge(challengeId, token);
      await startSession(session.user, session.token, session.refreshToken);
    },
    [startSession],
  );

  const adoptSession = useCallback(
    async (session: LoginSession) => {
      await startSession(session.user, session.token, session.refreshToken);
    },
    [startSession],
  );

  const logout = useCallback(() => {
    // End the session on the server too, so the refresh token cannot be used
    // any more. The request captures the current token synchronously, before
    // the local session is cleared below, and the local sign-out does not
    // wait for the network.
    void api.logout().catch(() => {});
    wsRef.current?.disconnect();
    wsRef.current = null;
    api.clearSession();
    sessionUserRef.current = null;
    void SessionService.clear();
    // The cached bodies are the decrypted messages of this account: they do
    // not survive the sign-out (the browser client clears them too).
    void OfflineStorageService.clearAll();
    E2EEService.reset();
    void androidAlerts?.stopChecks?.().catch(() => {});
    dispatch({ type: 'LOGOUT' });
  }, []);

  const loadMessages = useCallback(
    async (chatId: string) => {
      try {
        const res = await api.getMessagePage(chatId, HISTORY_PAGE_SIZE);
        // The server already returns the page in chronological order (oldest
        // first, newest last — see `MessageService.getChatMessages`). Reversing
        // it here turned the conversation upside down: the newest message sat
        // at the top and the oldest at the bottom.
        //
        // A message that has reached its expiry is dropped: the server's
        // sweep deletes it, and the phone must not keep showing a body the
        // conversation has already lost.
        const messages = filterExpiredMessages(res.messages);
        await decryptMessages(messages, chatId);
        dispatch({ type: 'SET_MESSAGES', chatId, messages });
        // Remember where the page *before* this one starts, so the older
        // history is reachable.
        dispatch({
          type: 'SET_HISTORY_PAGE',
          chatId,
          cursor: res.next_cursor ?? null,
          hasMore: res.has_more === true,
        });
        dispatch({ type: 'SET_MESSAGE_ERROR', chatId, error: null });
      } catch (e) {
        // The history could not be fetched. The screen must say so: a failed
        // load is not an empty conversation.
        console.warn('Failed to load messages:', e);
        dispatch({
          type: 'SET_MESSAGE_ERROR',
          chatId,
          error: describeLoadFailure(e),
        });
      }
    },
    [decryptMessages],
  );

  /**
   * Load the page of history *before* the one the phone holds.
   *
   * The cursor is the server's opaque token for "the page before this one";
   * it is handed back verbatim. The page is **prepended**: it holds older
   * messages, and they belong above the ones already on screen.
   */
  const loadOlderMessages = useCallback(
    async (chatId: string): Promise<void> => {
      const cursor = stateRef.current.historyCursor[chatId];
      if (!cursor) return;
      if (stateRef.current.loadingOlderMessages[chatId]) return;

      dispatch({ type: 'SET_LOADING_OLDER', chatId, loading: true });
      try {
        const res = await api.getMessagePage(chatId, HISTORY_PAGE_SIZE, cursor);
        if (!res.messages || res.messages.length === 0) {
          dispatch({ type: 'SET_HISTORY_PAGE', chatId, cursor: null, hasMore: false });
          return;
        }

        const older = filterExpiredMessages(res.messages);
        await decryptMessages(older, chatId);
        dispatch({ type: 'PREPEND_MESSAGES', chatId, messages: older });
        dispatch({
          type: 'SET_HISTORY_PAGE',
          chatId,
          cursor: res.next_cursor ?? null,
          hasMore: res.has_more === true,
        });
      } catch (e) {
        // The older page could not be fetched. The messages on screen are
        // still there — this says why the history stops short.
        console.warn('Failed to load older messages:', e);
        dispatch({
          type: 'SET_MESSAGE_ERROR',
          chatId,
          error: describeLoadFailure(e),
        });
      } finally {
        dispatch({ type: 'SET_LOADING_OLDER', chatId, loading: false });
      }
    },
    [decryptMessages],
  );

  const loadChats = useCallback(async (): Promise<void> => {
    // One load at a time. The chat-list screen loads the list when it
    // mounts, the socket loads it again after an outage, and a pull-to-
    // refresh can fire while one of those is still running — three parallel
    // loads would decrypt every preview three times.
    if (chatsLoadRef.current) return chatsLoadRef.current;

    const run = (async () => {
      try {
        // The blocked list comes first: a conversation with a blocked person
        // must not be shown at all, so the filter has to be known before the
        // list is rendered. A failure here is not fatal — the list is shown
        // unfiltered and the server still refuses the delivery.
        let blockedUserIds: string[] = stateRef.current.blockedUserIds;
        try {
          blockedUserIds = await BlockService.list();
          dispatch({ type: 'SET_BLOCKED_USER_IDS', userIds: blockedUserIds });
        } catch (err) {
          console.warn('Could not load the blocked contacts:', err);
        }
        const blocked = new Set(blockedUserIds);

        const res = await api.getChats();
        const visibleChats = res.chats.filter((chat) => {
          const hidden =
            chat.type === 'DIRECT' && chat.peer_user && blocked.has(chat.peer_user.id);
          if (hidden) blockedChatPeersRef.current.set(chat.id, chat.peer_user!.id);
          return !hidden;
        });
        // The list is shown first: the previews below need the network (a peer
        // whose key this device does not know yet), and the conversation list
        // must not wait for that.
        dispatch({ type: 'SET_CHATS', chats: visibleChats });

        // A sealed message has an empty `content_text`, so the chat list shows
        // a blank preview for every encrypted conversation. The preview *is*
        // the message body, so it is opened here.
        //
        // Group keys are deliberately not provisioned: this runs on every
        // launch and every refresh, once per chat. A user in a hundred groups
        // would fire hundreds of member requests each time, drain the API
        // rate-limit bucket and make unrelated actions fail with `429`. The
        // conversation pane provisions the keys for the chat being read.
        const owner = stateRef.current.user;
        const e2eeDeviceId = stateRef.current.e2eeDeviceId;
        if (!owner || !e2eeDeviceId) return;

        await Promise.all(
          visibleChats.map(async (chat) => {
            const last = chat.last_message;
            if (!last || last.content_text || !last.ciphertext_payload) return;
            await E2EEService.decryptIncoming(
              last,
              owner.id,
              e2eeDeviceId,
              chat.peer_user?.id ?? null,
              chat,
              { provisionGroupKeys: false },
            );
            // A preview that cannot be opened says so — an empty line would
            // look like a broken row.
            if (!last.content_text) last.content_text = 'Encrypted message';
          }),
        );

        dispatch({ type: 'SET_CHATS', chats: visibleChats });
        chatsLoadedRef.current = true;
        dispatch({ type: 'SET_CHATS_ERROR', error: null });
      } catch (e) {
        // The list could not be fetched. A socket that connects later has to
        // try again — this is the "the backend was down at launch" case.
        chatsLoadedRef.current = false;
        console.warn('Failed to load chats:', e);
        // The screen must say what happened: "no chats yet" would be a false
        // claim about the user's conversations.
        dispatch({ type: 'SET_CHATS_ERROR', error: describeLoadFailure(e) });
      }
    })();

    chatsLoadRef.current = run;
    try {
      await run;
    } finally {
      if (chatsLoadRef.current === run) chatsLoadRef.current = null;
    }
  }, []);

  // The socket's reconnect handler needs these two. They are declared after
  // `initWs`, so the handler reads them through refs instead of closing over
  // values that do not exist yet.
  React.useEffect(() => {
    reloadChatsRef.current = loadChats;
    reloadMessagesRef.current = (chatId: string) => {
      void loadMessages(chatId);
    };
  }, [loadChats, loadMessages]);

  // ── Resume a stored session ─────────────────────────────────────────
  //
  // A launch without a sign-in resumes the session that was stored in the
  // keystore. The access token is renewed first when it has expired, so the
  // WebSocket handshake does not go out with a dead token.
  //
  // A *temporary* failure must not end the session: a phone that cannot reach
  // the backend right now (a dead spot, a tunnel, a server restart) stays
  // signed in, and the socket reconnects as soon as the network is back.
  // Only the server's rejection of the credentials signs the user out.
  React.useEffect(() => {
    let cancelled = false;

    void (async () => {
      const stored = await SessionService.load();
      if (!stored || cancelled) return;

      api.setSession(stored.token, stored.refreshToken ?? null);
      sessionUserRef.current = stored.user;

      const abortStoredSession = async (reason: string) => {
        if (cancelled) return;
        api.clearSession();
        sessionUserRef.current = null;
        await SessionService.clear();
        void androidAlerts?.stopChecks?.().catch(() => {});
        dispatch({ type: 'LOGOUT' });
        dispatch({
          type: 'SET_AUTH_ERROR',
          error: 'Your session ended — please sign in again.',
        });
        console.warn('Could not resume the stored session:', reason);
      };

      // The token is renewed when it has expired. A network failure here is
      // not a dead session — the stored token is used for now and the socket
      // renews it on the next successful round trip.
      let token = stored.token;
      try {
        token = await api.ensureFreshToken();
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (isSessionGoneError(error)) {
          await abortStoredSession(error.message);
          return;
        }
        console.warn(
          'Could not renew the session — the backend is unreachable, staying signed in:',
          error.message,
        );
      }
      if (cancelled) return;

      // The device record tells the socket which installation it is. The same
      // rule applies: a temporary failure keeps the session.
      let wsDeviceId: string | null = null;
      let e2eeDeviceId = 0;
      try {
        const device = await DeviceService.getDeviceRecord(stored.user.id);
        wsDeviceId = device.wsDeviceId;
        e2eeDeviceId = await DeviceService.ensureE2eeDeviceId(stored.user.id);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (isSessionGoneError(error)) {
          await abortStoredSession(error.message);
          return;
        }
        console.warn(
          'Could not resolve the device — the backend is unreachable, staying signed in:',
          error.message,
        );
      }
      if (cancelled) return;

      dispatch({ type: 'SET_USER', user: stored.user, token });
      dispatch({ type: 'SET_E2EE_DEVICE', deviceId: e2eeDeviceId });
      if (wsDeviceId) {
        initWs(token, wsDeviceId, e2eeDeviceId);
      }
      // The chat list is not fetched here: the chat-list screen fetches it
      // as soon as the user is set, and the socket fetches it again if that
      // attempt did not reach the backend.
    })();

    return () => {
      cancelled = true;
    };
    // The resume runs once, when the app starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Open a conversation with a person.
   *
   * The conversation is put in the state as well, so the reader can open it
   * straight away — a conversation that exists on the server but not on the
   * phone is a conversation the phone cannot show.
   */
  const createDirectChat = useCallback(async (userId: string) => {
    const res = await api.createDirectChat(userId);
    dispatch({ type: 'ADD_CHAT', chat: res.chat });
    return res.chat;
  }, []);

  /**
   * Send a text message into a conversation.
   *
   * The conversation is a **parameter** rather than "the one the state
   * holds", so a question the assistant has to answer somewhere else can be
   * sent **there**: a routed question is addressed to the assistant's own
   * conversation, not to the one it was asked in.
   *
   * @returns `true` when the message went out, `false` when it was refused.
   */
  const sendMessageIntoChat = useCallback(
    async (
      targetChat: Chat,
      content: string,
      replyToId?: string,
      options?: { assistantSourceChatId?: string },
    ): Promise<boolean> => {
      const user = stateRef.current.user;
      const chat = targetChat;
      const chatId = targetChat.id;
      if (!user) return false;

      /**
       * The socket is the only way a message leaves the phone.
       *
       * When it is closed the frame is dropped on the floor, so the send is
       * refused **before** the body is sealed and the composer keeps the
       * text: the user presses send again when the connection is back. The
       * phone has no outbox, so a "sent" bubble would be a message that
       * never left — the old path added the bubble, warned in the console
       * and returned, and the message was lost without a word.
       */
      const socket = wsRef.current;
      if (!socket || socket.connected !== true) {
        dispatch({ type: 'SET_SEND_ERROR', error: OFFLINE_SEND_ERROR });
        return false;
      }

      /**
       * The content check, for a conversation the server can read.
       *
       * The backend's classifier (`POST /ai/moderate`) is a keyword matcher
       * over a text the caller submits. It is applied here **only** to a
       * conversation that is sent in the clear: in an encrypted chat the
       * server never sees the body, so checking it there would mean handing
       * the plaintext to the server — the very thing the encryption is for.
       * That is the browser's rule (`client/src/App.tsx`), and the phone
       * follows it.
       *
       * A classifier that cannot be reached must not swallow the message:
       * the check is skipped and the send goes on, exactly as on the browser.
       */
      if (content.trim() && !E2EEService.canSeal(chat)) {
        try {
          const moderation = await AIService.moderateContent(content);
          if (moderation.flagged && moderation.action === 'DELETE') {
            Alert.alert(
              'Message blocked by the content check',
              moderation.reason ??
                'The server classified this message as one that must not be sent.',
            );
            return false;
          }
        } catch (e) {
          console.warn('Content check skipped (offline/error):', e);
        }
      }

      // Seal the body before anything leaves the device. An E2EE chat that
      // cannot be sealed fails closed: the plaintext is never sent.
      //
      // The rule is the browser's rule (`client/src/services/e2ee.ts`): a
      // conversation is encrypted when it *can* be sealed — a direct chat with
      // a peer, or a group with sender keys — not when a database column says
      // so. The old gate read `chat.is_e2ee`, the server's flag, and the two
      // clients disagreed: the browser encrypted a direct chat whose row said
      // `is_e2ee = 0` (the seeded `chat_alice_bob_101`), while the phone sent
      // the same conversation in the clear. The phone's message was readable
      // by the server in a chat the browser treats as encrypted.
      let sealed: string;
      try {
        if (!E2EEService.canSeal(chat)) {
          sealed = PLAINTEXT_MARKER;
        } else {
          const deviceId = stateRef.current.e2eeDeviceId;
          if (!deviceId) throw new Error('Encryption keys are not ready yet');
          sealed = await E2EEService.sealForChat(content, chat, user.id, deviceId);
        }
      } catch (e) {
        const reason = e instanceof Error ? e.message : 'Encryption failed';
        console.error('E2EE sealing failed, aborting send:', e);
        dispatch({ type: 'SET_SEND_ERROR', error: 'Message not sent: ' + reason });
        return false;
      }

      const isPlaintext = sealed === PLAINTEXT_MARKER;
      const tempId = 'temp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      // Optimistically add the message
      const optimisticMsg: Message = {
        id: tempId,
        chat_id: chatId,
        sender_id: user.id,
        type: 'TEXT',
        content_text: content,
        ciphertext_payload: isPlaintext ? undefined : sealed,
        status: 'SENT',
        is_deleted: false,
        is_edited: false,
        isSending: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      dispatch({ type: 'ADD_MESSAGE', chatId, message: optimisticMsg });
      // A new attempt supersedes the previous refusal, and the encryption
      // subsystem's own complaint is cleared with it — the two live in
      // separate slots, so neither can hide the other.
      dispatch({ type: 'SET_SEND_ERROR', error: null });
      dispatch({ type: 'SET_E2EE_ERROR', error: null });

      // Send via WebSocket (backend expects chat:send_message)
      const sent = socket.send('chat:send_message', {
        temp_id: tempId,
        chat_id: chatId,
        type: 'TEXT',
        // A sealed body travels only as ciphertext: the plaintext must not
        // reach the server, or there is no encryption at all.
        content: isPlaintext ? content : '',
        ciphertext_payload: isPlaintext ? undefined : sealed,
        reply_to_id: replyToId,
        // A question routed to the assistant's own conversation says where it
        // came from. The server checks the claim itself.
        assistant_source_chat_id: options?.assistantSourceChatId,
      });

      if (!sent) {
        // The socket closed between the check above and the frame. The
        // bubble is taken off the screen again — it was never sent, and a
        // bubble that claims otherwise is a lie — and the composer keeps the
        // text.
        dispatch({ type: 'REMOVE_MESSAGE', chatId, messageId: tempId });
        dispatch({ type: 'SET_SEND_ERROR', error: DROPPED_SEND_ERROR });
        return false;
      }

      // The server answers a send with an ack. Without one the bubble would
      // sit there for ever, so it is marked as failed after ten seconds.
      // The ack replaces the temporary id with the real one, so a message
      // that *was* acknowledged is never touched by this timer.
      scheduleAckTimeout(dispatch, chatId, tempId);

      // The body of a sealed message is single-use, and this installation is
      // the only one that can read it: keep it, or the message is unreadable
      // after a restart (the server only holds the ciphertext). A message
      // that was sent in the clear is on the server already.
      if (!isPlaintext) {
        // The chat is open in this session, so a write to it belongs to this
        // session. Without this the cache would refuse the write when the
        // chat was last read before the last sign-out — and the body of the
        // message would be lost for good.
        OfflineStorageService.markChatRead(user.id, chatId);
        await OfflineStorageService.saveMessageLocally(user.id, optimisticMsg);
      }

      // The message is on its way.
      return true;
    },
    [],
  );

  /**
   * Send a text message to a conversation the state holds.
   *
   * The conversation is looked up first: a send to a conversation that is
   * not loaded is refused with a reason, not dropped without a word.
   */
  const sendMessageAction = useCallback(
    async (chatId: string, content: string, replyToId?: string): Promise<boolean> => {
      const user = stateRef.current.user;
      if (!user) return false;
      const chat = chatFor(chatId);

      // A blocked conversation is refused before the body is sealed: blocking
      // is symmetric, so the other side would not receive the message either.
      // The conversation is not deleted — it comes back when the contact is
      // unblocked.
      //
      // A blocked conversation is **not** in the chat list, so the peer is
      // looked up in the map of the blocked chats; otherwise the send would
      // be dropped without a word.
      const blockedPeerId =
        chat?.type === 'DIRECT' && chat.peer_user
          ? chat.peer_user.id
          : blockedChatPeersRef.current.get(chatId) ?? null;
      if (
        blockedPeerId &&
        stateRef.current.blockedUserIds.includes(blockedPeerId)
      ) {
        dispatch({
          type: 'SET_SEND_ERROR',
          error: 'Message not sent: you blocked this contact.',
        });
        return false;
      }

      if (!chat) {
        // The conversation is not in the state — the chat list has not been
        // loaded yet, or it failed to load. A refusal without a word is the
        // same defect as a lost message: the person is left with a composer
        // that will not empty and no idea why.
        dispatch({
          type: 'SET_SEND_ERROR',
          error:
            'Message not sent: this conversation is not loaded. Reopen it and try again.',
        });
        return false;
      }

      return sendMessageIntoChat(chat, content, replyToId);
    },
    [chatFor, sendMessageIntoChat],
  );

  /**
   * Ask the assistant a question that belongs in another conversation.
   *
   * The assistant's keys live on the server, so it can only answer from
   * what the server can see. A question asked inside a sealed
   * conversation therefore travels to the assistant's own conversation
   * instead: the sealed conversation never sees the plaintext — not even
   * the question — and the assistant answers there, honestly saying that
   * it cannot read the conversation the question came from.
   *
   * The server does not take the phone's word for where the question came
   * from: it checks that the sender is a member of that conversation and
   * works out for itself whether it can read it.
   *
   * @returns the assistant's conversation, so the reader can be taken to
   * the answer — or `null` when the question did not go out.
   */
  const routeAssistantQuestion = useCallback(
    async (sourceChatId: string, prompt: string): Promise<Chat | null> => {
      let assistantChat: Chat;
      try {
        assistantChat = await createDirectChat(AI_BOT_USER_ID);
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Unknown error';
        dispatch({
          type: 'SET_SEND_ERROR',
          error: 'Message not sent: the assistant could not be reached — ' + reason,
        });
        return null;
      }

      const sent = await sendMessageIntoChat(assistantChat, prompt, undefined, {
        assistantSourceChatId: sourceChatId,
      });
      return sent ? assistantChat : null;
    },
    [createDirectChat, sendMessageIntoChat],
  );

  const sendTyping = useCallback((chatId: string, isTyping = true) => {
    // Backend expects chat:typing with { chat_id, is_typing }
    wsRef.current?.send('chat:typing', { chat_id: chatId, is_typing: isTyping });
  }, []);

  /**
   * Attach a **file** to a conversation.
   *
   * A file is a document the user picks from the device
   * (`expo-document-picker`), not a photo or a video (`expo-image-picker`).
   * The flow is the attachment flow: upload the file, show the message at
   * once, then send it over the socket.
   *
   * Two rules make this honest:
   *
   *   * A **cancelled** pick is a quiet no-op. Nothing is uploaded, nothing
   *     is sent and nothing appears in the conversation — the user changed
   *     their mind, and the app must not leave a ghost behind.
   *   * The upload happens **before** the optimistic message. A refused
   *     upload therefore leaves **no bubble**: the user is told why, and
   *     the conversation does not carry a message that was never sent.
   */
  const sendFileMessage = useCallback(async (chatId: string, controls?:TransferControls) => {
    // The socket is the only way a message leaves the phone. A file that is
    // uploaded while the socket is closed would be stored on the server and
    // never delivered, so the pick is refused before it starts.
    if (!wsRef.current || wsRef.current.connected !== true) {
      dispatch({ type: 'SET_SEND_ERROR', error: OFFLINE_SEND_ERROR });
      return;
    }

    const account = stateRef.current.user?.id;
    const current = () => !!account && stateRef.current.user?.id===account;
    const picked = await FileAttachmentService.pick();
    if (!picked || !current() || controls?.signal?.aborted) return;

    // A refusal here throws with the server's own words, before anything
    // has been added to the conversation.
    const uploaded = await FileAttachmentService.upload(picked,{...controls,current});
    if (!current() || controls?.signal?.aborted) return;
    if (!wsRef.current?.connected) throw Error(OFFLINE_SEND_ERROR);
    const payload = FileAttachmentService.buildMessage(uploaded);

    const user = stateRef.current.user;
    const tempId = 'temp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const optimisticMsg: Message = {
      id: tempId,
      chat_id: chatId,
      sender_id: user?.id || '',
      type: payload.type,
      content_text: payload.content,
      media_url: payload.media_url,
      media_metadata: payload.media_metadata,
      status: 'SENT',
      is_deleted: false,
      is_edited: false,
      isSending: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    dispatch({ type: 'ADD_MESSAGE', chatId, message: optimisticMsg });
    dispatch({ type: 'SET_SEND_ERROR', error: null });

    // An attachment carries no text body to seal: the media itself travels
    // unencrypted, exactly as it does in the browser client.
    const sent = wsRef.current?.send('chat:send_message', {
      temp_id: tempId,
      chat_id: chatId,
      type: payload.type,
      content: payload.content,
      media_url: payload.media_url,
      media_metadata: payload.media_metadata,
    });

    if (!sent) {
      dispatch({ type: 'REMOVE_MESSAGE', chatId, messageId: tempId });
      dispatch({ type: 'SET_SEND_ERROR', error: DROPPED_SEND_ERROR });
      return;
    }
    scheduleAckTimeout(dispatch, chatId, tempId);
  }, []);

  const sendMediaMessage = useCallback(
    async (chatId: string, kind: MediaKind, controls?:TransferControls) => {
      if (kind === 'file') {
        await sendFileMessage(chatId,controls);
        return;
      }

      // The socket is the only way a message leaves the phone — a photo
      // picked while the socket is closed would be uploaded and never
      // delivered.
      if (!wsRef.current || wsRef.current.connected !== true) {
        dispatch({ type: 'SET_SEND_ERROR', error: OFFLINE_SEND_ERROR });
        return;
      }

      try {
        const account = stateRef.current.user?.id;
        if (!account) return;
        const note = kind === 'video-note';
        const reaction = reactionPack.find(item => kind === 'reaction:' + item.id);
        if (kind.startsWith('reaction:') && (!reaction || stateRef.current.activeChatId !== chatId)) return;
        const permission = reaction ? {granted:true} : note ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          dispatch({type:'SET_SEND_ERROR',error:note ? 'Allow camera access to record video notes.' :
            'Allow photo access in device settings to attach photos or videos.'});
          return;
        }

        if (stateRef.current.user?.id !== account) return;
        const result = reaction ? {canceled:false,assets:[{
          uri:'', fileName:reaction.id, mimeType:reaction.mime, width:128, height:128,
          duration:null, fileSize:Math.floor(reaction.data.replace(/=+$/, '').length * 3/4),
        }]} : note ? await ImagePicker.launchCameraAsync({
          mediaTypes:['videos'],cameraType:ImagePicker.CameraType.front,videoMaxDuration:60,
        }) : await ImagePicker.launchImageLibraryAsync({
          mediaTypes: kind === 'video' ? ['videos'] : ['images'],
          quality: kind === 'video' ? 0.8 : qualities[await readQuality(account)],
        });
        if (result.canceled || !result.assets?.[0]) return;

        const asset = result.assets[0];
        const fileUri = asset.uri;
        if (stateRef.current.user?.id !== account) return;
        if ((asset.fileSize ?? 0) > 50 * 1024 * 1024) {
          dispatch({type:'SET_SEND_ERROR',error:'Choose a file of 50 MB or less.'});
          return;
        }
        if (note) {
          if (asset.duration != null && asset.duration > 60000) {
            dispatch({type:'SET_SEND_ERROR',error:'Video notes must be 60 seconds or shorter.'});
            return;
          }
          const approved = await new Promise<boolean>(resolve => Alert.alert('Send this video note?',
            'The full recording is uploaded. A round preview can hide parts of the frame. Media is not end-to-end encrypted.',
            [{text:'Discard',style:'cancel',onPress:()=>resolve(false)},{text:'Send',onPress:()=>resolve(true)}],
            {cancelable:true,onDismiss:()=>resolve(false)}));
          if (!approved || stateRef.current.user?.id !== account || stateRef.current.activeChatId !== chatId) return;
        }
        const mimeType = asset.mimeType || (kind === 'image' ? 'image/jpeg' : /\.mov$/i.test(fileUri) ? 'video/quicktime' : 'video/mp4');
        const fileName = asset.fileName || fileUri.split('/').pop() || 'media';
        const messageType = deriveMessageType(mimeType);

        const base64 = reaction?.data ?? await new File(fileUri).base64();
        if (stateRef.current.user?.id !== account) return;

        const uploaded = await api.uploadMedia(base64, fileName, mimeType);
        if (stateRef.current.user?.id !== account || (reaction && stateRef.current.activeChatId !== chatId)) return;
        const mediaUrl = uploaded.media?.url;
        if (!mediaUrl) return;

        const absoluteUrl = mediaUrl.startsWith('http')
          ? mediaUrl
          : api.getApiOrigin() + mediaUrl;

        const mediaMetadata = {
          ...(note ? {video_note:true} : {}),
          width: asset.width,
          height: asset.height,
          size: asset.fileSize,
          mime_type: mimeType,
          file_name: fileName,
          ...(messageType === 'VIDEO' && asset.duration
            ? { duration: asset.duration / 1000 }
            : {}),
        };

        const user = stateRef.current.user;
        const tempId = 'temp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
        const optimisticMsg: Message = {
          id: tempId,
          chat_id: chatId,
          sender_id: user?.id || '',
          type: messageType,
          content_text: '',
          media_url: absoluteUrl,
          media_metadata: mediaMetadata,
          status: 'SENT',
          is_deleted: false,
          is_edited: false,
          isSending: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        dispatch({ type: 'ADD_MESSAGE', chatId, message: optimisticMsg });
        dispatch({ type: 'SET_SEND_ERROR', error: null });

        // Attachments carry no text body, so there is nothing to seal. The
        // media itself is not encrypted, exactly as in the browser client.
        const sent = wsRef.current?.send('chat:send_message', {
          temp_id: tempId,
          chat_id: chatId,
          type: messageType,
          content: '',
          media_url: absoluteUrl,
          media_metadata: mediaMetadata,
        });

        if (!sent) {
          dispatch({ type: 'REMOVE_MESSAGE', chatId, messageId: tempId });
          dispatch({ type: 'SET_SEND_ERROR', error: DROPPED_SEND_ERROR });
          return;
        }
        scheduleAckTimeout(dispatch, chatId, tempId);
      } catch (e) {
        dispatch({type:'SET_SEND_ERROR',error:'Attachment interrupted. Select the same file to retry.'});
      }
    },
    [sendFileMessage],
  );

  const sendImageMessage = useCallback(
    async (chatId: string) => sendMediaMessage(chatId, 'image'),
    [sendMediaMessage],
  );

  /**
   * Put a frame on the wire.
   *
   * The message actions service owns the shape of every frame; this is
   * only the transport. The service refuses a frame that cannot succeed
   * *before* anything leaves the device.
   */
  const sendFrame = useCallback((type: string, payload: unknown) => {
    wsRef.current?.send(type, payload);
  }, []);

  /** Add a reaction — or remove it, if this account already used it. */
  const reactToMessage = useCallback(
    (chatId: string, messageId: string, emoji: string) => {
      MessageActionsService.react(sendFrame, { messageId, chatId, emoji });
    },
    [sendFrame],
  );

  /** Replace the text of a message this account sent. */
  const editMessage = useCallback(
    async (chatId: string, messageId: string, content: string) => {
      const {user, messages, e2eeDeviceId} = stateRef.current;
      const message = messages[chatId]?.find(m=>m.id===messageId);
      const chat = chatFor(chatId);
      const ws = wsRef.current;
      try {
        if (!user || !message || !chat || !ws?.connected) throw new Error('Reconnect before editing');
        if (!message.ciphertext_payload) {
          if (chat.is_e2ee) throw new Error('Cannot edit an unsealed message in an encrypted chat');
          return await ws.confirmEdit({message_id:messageId,chat_id:chatId,content_text:content});
        }
        if (!e2eeDeviceId) throw new Error('Encryption keys are not ready');
        const body = await E2EEService.sealEdit(message,content,chat,user.id,e2eeDeviceId);
        if (wsRef.current !== ws || !ws.connected || stateRef.current.user?.id !== user.id) {
          throw new Error('Reconnect before editing');
        }
        return await ws.confirmEdit({message_id:messageId,chat_id:chatId,...body});
      } catch (error) {
        Alert.alert('Edit failed',error instanceof Error ? error.message : 'Please try again');
        return false;
      }
    },
    [chatFor],
  );

  /** Delete a message this account sent. */
  const deleteMessage = useCallback(
    (chatId: string, messageId: string) => {
      MessageActionsService.remove(sendFrame, { messageId, chatId });
    },
    [sendFrame],
  );

  /** Pin a message in the chat — or unpin it. */
  const pinMessage = useCallback(
    (chatId: string, messageId: string, isPinned: boolean) => {
      MessageActionsService.pin(sendFrame, { messageId, chatId, isPinned });
    },
    [sendFrame],
  );

  /**
   * Block a contact.
   *
   * The server confirms the block (`{ success, blocked_user_id }`); only
   * then does the conversation leave the chat list. A refused request leaves
   * everything as it was — the sheet shows the error.
   */
  const blockUser = useCallback(async (userId: string): Promise<void> => {
    const selfUserId = stateRef.current.user?.id ?? null;
    const blocked = await BlockService.block(userId, selfUserId);

    const current = stateRef.current.blockedUserIds;
    if (!current.includes(blocked)) {
      dispatch({ type: 'SET_BLOCKED_USER_IDS', userIds: [...current, blocked] });
    }
    // The conversation is remembered as blocked, so a send that is still on
    // its way is refused with the reason instead of being dropped.
    for (const chat of stateRef.current.chats) {
      if (chat.type === 'DIRECT' && chat.peer_user?.id === blocked) {
        blockedChatPeersRef.current.set(chat.id, blocked);
      }
    }
    dispatch({
      type: 'SET_CHATS',
      chats: stateRef.current.chats.filter(
        (chat) => !(chat.type === 'DIRECT' && chat.peer_user?.id === blocked),
      ),
    });
  }, []);

  /**
   * Unblock a contact.
   *
   * The conversation comes back: the chat list is read again, because the
   * blocked chat was filtered out of it and is not in memory any more.
   */
  const unblockUser = useCallback(
    async (userId: string): Promise<void> => {
      const unblocked = await BlockService.unblock(userId);
      dispatch({
        type: 'SET_BLOCKED_USER_IDS',
        userIds: stateRef.current.blockedUserIds.filter((id) => id !== unblocked),
      });
      for (const [chatId, peerId] of Array.from(blockedChatPeersRef.current.entries())) {
        if (peerId === unblocked) blockedChatPeersRef.current.delete(chatId);
      }
      await loadChats();
    },
    [loadChats],
  );

  /**
   * Upload a recording and send it as a voice note.
   *
   * The flow is the attachment flow: upload the file, show the message at
   * once, then send it over the socket. There is **no** sealing step: a
   * voice note has no text body, and the media itself travels unencrypted
   * — exactly as it does in the browser client.
   */
  const sendVoiceNote = useCallback(
    async (chatId: string, recording: VoiceRecording) => {
      const user = stateRef.current.user;
      if (!user) return;

      // The socket is the only way a message leaves the phone — a recording
      // uploaded while the socket is closed would be stored and never
      // delivered.
      if (!wsRef.current || wsRef.current.connected !== true) {
        dispatch({ type: 'SET_SEND_ERROR', error: OFFLINE_SEND_ERROR });
        return;
      }

      const uploaded = await VoiceNoteService.upload(recording);
      const payload = VoiceNoteService.buildMessage(uploaded);

      const tempId = 'temp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      const optimisticMsg: Message = {
        id: tempId,
        chat_id: chatId,
        sender_id: user.id,
        type: 'VOICE',
        content_text: '',
        media_url: payload.media_url,
        media_metadata: payload.media_metadata,
        status: 'SENT',
        is_deleted: false,
        is_edited: false,
        isSending: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      dispatch({ type: 'ADD_MESSAGE', chatId, message: optimisticMsg });
      dispatch({ type: 'SET_SEND_ERROR', error: null });

      const sent = wsRef.current?.send('chat:send_message', {
        temp_id: tempId,
        chat_id: chatId,
        type: 'VOICE',
        content: '',
        media_url: payload.media_url,
        media_metadata: payload.media_metadata,
      });

      if (!sent) {
        dispatch({ type: 'REMOVE_MESSAGE', chatId, messageId: tempId });
        dispatch({ type: 'SET_SEND_ERROR', error: DROPPED_SEND_ERROR });
        return;
      }
      scheduleAckTimeout(dispatch, chatId, tempId);
    },
    [],
  );

  const updateProfile = useCallback(
    async (body: {
      displayName?: string;
      username?: string;
      bio?: string;
      avatarUrl?: string;
    }) => {
      // The service checks the draft (the username's format, the bio's
      // length) and refuses to report a save the server did not confirm, so
      // the app's own state can never hold a profile that was not saved.
      const user = await ProfileService.save(body, state.user);
      dispatch({ type: 'SET_USER', user, token: state.token || '' });
      return user;
    },
    [state.token, state.user],
  );

  const markRead = useCallback(async (chatId: string) => {
    try {
      await api.markRead(chatId);
    } catch (e) {
      console.warn('Failed to mark read:', e);
    }
  }, []);

  const clearE2eeError = useCallback(() => {
    dispatch({ type: 'SET_E2EE_ERROR', error: null });
  }, []);

  /** Dismiss the reason the last send was refused. */
  const clearSendError = useCallback(() => {
    dispatch({ type: 'SET_SEND_ERROR', error: null });
  }, []);

  const clearWsError = useCallback(() => {
    dispatch({ type: 'SET_WS_ERROR', error: null });
  }, []);

  const value: AppContextType = {
    state,
    dispatch,
    ws: wsRef.current,
    loginDemo,
    login,
    submitTwoFactorCode,
    adoptSession,
    logout,
    loadChats,
    loadMessages,
    loadOlderMessages,
    hasOlderMessages: (chatId: string) => state.hasOlderMessages[chatId] === true,
    loadingOlderMessages: (chatId: string) => state.loadingOlderMessages[chatId] === true,
    sendMessage: sendMessageAction,
    routeAssistantQuestion,
    sendImageMessage,
    sendMediaMessage,
    sendVoiceNote,
    reactToMessage,
    editMessage,
    deleteMessage,
    pinMessage,
    updateProfile,
    sendTyping,
    markRead,
    createDirectChat,
    blockUser,
    unblockUser,
    clearE2eeError,
    clearSendError,
    clearWsError,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextType {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
