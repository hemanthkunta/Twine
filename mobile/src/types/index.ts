// ─── Shared Protocol Types ──────────────────────────────────────────
// Mirrored from backend/src/types/protocol.ts and client/src/types/index.ts

export type UserRole = 'OWNER' | 'ADMIN' | 'MEMBER';
export type ChatType = 'DIRECT' | 'GROUP' | 'SUPERGROUP' | 'CHANNEL' | 'SAVED';
export type MessageType =
  | 'TEXT'
  | 'IMAGE'
  | 'VIDEO'
  | 'AUDIO'
  | 'VOICE'
  | 'FILE'
  | 'SYSTEM'
  | 'LOCATION'
  | 'POLL';
export type ReceiptStatus = 'SENT' | 'DELIVERED' | 'READ' | 'QUEUED' | 'FAILED';
export type MediaKind = 'image' | 'video' | 'file' | 'video-note' | `reaction:${string}`;

/**
 * Why the smart-reply list is what it is.
 *
 * The server says why, because a client cannot work it out: a chat the phone
 * seals *now* can still hold an older plaintext history, and a chat the phone
 * does not seal can still hold sealed messages. The encryption flag is a fact
 * about the client's send path, not about what the server can read.
 */
export type SmartReplyReason =
  | 'available'
  | 'no_messages'
  | 'unreadable'
  | 'no_human_message'
  | 'own_message'
  /** The server did not say — the reason is unknown, so nothing is claimed. */
  | 'unknown';

/** The quick replies the server suggests, and why the list is what it is. */
export interface SmartRepliesAnswer {
  replies: string[];
  reason: SmartReplyReason;
}

export interface User {
  id: string;
  /**
   * The account's phone number — `null` on an account that signed up with an
   * email address instead. A sign-in identifier is one **or** the other.
   */
  phone_number: string | null;
  /**
   * The account's email address — `null` on an account that signed up with a
   * phone number instead.
   */
  email?: string | null;
  username: string;
  display_name: string;
  bio?: string;
  avatar_url?: string;
  is_online?: boolean;
  is_bot?: boolean;
  last_seen_at?: string;
  created_at: string;
}

export interface UserSummary {
  id: string;
  username: string;
  display_name: string;
  avatar_url?: string;
  is_online?: boolean;
  last_seen_at?: string;
  is_bot?: boolean;
  public_key?: string;
}

export interface Chat {
  id: string;
  type: ChatType;
  title?: string;
  description?: string;
  avatar_url?: string;
  creator_id?: string;
  is_e2ee: boolean;
  is_saved_messages?: boolean;
  member_count?: number;
  /**
   * The chat's disappearing-message timer, in seconds. `0` means "off".
   *
   * The server sends it on every chat row (`chats.disappearing_ttl_seconds`)
   * and the browser's `Chat` type declares it, so the phone declares it too
   * — the roster frame (`chat:updated`) carries the timer when one member
   * changes it, and the chat list has to be able to hold it.
   */
  disappearing_ttl_seconds?: number | null;
  created_at: string;
  updated_at: string;
  peer_user?: UserSummary;
  last_message?: Message;
  unread_count?: number;
  is_muted?: boolean;
  pinned_message?: Message;
  members?: ChatMember[];
  safety_number?: string;
  /**
   * The viewer's own role in this chat.
   *
   * The server sends it with the chat list, so the client knows whether to
   * offer the moderation actions without fetching the member list first.
   */
  viewer_role?: UserRole;
}

export interface ChatMember {
  id: string;
  chat_id: string;
  user_id: string;
  role: UserRole;
  last_read_message_id?: string;
  unread_count: number;
  is_muted: boolean;
  joined_at: string;
  user?: UserSummary;
}

/**
 * A ban: a member an owner or an admin removed from a group or a channel
 * *and* kept out.
 *
 * While the ban stands, the "add people" route refuses to put the person
 * back — that is the whole difference between a ban and a removal.
 */
export interface ChatBan {
  id: string;
  chat_id: string;
  user_id: string;
  banned_by: string | null;
  reason: string | null;
  created_at: string;
  user?: UserSummary;
}

/**
 * A channel's analytics — the numbers the dashboard shows.
 *
 * Every number here is computed by the server from the data it actually
 * holds: the members of the channel, its posts, their reactions and the real
 * view counters. A number the server cannot compute is `null` — never a
 * placeholder — and the phone shows a dash for it.
 */
export interface ChannelAnalytics {
  /** The channel's real title. */
  channelTitle: string;
  /** The real number of members of the channel. */
  subscriberCount: number;
  /** The sum of the real view counters of every post in the channel. */
  totalViews: number;
  /** The views of the posts published in the last 24 hours. */
  viewsLast24h: number;
  /** Reactions per 100 posts; `null` when the channel has no posts. */
  engagementRate: number | null;
  /** The number of posts the rate is computed from. */
  messageCount: number;
  /** The number of reactions on those posts. */
  totalReactions: number;
  /** The posts with the most views. */
  topPosts: { id: string; text: string; views: number; reactions: number }[];
  /** The channel's views, bucketed by the hour the post was published. */
  viewsByHour: { hour: string; views: number }[];
}

/**
 * The state of the Matrix/XMPP federation bridge, as the server reports it.
 *
 * There is no bridge: no homeserver is configured, no XMPP gateway is
 * reachable and no event has ever been relayed. The server says so, and the
 * phone shows **what the server answered** — a configured bridge would read
 * `enabled: true` / `federationConnected: true` on the very same sheet.
 *
 * Every field is what the server sent. `null` means "the server has no value
 * for this", not "zero" and not "unknown to the phone".
 */
export interface FederationStatus {
  /** Whether the bridge is configured at all. */
  enabled: boolean;
  /** The Matrix homeserver, or `null` when none is configured. */
  homeserver: string | null;
  /** The federated room alias, or `null` when none is configured. */
  roomAlias: string | null;
  /** The XMPP gateway, or `null` when none is configured. */
  xmppBridge: string | null;
  /** Whether the bridge is actually connected right now. */
  federationConnected: boolean;
  /** How many events have been relayed to a federated network. */
  syncedEventsCount: number;
  /** When the last sync happened, or `null` when there never was one. */
  lastSyncTime: string | null;
  /** The protocols the bridge is planned for. */
  supportedProtocols: string[];
  /** The server's own explanation of the state. */
  note?: string;
}

// ─── History transfer ────────────────────────────────────────────────────────

/**
 * What a history transfer may include.
 *
 * `include_groups` and `include_direct` are read against the **real** chat
 * list: a `DIRECT` conversation is a direct chat and everything else (a
 * group, a supergroup, a channel) is a group. `date_range` filters on the
 * timestamp of the *message*, not on the timestamp of the conversation.
 */
export interface HistoryTransferPolicy {
  include_groups: boolean;
  include_direct: boolean;
  date_range: { start?: string; end?: string } | null;
}

/** One batch of a transfer, as the server reports it. */
export interface HistoryTransferBatch {
  batchSeq: number;
  status: string;
  messageCount: number;
  byteSize: number;
  sentAt: string | null;
  ackedAt: string | null;
}

/** The session the server opened when the destination approved the transfer. */
export interface HistoryTransferSession {
  status: string;
  totalBatches: number;
}

/**
 * The state of a transfer, exactly as the server reports it.
 *
 * The two ephemeral public keys travel with the status: the source needs the
 * destination's key (the destination generated it and only handed the public
 * half to the server) and the destination needs the source's key. The
 * **server's** copy is authoritative — a pasted code is only a hint.
 */
export interface HistoryTransferStatus {
  transferId: string;
  status: string;
  isSource: boolean;
  isDest: boolean;
  sourceUserId: string;
  sourceDeviceId: number;
  destUserId: string;
  destDeviceId: number;
  createdAt: string;
  approvedAt: string | null;
  expiresAt: string;
  cancelledAt: string | null;
  sourceEphemeralPubKey: string | null;
  destEphemeralPubKey: string | null;
  sourceChallengeSignature: string | null;
  session: HistoryTransferSession | null;
  batches: HistoryTransferBatch[];
}

/** One sealed batch, as the destination reads it. */
export interface HistoryTransferEnvelope {
  batchSeq: number;
  /** The sealed batch: `IV || ciphertext || tag`, base64. */
  envelope: string;
  messageCount: number;
  byteSize: number;
  status: string;
}

/**
 * A transfer this device takes part in.
 *
 * The record is bookkeeping — ids, roles and counters. It never holds a body
 * and it never holds a key: the ephemeral private key and the transfer key
 * live in memory for the duration of the transfer and are gone afterwards.
 */
export interface HistoryTransferRecord {
  transferId: string;
  userId: string;
  role: 'source' | 'dest';
  status: string;
  partnerUserId: string;
  partnerDeviceId: number;
  myDeviceId: number;
  policy: HistoryTransferPolicy;
  totalBatches: number;
  currentBatch: number;
  createdAt: string;
  updatedAt: string;
}

export interface MediaMetadata {
  video_note?: boolean;
  width?: number;
  height?: number;
  duration?: number;
  size?: number;
  blurhash?: string;
  mime_type?: string;
  file_name?: string;
  waveform?: number[];
}

export interface LinkPreview {
  url: string;
  title?: string;
  description?: string;
  imageUrl?: string;
  siteName?: string;
  faviconUrl?: string;
  type?: string;
}

export interface MessageSummary {
  id: string;
  sender_id: string;
  sender_name: string;
  content_text: string;
  type: MessageType;
}

export interface Message {
  id: string;
  chat_id: string;
  sender_id: string;
  type: MessageType;
  content_text: string;
  ciphertext_payload?: string;
  media_url?: string;
  media_metadata?: MediaMetadata;
  thumbnail_url?: string;
  /** When the message disappears (the chat's disappearing timer). */
  expires_at?: string | null;
  reply_to_message_id?: string;
  reply_to?: MessageSummary;
  linkPreview?: LinkPreview;
  poll_id?: string;
  /** The poll attached to this message, when the message carries one. */
  poll?: Poll;
  is_pinned?: boolean;
  is_edited: boolean;
  edit_timestamp?: string;
  is_deleted: boolean;
  status: ReceiptStatus;
  created_at: string;
  updated_at: string;
  sender?: UserSummary;
  reactions?: Reaction[];
  forwardedFrom?: {
    messageId: string;
    senderId?: string;
    senderName?: string;
  };
  isSending?: boolean;
}

export interface Reaction {
  emoji: string;
  count: number;
  users: string[];
}

export interface PollOption {
  id: string;
  text: string;
  vote_count: number;
  voter_ids: string[];
}

export interface Poll {
  id: string;
  question: string;
  options: PollOption[];
  is_anonymous: boolean;
  is_quiz?: boolean;
  correct_option_id?: string;
  explanation?: string;
  multiple_choice?: boolean;
  close_date?: string;
  total_votes: number;
  closed: boolean;
}

export interface WsFrame {
  seq: number;
  type: string;
  payload: any;
  correlation_id?: string;
  timestamp?: string;
  error?: string;
}

export interface AuthPayload {
  user_id?: string;
  token?: string;
  user?: User;
  demo_account?: string;
}

export interface TypingPayload {
  chat_id: string;
  user_id: string;
  display_name: string;
  is_typing: boolean;
}

export interface PresencePayload {
  user_id: string;
  status: 'online' | 'offline';
  last_seen_at?: string;
}

export interface SendMessagePayload {
  temp_id: string;
  chat_id: string;
  type?: MessageType;
  content: string;
  reply_to_id?: string;
  ciphertext_payload?: string;
  media_url?: string;
  media_metadata?: MediaMetadata;
}

export interface WsMessageAck {
  reconciled?: boolean;
  temp_id: string;
  message_id: string;
  chat_id: string;
  status: ReceiptStatus;
  created_at?: string;
}

export interface WsReceiptUpdate {
  replay_id?: string;
  chat_id: string;
  message_id: string;
  user_id: string;
  status: ReceiptStatus;
  timestamp?: string;
}

export interface WsNewMessagePayload {
  replay_id?: string;
  chat_id: string;
  message: Message;
}

export interface UserSession {
  id: string;
  user_id: string;
  device_name: string;
  device_type: string;
  client_version?: string;
  ip_address?: string;
  last_active_at: string;
  created_at: string;
  is_current?: boolean;
}

// ─── Auth Types ───────────────────────────────────────────────────────────────

export interface LoginSession {
  user: User;
  token: string;
  accessToken?: string;
  sessionId?: string;
  refreshToken?: string;
}

/** Returned instead of a session when the account has two-factor auth enabled. */
export interface TwoFactorChallenge {
  requiresTwoFactor: true;
  challengeId: string;
  method: 'totp' | 'backup';
}

export type LoginResult = LoginSession | TwoFactorChallenge;
