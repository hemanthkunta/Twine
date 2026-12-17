import { AccountDialog } from './AccountDialog';
import { callUnavailableReason } from '../services/callMedia';
import React, { useState, useRef, useEffect } from 'react';
import {
  Phone,
  Video,
  Search,
  MoreVertical,
  FileText,
  ShieldCheck,
  ArrowLeft,
  Radio,
  Users,
  Bot,
  Compass,
  Flame,
  Clock,
  BarChart3,
  Network,
  Heart,
  Ban,
  UserCheck,
  Bell,
  BellOff,
  Trash2,
  Play,
  Check,
  AtSign,
} from 'lucide-react';
import { Chat, TransportMode } from '../types/index';
import { NOTIFICATION_SOUNDS, NotificationSoundId, sounds } from '../services/sound';
import { NotificationPrefs, ChatNotifyMode } from '../services/notificationPrefs';
import { UserAvatar } from './UserAvatar';
import { UserStatusBadge } from './UserStatusBadge';

interface ChatHeaderProps {
  chat: Chat;
  isOnline?: boolean;
  isTyping?: boolean;
  /**
   * Who is typing in this chat, as a display name.
   *
   * The direct-chat header shows a typing badge; a **group** or a channel used
   * to show nothing at all, even though the server broadcasts the typing
   * state to every member and the client already has the names. The phone
   * shows "Bob Vance, Charlie Smith typing…"; the browser now does the same.
   */
  typingText?: string;
  isBlocked?: boolean;
  isMuted?: boolean;
  transportMode?: TransportMode;
  disappearingTimer?: number;
  suggestedTopics?: string[];
  onBackMobile?: () => void;
  onStartCall: (type: 'voice' | 'video') => void;
  onOpenSearch: () => void;
  onOpenMeshRadar: () => void;
  onOpenSafetyNumber: () => void;
  onOpenDisappearingTimer: () => void;
  onOpenScheduled?: () => void;
  onOpenHistoryTransfer: () => void;
  onLiveNote?: () => void;
  onOpenMembers?: () => void;
  onOpenAIModeration?: () => void;
  onOpenCreatePoll?: () => void;
  onOpenChannelDashboard?: () => void;
  onOpenFederationBridge?: () => void;
  onToggleBlock?: () => void;
  onToggleMute?: () => void;
  onClearChat?: () => void;
}

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  chat,
  isOnline,
  isTyping,
  typingText,
  isBlocked = false,
  isMuted = false,
  transportMode = 'CLOUD',
  disappearingTimer = 0,
  /**
   * The topics the server derived from the group's readable messages.
   *
   * The default is **empty**: a hard-coded set of hashtags would claim the
   * group talks about them before the server had said anything, and would
   * stay on screen when the server answered with no topics (a conversation
   * it cannot read).
   */
  suggestedTopics = [],
  onBackMobile,
  onStartCall,
  onOpenSearch,
  onLiveNote,
  onOpenMeshRadar,
  onOpenHistoryTransfer,
  onOpenSafetyNumber,
  onOpenDisappearingTimer,
  onOpenScheduled,
  onOpenMembers,
  onOpenAIModeration,
  onOpenCreatePoll,
  onOpenChannelDashboard,
  onOpenFederationBridge,
  onToggleBlock,
  onToggleMute,
  onClearChat,
}) => {
  const [callNotice, setCallNotice] = useState<string | null>(null);
  const startCall = (kind: 'voice' | 'video') => {
    const reason = callUnavailableReason();
    if (reason) setCallNotice(reason);
    else onStartCall(kind);
  };
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Per-chat notification preferences popover (client-side, persisted via
  // NotificationPrefs). chatSound === null means "inherit the global sound".
  const [showNotifMenu, setShowNotifMenu] = useState(false);
  const notifRef = useRef<HTMLDivElement | null>(null);
  const [chatSound, setChatSoundPref] = useState<NotificationSoundId | null>(null);
  const [chatMode, setChatModePref] = useState<ChatNotifyMode>('all');

  // Reload prefs whenever a different chat is shown.
  useEffect(() => {
    setChatSoundPref(NotificationPrefs.getChatSound(chat.id));
    setChatModePref(NotificationPrefs.resolveMode(chat.id));
    setShowNotifMenu(false);
  }, [chat.id]);

  const selectChatMode = (mode: ChatNotifyMode) => {
    NotificationPrefs.setChatMode(chat.id, mode);
    setChatModePref(mode);
  };

  const selectChatSound = (id: NotificationSoundId | null) => {
    NotificationPrefs.setChatSound(chat.id, id);
    setChatSoundPref(id);
  };

  const isSaved = Boolean(chat.type === 'SAVED' || chat.is_saved_messages || chat.title?.includes('Saved Notes') || chat.title?.includes('Twine Vault'));
  const isDirect = (chat.type === 'DIRECT' || Boolean(chat.peer_user)) && !isSaved;
  const isChannel = chat.type === 'CHANNEL';
  const isGroup = (chat.type === 'GROUP' || chat.type === 'SUPERGROUP') && !isDirect && !isSaved;
  const isBot = Boolean(chat.peer_user?.is_bot);
  const canVerify = chat.type === 'DIRECT' && !!chat.peer_user?.id && !isSaved && !isBot && !isBlocked;

  const peerName = isSaved
    ? 'Twine Vault (Saved Notes)'
    : isDirect
    ? chat.peer_user?.display_name || chat.title || 'Direct Chat'
    : chat.title || 'Group';

  const peerAvatar = isDirect ? chat.peer_user?.avatar_url || chat.avatar_url : chat.avatar_url;
  const lastSeen = chat.peer_user?.last_seen_at;

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setShowNotifMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <header className="h-16 px-3 sm:px-4 border-b border-theme bg-theme-header flex items-center justify-between flex-shrink-0 sticky top-0 z-20 select-none shadow-sm min-w-0">
      {/* Left: Back Button & User Info */}
      <div className="flex items-center space-x-2.5 sm:space-x-3 min-w-0 flex-1 mr-2">
        {onBackMobile && (
          <button
            onClick={onBackMobile}
            className="md:hidden p-2 -ml-1 rounded-xl text-[#7f91a4] hover:text-white hover:bg-[#202b36] transition-colors flex-shrink-0"
            title="Back to Chats"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
        )}

        {isSaved ? (
          <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-[#ff007f] via-[#ff3366] to-[#b829ea] text-white flex items-center justify-center shadow-lg shadow-[#ff007f]/40 flex-shrink-0 border border-white/20">
            <Heart className="w-5 h-5 fill-current animate-pulse" />
          </div>
        ) : (
          <UserAvatar
            className="max-[399px]:hidden"
            name={peerName}
            avatarUrl={peerAvatar}
            size="md"
            isOnline={isDirect && !isBlocked ? isOnline : undefined}
          />
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center space-x-1.5 min-w-0">
            {isChannel && <Radio className="w-3.5 h-3.5 text-purple-400 flex-shrink-0" />}
            {isGroup && <Users className="w-3.5 h-3.5 text-blue-400 flex-shrink-0" />}
            {isBot && <Bot className="w-3.5 h-3.5 text-[#3fc5f0] flex-shrink-0" />}

            <h2 className="text-sm sm:text-base font-bold text-white tracking-tight truncate leading-tight">
              {peerName}
            </h2>

            {isBlocked && (
              <span className="inline-flex items-center space-x-1 px-1.5 py-0.2 rounded-full bg-red-500/20 border border-red-500/40 text-red-400 text-[10px] font-bold flex-shrink-0">
                <Ban className="w-3 h-3" />
                <span>Blocked</span>
              </span>
            )}

            {canVerify && (
              <span className="hidden sm:inline-flex items-center space-x-1 px-1.5 py-0.2 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px] font-semibold flex-shrink-0">
                <ShieldCheck className="w-3 h-3" />
                <span className="hidden md:inline">E2EE</span>
              </span>
            )}

            {isMuted && (
              <span className="text-[#7f91a4]" title="Notifications Muted">
                <BellOff className="w-3.5 h-3.5" />
              </span>
            )}
          </div>

          <div className="flex items-center space-x-2 text-xs min-w-0">
            {isBlocked ? (
              <span className="text-xs text-red-400 font-medium truncate">You blocked this contact</span>
            ) : isBot ? (
              <span className="text-xs text-amber-200 truncate">Bot can read messages</span>
            ) : isDirect ? (
              <UserStatusBadge
                className="truncate"
                isOnline={Boolean(isOnline)}
                isTyping={Boolean(isTyping)}
                lastSeenAt={lastSeen}
              />
            ) : (
              <div className="flex items-center space-x-1.5 text-xs text-[#7f91a4] truncate">
                {typingText ? (
                  // Someone in this group is typing. The names replace the
                  // member count for as long as it lasts, the way the direct
                  // chat's badge replaces the presence line.
                  <div
                    data-testid="typing-indicator"
                    className="flex items-center space-x-1 text-[#3fc5f0] font-medium truncate"
                  >
                    <span className="truncate">{typingText}</span>
                    <span>typing</span>
                    <span className="flex space-x-0.5 items-center pl-0.5 flex-shrink-0">
                      <span className="typing-dot"></span>
                      <span className="typing-dot"></span>
                      <span className="typing-dot"></span>
                    </span>
                  </div>
                ) : (
                  <>
                    <span>
                      {isChannel
                        ? (chat.member_count == null ? 'Channel' : `${chat.member_count} subscriber${chat.member_count === 1 ? '' : 's'}`)
                        : (chat.member_count == null ? 'Group' : `${chat.member_count} member${chat.member_count === 1 ? '' : 's'}`)}
                    </span>
                    <span className="text-[10px] text-[#5e6d7d] hidden lg:inline">•</span>
                    <div className="hidden lg:flex items-center space-x-1">
                      {suggestedTopics.map((t) => (
                        <span
                          key={t}
                          className="text-[10px] text-cyan-400 font-medium hover:underline cursor-pointer"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {callNotice && (
        <AccountDialog title="Calls unavailable" onClose={() => setCallNotice(null)}>
          <div className="rounded-3xl bg-slate-900 p-6 text-white">
            <h2 className="text-lg font-semibold">Calls unavailable</h2>
            <p className="my-4 text-sm text-slate-200">{callNotice}</p>
            <button type="button" className="rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold"
              onClick={() => setCallNotice(null)}>Back to chat</button>
          </div>
        </AccountDialog>
      )}

      {/* Right: Actions */}
      <div className="flex items-center space-x-0.5 sm:space-x-1 text-[#7f91a4] flex-shrink-0">
        {/* Desktop Quick Actions */}
        {(isGroup || isChannel) && onOpenMembers && (
          <button
            onClick={onOpenMembers}
            className="hidden lg:flex p-2 rounded-xl hover:text-[#3fc5f0] hover:bg-[#202b36] transition-all"
            title="Members & Administration"
          >
            <Users className="w-4 h-4" />
          </button>
        )}

        {(isGroup || isChannel) && onOpenCreatePoll && (
          <button
            onClick={onOpenCreatePoll}
            className="hidden lg:flex p-2 rounded-xl hover:text-[#3fc5f0] hover:bg-[#202b36] transition-all"
            title="Create Poll or Quiz"
          >
            <BarChart3 className="w-4 h-4" />
          </button>
        )}

        {isChannel && onOpenChannelDashboard && (
          <button
            onClick={onOpenChannelDashboard}
            className="hidden lg:flex p-2 rounded-xl hover:text-purple-400 hover:bg-[#202b36] transition-all"
            title="Channel Analytics & Admin Dashboard"
          >
            <Radio className="w-4 h-4" />
          </button>
        )}

        {(isGroup || isChannel) && onOpenFederationBridge && (
          <button
            onClick={onOpenFederationBridge}
            className="hidden lg:flex p-2 rounded-xl hover:text-cyan-400 hover:bg-[#202b36] transition-all"
            title="Matrix / XMPP Federation Bridge"
          >
            <Network className="w-4 h-4" />
          </button>
        )}

        {(isGroup || isChannel) && onOpenAIModeration && (
          <button
            onClick={onOpenAIModeration}
            className="hidden md:flex p-2 rounded-xl text-purple-400 hover:bg-[#202b36] hover:text-purple-300 transition-all"
            title="Configure AI Moderation Bot"
          >
            <Bot className="w-4 h-4" />
          </button>
        )}

        {/* Disappearing Messages Trigger */}
        <button
          onClick={onOpenDisappearingTimer}
          className={`hidden sm:flex p-2 rounded-xl transition-all ${
            disappearingTimer > 0
              ? 'text-orange-400 bg-orange-500/10 hover:bg-orange-500/20'
              : 'hover:text-orange-400 hover:bg-[#202b36]'
          }`}
          title="Disappearing Messages Timer"
        >
          <Flame className="w-4 h-4" />
        </button>

        {/* Safety Number E2EE Trigger */}
        {canVerify && (
          <button
            onClick={onOpenSafetyNumber}
            className="hidden sm:flex p-2 rounded-xl hover:text-emerald-400 hover:bg-[#202b36] transition-all"
            title="Verify Safety Number & QR Code"
          >
            <ShieldCheck className="w-4 h-4" />
          </button>
        )}

        {/* Mesh Radar Trigger */}
        <button
          onClick={onOpenMeshRadar}
          className="hidden sm:flex p-2 rounded-xl text-purple-400 hover:bg-[#202b36] hover:text-purple-300 transition-all"
          title="P2P Mesh Radar & BLE Discovery"
        >
          <Compass className="w-4 h-4" />
        </button>

        {/* Voice & Video Call Buttons (Disabled if contact is blocked) */}
        {isGroup &&
          <button title="Join group video room" className="p-2 text-[#3fc5f0]" onClick={() => startCall('video')}>
            <Video className="w-4 h-4" />
          </button>}
        {isDirect && !isBot && (
          <>
            <button
              disabled={isBlocked}
              onClick={() => startCall('voice')}
              className={`p-2 sm:p-2.5 rounded-xl transition-all ${
                isBlocked
                  ? 'text-gray-600 opacity-40 cursor-not-allowed'
                  : 'text-[#3fc5f0] hover:text-white hover:bg-[#202b36]'
              }`}
              title={isBlocked ? 'Contact is blocked' : 'Voice Call (WebRTC)'}
            >
              <Phone className="w-4 h-4" />
            </button>

            <button
              disabled={isBlocked}
              onClick={() => startCall('video')}
              className={`p-2 sm:p-2.5 rounded-xl transition-all ${
                isBlocked
                  ? 'text-gray-600 opacity-40 cursor-not-allowed'
                  : 'text-[#3fc5f0] hover:text-white hover:bg-[#202b36]'
              }`}
              title={isBlocked ? 'Contact is blocked' : 'Video Call (WebRTC)'}
            >
              <Video className="w-4 h-4" />
            </button>
          </>
        )}

        {/* Per-Chat Notifications Popover */}
        <div className="relative" ref={notifRef}>
          <button
            onClick={() => setShowNotifMenu((prev) => !prev)}
            className={`p-2 sm:p-2.5 rounded-xl transition-all ${
              showNotifMenu
                ? 'text-white bg-[#2b5278]'
                : chatMode === 'muted' || isMuted
                ? 'text-[#7f91a4] hover:text-white hover:bg-[#202b36]'
                : 'hover:text-white hover:bg-[#202b36]'
            }`}
            title={
              chatMode === 'muted'
                ? 'Notifications: Nothing'
                : chatMode === 'mentions'
                ? 'Notifications: Mentions only'
                : 'Notifications: All messages'
            }
          >
            {chatMode === 'muted' || isMuted ? (
              <BellOff className="w-4 h-4" />
            ) : chatMode === 'mentions' ? (
              <AtSign className="w-4 h-4" />
            ) : (
              <Bell className="w-4 h-4" />
            )}
          </button>

          {showNotifMenu && (
            <div className="absolute -right-16 sm:right-0 top-full mt-1.5 w-64 max-h-[calc(100dvh-8rem)] overflow-y-auto glass-modal rounded-2xl p-2 border border-white/15 shadow-2xl z-50 animate-fade-in flex flex-col space-y-1">
              <div className="px-2 pt-1 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#7f91a4]">
                Notifications for this chat
              </div>

              {/* Notify mode */}
              {(
                [
                  { id: 'all', label: 'All messages', icon: Bell },
                  { id: 'mentions', label: 'Mentions only', icon: AtSign },
                  { id: 'muted', label: 'Nothing', icon: BellOff },
                ] as { id: ChatNotifyMode; label: string; icon: any }[]
              ).map((opt) => {
                const active = chatMode === opt.id;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.id}
                    onClick={() => selectChatMode(opt.id)}
                    className={`w-full flex items-center space-x-2.5 px-2.5 py-1.5 text-xs rounded-xl transition-colors text-left ${
                      active ? 'text-white bg-[#2b5278]' : 'text-white hover:bg-[#242f3d]'
                    }`}
                  >
                    <span
                      className={`w-3.5 h-3.5 rounded-full border flex-shrink-0 flex items-center justify-center ${
                        active ? 'border-[#3fc5f0]' : 'border-[#3a4a5c]'
                      }`}
                    >
                      {active && <span className="w-1.5 h-1.5 rounded-full bg-[#3fc5f0]" />}
                    </span>
                    <Icon className={`w-3.5 h-3.5 flex-shrink-0 ${active ? 'text-[#3fc5f0]' : 'text-[#7f91a4]'}`} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}

              <div className="border-t border-white/5 my-1" />

              <div className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-[#7f91a4]">
                Sound for this chat
              </div>

              {/* Inherit-global option */}
              <div
                className={`flex items-center justify-between px-2 py-1 rounded-xl ${
                  chatSound === null ? 'bg-[#17212b]' : ''
                }`}
              >
                <button
                  onClick={() => selectChatSound(null)}
                  className="flex items-center space-x-2 text-xs text-white text-left flex-1 min-w-0"
                >
                  {chatSound === null ? (
                    <Check className="w-3.5 h-3.5 text-[#3fc5f0] flex-shrink-0" />
                  ) : (
                    <span className="w-3.5 h-3.5 flex-shrink-0" />
                  )}
                  <span className="truncate">Default (app setting)</span>
                </button>
                <button
                  onClick={() => sounds.previewSound(NotificationPrefs.getGlobalSound())}
                  title="Preview global default"
                  className="p-1 rounded-lg text-[#7f91a4] hover:text-white hover:bg-[#242f3d] transition-colors flex-shrink-0"
                >
                  <Play className="w-3 h-3" />
                </button>
              </div>

              {NOTIFICATION_SOUNDS.map((s) => {
                const active = chatSound === s.id;
                return (
                  <div
                    key={s.id}
                    className={`flex items-center justify-between px-2 py-1 rounded-xl ${
                      active ? 'bg-[#17212b]' : ''
                    }`}
                  >
                    <button
                      onClick={() => selectChatSound(s.id)}
                      className="flex items-center space-x-2 text-xs text-white text-left flex-1 min-w-0"
                    >
                      {active ? (
                        <Check className="w-3.5 h-3.5 text-[#3fc5f0] flex-shrink-0" />
                      ) : (
                        <span className="w-3.5 h-3.5 flex-shrink-0" />
                      )}
                      <span className="truncate">{s.name}</span>
                    </button>
                    <button
                      onClick={() => sounds.previewSound(s.id)}
                      title={`Preview ${s.name}`}
                      className="p-1 rounded-lg text-[#7f91a4] hover:text-white hover:bg-[#242f3d] transition-colors flex-shrink-0"
                    >
                      <Play className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Search */}
        <button
          onClick={onOpenSearch}
          className="p-2 sm:p-2.5 rounded-xl hover:text-white hover:bg-[#202b36] transition-all"
          title="Search messages"
        >
          <Search className="w-4 h-4" />
        </button>

        {/* Responsive 3-Dots More Options Dropdown */}
        <div className="relative" ref={menuRef}>
          <button
            onClick={() => setShowMoreMenu((prev) => !prev)}
            className={`p-2 sm:p-2.5 rounded-xl transition-all ${
              showMoreMenu ? 'text-white bg-[#2b5278]' : 'hover:text-white hover:bg-[#202b36]'
            }`}
            title="More options (Search, Block, Clear, E2EE)"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {showMoreMenu && (
            <div className="absolute right-0 top-full mt-1.5 w-60 max-h-[min(70dvh,calc(100dvh-8rem))] overflow-y-auto glass-modal rounded-2xl p-1.5 border border-white/15 shadow-2xl z-50 animate-fade-in flex flex-col space-y-0.5">
              {/* 1. Search */}
              <button
                onClick={() => { onOpenSearch(); setShowMoreMenu(false); }}
                className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
              >
                <Search className="w-4 h-4 text-cyan-400 flex-shrink-0" />
                <span>Search in Conversation</span>
              </button>

              {onLiveNote && <button onClick={() => { onLiveNote(); setShowMoreMenu(false); }}
                className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl">
                <FileText className="w-4 h-4 text-cyan-400" />
                <span>Live note</span>
              </button>}
              {/* 2. Block / Unblock Contact (For Direct Chats) */}
              {isDirect && chat.peer_user && onToggleBlock && (
                <button
                  onClick={() => { onToggleBlock(); setShowMoreMenu(false); }}
                  className={`w-full flex items-center space-x-2.5 px-3 py-2 text-xs rounded-xl transition-colors text-left font-semibold ${
                    isBlocked
                      ? 'text-emerald-400 hover:bg-emerald-500/20'
                      : 'text-red-400 hover:bg-red-500/20'
                  }`}
                >
                  {isBlocked ? (
                    <>
                      <UserCheck className="w-4 h-4 flex-shrink-0" />
                      <span>Unblock {chat.peer_user.display_name}</span>
                    </>
                  ) : (
                    <>
                      <Ban className="w-4 h-4 flex-shrink-0" />
                      <span>Block {chat.peer_user.display_name}</span>
                    </>
                  )}
                </button>
              )}

              {/* 3. Mute / Unmute Notifications */}
              {onToggleMute && (
                <button
                  onClick={() => { onToggleMute(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                >
                  {isMuted ? (
                    <>
                      <Bell className="w-4 h-4 text-yellow-400 flex-shrink-0" />
                      <span>Unmute Notifications</span>
                    </>
                  ) : (
                    <>
                      <BellOff className="w-4 h-4 text-[#7f91a4] flex-shrink-0" />
                      <span>Mute Notifications</span>
                    </>
                  )}
                </button>
              )}

              {/* 4. Disappearing Messages */}
              <button
                onClick={() => { onOpenDisappearingTimer(); setShowMoreMenu(false); }}
                className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
              >
                <Flame className="w-4 h-4 text-orange-400 flex-shrink-0" />
                <span>Disappearing Messages</span>
              </button>

              {/* 4b. Scheduled Messages */}
              {onOpenScheduled && (
                <button
                  onClick={() => { onOpenScheduled(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                >
                  <Clock className="w-4 h-4 text-[#3fc5f0] flex-shrink-0" />
                  <span>Scheduled Messages</span>
                </button>
              )}

              {/* 5. Safety Number (E2EE) */}
              {canVerify && (
                <button
                  onClick={() => { onOpenSafetyNumber(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                  <span>Verify E2EE Safety Number</span>
                </button>
              )}

              {/* 6. Mesh Radar */}
              <button
                onClick={() => { onOpenMeshRadar(); setShowMoreMenu(false); }}
                className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
              >
                <Compass className="w-4 h-4 text-purple-400 flex-shrink-0" />
                <span>P2P Mesh Radar</span>
              </button>

              <button type="button" className="flex items-center gap-2 px-3 py-2 text-xs text-white hover:bg-white/10 rounded-xl"
                onClick={() => { setShowMoreMenu(false); onOpenHistoryTransfer(); }}>
                <span aria-hidden="true">⇄</span> Transfer account history
              </button>
              {/* 7. Clear Chat History */}
              {onClearChat && (
                <button
                  onClick={() => { onClearChat(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-red-300 hover:bg-red-500/15 rounded-xl transition-colors text-left border-t border-white/5 pt-2 mt-1"
                >
                  <Trash2 className="w-4 h-4 text-red-400 flex-shrink-0" />
                  <span>Clear Conversation History</span>
                </button>
              )}

              {/* 8. Members & administration (groups and channels) */}
              {(isGroup || isChannel) && onOpenMembers && (
                <button
                  onClick={() => { onOpenMembers(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                >
                  <Users className="w-4 h-4 text-[#3fc5f0] flex-shrink-0" />
                  <span>Members & Administration</span>
                </button>
              )}

              {/* 9. Group/Channel Actions */}
              {(isGroup || isChannel) && onOpenCreatePoll && (
                <button
                  onClick={() => { onOpenCreatePoll(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                >
                  <BarChart3 className="w-4 h-4 text-blue-400 flex-shrink-0" />
                  <span>Create Poll or Quiz</span>
                </button>
              )}

              {isChannel && onOpenChannelDashboard && (
                <button
                  onClick={() => { onOpenChannelDashboard(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                >
                  <Radio className="w-4 h-4 text-purple-400 flex-shrink-0" />
                  <span>Channel Analytics</span>
                </button>
              )}

              {(isGroup || isChannel) && onOpenFederationBridge && (
                <button
                  onClick={() => { onOpenFederationBridge(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                >
                  <Network className="w-4 h-4 text-cyan-400 flex-shrink-0" />
                  <span>Bridge to Matrix / XMPP</span>
                </button>
              )}

              {(isGroup || isChannel) && onOpenAIModeration && (
                <button
                  onClick={() => { onOpenAIModeration(); setShowMoreMenu(false); }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 text-xs text-white hover:bg-[#2b5278] rounded-xl transition-colors text-left"
                >
                  <Bot className="w-4 h-4 text-[#3fc5f0] flex-shrink-0" />
                  <span>AI Moderation Bot</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
