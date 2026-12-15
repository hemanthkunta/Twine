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
export type TransportMode = 'CLOUD' | 'MESH' | 'QUEUED';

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

export interface ChatMember {
    id: string;
    chat_id: string;
    user_id: string;
    role: UserRole;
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
 * The ways a chat list can be narrowed.
 *
 * The filter is applied by the **server**: the chat list is paged, so a list
 * can only be filtered over the rows the client happens to hold — a
 * client-side filter would quietly hide every conversation that is not on the
 * page it loaded.
 */
export type ChatListFilter = 'all' | 'direct' | 'groups' | 'channels' | 'unread';

export interface Chat {
    id: string;
    type: ChatType;
    title?: string;
    description?: string;
    avatar_url?: string;
    creator_id?: string;
    is_e2ee: boolean;
    /** Default disappearing timer for new messages in this chat (seconds; 0 = off). */
    disappearing_ttl_seconds?: number;
    is_saved_messages?: boolean;
    member_count?: number;
    created_at: string;
    updated_at: string;
    peer_user?: UserSummary;
    last_message?: Message;
    unread_count?: number;
    is_muted?: boolean;
    pinned_message?: Message;
    members?: ChatMember[];
    /**
     * The viewer's own role in this chat.
     *
     * The server sends it with the chat list, so the client knows whether to
     * offer the moderation actions without fetching the member list first.
     */
    viewer_role?: UserRole;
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
    total_votes: number;
    closed: boolean;
}

export interface Message {
    id: string;
    chat_id: string;
    sender_id: string;
    reply_to_message_id?: string;
    reply_to?: {
        id: string;
        sender_id: string;
        sender_name: string;
        content_text: string;
        type: MessageType;
    };
    type: MessageType;
    content_text: string;
    ciphertext_payload?: string;
    media_url?: string;
    media_metadata?: {
        video_note?: boolean;
        width?: number;
        height?: number;
        duration?: number;
        size?: number;
        blurhash?: string;
        mime_type?: string;
        file_name?: string;
        waveform?: number[];
        url?: string;
    };
    linkPreview?: {
        url: string;
        title?: string;
        description?: string;
        imageUrl?: string;
        siteName?: string;
        faviconUrl?: string;
        type?: string;
    };
    poll?: Poll;
    views_count?: number;
    thread_message_count?: number;
    reactions?: Record<string, string[]>; // emoji -> user IDs
    is_pinned?: boolean;
    is_edited: boolean;
    edit_timestamp?: string;
    is_deleted: boolean;
    created_at: string;
    /** Server-enforced disappearing TTL: message self-destructs after this
     *  ISO timestamp; null when persistent. */
    expires_at?: string | null;
    status: ReceiptStatus;
    sender?: UserSummary;
    /** Present when this message is a forward. senderId/senderName omitted
     *  when the forwarder hid attribution. */
    forwardedFrom?: {
        messageId: string;
        senderId?: string;
        senderName?: string;
    };
    isSending?: boolean;
    translatedText?: string;
    transport_mode?: TransportMode;
    hop_count?: number;
    relayed_by?: string;
}

export interface UserSession {
    id: string;
    user_id: string;
    device_name: string;
    device_type: string;
    client_version?: string;
    ip_address?: string;
    is_current?: boolean;
    last_active_at: string;
    created_at: string;
}

export interface WSFrame<T = any> {
    seq: number;
    type: string;
    payload: T;
    correlation_id?: string;
    timestamp: string | number;
}

// Phase 1 Mesh & Radio Types
export interface MeshPacket {
    packet_id: string;
    sender_pubkey: string;
    sender_name: string;
    recipient_pubkey?: string;
    chat_id: string;
    hop_count: number;
    max_hops: number;
    payload_ciphertext: string;
    nonce: string;
    timestamp: number;
}

export interface MeshPeer {
    id: string;
    name: string;
    pubkey: string;
    rssi: number;
    hops: number;
    last_seen: number;
    transport: 'BLE' | 'WEBRTC_LOCAL' | 'LORA_RADIO';
    is_connected: boolean;
}

export interface LoRaDeviceConfig {
    portName?: string;
    baudRate: number;
    frequencyMHz: number;
    spreadingFactor?: number;
    bandwidthKhz?: number;
    txPowerDbm?: number;
    txPower?: number;
    channelName?: string;
    isConnected: boolean;
}

// Phase 4 & 5 Federation and Push Types
export interface MatrixBridgeStatus {
    enabled: boolean;
    homeserver: string;
    roomAlias: string;
    federationConnected: boolean;
    syncedEventsCount: number;
    lastSyncTime: string;
}

/**
 * Why the smart-reply list is what it is.
 *
 * The server says why, because a client cannot work it out: a chat the client
 * seals *now* can still hold an older plaintext history, and a chat the client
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

/**
 * The channel dashboard's numbers.
 *
 * Every value is computed by the server from the channel's own data. A
 * value the server could not compute is `null` — the dashboard shows a dash
 * rather than an invented figure.
 */
export interface ChannelAnalytics {
    channelTitle: string;
    subscriberCount: number;
    totalViews: number;
    /** The views of the posts published in the last 24 hours. */
    viewsLast24h: number;
    /** Reactions per 100 posts; null when the channel has no posts. */
    engagementRate: number | null;
    messageCount: number;
    totalReactions: number;
    topPosts: { id: string; text: string; views: number; reactions: number }[];
    viewsByHour: { hour: string; views: number }[];
}
