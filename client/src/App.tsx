import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
    Heart,
    Shield,
    Sparkles,
    Check,
    Search,
    Compass,
    Radio,
    ShieldAlert,
    Bookmark,
    Settings,
} from 'lucide-react';
import {
    User,
    UserSummary,
    Chat,
    ChatListFilter,
    Message,
    ReceiptStatus,
    TransportMode,
    MeshPacket,
    SmartRepliesAnswer,
} from './types/index';
import { enablePush } from './services/push';
import { ApiService } from './services/api';
import { DeviceService } from './services/device';
import { wsClient } from './services/ws';
import { sounds } from './services/sound';
import { NotificationPrefs } from './services/notificationPrefs';
import { offlineStorage } from './services/storage';
import { HistoryChanges } from './services/historyChanges';
import { CryptoService } from './services/crypto';
import { E2EEService } from './services/e2ee';
import { SignalClientService } from './services/signalClient';
import { meshService } from './services/mesh';
import { GroupE2EEService } from './services/e2eeGroup.service';
import { disappearingService, DisappearingTimer } from './services/disappearing.service';
import { ThemeService } from './services/theme.service';
import { AI_BOT_USER_ID, planAssistantRoute } from './services/assistantChannel';
import { AuthModal } from './components/AuthModal';
import { ChatList } from './components/ChatList';
import { ChatHeader } from './components/ChatHeader';
import { LiveNote } from './components/LiveNote';
import { MessageArea } from './components/MessageArea';
import { MessageInput } from './components/MessageInput';
import { NewChatModal } from './components/NewChatModal';
import { CreateGroupModal } from './components/CreateGroupModal';
import { SettingsModal } from './components/SettingsModal';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { GroupRoom } from './components/GroupRoom';
const LargeRoom = React.lazy(() => import('./components/LargeRoom'));
const localRooms = import.meta.env.DEV && import.meta.env.VITE_TWINE_LOCAL_SFU === '1'
    && ['localhost','127.0.0.1'].includes(window.location.hostname);
import { WebRTCManager } from './components/WebRTCManager';
import { AIAssistantBar } from './components/AIAssistantBar';
import { deviceDigest } from './services/deviceDigest';
import { MeshRadarModal } from './components/MeshRadarModal';
import { LoRaBridgeModal } from './components/LoRaBridgeModal';
import { SafetyNumberModal } from './components/SafetyNumberModal';
import { DisappearingTimerModal } from './components/DisappearingTimerModal';
import { ScheduledMessagesModal } from './components/ScheduledMessagesModal';
import { ForwardMessageModal } from './components/ForwardMessageModal';
import { MultiDeviceLinkModal } from './components/MultiDeviceLinkModal';
import { AIModerationModal } from './components/AIModerationModal';
import { HistoryTransferModal } from './components/HistoryTransferModal';
import { CallSummaryModal } from './components/CallSummaryModal';
import { CreatePollModal } from './components/CreatePollModal';
import { ThreadModal } from './components/ThreadModal';
import { ChannelAdminDashboardModal } from './components/ChannelAdminDashboardModal';
import { FederationBridgeModal } from './components/FederationBridgeModal';
import { GroupMembersModal } from './components/GroupMembersModal';
import { MobileBottomNav } from './components/MobileBottomNav';
import { TwineGlowingLogo } from './components/TwineGlowingLogo';
import { useGlobalKeydown } from './hooks/useGlobalKeydown';
import { useRealtimeSubscriptions } from './hooks/useRealtimeSubscriptions';

/**
 * How many messages one page of a chat's history holds.
 *
 * The server caps a page at 100. 50 keeps the first paint light while leaving
 * the next page a scroll away.
 */
const HISTORY_PAGE_SIZE = 50;

/**
 * How many conversations one page of the chat list holds.
 *
 * The sidebar loads one page and asks for the next one when the reader wants
 * more. A long-lived account with hundreds of conversations used to make the
 * browser download **all** of them — and open the sealed preview of each one
 * — before it could show the list.
 */
const CHAT_LIST_PAGE_SIZE = 50;

/**
 * How long the sidebar waits before it asks the server for search results.
 *
 * The search is a server query (the list is paged, so a client-side filter
 * would only see the rows it happens to hold), and a query per keystroke
 * would be a query per keystroke.
 */
const CHAT_SEARCH_DEBOUNCE_MS = 250;

export function App() {
    const [currentUser, setCurrentUser] = useState<User | null>(null);
    const [currentDeviceId, setCurrentDeviceId] = useState<number>(1);
    const [demoUsers, setDemoUsers] = useState<UserSummary[]>([]);
    const [chats, setChats] = useState<Chat[]>([]);
    /**
     * The chat list is **paged**.
     *
     * The browser used to download every conversation of the account and open
     * the sealed preview of each one before it could show the sidebar. It now
     * holds one page and asks for the next one when the reader wants more.
     *
     * - `chatFilter` — the sidebar filter. It is applied by the **server**:
     *   a paged list can only be filtered over the rows the client happens to
     *   hold, so a client-side filter would quietly hide every conversation
     *   that is not on the page it loaded.
     * - `chatSearchQuery` — the sidebar search box. Also a server query, for
     *   the same reason.
     * - `chatsHasMore` / `chatsCursor` — whether the server has another page
     *   under the current filter, and the token that page is asked for with.
     * - `unreadTotal` — the unread messages across **every** chat of the
     *   account. It cannot be computed from the rows in hand: a client that
     *   held one page would report a number that is wrong in both
     *   directions — too small while older pages are missing, too large once
     *   a chat has been read.
     */
    const [chatFilter, setChatFilter] = useState<ChatListFilter>('all');
    const [chatSearchQuery, setChatSearchQuery] = useState('');
    const [chatSearchResults, setChatSearchResults] = useState<Chat[]>([]);
    const [chatSearching, setChatSearching] = useState(false);
    const [chatsTotal, setChatsTotal] = useState(0);
    const [chatsHasMore, setChatsHasMore] = useState(false);
    const [chatsCursor, setChatsCursor] = useState<string | null>(null);
    const [loadingMoreChats, setLoadingMoreChats] = useState(false);
    const [unreadTotal, setUnreadTotal] = useState(0);
    /**
     * The open conversation when its row is not on a loaded page.
     *
     * A paged list can hold a conversation that is not among the rows in
     * hand — one opened from a search result, or from the global search. The
     * row is fetched on its own, and the conversation pane needs it: the
     * peer's identity and the group's sender chains live on it.
     */
    const [detachedChat, setDetachedChat] = useState<Chat | null>(null);

    /**
     * Move the account badge by the number of messages that just became
     * unread (or read).
     *
     * The badge counts the unread messages of **every** conversation of the
     * account, so it cannot be computed from the rows in hand. The server
     * answers with the real number on every list read; this keeps it right
     * in between, while the realtime layer reports what happened.
     */
    const onUnreadDelta = useCallback((delta: number) => {
        if (!delta) return;
        setUnreadTotal((prev) => Math.max(0, prev + delta));
    }, []);
    const [activeChatId, setActiveChatId] = useState<string | null>(null);
    useEffect(() => {
        if (!currentUser) return;
        const approve = () => {
            const id = /^#device=([a-f0-9]{48})$/.exec(location.hash)?.[1];
            if (!id) return;
            history.replaceState(null, '', location.pathname + location.search);
            const number = window.prompt('Sign another browser into your Twine account? Only enter the six digits displayed on a device you control. Cancel if you did not request this sign-in.');
            if (!number || !/^\d{6}$/.test(number)) return;
            ApiService.approveLink(id, number)
                .then(() => window.alert('Browser approved. Complete sign-in on that device.'))
                .catch(error => window.alert(error.message));
        };
        approve();
        window.addEventListener('hashchange', approve);
        return () => window.removeEventListener('hashchange', approve);
    }, [currentUser]);
    useEffect(() => {
        if (!currentUser) return;
        const join = () => {
            const code = /^#join=([\w-]{43})$/.exec(window.location.hash)?.[1];
            if (!code) return;
            history.replaceState(null, '', location.pathname + location.search);
            if (!window.confirm('Request to join this chat? Its administrators will see your profile.')) return;
            ApiService.requestMembership(code)
                .then(() => window.alert('Join request sent for administrator approval.'))
                .catch(error => window.alert(error.message));
        };
        join();
        window.addEventListener('hashchange', join);
        return () => window.removeEventListener('hashchange', join);
    }, [currentUser]);
    const [messages, setMessages] = useState<Message[]>([]);
    // Paging back through a chat's history.
    //
    // The server hands out an opaque cursor for the page *before* the one the
    // client holds; `historyCursor` is that token and `hasOlderMessages` says
    // whether there is such a page at all. Without them the pane stopped at
    // the newest 50 messages and the rest of a busy chat was unreachable.
    const [historyCursor, setHistoryCursor] = useState<string | null>(null);
    const [hasOlderMessages, setHasOlderMessages] = useState(false);
    const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
    const [replyToMessage, setReplyToMessage] = useState<Message | null>(null);
    const [noteOpen,setNoteOpen] = useState(false);
    useEffect(()=>setNoteOpen(false),[activeChatId,currentUser?.id]);
    const [editingMessage, setEditingMessage] = useState<Message | null>(null);
    /**
     * The quick replies the server suggested, and **why** the list is what it
     * is.
     *
     * The two travel together: the reason explains an empty list, and a
     * reason without the list (or the other way round) could drift apart and
     * leave the bar explaining a list that is no longer on screen.
     */
    const [smartReplies, setSmartReplies] = useState<SmartRepliesAnswer>({
        replies: [],
        reason: 'unknown',
    });
    const [currentTheme, setCurrentTheme] = useState<string>(ThemeService.getActiveTheme().id);
    const [transportMode, setTransportMode] = useState<TransportMode>('CLOUD');
    const [screenshotAlert, setScreenshotAlert] = useState<string | null>(null);
    /**
     * The topics the server derived from the group's readable messages.
     *
     * The list starts **empty**. It used to start with a hard-coded
     * `#WebRTC, #Security, #MeshRelay`, which claimed the group talks about
     * those things before the server had said a word — and stayed on screen
     * when the server answered with no topics at all (a conversation it
     * cannot read). The server's answer is the only thing that fills it.
     */
    const [suggestedTopics, setSuggestedTopics] = useState<string[]>([]);
    const [mobileChatOpen, setMobileChatOpen] = useState<boolean>(false);
    const [mobileTab, setMobileTab] = useState<'chats' | 'calls' | 'mesh' | 'settings'>('chats');
    /**
     * Set when the session could not be restored because the server could not
     * be reached. The stored token is kept — the session is probably still
     * valid, the transport was not — so the user gets a retry instead of a
     * sign-in form.
     */
    const [bootError, setBootError] = useState<string | null>(null);

    // Modals
    const [showAuthModal, setShowAuthModal] = useState(false);
    const [showNewChatModal, setShowNewChatModal] = useState(false);
    const [showCreateGroupModal, setShowCreateGroupModal] = useState(false);
    const [showSettingsModal, setShowSettingsModal] = useState(false);
    const [showGlobalSearchModal, setShowGlobalSearchModal] = useState(false);
    const [roomId, setRoomId] = useState<string | null>(null);
    const [roomMode,setRoomMode] = useState<'choose'|'mesh'|'large'>('mesh');
    useEffect(() => { setRoomId(null); }, [activeChatId, currentUser?.id]);
    // ChatId the search modal is scoped to (null = global search everywhere).
    const [searchScopeChatId, setSearchScopeChatId] = useState<string | null>(null);
    const [showMeshRadarModal, setShowMeshRadarModal] = useState(false);
    const [showLoRaBridgeModal, setShowLoRaBridgeModal] = useState(false);
    const [showSafetyNumberModal, setShowSafetyNumberModal] = useState(false);
    const [showDisappearingModal, setShowDisappearingModal] = useState(false);
const [showMultiDeviceModal, setShowMultiDeviceModal] = useState(false);
      const [showAIModerationModal, setShowAIModerationModal] = useState(false);
      const [showCreatePollModal, setShowCreatePollModal] = useState(false);
      const [showChannelDashboardModal, setShowChannelDashboardModal] = useState(false);
      const [showFederationModal, setShowFederationModal] = useState(false);
      const [showGroupMembersModal, setShowGroupMembersModal] = useState(false);
      const [threadParentMessage, setThreadParentMessage] = useState<Message | null>(null);
      const [forwardingMessage, setForwardingMessage] = useState<Message | null>(null);
      const [callSummaryData, setCallSummaryData] = useState<any | null>(null);
      const [currentDisappearingTimer, setCurrentDisappearingTimer] = useState<DisappearingTimer>(0);
      const [showScheduledModal, setShowScheduledModal] = useState(false);
      const [showHistoryTransferModal, setShowHistoryTransferModal] = useState(false);

    // WebRTC Call State
    const [activeCall, setActiveCall] = useState<{
        peer: UserSummary;
        type: 'voice' | 'video';
        isIncoming?: boolean;
        incomingOffer?: any;
        callId?: string;
    } | null>(null);

    // Real-time states
    const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());
    const [typingUsers, setTypingUsers] = useState<Map<string, string>>(new Map());
    const [blockedUserIds, setBlockedUserIds] = useState<Set<string>>(new Set());
    const [mutedChatIds, setMutedChatIds] = useState<Set<string>>(new Set());

    const activeChatRef = useRef<string | null>(null);
    const historyChanges = useRef<HistoryChanges | null>(null);
    activeChatRef.current = activeChatId;

    /**
     * Resolve the Signal device id of this installation.
     *
     * Every browser profile of an account is a separate Signal device: the
     * device id is part of the address that key material, sessions and
     * prekeys live under. Two profiles sharing one id would overwrite each
     * other's signed prekey and one-time prekey pool in the directory, and
     * every peer that had already handshaked with the first installation
     * would fail to decrypt with an opaque `OperationError`.
     *
     * The server allocates the id; this installation recognises itself with a
     * stable install id so a reload keeps its id — and therefore the
     * sessions its peers hold.
     */
    const resolveDeviceId = useCallback(async (userId: string): Promise<number | null> => {
        try {
            const deviceId = await DeviceService.ensureDevice(userId);
            DeviceService.setCurrentDeviceId(deviceId);
            setCurrentDeviceId(deviceId);
            return deviceId;
        } catch (err) {
            // No fallback id: a fabricated id (the historic default of 1) makes
            // this installation look for an envelope that was never addressed
            // to it, and the message that carries it cannot be recovered —
            // Signal message keys are single-use. The WebSocket layer
            // resolves the id itself and retries, so the session still comes
            // up; it is the sealed history that has to wait for the real id.
            console.warn('Could not resolve the E2EE device id', err);
            return null;
        }
    }, []);

    // The other participant in the open chat. E2EE derives its conversation key
    // from this user's public key, so the history loader needs it too — and it
    // must not become an effect dependency (that would refetch on every chat
    // list update).
    // Signed-in user id, read by the realtime layer to tell inbound sealed
    // messages from this user's own. Kept in a ref for the same reason as above.
    const currentUserIdRef = useRef<string | null>(null);
    currentUserIdRef.current = currentUser?.id ?? null;

    // Signed-in username, used by the realtime layer for @mention detection.
    const currentUsernameRef = useRef<string | null>(null);
    currentUsernameRef.current = currentUser?.username ?? null;

    /**
     * Every chat row the client knows: the loaded pages plus the rows a
     * search brought back.
     *
     * The realtime layer looks a chat up by id to find the peer's identity
     * and the group's sender chains. A conversation that is only known
     * through a search result is still a conversation of this account, so it
     * belongs in the lookup.
     */
    const knownChats = useMemo(() => {
        if (chatSearchResults.length === 0) return chats;
        const byId = new Map(chats.map((c) => [c.id, c]));
        for (const chat of chatSearchResults) {
            if (!byId.has(chat.id)) byId.set(chat.id, chat);
        }
        return Array.from(byId.values());
    }, [chats, chatSearchResults]);

    // The filter the list is loaded under. It is read by the loaders, which
    // are called from the realtime layer (through a ref) and must not close
    // over a stale filter.
    const chatFilterRef = useRef<ChatListFilter>('all');
    chatFilterRef.current = chatFilter;

    // How many pages of the chat list the reader has asked for. A refresh
    // re-reads the same number of pages, so the list does not collapse back
    // to one page every time a message arrives.
    const loadedChatPagesRef = useRef(1);

    // The row of the open conversation when it is not on a loaded page.
    const detachedChatRef = useRef<Chat | null>(null);
    detachedChatRef.current = detachedChat;

    /**
     * The open conversation's row.
     *
     * The chat list is paged, so a conversation can be open whose row is not
     * among the loaded ones — it came from a search result, or from the
     * global search. The row is fetched on its own (see the detached-chat
     * effect) and is merged here.
     */
    const activeChat = useMemo(
        () =>
            knownChats.find((c) => c.id === activeChatId) ??
            (detachedChat && detachedChat.id === activeChatId ? detachedChat : undefined),
        [knownChats, detachedChat, activeChatId]
    );

    /**
     * Whether the open conversation's row is known.
     *
     * The history waits for it: the peer's identity and the group's sender
     * chains live on the row, and a history opened without them is a history
     * of placeholders.
     */
    const activeChatReady = Boolean(activeChat);
    const localDigest = useMemo(() => activeChat && currentUser && E2EEService.canSeal(activeChat) &&
        messages.some(row => row.chat_id === activeChat.id && row.ciphertext_payload)
        ? deviceDigest(messages, activeChat.id, currentUser.id) : undefined, [messages, activeChat, currentUser]);

    /**
     * Every conversation id this client has ever seen.
     *
     * The realtime layer needs to tell two cases apart when a message
     * arrives for a conversation that is not on the loaded page: a **new**
     * conversation (the list must show it) and one the client already knows
     * but does not hold a row for any more — a conversation the current
     * filter excludes, or one that sits on a page the reader never opened.
     *
     * The set only grows: a conversation the client has seen stays known,
     * even when a later filter or a smaller page leaves its row out of the
     * list. It is emptied when the account changes.
     */
    const seenChatIdsRef = useRef<Set<string>>(new Set());
    useEffect(() => {
        for (const chat of knownChats) seenChatIdsRef.current.add(chat.id);
        if (detachedChat) seenChatIdsRef.current.add(detachedChat.id);
    }, [knownChats, detachedChat]);

    const activeChatPeerRef = useRef<string | null>(null);
    activeChatPeerRef.current = activeChat?.peer_user?.id ?? null;

    // Latest chat list, and the open chat itself. Group E2EE needs the whole Chat
    // object (not just its id) to locate a sender's ratchet, and reading these from
    // refs keeps them out of effect dependency arrays.
    const chatsRef = useRef<Chat[]>([]);
    chatsRef.current = knownChats;
    const activeChatObjRef = useRef<Chat | null>(null);
    activeChatObjRef.current = activeChat ?? null;

    const activeCallRef = useRef<any>(null);
    activeCallRef.current = activeCall;

    // Load blocked users
    useEffect(() => {
        if (currentUser) {
            ApiService.getBlockedUsers()
                .then((res) => {
                    setBlockedUserIds(new Set(res.blockedUserIds || []));
                })
                .catch(() => {});
        }
    }, [currentUser]);

    /**
     * Restore the signed-in session from the stored token.
     *
     * Two failure modes have to be told apart, because they need opposite
     * answers:
     *
     * - The **server answered** — the error carries an HTTP status. The
     *   credentials were rejected, so the session is over and the stored
     *   token is cleared.
     * - The **transport failed** — no status: the server is down, the request
     *   timed out, the network dropped. The token may still be perfectly
     *   valid, so it is kept and the user gets a retry instead of a sign-in
     *   form. A backend restart must not sign everybody out.
     */
    const restoreSession = useCallback(async () => {
        const token = ApiService.getToken();
        if (!token) {
            setCurrentUser(null);
            setShowAuthModal(true);
            return;
        }

        setBootError(null);
        try {
            const meRes = await ApiService.getMe();
            const deviceId = await resolveDeviceId(meRes.user.id);
            setCurrentUser(meRes.user);
            wsClient.connect(meRes.user.id, deviceId);
        } catch (err: any) {
            if (!err || typeof err.status !== 'number' || err.status === 429 || err.status >= 500) {
                console.warn(
                    '[Auth] Could not reach the server — the stored session is kept.',
                    err
                );
                setBootError(
                    'Could not reach the server. Your session is saved — retry when the connection is back.'
                );
                return;
            }
            ApiService.setToken(null, null);
            setCurrentUser(null);
            setShowAuthModal(true);
        }
    }, [resolveDeviceId]);

    // 1. Initial Load: restore the session, and load the demo directory.
    useEffect(() => {
        ThemeService.init();
        document.title = 'Twine — Couple & Friends Messenger';

        // The demo directory is a development convenience — `GET /auth/demo-users`
        // answers 403 in production — so its failure must never gate the
        // session restore. It used to: the restore was chained onto the demo
        // request, so every production reload skipped the signed-in path,
        // burned the rotating refresh token and landed on the sign-in modal
        // with a perfectly valid session.
        ApiService.getDemoUsers()
            .then((res) => setDemoUsers(res.users))
            .catch(() => {
                // Production disables the demo directory — nothing to show.
            });

        void restoreSession();

        // Network Online / Offline Detection
        const handleOnline = () => {
            setTransportMode('CLOUD');
            wsClient.connect();
            meshService.flushOutbox().then((flushed) => {
                if (flushed > 0) {
                    console.log(`[Store-and-Forward] Flushed ${flushed} queued messages to cloud.`);
                }
            });
        };

        const handleOffline = () => {
            setTransportMode('MESH');
        };

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        // Mouse ambient spotlight tracker
        const handleMouseMove = (e: MouseEvent) => {
            document.documentElement.style.setProperty('--mouse-x', `${e.clientX}px`);
            document.documentElement.style.setProperty('--mouse-y', `${e.clientY}px`);
        };
        window.addEventListener('mousemove', handleMouseMove);

        // Listen to mesh packets
        const unsubMesh = meshService.onPacket(async (packet: MeshPacket) => {
            const plaintext = await CryptoService.decrypt(packet.payload_ciphertext, packet.nonce);
            const meshMsg: Message = {
                id: packet.packet_id,
                chat_id: packet.chat_id,
                sender_id: packet.sender_pubkey,
                content_text: plaintext,
                type: 'TEXT',
                is_edited: false,
                is_deleted: false,
                created_at: new Date(packet.timestamp).toISOString(),
                status: 'DELIVERED',
                transport_mode: 'MESH',
                hop_count: packet.hop_count,
                sender: {
                    id: packet.sender_pubkey,
                    username: packet.sender_name.toLowerCase().replace(/\s+/g, '_'),
                    display_name: packet.sender_name,
                },
            };

            await offlineStorage.saveMessageLocally(meshMsg);

            if (activeChatRef.current === packet.chat_id) {
                setMessages((prev) => [...prev, meshMsg]);
            }
            const meshChat = chatsRef.current.find((c) => c.id === packet.chat_id) ?? null;
            if (
                NotificationPrefs.shouldNotify(
                    meshChat,
                    meshMsg,
                    currentUserIdRef.current,
                    currentUsernameRef.current
                )
            ) {
                NotificationPrefs.playChatSound(packet.chat_id);
            }
        });

        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
            window.removeEventListener('mousemove', handleMouseMove);
            unsubMesh();
        };
        // Runs once. Previously this effect also owned the keydown listener and
        // listed ~12 pieces of state as dependencies, so opening or closing any
        // modal tore down and re-ran this whole body — re-fetching the demo user
        // directory and re-issuing /auth/me on every toggle, and re-subscribing
        // to mesh packets.
    }, [resolveDeviceId]);

    // Escape closes modals in priority order; PrintScreen raises the warning.
    // Ref-backed, so the window listener is registered exactly once.
    useGlobalKeydown((e) => {
        if (e.key === 'Escape') {
            if (forwardingMessage) {
                setForwardingMessage(null);
            } else if (showLoRaBridgeModal) {
                setShowLoRaBridgeModal(false);
                setShowMeshRadarModal(true);
            } else if (showMultiDeviceModal) {
                setShowMultiDeviceModal(false);
                setShowSettingsModal(true);
            } else if (threadParentMessage) {
                setThreadParentMessage(null);
            } else if (callSummaryData) {
                setCallSummaryData(null);
            } else if (showAIModerationModal) {
                setShowAIModerationModal(false);
            } else if (showCreatePollModal) {
                setShowCreatePollModal(false);
            } else if (showChannelDashboardModal) {
                setShowChannelDashboardModal(false);
            } else if (showFederationModal) {
                setShowFederationModal(false);
            } else if (showGroupMembersModal) {
                setShowGroupMembersModal(false);
            } else if (showSafetyNumberModal) {
                setShowSafetyNumberModal(false);
            } else if (showDisappearingModal) {
                setShowDisappearingModal(false);
            } else if (showMeshRadarModal) {
                setShowMeshRadarModal(false);
            } else if (showGlobalSearchModal) {
                setShowGlobalSearchModal(false);
            } else if (showSettingsModal) {
                setShowSettingsModal(false);
            } else if (showCreateGroupModal) {
                setShowCreateGroupModal(false);
            } else if (showNewChatModal) {
                setShowNewChatModal(false);
            } else if (showAuthModal && currentUser) {
                setShowAuthModal(false);
            }
        }

        if (e.key === 'PrintScreen') {
            triggerScreenshotWarning();
        }
    });

    const triggerScreenshotWarning = () => {
        // Honest about what this can actually see: the browser sees the
        // *keypress*, nothing more. It cannot detect a screenshot taken by
        // the OS (Windows Snipping Tool, a phone camera, a second monitor)
        // and it cannot detect screen recording at all — and the recipient is
        // never told. The old copy claimed a "detected" attempt in a
        // "confidential chat", which the code cannot back up.
        setScreenshotAlert(
            '⚠️ Print Screen was pressed — a local reminder only. The browser cannot detect a screenshot taken another way, and the recipient is not notified.'
        );
        sounds.playReceived();
        setTimeout(() => setScreenshotAlert(null), 4500);
    };

    // 2. Fetch chats when currentUser changes, and again when the sidebar
    // filter changes.
    //
    // The filter is a server query, so a different filter is a different
    // list — the page count starts over.
    useEffect(() => {
        if (!currentUser) return;
        loadedChatPagesRef.current = 1;
        refreshChats();
    }, [currentUser, chatFilter]);

    /**
     * Open the sealed previews of the loaded rows.
     *
     * A sealed message has an empty content_text, so the chat list would
     * otherwise show a blank preview. Anything still sealed falls back to a
     * placeholder rather than an empty line.
     *
     * Group keys are deliberately NOT provisioned here. This loop runs on
     * every login and every `chat:created`/message refresh, once per chat;
     * for a user in 100 groups it would fire hundreds of member/sender-key
     * requests each time, drain the API rate-limit bucket, and make
     * unrelated actions fail with 429. The conversation pane provisions keys
     * for the chat actually being read.
     */
    const openPreviews = async (rows: Chat[]) => {
        if (!currentUser) return;
        await Promise.all(
            rows.map(async (chat) => {
                const last = chat.last_message;
                if (!last || last.content_text || !last.ciphertext_payload) return;
                await E2EEService.decryptIncoming(
                    last,
                    currentUser.id,
                    currentDeviceId,
                    chat.peer_user?.id ?? null,
                    chat,
                    { provisionGroupKeys: false }
                );
                if (!last.content_text) {
                    last.content_text = 'Encrypted message';
                }
            })
        );
    };

    /**
     * Read the first `pageCount` pages of the chat list.
     *
     * The pages are walked with the server's cursor, so the list is exactly
     * what the server ordered — a conversation that received a message while
     * the client was reading cannot shift the page boundary and make a row
     * disappear.
     */
    const loadChatPages = async (pageCount: number, filter: ChatListFilter) => {
        const rows: Chat[] = [];
        let cursor: string | null = null;
        let total = 0;
        let hasMore = false;
        let unread = 0;

        for (let page = 0; page < Math.max(1, pageCount); page++) {
            const result = await ApiService.getChatsPage({
                limit: CHAT_LIST_PAGE_SIZE,
                filter,
                cursor,
            });
            total = result.total;
            hasMore = result.has_more;
            unread = result.unread_total;
            rows.push(...result.chats);
            cursor = result.next_cursor;
            if (!hasMore || !cursor) break;
        }

        return { rows, total, hasMore, cursor, unread };
    };

    const refreshChats = async () => {
        try {
            const result = await loadChatPages(
                loadedChatPagesRef.current,
                chatFilterRef.current
            );

            await openPreviews(result.rows);

            setChats(result.rows);
            setChatsTotal(result.total);
            setChatsHasMore(result.hasMore);
            setChatsCursor(result.cursor);
            setUnreadTotal(result.unread);
            // Mute state is persisted server-side (chat_members.is_muted); mirror it
            // so it survives a reload instead of living only in component state.
            // The list is paged, so only the rows in hand are known — the set is
            // merged, not replaced, and a row that says "not muted" clears it.
            setMutedChatIds((prev) => {
                const next = new Set(prev);
                for (const chat of result.rows) {
                    if (chat.is_muted) next.add(chat.id);
                    else next.delete(chat.id);
                }
                return next;
            });
            if (!activeChatRef.current && result.rows.length > 0) {
                setActiveChatId(result.rows[0].id);
            }
        } catch (err) {
            console.error('Failed to load chats:', err);
        }
    };

    /**
     * Ask the server for the next page of the chat list.
     *
     * The page count is remembered: a later refresh re-reads the same number
     * of pages, so the list does not collapse back to one page every time a
     * message arrives.
     */
    const loadMoreChats = async () => {
        if (loadingMoreChats || !chatsHasMore) return;
        setLoadingMoreChats(true);
        try {
            loadedChatPagesRef.current += 1;
            const result = await loadChatPages(
                loadedChatPagesRef.current,
                chatFilterRef.current
            );
            await openPreviews(result.rows);
            setChats(result.rows);
            setChatsTotal(result.total);
            setChatsHasMore(result.hasMore);
            setChatsCursor(result.cursor);
            setUnreadTotal(result.unread);
        } catch (err) {
            // The page was not loaded: the count goes back, so the reader can
            // try again instead of the button silently doing nothing.
            loadedChatPagesRef.current = Math.max(1, loadedChatPagesRef.current - 1);
            console.error('Failed to load more chats:', err);
        } finally {
            setLoadingMoreChats(false);
        }
    };

    /**
     * Search the conversations by name.
     *
     * The search is a **server** query: the chat list is paged, so a search
     * over the rows the client happens to hold would stop finding the
     * conversations that are not on the page it loaded.
     */
    useEffect(() => {
        const query = chatSearchQuery.trim();
        if (query.length === 0) {
            setChatSearchResults([]);
            setChatSearching(false);
            return;
        }

        let cancelled = false;
        setChatSearching(true);
        const timer = setTimeout(() => {
            ApiService.searchChats(query)
                .then((res) => {
                    if (cancelled) return;
                    setChatSearchResults(res.chats ?? []);
                    setChatSearching(false);
                })
                .catch((err) => {
                    if (cancelled) return;
                    console.warn('Chat search failed:', err);
                    setChatSearchResults([]);
                    setChatSearching(false);
                });
        }, CHAT_SEARCH_DEBOUNCE_MS);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [chatSearchQuery]);

    /**
     * Fetch the row of the open conversation when it is not on a loaded page.
     *
     * A paged list can hold a conversation that is not among the rows in
     * hand — one opened from a search result, or from the global search. The
     * conversation pane needs the row: the peer's identity and the group's
     * sender chains live on it.
     */
    useEffect(() => {
        if (!activeChatId) {
            setDetachedChat(null);
            return;
        }
        if (knownChats.some((c) => c.id === activeChatId)) {
            setDetachedChat(null);
            return;
        }
        if (detachedChatRef.current?.id === activeChatId) return;

        let cancelled = false;
        ApiService.getChat(activeChatId)
            .then((res) => {
                if (!cancelled && res.chat) setDetachedChat(res.chat);
            })
            .catch((err) => {
                console.warn('Could not load the conversation:', err);
            });
        return () => {
            cancelled = true;
        };
    }, [activeChatId, knownChats]);

    // 3. Load messages and smart replies when active chat changes
    useEffect(() => {
        if (!activeChatId || !currentUser) {
            setMessages([]);
            setSmartReplies({ replies: [], reason: 'unknown' });
            setHistoryCursor(null);
            setHasOlderMessages(false);
            return;
        }
        // The row of this conversation is not known yet.
        //
        // The chat list is paged, so a conversation can be opened whose row is
        // not among the loaded ones — from a search result, or from the
        // global search. The row is fetched on its own, and the history
        // waits for it: the peer's identity and the group's sender chains
        // live on it, and a history opened without them is a history of
        // placeholders.
        if (!activeChatReady) return;
        // The paging cursor belongs to the chat that is open now; a different
        // chat has a different history.
        setHistoryCursor(null);
        setHasOlderMessages(false);
        // Load disappearing timer for chat: the server-side TTL (enforced on
        // all devices) takes precedence over the per-device local timer.
        const serverTtl = activeChatObjRef.current?.disappearing_ttl_seconds;
        const timerVal = (serverTtl ??
            disappearingService.getChatTimer(activeChatId)) as DisappearingTimer;
        setCurrentDisappearingTimer(timerVal);

        const openChat = activeChatObjRef.current;

        // The Signal device id of *this* installation.
        //
        // The id the server confirmed is authoritative: the envelope of every
        // sealed message is addressed to it, so a wrong id makes the whole
        // history unreadable. The React state is only a fallback for the
        // (unlikely) case where the id has not been resolved yet.
        const deviceId = DeviceService.getResolvedDeviceId(currentUser.id) ?? currentDeviceId;

        // Group E2EE: publish this device's sender key and ingest every peer's
        // chain *before* history is opened. A group message whose sender chain has
        // not arrived yet cannot be decrypted, so without this the pane would fill
        // with placeholders until some unrelated refresh happened to fetch keys.
        const keysReady = GroupE2EEService.isGroupChat(openChat)
            ? GroupE2EEService.ensureKeysForChat(openChat as Chat, currentUser.id).catch(
                  () => {}
              )
            : Promise.resolve();

        // Fetch AI-suggested group topics. Best-effort: a failure here must not
        // surface as an unhandled promise rejection in the console.
        //
        // The server's answer is the whole truth: an **empty** list means the
        // server cannot read the conversation, so the chips go away rather
        // than the client keeping a hard-coded set that claims the group
        // talks about something it does not.
        ApiService.suggestGroupTopics(activeChatId)
            .then((res) => {
                setSuggestedTopics(
                    Array.isArray(res.suggestedTopics) ? res.suggestedTopics : [],
                );
            })
            .catch(() => setSuggestedTopics([]));

        const pending = new HistoryChanges(activeChatId);
        historyChanges.current = pending;
        let cancelled = false;
        let networkLoaded = false;
        // Load local cached messages first for instant response
        offlineStorage.getLocalMessages(activeChatId).then(async (localMsgs) => {
            await keysReady;
            if (localMsgs.length > 0) {
                // Cached bodies may be sealed (e.g. written by another device
                // before decryption); open them before showing them.
                await E2EEService.decryptAll(
                    localMsgs,
                    currentUser.id,
                    deviceId,
                    activeChatPeerRef.current,
                    openChat
                );
                // Only use cached messages if the network request has
                // not already populated the chat.
                if (cancelled || networkLoaded) return;
                const cached = pending.reconcile(localMsgs);
                setMessages((prev) => (prev.length === 0 ? cached : prev));
            }
        });

        ApiService.getMessagePage(activeChatId, HISTORY_PAGE_SIZE)
            .then(async (res) => {
                // Sealed group history can only be opened once the senders' chains
                // have been ingested; wait for that instead of rendering placeholders.
                await keysReady;

                // Start with the server's current messages and preserve pending queued messages
                if (cancelled) return;
                let loadedMessages = res.messages;

                // Remember where the *next* (older) page starts. The cursor is
                // opaque and belongs to this chat only.
                setHistoryCursor(res.next_cursor ?? null);
                setHasOlderMessages(res.has_more === true);

                // Sealed messages arrive with an empty content_text: the server
                // holds ciphertext only. Open them before rendering, including
                // this user's own (whose key is the chat peer's, not the sender's).
                await E2EEService.decryptAll(
                    loadedMessages,
                    currentUser.id,
                    deviceId,
                    activeChatPeerRef.current,
                    openChat
                );

                // Mark all incoming messages as read.
                try {
                    const readRes = await ApiService.markChatRead(activeChatId);

                    if (readRes.count > 0) {
                        const readIds = new Set(readRes.readMessageIds);

                        // Apply READ state directly to the freshly loaded messages.
                        loadedMessages = loadedMessages.map((message) =>
                            readIds.has(message.id) ? { ...message, status: 'READ' } : message
                        );

                        // The account badge counts the unread messages of
                        // **every** conversation, so clearing a conversation
                        // takes its unread count off the badge. The server's
                        // own `unread_total` is authoritative on the next
                        // refresh; this keeps the badge right in between.
                        const clearedUnread =
                            chatsRef.current.find((c) => c.id === activeChatId)?.unread_count ?? 0;

                        setChats((prev) =>
                            prev.map((c) => (c.id === activeChatId ? { ...c, unread_count: 0 } : c))
                        );

                        if (clearedUnread > 0) onUnreadDelta(-clearedUnread);

                        // Tell the WebSocket server so the original sender
                        // receives the real-time READ receipt.
                        for (const msgId of readRes.readMessageIds) {
                            wsClient.send('chat:read_receipt', {
                                chat_id: activeChatId,
                                message_id: msgId,
                            });
                        }
                    }
                } catch (readErr) {
                    console.warn('Failed to mark chat as read:', readErr);
                }

                if (cancelled) return;
                networkLoaded = true;
                loadedMessages = pending.reconcile(loadedMessages);
                // Merge the snapshot with state instead of replacing it.
                //
                // The fetch is a snapshot from a moment ago: anything that arrived
                // over the WebSocket while it was in flight is missing from it, and
                // blindly replacing the list silently deleted those messages (and
                // the optimistic ones) from the pane.
                setMessages((prev) => {
                    // A response that lands after the user switched chats must not
                    // overwrite the newly-opened chat.
                    if (activeChatRef.current !== activeChatId) return prev;

                    const loadedIds = new Set(loadedMessages.map((m) => m.id));
                    const newestLoaded = loadedMessages.reduce(
                        (max, m) => (m.created_at > max ? m.created_at : max),
                        ''
                    );
                    // A page fetched from the server is always sealed: never let it
                    // overwrite plaintext this session already recovered for the
                    // same message.
                    const isPlaceholder = (text?: string) =>
                        !text || /^\[(Encrypted|Unable|Untrusted|No envelope)/.test(text);
                    const knownIds = new Set(prev.map((m) => m.id));
                    const merged = loadedMessages.map((m) => {
                        if (!knownIds.has(m.id)) return m;
                        const existing = prev.find((p) => p.id === m.id)!;
                        return m.ciphertext_payload === existing.ciphertext_payload &&
                            isPlaceholder(m.content_text) && !isPlaceholder(existing.content_text)
                            ? { ...m, content_text: existing.content_text }
                            : m;
                    });
                    const keep = prev.filter((m) => {
                        if (loadedIds.has(m.id)) return false;
                        if (m.chat_id && m.chat_id !== activeChatId) return false;
                        // Optimistic / queued sends still awaiting an ACK.
                        if (m.id.startsWith('temp_') || m.status === 'QUEUED' || pending.keep(m)) return true;
                        // Received after the snapshot was taken, so it cannot be in it.
                        return m.created_at > newestLoaded;
                    });
                    return [...merged, ...keep].sort((a, b) =>
                        a.created_at === b.created_at
                            ? a.id.localeCompare(b.id)
                            : a.created_at.localeCompare(b.created_at)
                    );
                });

                // Persist the final state locally.
                offlineStorage.saveMessagesLocally(loadedMessages);

                // Fetch AI smart replies.
                //
                // The route answers `{ replies, reason }`: the list of
                // suggestions and the reason the list is what it is. The
                // reason is what lets the bar explain an empty list
                // truthfully — it used to guess from the chat's encryption
                // flag and claimed the server could not read conversations it
                // reads perfectly well.
                if (openChat && E2EEService.canSeal(openChat) && loadedMessages.some(row => row.ciphertext_payload)) return;
                ApiService.getSmartReplies(activeChatId)
                    .then((answer) => {
                        if (!cancelled && activeChatRef.current === activeChatId) setSmartReplies(answer);
                    })
                    .catch(() => setSmartReplies({ replies: [], reason: 'unknown' }));
            })
            .catch((err) => {
                if (cancelled) return;
                console.warn('Network offline or fetch error, using local messages:', err);
                setTransportMode('MESH');
            }).finally(() => {
                if (historyChanges.current === pending) historyChanges.current = null;
            });
        return () => {
            cancelled = true;
            if (historyChanges.current === pending) historyChanges.current = null;
        };
    }, [activeChatId, currentUser, currentDeviceId, activeChatReady]);

    /**
     * Load the page of history *before* the one the pane holds.
     *
     * The cursor is the server's opaque token for "the page before this one";
     * it is handed back verbatim. The page is **prepended**: it holds older
     * messages, and they belong above the ones already on screen.
     */
    const loadOlderMessages = useCallback(async (): Promise<void> => {
        if (!activeChatId || !currentUser) return;
        if (!historyCursor || loadingOlderMessages) return;

        setLoadingOlderMessages(true);
        try {
            const res = await ApiService.getMessagePage(
                activeChatId,
                HISTORY_PAGE_SIZE,
                historyCursor
            );
            if (activeChatRef.current !== activeChatId) return;
            if (res.messages.length === 0) {
                setHasOlderMessages(false);
                return;
            }

            const deviceId = DeviceService.getResolvedDeviceId(currentUser.id) ?? currentDeviceId;
            const openChat = activeChatObjRef.current;
            // Sealed messages arrive as ciphertext; open them like the first
            // page does, or the older history would render as placeholders.
            await E2EEService.decryptAll(
                res.messages,
                currentUser.id,
                deviceId,
                activeChatPeerRef.current,
                openChat
            );

            const older = res.messages;
            if (activeChatRef.current !== activeChatId) return;
            setMessages((prev) => {
                // A response that lands after the user switched chats must not
                // be mixed into the newly-opened conversation.
                if (activeChatRef.current !== activeChatId) return prev;

                const known = new Set(prev.map((m) => m.id));
                const fresh = older.filter((m) => !known.has(m.id));
                if (fresh.length === 0) return prev;
                return [...fresh, ...prev].sort((a, b) =>
                    a.created_at === b.created_at
                        ? a.id.localeCompare(b.id)
                        : a.created_at.localeCompare(b.created_at)
                );
            });

            setHistoryCursor(res.next_cursor ?? null);
            setHasOlderMessages(res.has_more === true);
        } catch (err) {
            console.warn('Failed to load older messages:', err);
            throw err;
        } finally {
            setLoadingOlderMessages(false);
        }
    }, [activeChatId, currentUser, currentDeviceId, historyCursor, loadingOlderMessages]);

    // 4. Setup WebSocket Event Subscriptions
    // Extracted to hooks/useRealtimeSubscriptions so the realtime layer stands on
    // its own; it attaches once per signed-in user rather than per render.
    useRealtimeSubscriptions({
        enabled: Boolean(currentUser),
        historyChanges,
        activeChatRef,
        chatsRef,
        activeCallRef,
        currentUserIdRef,
        currentUsernameRef,
        setMessages,
        setChats,
        setSmartReplies,
        setTypingUsers,
        setOnlineUserIds,
        setActiveCall,
        setCallSummaryData,
        setTransportMode,
        refreshChats,
        onUnreadDelta,
        isKnownChat: (chatId: string) => seenChatIdsRef.current.has(chatId),
    });

    /**
     * Send a message into a conversation.
     *
     * The conversation is a **parameter** rather than "the open one", so a
     * question the assistant has to answer somewhere else can be sent
     * **there**: a routed question is addressed to the assistant's own
     * conversation, not to the one it was asked in.
     *
     * @returns `true` when the message was handed over (sent or queued),
     * `false` when it was refused. The composer keeps the text on `false`, so
     * a message that could not be sealed or cached is never silently lost.
     */
    const sendMessageIntoChat = async (
        targetChat: Chat,
        targetChatId: string,
        content: string,
        options: {
            replyToId?: string;
            replyToMessage?: Message | null;
            mediaUrl?: string;
            mediaType?: any;
            mediaMetadata?: any;
            /** The conversation a routed question came from. */
            assistantSourceChatId?: string;
            /** The self-destruct timer of the conversation, in seconds. */
            disappearingTimerSeconds?: number;
        } = {}
    ): Promise<boolean> => {
        const {
            replyToId,
            replyToMessage: replyContext,
            mediaUrl,
            mediaType = 'TEXT',
            mediaMetadata,
            assistantSourceChatId,
            disappearingTimerSeconds = 0,
        } = options;

        // Without a signed-in account there is no key to seal with and no
        // sender to attribute the message to. A question the assistant has
        // to answer somewhere else reaches this function too, so the guard
        // belongs here rather than only at the composer.
        if (!currentUser) return false;

        // AI Moderation check for sensitive text (safely wrapped)
        if (content && !E2EEService.canSeal(targetChat)) {
            try {
                const mod = await ApiService.moderateContent(content);
                if (mod && mod.flagged && mod.action === 'DELETE') {
                    alert(`❌ Message blocked by AI Moderation: ${mod.reason}`);
                    return false;
                }
            } catch (e) {
                console.warn('AI moderation check skipped (offline/error):', e);
            }
        }

        // Seal the body for direct chats when both sides have published keys.
        // Throws on failure for E2EE chats, aborting the send.
        let sealed: string;
        try {
            sealed = content
                ? await E2EEService.sealForChat(content, targetChat, currentUser.id, currentDeviceId)
                : '__PLAINTEXT__'; // An attachment without a caption has no text body to seal.
        } catch (err) {
            console.error('E2EE sealing failed, aborting send:', err);
            alert(`❌ Message not sent: ${err instanceof Error ? err.message : 'Encryption failed'}`);
            return false;
        }

        const isPlaintext = sealed === '__PLAINTEXT__';

        if (currentUserIdRef.current !== currentUser.id) return false;
        const isConnected = wsClient.sendOwner === currentUser.id && navigator.onLine;
        const tempId = `temp_${crypto.randomUUID()}`;
        const optimisticMessage: Message = {
            id: tempId,
            chat_id: targetChatId,
            sender_id: currentUser.id,
            reply_to_message_id: replyToId,
            reply_to: replyContext
                ? {
                      id: replyContext.id,
                      sender_id: replyContext.sender_id,
                      sender_name: replyContext.sender?.display_name || 'User',
                      content_text: replyContext.content_text,
                      type: replyContext.type,
                  }
                : undefined,
            type: mediaType,
            content_text: content,
            ciphertext_payload: isPlaintext ? undefined : sealed,
            media_url: mediaUrl,
            media_metadata: mediaMetadata,
            is_edited: false,
            is_deleted: false,
            created_at: new Date().toISOString(),
            status: isConnected ? 'SENT' : 'QUEUED',
            isSending: isConnected,
            transport_mode: isConnected ? 'CLOUD' : 'MESH',
            hop_count: isConnected ? 0 : 1,
            sender: {
                id: currentUser.id,
                username: currentUser.username,
                display_name: currentUser.display_name,
                avatar_url: currentUser.avatar_url,
            },
        };

        // 1. Immediately persist to local IndexedDB
        //
        // A local-cache failure must not cost the message: the cache is a
        // convenience, the send is not. The bubble is rendered and the
        // message is sent either way, and the failure is reported.
        try {
            await offlineStorage.saveMessageLocally(optimisticMessage);
        } catch (err) {
            console.warn('Could not write the message to the local cache:', err);
        }
        if (currentUserIdRef.current !== currentUser.id) return false;
        setMessages((prev) => [...prev, optimisticMessage]);
        sounds.playSent();

        // Schedule local Disappearing Message self-destruct if active
        if (disappearingTimerSeconds > 0) {
            setTimeout(() => {
                setMessages((prev) => prev.filter((m) => m.id !== tempId));
            }, disappearingTimerSeconds * 1000);
        }

        if (wsClient.sendOwner === currentUser.id && navigator.onLine) {
            // 2a. Send to Cloud WebSocket
            wsClient.send('chat:send_message', {
                temp_id: tempId,
                chat_id: targetChatId,
                // A sealed body travels only as ciphertext: the plaintext must
                // not reach the server, or there is no encryption at all.
                content: isPlaintext ? content : '',
                ciphertext_payload: isPlaintext ? undefined : sealed,
                type: mediaType,
                reply_to_id: replyToId,
                media_url: mediaUrl,
                media_metadata: mediaMetadata,
                // A question routed to the assistant's own conversation says
                // where it came from. The server checks the claim itself.
                assistant_source_chat_id: assistantSourceChatId,
            });

            // 10s ACK timeout: mark as failed if no ack received
            setTimeout(() => {
                setMessages((prev) =>
                    prev.map((m) =>
                        m.id === tempId && m.isSending
                            ? { ...m, isSending: false, status: 'FAILED' }
                            : m
                    )
                );
            }, 10000);
        } else {
            // 2b. Queue the message for the server. The queue is the real
            // offline behaviour — the server delivers it when it is back.
            // The mesh relay below does not reach anyone: there is no radio
            // transport, so the packet stays on this device.
            try {
                await offlineStorage.enqueueOutbox({
                    id: tempId,
                    owner: currentUser.id,
                    request_id: crypto.randomUUID(),
                    chat_id: targetChatId,
                    content: isPlaintext ? content : '',
                    type: mediaType,
                    reply_to_id: replyToId,
                    media_url: mediaUrl,
                    media_metadata: mediaMetadata,
                    created_at: optimisticMessage.created_at,
                    ciphertext_payload: isPlaintext ? undefined : sealed,
                    is_plaintext: isPlaintext,
                });
            } catch (err) {
                console.warn('Could not queue the message for later delivery:', err);
                setMessages(prev => prev.filter(m => m.id !== tempId));
                alert('Could not queue this message. Your draft is still in the composer.');
                return false;
            }

            if (currentUserIdRef.current !== currentUser.id) return false;
            if (wsClient.sendOwner === currentUser.id && navigator.onLine) void meshService.flushOutbox();
            if (isPlaintext) meshService.broadcastMessage(targetChatId, content, currentUser.display_name);
        }

        setChats((prev) =>
            prev.map((c) =>
                c.id === targetChatId
                    ? {
                          ...c,
                          last_message: optimisticMessage,
                          updated_at: optimisticMessage.created_at,
                      }
                    : c
            )
        );
        return true;
    };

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
     * The server does not take the client's word for where the question
     * came from: it checks that the sender is a member of that
     * conversation and works out for itself whether it can read it.
     */
    const routeAssistantQuestion = async (
        prompt: string,
        sourceChatId: string
    ): Promise<boolean> => {
        let assistantChat: Chat;
        try {
            const res = await ApiService.createDirectChat(AI_BOT_USER_ID);
            assistantChat = res.chat;
        } catch (err) {
            alert(
                `❌ The assistant could not be reached: ${err instanceof Error ? err.message : 'Unknown error'}`
            );
            return false;
        }

        // The conversation is opened before the question goes out, so the
        // answer has somewhere to land.
        //
        // The pane is emptied on the way: the reader is leaving one
        // conversation for another, and the messages of the conversation
        // they left have nothing to do with the question they just asked.
        setMessages([]);
        setActiveChatId(assistantChat.id);
        setMobileChatOpen(true);
        // The row of the conversation is not on a loaded page yet — it may be
        // an old conversation whose page was never opened. It is carried
        // alongside the switch so the pane knows what it is showing at once,
        // rather than waiting for a round trip.
        setDetachedChat(assistantChat);
        refreshChats();

        return await sendMessageIntoChat(assistantChat, assistantChat.id, prompt, {
            assistantSourceChatId: sourceChatId,
        });
    };

    /**
     * Send a message from the composer.
     *
     * A question for the assistant is **routed** when the conversation it
     * was asked in is sealed: the server would never see the trigger there,
     * so the question travels to the assistant's own conversation instead.
     */
    const handleSendMessage = async (
        content: string,
        replyToId?: string,
        mediaUrl?: string,
        mediaType: any = 'TEXT',
        mediaMetadata?: any
    ): Promise<boolean> => {
        if (!activeChatId || !currentUser) return false;
        if (!activeChat) return false;

        const plan = planAssistantRoute({
            text: content,
            // A sealed body never reaches the server — not the trigger and
            // not the question — so the trigger cannot fire here.
            bodyWillBeSealed: E2EEService.canSeal(activeChat),
            alreadyWithAssistant: Boolean(activeChat.peer_user?.is_bot),
        });
        if (plan) {
            return await routeAssistantQuestion(plan.prompt, activeChatId);
        }

        return await sendMessageIntoChat(activeChat, activeChatId, content, {
            replyToId,
            replyToMessage: replyToMessage,
            mediaUrl,
            mediaType,
            mediaMetadata,
            disappearingTimerSeconds: currentDisappearingTimer,
        });
    };

    const handleEditSubmit = async (messageId: string, newText: string) => {
        const message = messages.find(m => m.id === messageId && m.chat_id === activeChatId);
        if (!message || !activeChat || !currentUser || activeChat.id !== activeChatId || editingMessage?.id !== messageId) return false;
        if (editingMessage.ciphertext_payload !== message.ciphertext_payload ||
            editingMessage.content_text !== message.content_text) {
            alert('This message changed while you were editing. Copy your draft, then reopen the latest message.');
            return false;
        }
        try {
            const body = message.ciphertext_payload
                ? await E2EEService.sealEdit(message,newText,activeChat,currentUser.id,DeviceService.getCurrentDeviceId())
                : {content_text:newText};
            if (wsClient.sendOwner !== currentUser.id) throw new Error('Reconnect before editing');
            const confirmed = await wsClient.confirmEdit({ message_id: messageId, chat_id: activeChatId, ...body });
            if (!confirmed && currentUserIdRef.current === currentUser.id) {
                alert('Edit unconfirmed. Check the latest message before trying again.');
            }
            return confirmed;
        } catch (err) {
            alert(err instanceof Error ? err.message : 'Edit failed');
            return false;
        }
    };

    /**
     * Delete a message — the caller's own, or (for a moderator) somebody's.
     *
     * The message disappears locally straight away, and the server's
     * `chat:message_deleted` broadcast confirms it. But the server can
     * **refuse** — a plain member asking to remove somebody else's message is
     * refused — and a silent failure would leave the message hidden for
     * good, which reads as "the deletion worked". So the request carries a
     * correlation id, and an `error` frame with that id puts the message back
     * and says why.
     */
    const handleDeleteMessage = (messageId: string) => {
        if (!activeChatId) return;

        const correlationId = `del_${messageId}_${Date.now()}`;
        const removed = messages.find((m) => m.id === messageId);

        wsClient.send(
            'chat:delete_message',
            {
                message_id: messageId,
                chat_id: activeChatId,
            },
            correlationId
        );
        setMessages((prev) => prev.filter((m) => m.id !== messageId));

        const unsubscribe = wsClient.on(
            'error',
            (payload: any, frame: any) => {
                if (frame?.correlation_id !== correlationId) return;
                unsubscribe();
                if (removed) {
                    setMessages((prev) =>
                        prev.some((m) => m.id === messageId)
                            ? prev
                            : [...prev, removed]
                    );
                }
                alert(payload?.message || 'The message could not be removed');
            }
        );
    };

    const handleReact = (messageId: string, emoji: string) => {
        if (!activeChatId) return;
        wsClient.send('chat:react', {
            message_id: messageId,
            chat_id: activeChatId,
            emoji,
        });
    };

    const handlePin = (messageId: string, isPinned: boolean) => {
        if (!activeChatId) return;
        wsClient.send('chat:pin_message', {
            message_id: messageId,
            chat_id: activeChatId,
            is_pinned: isPinned,
        });
    };

    const handleTyping = (isTyping: boolean) => {
        if (!activeChatId) return;
        wsClient.send('chat:typing', {
            chat_id: activeChatId,
            is_typing: isTyping,
        });
    };

    const handleFastSwitchUser = async (userId: string) => {
        wsClient.disconnect();
        setMessages([]);
        setChats([]);
        setChatSearchResults([]);
        setChatSearchQuery('');
        setUnreadTotal(0);
        setChatsHasMore(false);
        setChatsCursor(null);
        loadedChatPagesRef.current = 1;
        seenChatIdsRef.current = new Set();
        setDetachedChat(null);
        setActiveChatId(null);
        try {
            await offlineStorage.clearUserData();
        } catch (e) {
            console.error('Failed to clear offline storage on switch', e);
        }
        const res = await ApiService.demoLogin(userId);
        // New identity: drop cached peer keys and in-memory key material first.
        SignalClientService.invalidatePeerDevices();
        E2EEService.reset();
        CryptoService.reset();
        const deviceId = await resolveDeviceId(res.user.id);
        setCurrentUser(res.user);
        wsClient.connect(res.user.id, deviceId);
    };

    const clearSignedInView = useCallback(async () => {
        wsClient.disconnect();
        // Drop in-memory key material and cached peer keys so nothing survives
        // into the next session. The identity keypair itself is deliberately
        // kept in IndexedDB — see OfflineStorageService.clearUserData().
        E2EEService.reset();
        CryptoService.reset();
        setCurrentUser(null);
        setActiveChatId(null);
        setMessages([]);
        setChats([]);
        setChatSearchResults([]);
        setChatSearchQuery('');
        setUnreadTotal(0);
        setChatsHasMore(false);
        setChatsCursor(null);
        loadedChatPagesRef.current = 1;
        seenChatIdsRef.current = new Set();
        setDetachedChat(null);
        try {
            await offlineStorage.clearUserData();
        } catch (e) {
            console.error('Failed to clear offline storage on logout', e);
        }
        setShowAuthModal(true);
    }, []);

    const handleLogout = async () => {
        await ApiService.logout();
        await clearSignedInView();
    };

    useEffect(() => {
        const unauthorized = () => { void clearSignedInView(); };
        const syncLogout = (event: StorageEvent) => {
            if (event.key === 'auth_token' && !event.newValue && !localStorage.getItem('auth_token')) {
                ApiService.setToken(null, null);
                unauthorized();
            }
        };
        window.addEventListener('auth:unauthorized', unauthorized);
        window.addEventListener('storage', syncLogout);
        return () => {
            window.removeEventListener('auth:unauthorized', unauthorized);
            window.removeEventListener('storage', syncLogout);
        };
    }, [clearSignedInView]);

    const handleToggleBlock = async (targetUserId: string) => {
        const isCurrentlyBlocked = blockedUserIds.has(targetUserId);
        try {
            if (isCurrentlyBlocked) {
                await ApiService.unblockUser(targetUserId);
                setBlockedUserIds((prev) => {
                    const next = new Set(prev);
                    next.delete(targetUserId);
                    return next;
                });
                alert('✅ Contact unblocked successfully.');
            } else {
                await ApiService.blockUser(targetUserId);
                setBlockedUserIds((prev) => {
                    const next = new Set(prev);
                    next.add(targetUserId);
                    return next;
                });
                alert('🚫 Contact blocked. They will not be able to message or call you.');
            }
        } catch (err: any) {
            alert(err.message || 'Failed to update block status');
        }
    };

    const handleToggleMute = async (chatId: string) => {
        const nextMuted = !mutedChatIds.has(chatId);

        try {
            await ApiService.setChatMuted(chatId, nextMuted);
        } catch (err: any) {
            alert(err.message || 'Failed to update mute state');
            return;
        }

        setMutedChatIds((prev) => {
            const next = new Set(prev);
            if (nextMuted) {
                next.add(chatId);
            } else {
                next.delete(chatId);
            }
            return next;
        });

        setChats((prev) =>
            prev.map((chat) => (chat.id === chatId ? { ...chat, is_muted: nextMuted } : chat))
        );

        alert(
            nextMuted
                ? '🔕 Notifications muted for this chat.'
                : '🔔 Notifications unmuted for this chat.'
        );
    };

    const handleClearChat = async (chatId: string) => {
        const confirmed = window.confirm(
            'Clear message history for this conversation?\n\nThis only affects your own view — other participants keep their copy.'
        );

        if (!confirmed) return;

        try {
            await ApiService.clearChat(chatId);
        } catch (err: any) {
            alert(err.message || 'Failed to clear chat history');
            return;
        }

        setMessages([]);

        // Drop the locally cached copy too, otherwise the cleared messages
        // reappear from IndexedDB on the next load.
        try {
            await offlineStorage.clearMessagesForChat(chatId);
        } catch (e) {
            console.error('Failed to clear locally cached messages', e);
        }

        await refreshChats();
        alert('🧹 Conversation history cleared for you.');
    };

    const handleEndCall = async (callDuration = 0) => {
        if (activeCall) {
            const peerName = activeCall.peer.display_name;
            activeCallRef.current = null;
            setActiveCall(null);
            if (callDuration >= 15) {
                try {
                    // Only request AI summary for calls lasting 15+ seconds
                    const summary = await ApiService.getCallSummary(callDuration, peerName);
                    if (summary) {
                        setCallSummaryData(summary);
                    }
                } catch {
                    // Ignore
                }
            } else {
                setCallSummaryData(null);
            }
        } else {
            activeCallRef.current = null;
            setCallSummaryData(null);
        }
    };

    /**
     * Whether the signed-in account may moderate this chat.
     *
     * An owner or an admin of a group or a channel may remove anybody's
     * message. The server sends the viewer's own role with the chat list, so
     * this costs nothing: without it the client would have to fetch the whole
     * member list to find out whether *it* was an administrator.
     *
     * The server checks the role again on every frame, so this only decides
     * whether the button is offered.
     */
    const noteAllowed = currentUser && activeChat && activeChat.id===activeChatId &&
        !currentDisappearingTimer && !activeChat.disappearing_ttl_seconds && !activeChat.peer_user?.is_bot &&
        !(activeChat.peer_user && blockedUserIds.has(activeChat.peer_user.id)) &&
        (activeChat.type==='DIRECT' || activeChat.type==='GROUP' || activeChat.type==='SUPERGROUP');
    const canModerateChat =
        activeChat?.viewer_role === 'OWNER' || activeChat?.viewer_role === 'ADMIN';

    return (
        <div className="flex flex-col h-screen h-[100dvh] w-screen w-[100dvw] text-theme-primary bg-theme-primary overflow-hidden relative selection:bg-[#2f88ff]/30">
            {/* GPU-Accelerated Static Ambient Background */}
            <div className="ambient-glow-mesh" />

            {/* Screenshot Warning Banner */}
            {screenshotAlert && (
                <div className="sticky top-0 z-50 bg-gradient-to-r from-red-600 to-amber-600 px-4 py-2 flex items-center justify-between text-xs font-semibold shadow-xl animate-bounce">
                    <div className="flex items-center space-x-2">
                        <ShieldAlert className="w-4 h-4 text-white" />
                        <span>{screenshotAlert}</span>
                    </div>
                    <button
                        onClick={() => setScreenshotAlert(null)}
                        className="text-white/80 hover:text-white"
                    >
                        Dismiss
                    </button>
                </div>
            )}
            {/* Clean Twine App Header */}
            <header className="h-12 bg-theme-sidebar border-b border-theme px-3 sm:px-4 flex items-center justify-between text-xs select-none flex-shrink-0 sticky top-0 z-30 min-w-0">
                <div className="flex items-center space-x-2 sm:space-x-3 min-w-0 flex-1 mr-2">
                    <TwineGlowingLogo size="sm" />
                    <div className="flex items-center space-x-1 sm:space-x-1.5 min-w-0">
                        <span className="font-extrabold text-sm tracking-tight bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] bg-clip-text text-transparent truncate">
                            Twine
                        </span>
                        <span className="text-[10px] px-1.5 py-0.2 bg-[#ff007f]/15 text-[#ff758c] rounded-full font-mono font-medium hidden sm:inline flex-shrink-0">
                            Couples & Friends
                        </span>
                    </div>

                    <div className="h-4 w-px bg-white/10 mx-1 hidden md:block" />

                    <div className="flex items-center space-x-1.5 min-w-0">
                        <span
                            className={`w-2 h-2 rounded-full flex-shrink-0 ${
                                transportMode === 'CLOUD'
                                    ? 'bg-emerald-400 animate-pulse'
                                    : transportMode === 'MESH'
                                      ? 'bg-purple-400 animate-pulse'
                                      : 'bg-amber-400'
                            }`}
                        />
                        <span className="text-[11px] text-theme-secondary font-medium hidden md:inline">
                            {transportMode === 'CLOUD' ? 'Cloud Connected' : 'Mesh Mode Active'}
                        </span>
                        {currentUser && (
                            <span className="text-xs font-semibold text-theme-primary truncate max-w-[110px] sm:max-w-[140px] hidden xs:inline">
                                • {currentUser.display_name}
                            </span>
                        )}
                    </div>
                </div>

                <div className="flex items-center space-x-1.5 sm:space-x-2 flex-shrink-0">
                    <button
                        onClick={() => setShowMeshRadarModal(true)}
                        className="px-2.5 py-1 rounded-xl bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/30 text-purple-300 text-xs font-semibold flex items-center space-x-1.5 transition-all"
                        title="Open Couple P2P Mesh Radar"
                    >
                        <Compass className="w-3.5 h-3.5 text-purple-400" />
                        <span className="hidden sm:inline">Mesh Radar</span>
                    </button>

                    <button
                        onClick={() => setShowFederationModal(true)}
                        className="px-2.5 py-1 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 text-xs font-semibold flex items-center space-x-1.5 transition-all"
                        title="Matrix / XMPP Bridge"
                    >
                        <Radio className="w-3.5 h-3.5 text-cyan-400" />
                        <span className="hidden sm:inline">Bridge</span>
                    </button>

                    <button
                        onClick={() => setShowSettingsModal(true)}
                        className="p-1.5 rounded-xl text-theme-secondary hover:text-theme-primary hover:bg-theme-hover transition-all"
                        title="Settings & Themes"
                    >
                        <Settings className="w-4 h-4" />
                    </button>
                </div>
            </header>

            {/* Main Layout */}
            <div className="flex flex-1 overflow-hidden relative z-10 min-h-0">
                {currentUser ? (
                    <>
                        <div
                            className={`w-full md:w-80 lg:w-96 xl:w-[380px] flex-shrink-0 h-full flex flex-col min-h-0 ${mobileChatOpen ? 'hidden md:flex' : 'flex'}`}
                        >
                            <ChatList
                                currentUser={currentUser}
                                chats={chatSearchQuery.trim() ? chatSearchResults : chats}
                                activeChatId={activeChatId}
                                onSelectChat={(id) => {
                                    setActiveChatId(id);
                                    setMobileChatOpen(true);
                                }}
                                onNewChat={() => setShowNewChatModal(true)}
                                onNewGroup={() => setShowCreateGroupModal(true)}
                                onOpenSettings={() => setShowSettingsModal(true)}
                                onOpenSearch={() => {
                                    // Global search: no chat scope.
                                    setSearchScopeChatId(null);
                                    setShowGlobalSearchModal(true);
                                }}
                                onSwitchAccount={() => setShowAuthModal(true)}
                                onLogout={handleLogout}
                                onlineUserIds={onlineUserIds}
                                typingUsers={typingUsers}
                                filter={chatFilter}
                                onFilterChange={setChatFilter}
                                search={chatSearchQuery}
                                onSearchChange={setChatSearchQuery}
                                hasMore={chatsHasMore}
                                loadingMore={loadingMoreChats}
                                onLoadMore={() => {
                                    void loadMoreChats();
                                }}
                                searching={chatSearching}
                            />
                        </div>

                        {activeChat ? (
                            <main
                                className={`flex-1 flex flex-col h-full min-h-0 min-w-0 bg-theme-primary relative ${!mobileChatOpen ? 'hidden md:flex' : 'flex'}`}
                            >
                                <ChatHeader
                                    onLiveNote={noteAllowed ? ()=>setNoteOpen(true) : undefined}
                                    chat={activeChat}
                                    isOnline={
                                        activeChat.peer_user
                                            ? onlineUserIds.has(activeChat.peer_user.id)
                                            : false
                                    }
                                    isTyping={typingUsers.has(activeChat.id)}
                                    typingText={typingUsers.get(activeChat.id)}
                                    isBlocked={Boolean(
                                        activeChat.peer_user &&
                                        blockedUserIds.has(activeChat.peer_user.id)
                                    )}
                                    isMuted={mutedChatIds.has(activeChat.id)}
                                    transportMode={transportMode}
                                    disappearingTimer={currentDisappearingTimer}
                                    suggestedTopics={suggestedTopics}
                                    onBackMobile={() => setMobileChatOpen(false)}
                                    onOpenSearch={() => {
                                        // "Search in Conversation": scope the modal to this chat.
                                        setSearchScopeChatId(activeChat.id);
                                        setShowGlobalSearchModal(true);
                                    }}
                                    onOpenMeshRadar={() => setShowMeshRadarModal(true)}
                                    onOpenSafetyNumber={() => setShowSafetyNumberModal(true)}
                                    onOpenDisappearingTimer={() => setShowDisappearingModal(true)}
                                    onOpenScheduled={() => setShowScheduledModal(true)}
                                    onOpenMembers={() => setShowGroupMembersModal(true)}
                                    onOpenAIModeration={() => setShowAIModerationModal(true)}
                                    onOpenCreatePoll={() => setShowCreatePollModal(true)}
                                    onOpenHistoryTransfer={() => setShowHistoryTransferModal(true)}
                                    onOpenChannelDashboard={() =>
                                        setShowChannelDashboardModal(true)
                                    }
                                    onOpenFederationBridge={() => setShowFederationModal(true)}
                                    onToggleBlock={() => {
                                        if (activeChat.peer_user) {
                                            handleToggleBlock(activeChat.peer_user.id);
                                        }
                                    }}
                                    onToggleMute={() => handleToggleMute(activeChat.id)}
                                    onClearChat={() => handleClearChat(activeChat.id)}
                                    onStartCall={(type) => {
                                        if (activeChat.type === 'GROUP' || activeChat.type === 'SUPERGROUP') {
                                            setRoomMode(localRooms ? 'choose' : 'mesh');
                                            setRoomId(activeChat.id);
                                            return;
                                        }
                                        if (activeChat.peer_user) {
                                            if (blockedUserIds.has(activeChat.peer_user.id)) {
                                                alert(
                                                    '❌ Cannot start call with a blocked contact.'
                                                );
                                                return;
                                            }
                                            setCallSummaryData(null);
                                            const newCallId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
                                            const callObj = {
                                                peer: activeChat.peer_user,
                                                type,
                                                callId: newCallId,
                                                isIncoming: false,
                                            };
                                            activeCallRef.current = callObj;
                                            setActiveCall(callObj);
                                        }
                                    }}
                                />

                                {noteAllowed && <LiveNote key={JSON.stringify([currentUser?.id,activeChat.id])}
                                    wire={wsClient} open={noteOpen} close={()=>setNoteOpen(false)}
                                    chatId={activeChat.id} messages={messages}
                                    send={body=>sendMessageIntoChat(activeChat,activeChat.id,body)} />}
                                <MessageArea
                                    messages={messages}
                                    currentUser={currentUser}
                                    pinnedMessage={activeChat.pinned_message}
                                    onReply={(msg) => setReplyToMessage(msg)}
                                    onEdit={(msg) => setEditingMessage(msg)}
                                    onDelete={handleDeleteMessage}
                                    onReact={handleReact}
                                    onPin={handlePin}
                                    onForward={(msg) => setForwardingMessage(msg)}
                                    onOpenThread={(msg) => setThreadParentMessage(msg)}
                                    onLoadOlder={loadOlderMessages}
                                    hasOlder={hasOlderMessages}
                                    loadingOlder={loadingOlderMessages}
                                    canModerate={canModerateChat}
                                />

                                {/* AI Assistant Smart Replies & Summarize Bar */}
                                <AIAssistantBar
                                    key={activeChat.id}
                                    local={localDigest}
                                    chatId={activeChat.id}
                                    smartReplies={smartReplies.replies}
                                    onSelectReply={(replyText) => handleSendMessage(replyText)}
                                    reason={smartReplies.reason}
                                />

                                {activeChat.peer_user &&
                                blockedUserIds.has(activeChat.peer_user.id) ? (
                                    <div className="p-4 bg-[#17212b] border-t border-theme flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-red-300 select-none">
                                        <div className="flex items-center space-x-2">
                                            <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse flex-shrink-0"></span>
                                            <span>
                                                You have blocked this contact. Unblock to send
                                                messages or start calls.
                                            </span>
                                        </div>
                                        <button
                                            onClick={() =>
                                                activeChat.peer_user &&
                                                handleToggleBlock(activeChat.peer_user.id)
                                            }
                                            className="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white font-bold rounded-xl shadow transition-all flex-shrink-0"
                                        >
                                            Unblock Contact
                                        </button>
                                    </div>
                                ) : (
                                    <MessageInput
                                        key={JSON.stringify([currentUser?.id,activeChat.id])}
                                        draftUser={currentUser?.id}
                                        chatId={activeChat.id}
                                        replyToMessage={replyToMessage}
                                        editingMessage={editingMessage}
                                        onClearReply={() => setReplyToMessage(null)}
                                        onClearEdit={() => setEditingMessage(null)}
                                        onSendMessage={handleSendMessage}
                                        onScheduleMessage={(text, scheduledAt, replyToId) => {
                                            if (!activeChat) return;
                                            ApiService.scheduleMessage(activeChat.id, {
                                                content: text,
                                                scheduledAt,
                                                replyToMessageId: replyToId,
                                            })
                                                .then(() => {
                                                    sounds.playSent();
                                                    setShowScheduledModal(true);
                                                })
                                                .catch((err) =>
                                                    console.error('Schedule message failed:', err)
                                                );
                                        }}
                                        onEditSubmit={handleEditSubmit}
                                        onTyping={handleTyping}
                                    />
                                )}
                            </main>
                        ) : (
                            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-theme-primary">
                                <div className="mb-6 flex justify-center">
                                    <TwineGlowingLogo size="xl" />
                                </div>
                                <h3 className="text-2xl font-black text-theme-primary mb-2 bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] bg-clip-text text-transparent">
                                    Welcome to Twine
                                </h3>
                                <p className="text-sm text-theme-secondary max-w-md mb-6 leading-relaxed">
                                    Private real-time messenger built exclusively for couples and
                                    close friends with E2EE, WebRTC audio/video calls, and offline
                                    mesh resilience.
                                </p>
                                <div className="flex space-x-3">
                                    <button
                                        onClick={() => setShowNewChatModal(true)}
                                        className="px-5 py-2.5 bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] text-white font-semibold text-sm rounded-xl shadow-lg shadow-[#2f88ff]/25 hover:opacity-95 transition-all"
                                    >
                                        Start 1:1 Chat
                                    </button>
                                    <button
                                        onClick={() => setShowCreateGroupModal(true)}
                                        className="px-5 py-2.5 bg-theme-sidebar text-theme-primary font-semibold text-sm rounded-xl border border-theme hover:bg-theme-hover transition-all"
                                    >
                                        Create Group / Channel
                                    </button>
                                </div>
                            </div>
                        )}
                    </>
                ) : (
                    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-theme-primary">
                        <div className="mb-6 flex justify-center animate-pulse">
                            <TwineGlowingLogo size="xl" />
                        </div>
                        {bootError ? (
                            <>
                                <h3 className="text-2xl font-black text-white mb-2 bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] bg-clip-text text-transparent">
                                    Connection lost
                                </h3>
                                <p className="text-xs text-[#7f91a4] mb-6 max-w-md leading-relaxed">
                                    {bootError}
                                </p>
                                <button
                                    onClick={() => void restoreSession()}
                                    className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#ff007f] to-[#b829ea] text-white text-xs font-bold shadow-lg shadow-[#ff007f]/30 hover:opacity-95"
                                >
                                    Retry
                                </button>
                            </>
                        ) : (
                            <>
                                <h3 className="text-2xl font-black text-white mb-2 bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] bg-clip-text text-transparent">
                                    Twine Messenger
                                </h3>
                                <p className="text-xs text-[#7f91a4] mb-6">
                                    Private real-time messenger. Please sign in to access your
                                    conversations.
                                </p>
                                <button
                                    onClick={() => setShowAuthModal(true)}
                                    className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#ff007f] to-[#b829ea] text-white text-xs font-bold shadow-lg shadow-[#ff007f]/30 hover:opacity-95"
                                >
                                    Sign In / Select Account
                                </button>
                            </>
                        )}
                    </div>
                )}
            </div>

            {/* Telegram-Style Mobile Bottom Navigation Bar */}
            {currentUser && !mobileChatOpen && (
                <MobileBottomNav
                    activeTab={mobileTab}
                    unreadCount={unreadTotal}
                    onSelectTab={(tab) => setMobileTab(tab)}
                    onOpenMeshRadar={() => setShowMeshRadarModal(true)}
                    onOpenSettings={() => setShowSettingsModal(true)}
                />
            )}

            {/* Modals */}
            {showAuthModal && (
                <AuthModal
                    onSuccess={async (user) => {
                        setShowAuthModal(false);
                        const deviceId = await resolveDeviceId(user.id);
                        setCurrentUser(user);
                        wsClient.connect(user.id, deviceId);

                        if ('Notification' in window && Notification.permission === 'granted') {
                            enablePush(false).catch(console.warn);
                        }
                    }}
                    onClose={currentUser ? () => setShowAuthModal(false) : undefined}
                />
            )}

            {showNewChatModal && (
                <NewChatModal
                    onClose={() => setShowNewChatModal(false)}
                    onSelectUser={async (targetUserId) => {
                        const res = await ApiService.createDirectChat(targetUserId);
                        refreshChats();
                        setActiveChatId(res.chat.id);
                        setMobileChatOpen(true);
                    }}
                />
            )}

            {showCreateGroupModal && (
                <CreateGroupModal
                    onClose={() => setShowCreateGroupModal(false)}
                    onCreated={(groupChat) => {
                        refreshChats();
                        setActiveChatId(groupChat.id);
                        setMobileChatOpen(true);
                    }}
                />
            )}

            {showSettingsModal && currentUser && (
                <SettingsModal
                    currentUser={currentUser}
                    currentTheme={currentTheme}
                    onThemeChange={(theme) => setCurrentTheme(ThemeService.applyTheme(theme).id)}
                    onClose={() => setShowSettingsModal(false)}
                    onProfileUpdated={(updated) => setCurrentUser(updated)}
                    onOpenLinkDevice={() => {
                        setShowSettingsModal(false);
                        setShowMultiDeviceModal(true);
                    }}
                />
            )}

            {roomId && currentUser && roomId === activeChatId && (
                roomMode === 'choose' ? <div className="fixed inset-0 z-[100] grid place-items-center bg-black/70 p-4">
                    <section role="dialog" aria-modal="true" aria-label="Choose group call" className="max-w-sm rounded-2xl bg-slate-900 text-white p-5 grid gap-4">
                        <h2 className="font-bold">Choose a group call</h2>
                        <button className="rounded-lg bg-blue-700 p-3" onClick={()=>setRoomMode('mesh')}>Peer room · up to 8</button>
                        <p>Large rooms use a local server that can access the media. Join with your microphone and camera off.</p>
                        <button className="rounded-lg bg-blue-700 p-3" onClick={()=>setRoomMode('large')}>Local server room · up to 32</button>
                        <button autoFocus onClick={()=>setRoomId(null)}>Cancel</button>
                    </section>
                </div> : roomMode === 'large' ? <React.Suspense fallback={<button className="fixed inset-0 z-[100] bg-black text-white" onClick={()=>setRoomId(null)}>Loading room · Cancel</button>}>
                    <LargeRoom chat={roomId} close={()=>setRoomId(null)}/>
                </React.Suspense> : <GroupRoom chat={roomId} close={()=>setRoomId(null)} />
            )}
            {showGlobalSearchModal && (
                <GlobalSearchModal
                    scopeChatId={searchScopeChatId}
                    loadedMessages={searchScopeChatId === activeChatId ? messages : undefined}
                    loadOlder={searchScopeChatId === activeChatId && hasOlderMessages ? loadOlderMessages : undefined}
                    loadingOlder={loadingOlderMessages}
                    onClose={() => setShowGlobalSearchModal(false)}
                    onSelectResult={(chatId, message) => {
                        setActiveChatId(chatId);
                        setMobileChatOpen(true);
                        if (searchScopeChatId === chatId && activeChatId === chatId) {
                            const match = messages.find(row => row.id === message.id && row.chat_id === chatId &&
                                !row.is_deleted && (!row.expires_at || Date.parse(row.expires_at) > Date.now()));
                            if (match) setThreadParentMessage(match);
                        }
                    }}
                />
            )}

            {showMeshRadarModal && (
                <MeshRadarModal
                    onClose={() => setShowMeshRadarModal(false)}
                    onOpenLoRa={() => {
                        setShowMeshRadarModal(false);
                        setShowLoRaBridgeModal(true);
                    }}
                />
            )}

            {showLoRaBridgeModal && (
                <LoRaBridgeModal
                    onClose={() => setShowLoRaBridgeModal(false)}
                    onBack={() => {
                        setShowLoRaBridgeModal(false);
                        setShowMeshRadarModal(true);
                    }}
                />
            )}

            {showSafetyNumberModal && activeChat?.peer_user && currentUser && (
                <SafetyNumberModal
                    peer={activeChat.peer_user}
                    myUserId={currentUser.id}
                    myDeviceId={currentDeviceId}
                    onClose={() => setShowSafetyNumberModal(false)}
                />
            )}

            {showDisappearingModal && activeChat && (
                <DisappearingTimerModal
                    chatId={activeChat.id}
                    onClose={() => setShowDisappearingModal(false)}
                    onTimerChanged={(newTimer) => setCurrentDisappearingTimer(newTimer)}
                />
            )}

            {showScheduledModal && activeChat && (
                <ScheduledMessagesModal
                    chatId={activeChat.id}
                    onClose={() => setShowScheduledModal(false)}
                />
            )}

{showMultiDeviceModal && (
                  <MultiDeviceLinkModal
                      currentDeviceId={currentDeviceId}
                      onClose={() => setShowMultiDeviceModal(false)}
                      onBack={() => {
                          setShowMultiDeviceModal(false);
                          setShowSettingsModal(true);
                      }}
                  />
              )}

              {showHistoryTransferModal && currentUser && (
                  <HistoryTransferModal
                      currentUser={currentUser}
                      currentDeviceId={currentDeviceId}
                      onClose={() => setShowHistoryTransferModal(false)}
                  />
              )}

            {forwardingMessage && (
                <ForwardMessageModal
                    message={forwardingMessage}
                    userId={currentUser!.id}
                    chats={knownChats}
                    currentChatId={activeChat?.id}
                    onClose={() => setForwardingMessage(null)}
                    onForwarded={(_targets, forwarded) => {
                        const byId = new Map(forwarded.map(message => [message.id, message]));
                        setMessages(previous => {
                            const updated = previous.map(message => byId.get(message.id) ?? message);
                            return [...updated, ...forwarded.filter(message => message.chat_id === activeChatId && !previous.some(m => m.id === message.id))];
                        });
                        setChats(previous => previous.map(chat => chat.last_message && byId.has(chat.last_message.id)
                            ? { ...chat, last_message: byId.get(chat.last_message.id)! } : chat));
                        setForwardingMessage(null);
                    }}
                />
            )}

            {showAIModerationModal && activeChat && (

                <AIModerationModal
                    chatTitle={activeChat.title || 'Group'}
                    onClose={() => setShowAIModerationModal(false)}
                />
            )}

            {showCreatePollModal && activeChat && (
                <CreatePollModal
                    chatId={activeChat.id}
                    onClose={() => setShowCreatePollModal(false)}
                    onPollCreated={(pollMsg) => {
                        setMessages((prev) => [...prev, pollMsg]);
                        offlineStorage.saveMessageLocally(pollMsg);
                    }}
                />
            )}

            {showChannelDashboardModal && activeChat && (
                <ChannelAdminDashboardModal
                    chatId={activeChat.id}
                    channelTitle={activeChat.title || 'Channel'}
                    onClose={() => setShowChannelDashboardModal(false)}
                />
            )}

            {showFederationModal && (
                <FederationBridgeModal onClose={() => setShowFederationModal(false)} />
            )}

            {showGroupMembersModal && activeChat && currentUser && (
                <GroupMembersModal
                    chat={activeChat}
                    currentUserId={currentUser.id}
                    onClose={() => setShowGroupMembersModal(false)}
                    onMembersChanged={(memberCount) => {
                        setChats((prev) =>
                            prev.map((chat) =>
                                chat.id === activeChat.id
                                    ? { ...chat, member_count: memberCount }
                                    : chat
                            )
                        );
                    }}
                    onLeft={() => {
                        // Leaving is not a deletion: the chat stays in the
                        // server's list for the other members, but this account
                        // is no longer in it, so it must disappear here.
                        setChats((prev) => prev.filter((chat) => chat.id !== activeChat.id));
                        setActiveChatId(null);
                        setMessages([]);
                        setMobileChatOpen(false);
                    }}
                />
            )}

            {threadParentMessage && currentUser && (
                <ThreadModal
                    parentMessage={threadParentMessage}
                    currentUser={currentUser}
                    onClose={() => setThreadParentMessage(null)}
                    onSendReply={(replyText, parentId) => handleSendMessage(replyText, parentId)}
                />
            )}

            {callSummaryData && !activeCall && (
                <CallSummaryModal
                    summaryData={callSummaryData}
                    onClose={() => setCallSummaryData(null)}
                />
            )}

            {activeCall && (
                <WebRTCManager
                    peer={activeCall.peer}
                    callType={activeCall.type}
                    isIncoming={activeCall.isIncoming}
                    incomingOffer={activeCall.incomingOffer}
                    callId={activeCall.callId}
                    currentUserId={currentUser?.id}
                    onEndCall={handleEndCall}
                />
            )}
        </div>
    );
}
