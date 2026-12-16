import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  View,
  FlatList,
  ScrollView,
  Text,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
} from 'react-native';
import { Chat, Message, Poll, SmartReplyReason } from '../types';
import { useApp } from '../context/AppContext';
import { createReadBatch } from '../services/readReceipts';
import MessageBubble from '../components/MessageBubble';
import MessageInput from '../components/MessageInput';
import LiveNote from '../components/LiveNote';
import TypingIndicator from '../components/TypingIndicator';
import UserAvatar from '../components/UserAvatar';
import SafetyNumberModal from '../components/SafetyNumberModal';
import PollComposer from '../components/PollComposer';
import ScheduleMessageSheet from '../components/ScheduleMessageSheet';
import ScheduledMessagesSheet from '../components/ScheduledMessagesSheet';
import ForwardPickerModal from '../components/ForwardPickerModal';
import ThreadView from '../components/ThreadView';
import GroupMembersSheet from '../components/GroupMembersSheet';
import ChatSettingsSheet from '../components/ChatSettingsSheet';
import SearchScreen from '../components/SearchScreen';
import BlockContactSheet from '../components/BlockContactSheet';
import AIAssistantBar from '../components/AIAssistantBar';
import AISummarySheet from '../components/AISummarySheet';
import { deviceDigest } from '../services/deviceDigest';
import AIModerationSheet from '../components/AIModerationSheet';
import AITranslateSheet from '../components/AITranslateSheet';
import AITopicBar from '../components/AITopicBar';
import ChannelAnalyticsSheet from '../components/ChannelAnalyticsSheet';
import FederationSheet from '../components/FederationSheet';
import LoadFailureNotice from '../components/LoadFailureNotice';
import CallUnavailableNotice from '../components/CallUnavailableNotice';
import { CallsService } from '../services/calls.service';
import { CallContext, RoomContext } from '../components/NativeCalls';
import { decideScroll, isFollowing } from '../services/conversationScroll';
import { E2EEService } from '../services/e2ee';
import OfflineStorageService from '../services/offlineStorage';
import AIService from '../services/ai.service';
import { planAssistantRoute } from '../services/assistantChannel';

interface Props {
  chat: Chat;
  onBack: () => void;
  /**
   * Open a conversation.
   *
   * The phone's screens are a flat stack owned by the navigator, so a screen
   * that wants to take the reader somewhere else asks for it. The assistant's
   * conversation is where a routed question is answered, so the conversation
   * screen asks the navigator to open it.
   */
  onOpenAssistantChat?: (chat: Chat) => void;
}

/** The chat kinds that have a member list and an administration behind it. */
function isGroupLike(chat: Chat): boolean {
  return chat.type === 'GROUP' || chat.type === 'SUPERGROUP' || chat.type === 'CHANNEL';
}

export default function ChatScreen({ chat, onBack, onOpenAssistantChat }: Props) {
  const {
    state,
    dispatch,
    loadMessages,
    loadOlderMessages,
    hasOlderMessages,
    loadingOlderMessages,
    sendMessage,
    routeAssistantQuestion,
    sendMediaMessage,
    sendVoiceNote,
    sendTyping, ws,
    markRead,
    clearE2eeError,
    clearSendError,
    clearWsError,
    reactToMessage,
    editMessage,
    deleteMessage,
    pinMessage,
    blockUser,
  } = useApp();
  const flatRef = useRef<FlatList>(null);
  /**
   * Where the viewport was before an older page was fetched, so the view can
   * be put back where the reader left it once the page is prepended.
   */
  const olderAnchorRef = useRef<{ offset: number; height: number } | null>(null);
  /** Set while an older page is on its way, so the list is not yanked to the end. */
  const prependingOlderRef = useRef(false);
  /** True while an older page is being fetched. A ref, not the context flag. */
  const loadingOlderRef = useRef(false);
  /**
   * Is the reader following the conversation (at the newest message)?
   *
   * The list only pulls itself to the newest message when the reader is
   * **there**. A reader who has scrolled up to read the history must not be
   * yanked back by something that changes the content around them — an
   * older page being prepended, the "Load older messages" button
   * disappearing when the oldest page is reached, a picture finishing its
   * load.
   */
  const followingRef = useRef(true);
  const [showSafetyNumber, setShowSafetyNumber] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showPollComposer, setShowPollComposer] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showScheduled, setShowScheduled] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [forwardTarget, setForwardTarget] = useState<Message | null>(null);
  const [threadParent, setThreadParent] = useState<Message | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [showBlockContact, setShowBlockContact] = useState(false);
  /** The quick replies the server suggested for this conversation. */
  const [smartReplies, setSmartReplies] = useState<string[]>([]);
  /**
   * Why the server sent no suggestions.
   *
   * The reason comes from the server: only the server knows which messages it
   * can read, and the phone's own encryption flag is a fact about the send
   * path, not about the conversation's contents.
   */
  const [smartRepliesReason, setSmartRepliesReason] = useState<SmartReplyReason>('unknown');
  /** The quick replies are on their way. */
  const [loadingReplies, setLoadingReplies] = useState(false);
  /** The conversation summary sheet. */
  const [showSummary, setShowSummary] = useState(false);
  /** The content-moderation sheet. */
  const [showModeration, setShowModeration] = useState(false);
  /** The message whose text the translate sheet is for. */
  const [translateTarget, setTranslateTarget] = useState<Message | null>(null);
  /** The channel analytics dashboard. */
  const [showAnalytics, setShowAnalytics] = useState(false);
  /** The federation bridge status sheet. */
  const [showFederation, setShowFederation] = useState(false);
  /** Explain the missing native capability in Expo Go. */
  const [showCallNotice, setShowCallNotice] = useState(false);
  /**
   * Text the parent pushes into the composer.
   *
   * The `nonce` makes it a command: the same words twice are inserted twice.
   * The `mode` says what the insertion means — a whole message replaces the
   * composer, a fragment (a topic tag) is appended to it.
   */
  const [composerInsert, setComposerInsert] = useState<{
    value: string;
    nonce: number;
    mode: 'replace' | 'append';
  } | null>(null);
  /** The conversation the quick replies were fetched for. */
  const repliesChatRef = useRef<string | null>(null);
  /** The incoming message the quick replies were last fetched for. */
  const repliesForMessageRef = useRef<string | null>(null);

  const messages = state.messages[chat.id] || [];
  /**
   * Why the history could not be loaded — null when it could.
   *
   * A failed load is not an empty conversation: the screen says what
   * happened instead of claiming there is nothing here.
   */
  const messageFailure = state.messageErrors[chat.id] ?? null;
  const typingUsers = state.typingUsers[chat.id] || [];
  const isOnline = chat.type === 'DIRECT' ? chat.peer_user?.is_online : undefined;
  const currentUserId = state.user?.id ?? '';
  const deviceId = state.e2eeDeviceId;
  /**
   * A safety number identifies a link between two *devices*, so the modal is
   * only available where that link exists: a direct chat with a peer that has
   * published an identity key. Groups use sender keys instead and have no
   * per-peer safety number.
   */
  const canVerifySafetyNumber =
    chat.type === 'DIRECT' &&
    !chat.is_saved_messages &&
    Boolean(chat.peer_user?.id) &&
    !chat.peer_user?.is_bot &&
    state.e2eeDeviceId > 0;
  /**
   * The browser gates the send path on what it can *seal*, not on the
   * server's flag — the phone does the same, so both clients encrypt the
   * same chats.
   */
  const encrypted = E2EEService.canSeal(chat);
  const digest = React.useMemo(() => encrypted && messages.some(row => row.ciphertext_payload)
    ? deviceDigest(messages, chat.id, currentUserId) : undefined,
    [encrypted, messages, chat.id, currentUserId]);
  const useDeviceReplies = !!digest;

  /**
   * Whether the signed-in account may moderate this chat.
   *
   * The owner or an admin of a group or a channel may remove anybody's
   * message. The server sends the viewer's own role with the chat list, so
   * this costs nothing: without it the phone would have to fetch the whole
   * member list to find out whether *it* was an administrator.
   *
   * The server checks the role again on every frame, so this only decides
   * whether the action is offered.
   */
  const canModerate =
    chat.viewer_role === 'OWNER' || chat.viewer_role === 'ADMIN';

  const dial = React.useContext(CallContext);
  const joinRoom = React.useContext(RoomContext);
  const callCapability = CallsService.capability({ nativeModuleAvailable: Boolean(dial) });

  const title =
    chat.type === 'DIRECT'
      ? chat.peer_user?.display_name || chat.peer_user?.username || 'Unknown'
      : chat.title || 'Group';
  const avatarName =
    chat.type === 'DIRECT'
      ? chat.peer_user?.display_name || chat.peer_user?.username || '?'
      : chat.title || 'G';
  const avatarUrl =
    chat.type === 'DIRECT' ? chat.peer_user?.avatar_url : chat.avatar_url;

  useEffect(() => {
    const update = (status: string) => {
      dispatch({ type: 'SET_ACTIVE_CHAT', chatId: status === 'active' ? chat.id : null });
    };
    update(AppState.currentState);
    const subscription = AppState.addEventListener('change', update);
    return () => {
      subscription.remove();
      dispatch({ type: 'SET_ACTIVE_CHAT', chatId: null });
    };
  }, [chat.id, dispatch]);

  useEffect(() => {
    loadMessages(chat.id);
  }, [chat.id, loadMessages]);

  const latestIncoming = state.lastIncomingMessageId?.[chat.id];
  const readBatch = useRef<ReturnType<typeof createReadBatch> | null>(null);
  useEffect(() => {
    if (state.activeChatId !== chat.id) return;
    const batch = createReadBatch(async () => {
      if (AppState.currentState === 'active') await markRead(chat.id);
    });
    readBatch.current = batch;
    return () => {
      batch.close();
      readBatch.current = null;
    };
  }, [chat.id, state.activeChatId, markRead]);

  useEffect(() => {
    if (AppState.currentState === 'active') readBatch.current?.request();
  }, [chat.id, state.activeChatId, latestIncoming, markRead]);

  /**
   * The quick replies for this conversation.
   *
   * The server answers them from the messages it can **read**. In an
   * encrypted conversation that is none of them, and the server says so by
   * answering with an empty list — the bar then shows "nothing to suggest"
   * rather than a made-up reply. The browser has the same rule.
   *
   * The list is fetched when the conversation is opened **and** again when a
   * message arrives in it: the suggestions answer the newest message, so a
   * bar that was computed for the previous one would offer a reply to
   * something the peer has already moved past. The browser refetches on the
   * same event (`client/src/hooks/useRealtimeSubscriptions.ts`).
   */
  const fetchSmartReplies = useCallback(
    (conversationId: string) => {
      if (useDeviceReplies) return;
      let cancelled = false;
      setLoadingReplies(true);

      AIService.getSmartReplies(conversationId)
        .then((answer) => {
          if (cancelled) return;
          setSmartReplies(answer.replies);
          setSmartRepliesReason(answer.reason);
        })
        .catch(() => {
          // The suggestions are a convenience: a failure empties the bar and
          // leaves the conversation alone. The reason is unknown, so the bar
          // claims nothing about why it is empty.
          if (cancelled) return;
          setSmartReplies([]);
          setSmartRepliesReason('unknown');
        })
        .finally(() => {
          if (!cancelled) setLoadingReplies(false);
        });

      return () => {
        cancelled = true;
      };
    },
    [useDeviceReplies],
  );

  useEffect(() => {
    if (repliesChatRef.current === chat.id && useDeviceReplies) return;
    repliesChatRef.current = chat.id;
    setSmartReplies([]);
    setSmartRepliesReason('unknown');
    return fetchSmartReplies(chat.id);
  }, [chat.id, fetchSmartReplies, useDeviceReplies]);

  /**
   * A message arrived: the suggestions have to answer **it**.
   *
   * The signal is the incoming message itself, not the length of the list:
   * the phone's own sends do not change the answer (the server answers
   * "nothing" when the newest message is the user's own, and emptying the
   * bar would throw away the suggestions the user has not read yet), and the
   * history arriving after the conversation was opened is not a new message
   * either.
   */
  useEffect(() => {
    const incomingId = state.lastIncomingMessageId?.[chat.id] ?? null;
    if (incomingId === null) return;
    if (repliesForMessageRef.current === incomingId) return;
    repliesForMessageRef.current = incomingId;
    return fetchSmartReplies(chat.id);
  }, [chat.id, state.lastIncomingMessageId, fetchSmartReplies]);

  /** The current scroll offset, so the viewport can be restored after a prepend. */
  const scrollOffsetRef = useRef(0);
  /** The height of the list content, so the growth can be measured. */
  const contentHeightRef = useRef(0);

  /**
   * Ask for the page of history before the one on screen.
   *
   * The scroll position is remembered first: prepending older messages makes
   * the list taller, and without an anchor the reader would be thrown to the
   * newest message — which is exactly the one they were reading a moment ago.
   */
  const requestOlder = useCallback(async () => {
    if (!hasOlderMessages(chat.id)) return;
    // The guard is a ref, not the context flag: the context only learns that
    // a page is on its way after it re-renders, and two taps in the same tick
    // would both slip through.
    if (loadingOlderRef.current || loadingOlderMessages(chat.id)) return;

    loadingOlderRef.current = true;
    olderAnchorRef.current = {
      offset: scrollOffsetRef.current,
      height: contentHeightRef.current,
    };
    prependingOlderRef.current = true;
    try {
      await loadOlderMessages(chat.id);
    } finally {
      loadingOlderRef.current = false;
    }
  }, [chat.id, hasOlderMessages, loadingOlderMessages, loadOlderMessages]);

  /**
   * Route a question to the assistant's own conversation.
   *
   * The question leaves the sealed conversation entirely: it is sent into
   * the assistant's conversation, which the server can read, and the reader
   * is taken there to read the answer.
   */
  const askAssistant = async (prompt: string): Promise<boolean> => {
    const assistantChat = await routeAssistantQuestion(chat.id, prompt);
    if (!assistantChat) return false;
    onOpenAssistantChat?.(assistantChat);
    return true;
  };

  const handleSend = async (text: string, replyToId?: string) => {
    /**
     * A question for the assistant is **routed** when the conversation it
     * was asked in is sealed: the server would never see the trigger there,
     * so the question travels to the assistant's own conversation instead.
     */
    const plan = planAssistantRoute({
      text,
      // A sealed body never reaches the server — not the trigger and not
      // the question — so the trigger cannot fire here.
      bodyWillBeSealed: encrypted,
      alreadyWithAssistant: Boolean(chat.peer_user?.is_bot),
    });
    if (plan) {
      return askAssistant(plan.prompt);
    }
    return sendMessage(chat.id, text, replyToId);
  };

  /**
   * Put a suggestion in the composer — the user reads it before it goes out.
   *
   * The browser sends a quick reply straight away. The phone puts it in the
   * composer instead: a suggestion the user never read is not theirs to
   * send, and a sealed conversation is the wrong place for a message nobody
   * looked at.
   *
   * The `mode` says whether the suggestion is a whole message (a quick reply
   * — it replaces what is in the composer) or a fragment (a topic tag — it is
   * appended to the sentence the user is writing).
   */
  const insertInComposer = (
    value: string,
    mode: 'replace' | 'append' = 'replace',
  ) => {
    setComposerInsert((previous) => ({
      value,
      nonce: (previous?.nonce ?? 0) + 1,
      mode,
    }));
  };

  /**
   * The AI copilot trigger.
   *
   * The trigger lives in the **plaintext** of the message: the assistant
   * reads what the server can see, so it cannot answer in a conversation the
   * server never sees.
   *
   * In a conversation the server can read, the trigger simply goes into the
   * composer and the assistant answers there. In a **sealed** conversation
   * the server would never see the trigger at all, so the question is
   * **routed** to the assistant's own conversation instead: the sealed
   * conversation never receives the plaintext — not even the question — and
   * the assistant answers there, saying that it cannot read the
   * conversation the question came from.
   */
  const handleAskAI = () => {
    if (!encrypted) {
      insertInComposer('🤖 @ai summarize this thread');
      return;
    }
    void askAssistant('summarize this thread');
  };

  /** A reply is an ordinary message that points at its parent. */
  const handleReply = (msg: Message) => {
    setReplyTo(msg);
  };

  const handleReact = (msg: Message, emoji: string) => {
    reactToMessage(chat.id, msg.id, emoji);
  };

  const handleEdit = (msg: Message, content: string) => {
    return editMessage(chat.id, msg.id, content);
  };

  const handleDelete = (msg: Message) => {
    deleteMessage(chat.id, msg.id);
  };

  const handlePin = (msg: Message, isPinned: boolean) => {
    pinMessage(chat.id, msg.id, isPinned);
  };

  /**
   * The poll's tallies changed — keep the bubble's copy in step.
   *
   * The server owns the counts; the card asks it and hands the answer back,
   * so the phone never counts a vote itself.
   */
  const handlePollUpdated = (msg: Message, poll: Poll) => {
    dispatch({
      type: 'UPDATE_MESSAGE',
      chatId: chat.id,
      messageId: msg.id,
      updates: { poll },
    });
  };

  /**
   * The server created the poll — put it in the conversation.
   *
   * The browser does the same: the poll route creates the message but does
   * not broadcast it, so the creator shows it right away.
   */
  const handlePollCreated = (message: Message) => {
    dispatch({ type: 'ADD_MESSAGE', chatId: chat.id, message });
    void OfflineStorageService.saveMessageLocally(currentUserId, message);
  };

  /** The thread's reply is an ordinary message with `reply_to_id` set. */
  const handleThreadReply = async (payload: {
    replyToId: string;
    content: string;
  }) => {
    await sendMessage(chat.id, payload.content, payload.replyToId);
  };

  if (showSearch) {
    return (
      <View style={styles.container}>
        <View style={styles.searchHeader}>
          <TouchableOpacity
            onPress={() => setShowSearch(false)}
            style={styles.backBtn}
            testID="close-search"
            accessibilityLabel="Close search">
            <Text style={styles.backIcon}>←</Text>
          </TouchableOpacity>
        </View>
        <SearchScreen
          key={JSON.stringify([chat.id,state.user?.id,encrypted])}
          deviceSearch={encrypted ? {userId:state.user?.id ?? '', opened:messages} : undefined}
          scopeChatId={chat.id}
          onSelectResult={(message) => {
            if (message.chat_id !== chat.id) return;
            setShowSearch(false);
            setThreadParent(message);
          }}
        />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.container} behavior="padding" testID="chat-keyboard">
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back to chats">
          <Text style={styles.backIcon}>←</Text>
        </TouchableOpacity>
        <UserAvatar
          uri={avatarUrl}
          name={avatarName}
          size={36}
          isOnline={isOnline}
          showStatus={!chat.peer_user?.is_bot}
        />
        <View style={styles.headerInfo}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {title}
          </Text>
          {chat.peer_user?.is_bot ? (
            <Text style={[styles.statusText, { color: '#aabed1' }]}>Bot can read messages</Text>
          ) : typingUsers.length > 0 ? (
            <Text style={styles.typingText} numberOfLines={1}>
              {typingUsers.map((u) => u.display_name).join(', ')} typing...
            </Text>
          ) : isOnline !== undefined ? (
            <Text style={[styles.statusText, { color: isOnline ? '#31C48D' : '#7E93A0' }]}>
              {isOnline ? 'online' : 'offline'}
            </Text>
          ) : null}
        </View>
      </View>
      <ScrollView horizontal keyboardShouldPersistTaps="handled" style={styles.actions} contentContainerStyle={styles.actionRow}>
        {joinRoom && (chat.type === 'GROUP' || chat.type === 'SUPERGROUP') && (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Join group video call"
            style={styles.headerBtn} onPress={() => joinRoom(chat.id)}>
            <Text style={styles.headerIcon}>Group call</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          onPress={() => setShowSearch(true)}
          style={styles.headerBtn}
          accessibilityRole="button"
          accessibilityLabel="Search this conversation"
          testID="open-chat-search">
          <Text style={styles.headerIcon}>Search</Text>
        </TouchableOpacity>
        {currentUserId && !chat.peer_user?.is_bot && !chat.disappearing_ttl_seconds &&
          chat.type !== 'CHANNEL' && state.chats?.some(row=>row.id===chat.id && !row.disappearing_ttl_seconds) &&
          <LiveNote key={JSON.stringify([currentUserId,chat.id])} chatId={chat.id}
            messages={messages} sendMessage={sendMessage} wire={ws}/>}
        {isGroupLike(chat) ? (
          <TouchableOpacity
            onPress={() => setShowMembers(true)}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel="Members"
            testID="open-chat-members">
            <Text style={styles.headerIcon}>Members</Text>
          </TouchableOpacity>
        ) : null}
        {/*
          The channel dashboard. The browser offers it for a **channel**
          only — the numbers it shows (subscribers, views, engagement) are a
          broadcast's numbers. The server computes them for any chat the
          caller is a member of, so the phone could offer it everywhere; it
          does not, because the dashboard would then be offered in a place
          where the label "subscribers" makes no sense.
        */}
        {chat.type === 'CHANNEL' ? (
          <TouchableOpacity
            onPress={() => setShowAnalytics(true)}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel="Channel analytics"
            testID="open-channel-analytics">
            <Text style={styles.headerIcon}>Analytics</Text>
          </TouchableOpacity>
        ) : null}
        {/*
          The federation bridge is a **group/channel** feature — a bridge
          carries a room, and a one-to-one conversation has no room to carry.
          The browser offers it for the same kinds of chat. The sheet shows the
          server's answer truthfully: the bridge is not configured on this
          deployment, so it says so.
        */}
        {isGroupLike(chat) ? (
          <TouchableOpacity
            onPress={() => setShowFederation(true)}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel="Federation bridge status"
            testID="open-federation-status">
            <Text style={styles.headerIcon}>Bridge</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          onPress={() => setShowSettings(true)}
          style={styles.headerBtn}
          accessibilityRole="button"
          accessibilityLabel="Chat settings"
          testID="open-chat-settings">
          <Text style={styles.headerIcon}>Settings</Text>
        </TouchableOpacity>
        {canVerifySafetyNumber && (
          <TouchableOpacity
            onPress={() => setShowSafetyNumber(true)}
            style={styles.safetyBtn}
            accessibilityRole="button"
            accessibilityLabel="Verify Safety Number"
            testID="open-safety-number">
            <Text style={styles.headerIcon}>Verify</Text>
          </TouchableOpacity>
        )}
        {/*
          The content-moderation check is an **account** tool — it classifies
          a text the user types, and it needs no chat. It is offered from the
          chat header because that is where the browser offers it too.
        */}
        <TouchableOpacity
          onPress={() => setShowModeration(true)}
          style={styles.headerBtn}
          accessibilityRole="button"
          accessibilityLabel="Content moderation check"
          testID="open-ai-moderation">
          <Text style={styles.headerIcon}>Check text</Text>
        </TouchableOpacity>
        {chat.type === 'DIRECT' && !chat.is_saved_messages && !chat.peer_user?.is_bot ? (
          <TouchableOpacity
            onPress={() => dial && chat.peer_user?.id
              ? dial(chat.peer_user.id, chat.peer_user.display_name || chat.peer_user.username)
              : setShowCallNotice(true)}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel="Call"
            testID="open-call-notice">
            <Text style={styles.headerIcon}>Call</Text>
          </TouchableOpacity>
        ) : null}
        {/*
          Blocking is a *person* action, so it is only offered for a direct
          chat. The sheet explains what it does before anything is sent; the
          conversation is hidden afterwards and comes back when the contact is
          unblocked.
        */}
        {chat.type === 'DIRECT' && chat.peer_user?.id ? (
          <TouchableOpacity
            onPress={() => setShowBlockContact(true)}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel="Block contact"
            testID="open-block-contact">
            <Text style={[styles.headerIcon,{color:'#FFADB6'}]}>Block</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>

      {/* Encryption failure notice */}
      {state.e2eeError && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText} testID="e2ee-error-banner">
            {state.e2eeError}
          </Text>
          <TouchableOpacity onPress={clearE2eeError}>
            <Text style={styles.errorDismiss}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* The send was refused — the socket was closed, the frame was dropped
          or the body could not be sealed. This is the user's own message and
          the reason belongs to it alone, so it has its own banner: a
          background failure of the encryption subsystem must not take the
          place of the reason the message was refused. */}
      {state.sendError && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText} testID="send-error-banner">
            {state.sendError}
          </Text>
          <TouchableOpacity onPress={clearSendError}>
            <Text style={styles.errorDismiss}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* The server refused an action — a moderator's removal, a banned
          member's attempt to rejoin. Without this the refusal would be
          silent: the message stays on screen (the phone's list is
          server-driven) and the user is told why. */}
      {state.wsError && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText} testID="ws-error-banner">
            {state.wsError}
          </Text>
          <TouchableOpacity onPress={clearWsError}>
            <Text style={styles.errorDismiss}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {/*
        The history could not be loaded. If there are messages on screen the
        reason is stated above them; if there are none, the failure replaces
        the empty state — "no messages yet" would be a false claim about a
        conversation that could not be reached.
      */}
      {messageFailure && messages.length > 0 ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText} testID="messages-failure-banner">
            {messageFailure.offline
              ? 'Connection lost — the history may be out of date.'
              : messageFailure.message}
          </Text>
          <TouchableOpacity onPress={() => void loadMessages(chat.id)}>
            <Text style={styles.errorDismiss}>↻</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Messages */}
      <FlatList
        ref={flatRef}
        data={messages}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <MessageBubble
            message={item}
            isOwn={item.sender_id === currentUserId}
            currentUserId={currentUserId}
            onReply={handleReply}
            onReact={handleReact}
            onEdit={handleEdit}
            onDelete={handleDelete}
            onPin={handlePin}
            onForward={(msg) => setForwardTarget(msg)}
            onThread={(msg) => setThreadParent(msg)}
            onTranslate={(msg) => setTranslateTarget(msg)}
            onPollUpdated={handlePollUpdated}
            encrypted={encrypted}
            canModerate={canModerate}
          />
        )}
        contentContainerStyle={styles.messageList}
        onScroll={(event) => {
          const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
          scrollOffsetRef.current = contentOffset.y;
          followingRef.current = isFollowing({
            contentOffset: contentOffset.y,
            contentSize: contentSize.height,
            layoutMeasurement: layoutMeasurement.height,
          });
        }}
        scrollEventThrottle={16}
        onContentSizeChange={(_width, height) => {
          const decision = decideScroll({
            anchor: olderAnchorRef.current,
            prepending: prependingOlderRef.current,
            following: followingRef.current,
            previousHeight: contentHeightRef.current,
            height,
            currentOffset: scrollOffsetRef.current,
          });
          // The anchor is spent by the decision: the page is prepended, the
          // reader is back where they were.
          if (olderAnchorRef.current && prependingOlderRef.current) {
            olderAnchorRef.current = null;
            prependingOlderRef.current = false;
          }
          contentHeightRef.current = height;

          if (decision.kind === 'end') {
            flatRef.current?.scrollToEnd({ animated: true });
          } else if (decision.kind === 'offset') {
            flatRef.current?.scrollToOffset({
              offset: decision.offset,
              animated: false,
            });
          }
        }}
        onStartReached={() => {
          void requestOlder();
        }}
        onStartReachedThreshold={0.15}
        ListHeaderComponent={
          hasOlderMessages(chat.id) ? (
            <TouchableOpacity
              onPress={() => void requestOlder()}
              disabled={loadingOlderMessages(chat.id)}
              accessibilityRole="button"
              accessibilityLabel="Load older messages"
              testID="load-older-messages"
              style={styles.loadOlderButton}
            >
              <Text style={styles.loadOlderText}>
                {loadingOlderMessages(chat.id)
                  ? 'Loading older messages…'
                  : 'Load older messages'}
              </Text>
            </TouchableOpacity>
          ) : null
        }
        ListEmptyComponent={
          messageFailure ? (
            <LoadFailureNotice
              failure={messageFailure}
              onRetry={() => void loadMessages(chat.id)}
              testID="messages-load-failure"
            />
          ) : (
            <View style={styles.emptyState}>
              <Text style={styles.emptyText}>No messages yet</Text>
              <Text style={styles.emptySubtext}>Send a message to start the conversation</Text>
            </View>
          )
        }
      />

      {/* Typing indicator */}
      {typingUsers.length > 0 && (
        <TypingIndicator name={typingUsers[0].display_name} />
      )}

      {/* The topics the server derived from a group's readable messages. A
          conversation it cannot read answers with none, and the bar is
          simply not there. */}
      <AITopicBar
        visible={isGroupLike(chat)}
        chatId={chat.id}
        chatTitle={title}
        onSelectTopic={(topic) => insertInComposer(topic, 'append')}
      />

      {/* The AI bar: the quick replies and the summary. */}
      <AIAssistantBar
        local={!!digest}
        smartReplies={digest?.replies ?? smartReplies}
        loadingReplies={!digest && loadingReplies}
        reason={smartRepliesReason}
        onSelectReply={(reply) => insertInComposer(reply, 'replace')}
        onOpenSummary={() => setShowSummary(true)}
      />

      {/* Input */}
      <MessageInput
        key={JSON.stringify([currentUserId,chat.id])}
        draftScope={{ user: currentUserId, chat: chat.id }}
        onSend={handleSend}
        onSendMedia={(kind) => sendMediaMessage(chat.id, kind)}
        // A **file** is a document the user picks from the device. The
        // phone owns the picker (`expo-document-picker`), so the entry is
        // offered here: the app can carry it out.
        onSendFile={controls => sendMediaMessage(chat.id, 'file',controls)}
        onSendVoiceNote={(recording) => sendVoiceNote(chat.id, recording)}
        onCreatePoll={() => setShowPollComposer(true)}
        onScheduleMessage={() => setShowSchedule(true)}
        onShowScheduled={() => setShowScheduled(true)}
        onAskAI={handleAskAI}
        composerInsert={composerInsert}
        replyTo={
          replyTo
            ? {
                id: replyTo.id,
                senderName: replyTo.sender?.display_name,
                preview: replyTo.content_text,
                expires_at: replyTo.expires_at,
                is_deleted: replyTo.is_deleted,
              }
            : null
        }
        onCancelReply={() => setReplyTo(null)}
        onTyping={(isTyping) => sendTyping(chat.id, isTyping)}
      />

      {showSafetyNumber && chat.peer_user && state.user && (
        <SafetyNumberModal
          visible={showSafetyNumber}
          peer={chat.peer_user}
          myUserId={state.user.id}
          myDeviceId={state.e2eeDeviceId}
          onClose={() => setShowSafetyNumber(false)}
        />
      )}

      {showPollComposer ? (
        <PollComposer
          chatId={chat.id}
          onClose={() => setShowPollComposer(false)}
          onCreated={(message) => {
            setShowPollComposer(false);
            handlePollCreated(message);
          }}
        />
      ) : null}

      {showSchedule ? (
        <ScheduleMessageSheet
          chatId={chat.id}
          chatTitle={title}
          isE2ee={encrypted}
          onClose={() => setShowSchedule(false)}
          onScheduled={() => setShowSchedule(false)}
        />
      ) : null}

      {showScheduled ? (
        <ScheduledMessagesSheet
          chatId={chat.id}
          onClose={() => setShowScheduled(false)}
        />
      ) : null}

      {forwardTarget ? (
        <ForwardPickerModal
          visible={!!forwardTarget}
          message={forwardTarget}
          sourceChat={chat}
          chats={state.chats}
          currentUserId={currentUserId}
          deviceId={deviceId}
          onClose={() => setForwardTarget(null)}
          onForwarded={(targetChatIds, forwarded) => {
            for (const message of forwarded) {
              dispatch({ type: 'ADD_MESSAGE', chatId: message.chat_id, message });
            }
            void targetChatIds;
            setForwardTarget(null);
          }}
        />
      ) : null}

      {threadParent ? (
        <ThreadView
          visible={!!threadParent}
          parentMessage={threadParent}
          chat={chat}
          currentUserId={currentUserId}
          deviceId={deviceId}
          peerUserId={chat.peer_user?.id}
          onClose={() => setThreadParent(null)}
          onReply={handleThreadReply}
        />
      ) : null}

      <GroupMembersSheet
        visible={showMembers}
        chat={chat}
        currentUserId={currentUserId}
        onClose={() => setShowMembers(false)}
        onLeft={onBack}
      />

      <ChatSettingsSheet
        visible={showSettings}
        chat={chat}
        onMutedChanged={is_muted => dispatch({ type: 'UPDATE_CHAT', chat: { id: chat.id, is_muted } })}
        onClose={() => setShowSettings(false)}
      />

      {/* The AI sheets. They show what the server answered — never more. */}
      <AISummarySheet
        local={digest}
        visible={showSummary}
        chatId={chat.id}
        chatTitle={title}
        onClose={() => setShowSummary(false)}
      />

      <AIModerationSheet
        visible={showModeration}
        chatTitle={title}
        onClose={() => setShowModeration(false)}
      />

      <AITranslateSheet
        visible={!!translateTarget}
        text={translateTarget?.content_text ?? ''}
        onClose={() => setTranslateTarget(null)}
      />

      {/* The channel dashboard. Every figure in it comes from the server's
          own computation of this channel's data — the phone shows a dash
          where the server had no number and never fills a gap itself. */}
      <ChannelAnalyticsSheet
        visible={showAnalytics}
        chatId={chat.id}
        channelTitle={chat.title}
        onClose={() => setShowAnalytics(false)}
      />

      {/* The federation bridge status. The sheet shows the server's answer
          verbatim — the bridge is not configured on this deployment, and the
          phone says so instead of painting a green badge over it. */}
      <FederationSheet
        visible={showFederation}
        onClose={() => setShowFederation(false)}
      />

      {/*
        The call answer. It is deliberately **not** a call screen: no avatar,
        no timer, no hang-up button — there is no call to hang up. It says
        what is missing and what would fix it.
      */}
      <CallUnavailableNotice
        visible={showCallNotice}
        reason={callCapability.reason}
        onClose={() => setShowCallNotice(false)}
      />

      {showBlockContact && chat.peer_user?.id ? (
        <BlockContactSheet
          visible={showBlockContact}
          targetUserId={chat.peer_user.id}
          targetUserName={chat.peer_user.display_name || chat.peer_user.username}
          selfUserId={state.user?.id ?? null}
          onClose={() => setShowBlockContact(false)}
          onBlock={async (userId) => {
            // The app context owns the request *and* the state: the chat
            // list loses the conversation and the blocked list knows about
            // it, so the next send is refused too.
            await blockUser(userId);
            return userId;
          }}
          onBlocked={() => {
            setShowBlockContact(false);
            // The conversation leaves the chat list — the server refuses the
            // delivery in both directions, so there is nothing left to talk
            // about here.
            onBack();
          }}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0E1621',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingTop: 50,
    paddingBottom: 8,
    backgroundColor: '#17212B',
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  searchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingTop: 50,
    paddingBottom: 8,
    backgroundColor: '#17212B',
  },
  backBtn: {
    paddingRight: 10,
    paddingVertical: 4,
  },
  backIcon: {
    fontSize: 22,
    color: '#E8ECEF',
  },
  actions: { flexGrow: 0, flexShrink: 0, backgroundColor: '#17212B' },
  actionRow: { flexGrow: 1, justifyContent: 'space-evenly', alignItems: 'center' },
  headerBtn: {
    paddingHorizontal: 9,
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerIcon: {
    color: '#A8DEFF',
    fontSize: 14,
    fontWeight: '600',
  },
  headerInfo: {
    flex: 1,
    marginLeft: 10,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '600',
    color: '#E8ECEF',
  },
  typingText: {
    fontSize: 12,
    color: '#4FC3F7',
    fontStyle: 'italic',
  },
  statusText: {
    fontSize: 12,
  },
  safetyBtn: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  messageList: {
    flexGrow: 1,
    paddingVertical: 8,
  },
  loadOlderButton: {
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 8,
    borderRadius: 8,
    backgroundColor: '#17212B',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  loadOlderText: {
    fontSize: 12,
    color: '#7E93A0',
  },
  emptyState: {
    alignItems: 'center',
    paddingTop: 80,
  },
  emptyText: {
    fontSize: 16,
    color: '#7E93A0',
    marginBottom: 4,
  },
  emptySubtext: {
    fontSize: 13,
    color: '#5A7388',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#3D1E1E',
    marginHorizontal: 10,
    marginTop: 8,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorText: {
    flex: 1,
    color: '#EF5350',
    fontSize: 13,
  },
  errorDismiss: {
    color: '#EF5350',
    fontSize: 15,
    paddingHorizontal: 6,
  },
});
