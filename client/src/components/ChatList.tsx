import React from 'react';
import { Search, Plus, Shield, LogOut, Users, Radio, Settings, Bot, Sparkles, Download, Heart, Loader2 } from 'lucide-react';
import { Chat, ChatListFilter, User } from '../types/index';
import { UserAvatar } from './UserAvatar';
import { StatusTicks } from './StatusTicks';

interface ChatListProps {
  currentUser: User;
  chats: Chat[];
  activeChatId: string | null;
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onNewGroup: () => void;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
  onSwitchAccount: () => void;
  onLogout: () => void;
  onlineUserIds: Set<string>;
  typingUsers: Map<string, string>;
  /**
   * The sidebar filter.
   *
   * The filter is **controlled by the parent** because it is applied by the
   * server: the chat list is paged, so a list can only be filtered over the
   * rows the client happens to hold — a client-side filter would quietly hide
   * every conversation that is not on the page it loaded.
   */
  filter: ChatListFilter;
  onFilterChange: (filter: ChatListFilter) => void;
  /** The sidebar search box — also controlled, because the search is a server query. */
  search: string;
  onSearchChange: (query: string) => void;
  /** Whether the server has more conversations under the current filter. */
  hasMore: boolean;
  /** Whether the next page is being fetched right now. */
  loadingMore: boolean;
  onLoadMore: () => void;
  /** Whether a search is running right now. */
  searching?: boolean;
}

export const ChatList: React.FC<ChatListProps> = ({
  currentUser,
  chats,
  activeChatId,
  onSelectChat,
  onNewChat,
  onNewGroup,
  onOpenSettings,
  onOpenSearch,
  onSwitchAccount,
  onLogout,
  onlineUserIds,
  typingUsers,
  filter,
  onFilterChange,
  search,
  onSearchChange,
  hasMore,
  loadingMore,
  onLoadMore,
  searching,
}) => {
  const formatMessageTime = (dateStr?: string) => {
    if (!dateStr) return '';
    try {
      const date = new Date(dateStr);
      const now = new Date();
      if (date.toDateString() === now.toDateString()) {
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
      return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  };

  return (
    <aside className="w-full h-full flex flex-col min-h-0 bg-theme-sidebar border-r border-theme select-none">
      {/* Profile Header */}
      <div className="p-3.5 border-b border-theme bg-theme-header flex items-center justify-between flex-shrink-0">
        <div className="flex items-center space-x-3 min-w-0">
          <UserAvatar
            name={currentUser.display_name}
            avatarUrl={currentUser.avatar_url}
            size="md"
            isOnline={true}
          />
          <div className="min-w-0">
            <div className="text-sm font-bold text-theme-primary flex items-center space-x-1">
              <span className="truncate">{currentUser.display_name}</span>
              <span className="text-[10px] text-[#3fc5f0] px-1.5 py-0.2 bg-[#2f88ff]/15 rounded-full font-semibold flex-shrink-0">
                You
              </span>
            </div>
            <div className="text-xs text-theme-secondary truncate">@{currentUser.username}</div>
          </div>
        </div>

        <div className="flex items-center space-x-1 flex-shrink-0">
          <button
            onClick={onOpenSettings}
            className="p-2 rounded-xl text-theme-secondary hover:text-[#3fc5f0] hover:bg-theme-hover transition-all"
            title="Settings & Preferences"
           aria-label="Settings & Preferences">
            <Settings className="w-4 h-4" />
          </button>
          <button
            onClick={onSwitchAccount}
            className="p-2 rounded-xl text-theme-secondary hover:text-[#3fc5f0] hover:bg-theme-hover transition-all"
            title="Switch User Account"
           aria-label="Switch User Account">
            <Sparkles className="w-4 h-4" />
          </button>
          <button
            onClick={onLogout}
            className="p-2 rounded-xl text-theme-secondary hover:text-red-400 hover:bg-theme-hover transition-all"
            title="Log Out"
           aria-label="Log Out">
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Search & Actions */}
      <div className="p-3 space-y-2.5 flex-shrink-0">
        <div className="flex items-center space-x-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-theme-secondary absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search chats, groups, channels..."
              className="w-full pl-9 pr-3 py-1.5 bg-theme-input border border-theme rounded-xl text-theme-primary text-xs placeholder-theme-muted focus:border-[#2f88ff] focus:outline-none transition-colors"
            />
          </div>

          <button
            onClick={onNewGroup}
            className="p-2 bg-theme-input hover:bg-theme-hover text-[#3fc5f0] rounded-xl border border-theme transition-all"
            title="New Group / Channel"
           aria-label="New Group / Channel">
            <Users className="w-4 h-4" />
          </button>

          <button
            onClick={onNewChat}
            className="p-2 bg-[#2f88ff] hover:bg-[#2575dc] text-white rounded-xl shadow-md shadow-[#2f88ff]/20 transition-transform active:scale-95"
            title="New Direct Message"
           aria-label="New Direct Message">
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {/* Filter Pills */}
        <div className="flex space-x-1 overflow-x-auto pb-0.5 scrollbar-none">
          {([
            { id: 'all', label: 'All' },
            { id: 'direct', label: 'Direct' },
            { id: 'groups', label: 'Groups' },
            { id: 'channels', label: 'Channels' },
            { id: 'unread', label: 'Unread' },
          ] as Array<{ id: ChatListFilter; label: string }>).map((tab) => (
            <button
              key={tab.id}
              onClick={() => onFilterChange(tab.id)}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                filter === tab.id
                  ? 'bg-theme-active text-white shadow-sm'
                  : 'text-theme-secondary hover:text-theme-primary hover:bg-theme-hover'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Chat List Feed */}
      <div className="flex-1 overflow-y-auto min-h-0 divide-y divide-[rgba(255,255,255,0.02)] scrollbar-thin">

        {chats.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 text-center px-4">
            <p className="text-xs text-theme-secondary mb-2">
              {searching
                ? 'Searching…'
                : search.trim()
                  ? 'No conversations match that search'
                  : 'No conversations found'}
            </p>
            {!search.trim() && (
              <button
                onClick={onNewChat}
                className="text-xs font-medium text-[#3fc5f0] hover:underline"
              >
                Start a new conversation →
              </button>
            )}
          </div>
        ) : (
          chats.map((chat) => {
            const isSelected = chat.id === activeChatId;
            const isDirect = chat.type === 'DIRECT';
            const isChannel = chat.type === 'CHANNEL';
            const isGroup = chat.type === 'GROUP' || chat.type === 'SUPERGROUP';
            const isSaved = chat.type === 'SAVED' || chat.is_saved_messages;
            const isBot = chat.peer_user?.is_bot;

            const peerName = isSaved
              ? 'Twine Vault (Saved Notes)'
              : isDirect
              ? chat.peer_user?.display_name || chat.title || 'Direct Chat'
              : chat.title || 'Group';

            const peerAvatar = isDirect ? chat.peer_user?.avatar_url || chat.avatar_url : chat.avatar_url;
            const isPeerOnline = isDirect && chat.peer_user ? onlineUserIds.has(chat.peer_user.id) : false;
            const isTyping = typingUsers.has(chat.id);
            const lastMsg = chat.last_message;
            const isMyLastMsg = lastMsg?.sender_id === currentUser.id;

            return (
              <div
                key={chat.id}
                onClick={() => onSelectChat(chat.id)}
                className={`flex items-center space-x-3.5 p-3.5 cursor-pointer interactive-card transition-colors ${
                  isSelected ? 'bg-theme-active' : 'hover:bg-theme-hover'
                }`}
              >
                {isSaved ? (
                  <div className="w-11 h-11 rounded-full bg-gradient-to-tr from-[#ff007f] via-[#ff3366] to-[#b829ea] text-white flex items-center justify-center shadow-lg shadow-[#ff007f]/40 flex-shrink-0 border border-white/20">
                    <Heart className="w-5 h-5 fill-current animate-pulse" />
                  </div>
                ) : (
                  <UserAvatar
                    name={peerName}
                    avatarUrl={peerAvatar}
                    size="md"
                    isOnline={isDirect ? isPeerOnline : undefined}
                  />
                )}

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center space-x-1.5 min-w-0">
                      {isChannel && <Radio className="w-4 h-4 text-purple-400 flex-shrink-0" />}
                      {isGroup && <Users className="w-4 h-4 text-blue-400 flex-shrink-0" />}
                      {isBot && <Bot className="w-4 h-4 text-[#3fc5f0] flex-shrink-0" />}

                      <span className="text-[16px] font-bold text-white tracking-tight truncate leading-tight">
                        {peerName}
                      </span>
                      {chat.is_e2ee && (
                        <span title="E2EE Encrypted">
                          <Shield className="w-3.5 h-3.5 text-[#3fc5f0] flex-shrink-0" />
                        </span>
                      )}
                    </div>

                    <span className={`text-[11px] font-medium flex-shrink-0 ml-1.5 ${isSelected ? 'text-[#d8e9ff]' : 'text-[#a4b5c7]'}`}>
                      {formatMessageTime(lastMsg?.created_at || chat.updated_at)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className={`text-[13px] truncate flex items-center space-x-1 mr-2 leading-relaxed ${isSelected ? 'text-[#e0edff]' : 'text-[#a4b5c7]'}`}>
                      {isTyping ? (
                        <span className={isSelected ? 'text-white font-semibold' : 'text-[#3fc5f0] font-semibold'}>
                          {typingUsers.get(chat.id)} is typing...
                        </span>
                      ) : (
                        <>
                          {isMyLastMsg && lastMsg && (
                            <StatusTicks status={lastMsg.status} className="mr-0.5 flex-shrink-0" />
                          )}
                          <span className="truncate">
                            {lastMsg?.content_text || (lastMsg?.type === 'VOICE' ? '🎙️ Voice message' : lastMsg?.type === 'IMAGE' ? '📷 Photo' : 'No messages yet')}
                          </span>
                        </>
                      )}
                    </div>

                    {Boolean(chat.unread_count && chat.unread_count > 0) && (
                      <span className="px-2 py-0.5 bg-[#1862b5] text-white text-[11px] font-bold rounded-full min-w-[20px] text-center shadow-sm">
                        {chat.unread_count}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}

        {/* Load more */}
        {/*
          The chat list is paged: the client holds one page of it and asks
          for the next one when the reader wants more. The button is hidden
          while a search is running — a search is its own query with its own
          answer, not a page of the list.
        */}
        {hasMore && !search.trim() && (
          <div className="p-3 flex justify-center">
            <button
              onClick={onLoadMore}
              disabled={loadingMore}
              data-testid="load-more-chats"
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-theme-input border border-theme text-theme-primary hover:bg-theme-hover disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 transition-colors"
            >
              {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {loadingMore ? 'Loading…' : 'Load more conversations'}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
