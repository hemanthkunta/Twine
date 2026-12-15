import { useEffect, useRef } from 'react';
import {
    Chat,
    Message,
    ReceiptStatus,
    TransportMode,
    UserSummary,
    SmartRepliesAnswer,
} from '../types/index';
import { wsClient } from '../services/ws';
import { NotificationPrefs } from '../services/notificationPrefs';
import { offlineStorage } from '../services/storage';
import { meshService } from '../services/mesh';
import { disappearingService } from '../services/disappearing.service';
import { ApiService } from '../services/api';
import { E2EEService } from '../services/e2ee';
import { DeviceService } from '../services/device';

export interface ActiveCallState {
    peer: UserSummary;
    type: 'voice' | 'video';
    isIncoming?: boolean;
    incomingOffer?: any;
    callId?: string;
}

interface UseRealtimeSubscriptionsParams {
    /** Subscriptions are only attached once a user is signed in. */
    enabled: boolean;
    activeChatRef: React.MutableRefObject<string | null>;
    /** Latest chat list; a group message needs its Chat to find the sender's chain. */
    chatsRef: React.MutableRefObject<Chat[]>;
    historyChanges?: React.MutableRefObject<import('../services/historyChanges').HistoryChanges | null>;
    activeCallRef: React.MutableRefObject<ActiveCallState | null>;
    /** Signed-in user, needed to tell "their" sealed messages from "mine". */
    currentUserIdRef: React.MutableRefObject<string | null>;
    /** Signed-in username, used for @mention detection in notification prefs. */
    currentUsernameRef?: React.MutableRefObject<string | null>;
    setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
    setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
    setSmartReplies: React.Dispatch<React.SetStateAction<SmartRepliesAnswer>>;
    setTypingUsers: React.Dispatch<React.SetStateAction<Map<string, string>>>;
    setOnlineUserIds: React.Dispatch<React.SetStateAction<Set<string>>>;
    setActiveCall: React.Dispatch<React.SetStateAction<ActiveCallState | null>>;
    setCallSummaryData: React.Dispatch<React.SetStateAction<any | null>>;
    setTransportMode: React.Dispatch<React.SetStateAction<TransportMode>>;
    refreshChats: () => void | Promise<void>;
    /**
     * Report that the account badge moved by the given number of messages.
     *
     * The badge counts the unread messages of **every** conversation of the
     * account, so it cannot be computed from the rows in hand. The server
     * answers with the real number on every list read; this keeps it right
     * in between.
     */
    onUnreadDelta?: (delta: number) => void;
    /**
     * Whether the account knows this conversation.
     *
     * The chat list is paged, so a message can arrive for a conversation that
     * is not on the loaded page. The two cases must be told apart: a **new**
     * conversation has to be fetched (the list must show it), while one that
     * sits beyond the loaded window cannot be fetched by a refresh — doing
     * that would be a request per message for nothing.
     */
    isKnownChat?: (chatId: string) => boolean;
}

/**
 * Wires every server -> client WebSocket event into React state.
 *
 * Extracted from App.tsx so the realtime layer can be read (and reasoned about)
 * independently of the layout, and so the subscription set is attached once per
 * signed-in user instead of on every render.
 */
export function useRealtimeSubscriptions({
    enabled,
    activeChatRef,
    chatsRef,
    historyChanges,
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
    isKnownChat,
}: UseRealtimeSubscriptionsParams) {
    // Callers re-create these every render; keep the latest ones in refs so
    // the subscriptions below never need to be torn down and re-attached.
    const refreshChatsRef = useRef(refreshChats);
    // Keep recent deliveries across socket reconnects, scoped to this sign-in.
    const recentMessages = useRef(new Set<string>());
    const tabHistory = useRef<{ storageKey: string; ids: string[] } | null>(null);
    const accountId = currentUserIdRef.current;
    useEffect(() => {
        refreshChatsRef.current = refreshChats;
    });
    const onUnreadDeltaRef = useRef(onUnreadDelta);
    useEffect(() => {
        onUnreadDeltaRef.current = onUnreadDelta;
    });
    const isKnownChatRef = useRef(isKnownChat);
    useEffect(() => {
        isKnownChatRef.current = isKnownChat;
    });

    useEffect(() => {
        const storageKey = 'twine.recentDeliveries.v1.' + accountId;
        // Initial session restore also starts disabled. Clear only a previous
        // active account's history on logout or account switch.
        if (tabHistory.current && (!enabled || tabHistory.current.storageKey !== storageKey)) {
            try { sessionStorage.removeItem(tabHistory.current.storageKey); } catch { /* unavailable */ }
        }
        if (!enabled || !accountId) {
            recentMessages.current.clear();
            tabHistory.current = null;
            return;
        }
        if (tabHistory.current?.storageKey !== storageKey) {
            recentMessages.current.clear();
            let ids: string[] = [];
            try {
                const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
                if (Array.isArray(saved)) ids = saved.slice(-128).filter(id => typeof id === 'string');
            } catch { /* In-memory deduplication still works. */ }
            for (const id of ids) recentMessages.current.add(id);
            tabHistory.current = { storageKey, ids };
        }

        // A. Receive new message (with deduplication)
        const unsubNewMsg = wsClient.on(
            'chat:new_message',
            async (payload: { message: Message; chat_id: string; replay_id?: string }) => {
                const { message, chat_id } = payload;
                // Reserve before the asynchronous open so concurrent copies
                // cannot both play a sound or increment either unread count.
                const owner = currentUserIdRef.current;
                if (!owner || owner !== accountId || !tabHistory.current) return;
                const seen = recentMessages.current;
                const history = tabHistory.current;
                const key = JSON.stringify([chat_id, message.id]);
                if (seen.has(key)) return history.ids.includes(key);
                seen.add(key);
                if (seen.size > 2048) seen.delete(seen.values().next().value!);

                // Open sealed bodies *before* caching, rendering or notifying
                // so an encrypted message never flashes an empty bubble — and
                // so @mention detection sees plaintext, not ciphertext. The
                // message is inbound, so the key belongs to the sender. A
                // group message additionally needs its Chat, to fetch the
                // sender's chain if the distribution arrived after this
                // message did.
                const chat = chatsRef.current.find((c) => c.id === chat_id) ?? null;
                try {
                    await E2EEService.decryptIncoming(
                        message,
                        currentUserIdRef.current ?? '',
                        DeviceService.getCurrentDeviceId(),
                        null,
                        chat
                    );
                } catch (err) {
                    // A body that cannot be opened must not stop the message from
                    // being cached, rendered and acknowledged; the bubble carries a
                    // placeholder instead.
                    console.warn(
                        '[Realtime] failed to open incoming message:',
                        message.id,
                        (err as Error)?.message ?? String(err)
                    );
                }

                if (currentUserIdRef.current !== owner || tabHistory.current !== history) return;
                try {
                    await offlineStorage.saveMessageLocally(message);
                } catch {
                    if (payload.replay_id) {
                        seen.delete(key);
                        return false;
                    }
                    console.warn('Incoming message could not be cached');
                }
                if (currentUserIdRef.current !== owner || tabHistory.current !== history) return false;
                // Per-chat notify mode + global mentions-only toggle decide
                // whether this message makes a sound; the resolved per-chat /
                // global tone is what plays. Reply-to context and the signed-in
                // username feed mention detection.
                if (
                    NotificationPrefs.shouldNotify(
                        chat,
                        message,
                        currentUserIdRef.current,
                        currentUsernameRef?.current
                    )
                ) {
                    NotificationPrefs.playChatSound(chat_id);
                }

                if (activeChatRef.current === chat_id) {
                    historyChanges?.current?.delivered(chat_id,message.id);
                    setMessages((prev) => {
                        if (prev.some((m) => m.id === message.id)) return prev;
                        return [...prev, message];
                    });

                    wsClient.send('chat:read_receipt', {
                        chat_id,
                        message_id: message.id,
                    });

                    // Update smart replies
                    //
                    // The route answers `{ replies, reason }`: the list of
                    // suggestions and the reason the list is what it is. The
                    // reason lets the bar explain an empty list truthfully
                    // instead of guessing why.
                    if (!message.ciphertext_payload) ApiService.getSmartReplies(chat_id)
                        .then((answer) => {
                            if (activeChatRef.current === chat_id) setSmartReplies(answer);
                        })
                        .catch(() => setSmartReplies({ replies: [], reason: 'unknown' }));

                    // Schedule Disappearing Message Self-Destruct if timer is active
                    const timerSeconds = disappearingService.getChatTimer(chat_id);
                    if (timerSeconds > 0) {
                        setTimeout(() => {
                            setMessages((prev) => prev.filter((m) => m.id !== message.id));
                        }, timerSeconds * 1000);
                    }
                }

                // The account badge counts the unread messages of **every**
                // conversation, so a message that is not in the open
                // conversation moves it — whether or not that conversation is
                // among the loaded rows.
                //
                // The account's **own** message does not: the server counts a
                // conversation as unread only for messages from somebody else,
                // and the sender's other devices receive this frame too.
                if (
                    activeChatRef.current !== chat_id &&
                    message.sender_id !== currentUserIdRef.current
                ) {
                    onUnreadDeltaRef.current?.(1);
                }

                setChats((prev) => {
                    const existingIdx = prev.findIndex((c) => c.id === chat_id);
                    if (existingIdx === -1) {
                        // The conversation is not on the loaded page. It may be
                        // a **new** conversation — which the list must show —
                        // or one the current filter excludes, or one that sits
                        // on a page the reader never opened.
                        //
                        // A conversation that receives a message moves to the
                        // top of the list (the server stamps `chats.updated_at`
                        // on every message), so a refresh brings it in. A
                        // conversation this client has already seen does not
                        // need one: the refresh would re-read the same pages
                        // and would not change what is on screen.
                        if (!isKnownChatRef.current?.(chat_id)) {
                            refreshChatsRef.current();
                        }
                        return prev;
                    }
                    const updated = [...prev];
                    const chat = updated[existingIdx];
                    const isCurrentActive = activeChatRef.current === chat_id;

                    updated[existingIdx] = {
                        ...chat,
                        last_message: message,
                        updated_at: message.created_at,
                        unread_count: isCurrentActive ? 0 : (chat.unread_count || 0) + 1,
                    };
                    return updated.sort(
                        (a, b) =>
                            new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
                    );
                });
                // Remember only completed deliveries, never bodies or keys.
                history.ids.push(key);
                if (history.ids.length > 128) history.ids.shift();
                try { sessionStorage.setItem(storageKey, JSON.stringify(history.ids)); } catch { /* unavailable */ }
                return true;
            }
        );

        // B. Message Sent ACK
        const unsubUnconfirmed = wsClient.on('chat:send_unconfirmed', ({temp_id,chat_id}) => {
            const owner = currentUserIdRef.current;
            if (!owner || !temp_id?.startsWith('temp_')) return;
            setMessages(prev => prev.map(m => m.id === temp_id && m.sender_id === owner && m.chat_id === chat_id
                ? {...m,status:'FAILED',isSending:false} : m));
            return offlineStorage.markUnconfirmed(temp_id,owner,chat_id);
        });
        const unsubMsgAck = wsClient.on('chat:message_ack', (payload) => {
            historyChanges?.current?.delivered(payload.chat_id,payload.message_id);
            void offlineStorage.acknowledgeMessage(payload.temp_id, payload.message_id, payload.status ?? 'SENT', payload.created_at);
            setMessages((prev) => {
                if (prev.some(m => m.id === payload.message_id)) {
                    return prev.filter(m => m.id !== payload.temp_id);
                }
                return prev.map((m) =>
                    m.id === payload.temp_id
                        ? {
                              ...m,
                              id: payload.message_id,
                              status: payload.status ?? 'SENT',
                              isSending: false,
                              created_at: payload.created_at,
                          }
                        : m
                );
            });
            setChats(prev => prev.map(chat => chat.last_message && chat.last_message.id === payload.temp_id ? {
                ...chat, last_message: { ...chat.last_message, id: payload.message_id,
                    status: payload.status ?? 'SENT', isSending: false, created_at: payload.created_at },
            } : chat));
        });

        // C. Message Edited
        const unsubMsgEdited = wsClient.on(
            'chat:message_edited',
            async (payload: { message: Message; chat_id: string }) => {
                const owner = currentUserIdRef.current;
                if (!owner) return;
                const chat = chatsRef.current.find(c => c.id === payload.chat_id);
                await E2EEService.decryptIncoming(payload.message, owner, DeviceService.getCurrentDeviceId(),
                    chat?.peer_user?.id, chat);
                if (owner !== currentUserIdRef.current) return;
                historyChanges?.current?.edited(payload.message);
                setChats(prev => prev.map(c => c.last_message?.id === payload.message.id
                    ? {...c,last_message:payload.message} : c));
                setMessages((prev) =>
                    prev.map((m) => (m.id === payload.message.id ? payload.message : m))
                );
                offlineStorage.saveMessageLocally(payload.message);
            }
        );
        // D. Message Deleted

        const unsubMsgDeleted = wsClient.on(
            'chat:message_deleted',
            (payload: { message_id: string; chat_id: string }) => {
                historyChanges?.current?.deleted(payload.chat_id,payload.message_id);
                setMessages((prev) => prev.filter((m) => m.id !== payload.message_id));

                // The chat-list preview is the chat's **last message**. When the
                // removed message *was* that preview, the sidebar would keep
                // showing its text — for a moderator's removal that means the
                // content the moderator just deleted is still readable in the
                // list. The message before it is not known here (the list is
                // server-paged and the conversation may not even be open), so
                // the list is refetched instead of guessed. The server's
                // preview query already skips deleted rows.
                const chat = chatsRef.current.find((c) => c.id === payload.chat_id);
                if (chat?.last_message?.id === payload.message_id) {
                    setChats((prev) =>
                        prev.map((c) =>
                            c.id === payload.chat_id && c.last_message?.id === payload.message_id
                                ? { ...c, last_message: undefined }
                                : c
                        )
                    );
                    void refreshChatsRef.current();
                }
            }
        );

        // D2. Chat Updated (e.g. disappearing timer changed by any member,
        //     or the member list of a group changed by an admin).
        //
        // The backend sends the whole member list when the administration
        // routes run (`broadcastMembersUpdated`), so the count in the chat
        // list can be kept in step without refetching every chat.
        const unsubChatUpdated = wsClient.on(
            'chat:updated',
            (payload: {
                chat_id: string;
                disappearing_ttl_seconds?: number;
                members?: Array<{ user_id: string }>;
            }) => {
                const hasTtl = typeof payload.disappearing_ttl_seconds === 'number';
                const members = Array.isArray(payload.members) ? payload.members : null;
                if (!hasTtl && !members) return;
                setChats((prev) =>
                    prev.map((c) => {
                        if (c.id !== payload.chat_id) return c;
                        return {
                            ...c,
                            ...(hasTtl
                                ? { disappearing_ttl_seconds: payload.disappearing_ttl_seconds }
                                : {}),
                            ...(members ? { member_count: members.length } : {}),
                        };
                    })
                );
            }
        );

        // D3. Chat Removed — the account is no longer in this chat.
        //
        // A removed member used to keep a conversation in the chat list that
        // they could no longer open; the backend now tells the account
        // directly, on every device it has open.
        const unsubChatRemoved = wsClient.on(
            'chat:removed',
            (payload: { chat_id: string; reason?: 'removed' | 'left' }) => {
                if (!payload?.chat_id) return;
                setChats((prev) => prev.filter((c) => c.id !== payload.chat_id));
                // The open conversation is gone too, if it was the one that was
                // lost: its messages belong to a chat this account is not in.
                if (activeChatRef.current === payload.chat_id) {
                    setMessages([]);
                }
            }
        );

        // E. Reaction Updated
        const unsubReaction = wsClient.on(
            'chat:reaction_updated',
            (payload: {
                message_id: string;
                chat_id: string;
                reactions: Record<string, string[]>;
            }) => {
                setMessages((prev) =>
                    prev.map((m) =>
                        m.id === payload.message_id ? { ...m, reactions: payload.reactions } : m
                    )
                );
            }
        );

        // F. Pinned Message
        const unsubPin = wsClient.on(
            'chat:message_pinned',
            (payload: { chat_id: string; pinned_message: Message | null }) => {
                setChats((prev) =>
                    prev.map((c) =>
                        c.id === payload.chat_id
                            ? { ...c, pinned_message: payload.pinned_message || undefined }
                            : c
                    )
                );
            }
        );

        // G. Typing indicator
        const typists = new Map<string, Map<string, { name: string; expires: number }>>();
        const publishTyping = () => setTypingUsers(new Map(
            [...typists].filter(([, users]) => users.size > 0)
                .map(([chatId, users]) => [chatId, [...users.values()].map(u => u.name).join(', ')])
        ));
        const unsubTyping = wsClient.on('chat:user_typing', (payload) => {
            const { chat_id, user_id, display_name, is_typing } = payload;
            if (!user_id || user_id === currentUserIdRef.current) return;
            const users = typists.get(chat_id) ?? new Map();
            if (is_typing) users.set(user_id, { name: display_name, expires: Date.now() + 6000 });
            else users.delete(user_id);
            typists.set(chat_id, users);
            publishTyping();
        });
        const typingExpiry = setInterval(() => {
            let changed = false;
            for (const [chatId, users] of typists) {
                for (const [userId, entry] of users) {
                    if (entry.expires <= Date.now()) { users.delete(userId); changed = true; }
                }
                if (!users.size) typists.delete(chatId);
            }
            if (changed) publishTyping();
        }, 1000);

        // H. Receipt updates
        const unsubReceipt = wsClient.on(
            'chat:receipt_update',
            (payload: { message_id: string; status: ReceiptStatus; chat_id?: string; replay_id?: string }) => {
                const { message_id, status, chat_id } = payload;
                if (!accountId || accountId !== currentUserIdRef.current) return false;

                // Update the visible message immediately.
                setMessages((prev) => {
                    let changed = false;

                    const next = prev.map((message) => {
                        if (message.id !== message_id) {
                            return message;
                        }

                        // Never downgrade a READ message.
                        if (message.status === 'READ' && status !== 'READ') {
                            return message;
                        }

                        // READ is the highest receipt state.
                        if (message.status === 'DELIVERED' && status === 'SENT') {
                            return message;
                        }

                        changed = true;

                        return {
                            ...message,
                            status,
                        };
                    });

                    return changed ? next : prev;
                });

                // Keep the chat-list preview synchronized too.
                setChats((prev) =>
                    prev.map((chat) => {
                        if (chat.last_message?.id !== message_id) {
                            return chat;
                        }

                        const currentStatus = chat.last_message.status;

                        // Never downgrade READ -> DELIVERED/SENT.
                        if (currentStatus === 'READ' && status !== 'READ') {
                            return chat;
                        }
                        if (currentStatus === 'DELIVERED' && status === 'SENT') return chat;

                        return {
                            ...chat,
                            last_message: {
                                ...chat.last_message,
                                status,
                            },
                        };
                    })
                );
                return !!payload.replay_id && !!message_id && !!chat_id && status === 'DELIVERED';
            }
        );

        // I. Peer Presence updates
        const unsubPresence = wsClient.on('presence:update', (payload) => {
            const { user_id, is_online } = payload;
            if (!is_online) {
                for (const users of typists.values()) users.delete(user_id);
                publishTyping();
            }
            setOnlineUserIds((prev) => {
                const next = new Set(prev);
                if (is_online) next.add(user_id);
                else next.delete(user_id);
                return next;
            });
        });

        // J. WebRTC Incoming Call
        const unsubCall = wsClient.on('webrtc:incoming_call', (payload) => {
            console.log(
                '📞 Received incoming WebRTC call from:',
                payload.caller?.display_name,
                payload
            );
            if (activeCallRef.current) {
                // If this is a duplicate delivery for the same call or same caller, ignore safely without hanging up
                if (
                    activeCallRef.current.callId === payload.call_id ||
                    activeCallRef.current.peer?.id === payload.caller_id
                ) {
                    console.log(
                        '[WebRTC] Duplicate/redundant incoming_call event received for active call with peer:',
                        payload.caller_id
                    );
                    return;
                }
                console.warn(
                    '[WebRTC] User is currently on another call with a different peer. Replying with busy.'
                );
                wsClient.send('webrtc:hangup', {
                    call_id: payload.call_id,
                    target_user_id: payload.caller_id,
                    reason: 'busy',
                });
                return;
            }
            // Clear any stale previous call summary
            setCallSummaryData(null);
            const callObj = {
                peer: payload.caller,
                type: payload.call_type,
                isIncoming: true,
                incomingOffer: payload.offer,
                callId: payload.call_id,
            };
            activeCallRef.current = callObj;
            setActiveCall(callObj);
        });

        // J2. WebRTC Call Ended (Global Fallback Cleanup)
        const unsubCallEnded = wsClient.on('webrtc:call_ended', (payload) => {
            console.log('📴 [App] WebRTC call ended event received:', payload);

            const active = activeCallRef.current;
            if (!active) return;

            const matchesCallId = !payload?.call_id || payload.call_id === active.callId;

            const matchesPeer = !payload?.user_id || payload.user_id === active.peer?.id;

            if (!matchesCallId && !matchesPeer) {
                return;
            }

            // Do NOT immediately setActiveCall(null) here.
            //
            // WebRTCManager owns media/peer-connection cleanup.
            // It will call onEndCall() after cleanup is complete.
            console.log('[App] Matching call-ended event. Waiting for WebRTCManager cleanup.');
        });

        // K. Auth Ack
        const unsubAuthAck = () => {
            setTransportMode('CLOUD');
            refreshChatsRef.current();
            meshService.flushOutbox();
        };
        const unsubAuth = wsClient.on('auth:ack', unsubAuthAck);

        // L. Chat Created (this user was added to a group/channel by someone
        //    else). The server only persists membership, so without this the
        //    chat would stay invisible until the next full reload.
        const unsubChatCreated = wsClient.on('chat:created', () => {
            refreshChatsRef.current();
        });

        return () => {
            unsubNewMsg();
            unsubMsgAck();
            unsubUnconfirmed();
            unsubMsgEdited();
            unsubMsgDeleted();
            unsubChatUpdated();
            unsubChatRemoved();
            unsubReaction();
            unsubPin();
            unsubTyping();
            clearInterval(typingExpiry);
            setTypingUsers(new Map());
            unsubReceipt();
            unsubPresence();
            unsubCall();
            unsubCallEnded();
            unsubAuth();
            unsubChatCreated();
        };
    }, [
        enabled,
        accountId,
        activeChatRef,
        activeCallRef,
        setMessages,
        setChats,
        setSmartReplies,
        setTypingUsers,
        setOnlineUserIds,
        setActiveCall,
        setCallSummaryData,
        setTransportMode,
        currentUserIdRef,
        currentUsernameRef,
    ]);
}
