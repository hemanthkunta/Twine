import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Users,
  Radio,
  X,
  Check,
  Crown,
  ShieldCheck,
  UserMinus,
  UserPlus,
  LogOut,
  Loader2,
  Search,
} from 'lucide-react';
import { ApiService } from '../services/api';
import { Chat, ChatMember, UserSummary, UserRole } from '../types/index';
import { UserAvatar } from './UserAvatar';

interface GroupMembersModalProps {
  /** The group or channel whose members are shown. */
  chat: Chat;
  /** The signed-in account. */
  currentUserId: string;
  /** Close the modal. */
  onClose: () => void;
  /** Called after the caller left the chat. */
  onLeft?: () => void;
  /** Called after the member list changed (the new count). */
  onMembersChanged?: (memberCount: number) => void;
}

/** What the modal is showing. */
type Mode = 'members' | 'add';

/**
 * The role of a member, and how it is drawn.
 *
 * The three roles are the backend's (`OWNER`, `ADMIN`, `MEMBER`); the colours
 * are this client's.
 */
const ROLE_STYLE: Record<UserRole, { label: string; className: string }> = {
  OWNER: { label: 'Owner', className: 'text-amber-300 bg-amber-500/15 border-amber-500/40' },
  ADMIN: { label: 'Admin', className: 'text-blue-300 bg-blue-500/15 border-blue-500/40' },
  MEMBER: { label: 'Member', className: 'text-[#7f91a4] bg-white/5 border-white/10' },
};

/**
 * GroupMembersModal — the member list, and the administration behind it.
 *
 * The backend already served the four administration routes
 * (`POST /chats/:id/members`, `DELETE /chats/:id/members/:userId`,
 * `PUT /chats/:id/members/:userId`, `POST /chats/:id/leave`) and the phone
 * already had a sheet for them, but the browser could only *read* the member
 * list — so "add somebody to my group", "remove somebody" and "make somebody
 * an admin" were impossible here.
 *
 * The rules are the backend's, and this modal does not try to be cleverer than
 * them. It refuses the actions the backend would refuse anyway, so the user
 * gets an answer without a round trip — but the server has the last word:
 *
 *  - an owner or an admin may add, remove and re-role members;
 *  - an admin may not touch another admin, and nobody may touch the owner;
 *  - only the owner may hand over the ownership, and then the previous owner
 *    becomes an admin (so the chat is never left without an owner);
 *  - the owner cannot leave before handing the ownership over;
 *  - nobody removes themselves through the removal route — leaving is its own
 *    action.
 */
export const GroupMembersModal: React.FC<GroupMembersModalProps> = ({
  chat,
  currentUserId,
  onClose,
  onLeft,
  onMembersChanged,
}) => {
  const [members, setMembers] = useState<ChatMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('members');
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // The "add people" part.
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<UserSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [searching, setSearching] = useState(false);

  /**
   * Whether an action is on its way — as a ref, not as state.
   *
   * The state drives the disabled look; the ref is the *guard*. Two clicks in
   * the same tick would both read the old state, so the ref is what actually
   * stops a second request from leaving the browser.
   */
  const inFlight = useRef(false);

  const chatId = chat.id;
  const isChannel = chat.type === 'CHANNEL';

  /**
   * Read the member list.
   *
   * The fresh list is returned as well as stored: the removal route answers
   * with `{ success: true }` and no list, so the count the caller is told
   * about has to come from the reload — reading it from the state would
   * report the count *before* the removal.
   */
  const loadMembers = useCallback(async (): Promise<ChatMember[]> => {
    setLoading(true);
    setError(null);
    try {
      const { members: list } = await ApiService.getChatMembers(chatId);
      const fresh = Array.isArray(list) ? list : [];
      setMembers(fresh);
      return fresh;
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not load the members');
      return [];
    } finally {
      setLoading(false);
    }
  }, [chatId]);

  useEffect(() => {
    setMembers([]);
    setMode('members');
    setQuery('');
    setCandidates([]);
    setSelected(new Set());
    setError(null);
    loadMembers();
  }, [chatId, loadMembers]);

  /** The caller's own role in this chat. */
  const ownRole = members.find((m) => m.user_id === currentUserId)?.role;
  const canAdminister = ownRole === 'OWNER' || ownRole === 'ADMIN';
  const isOwner = ownRole === 'OWNER';

  /**
   * Whether the caller may change this member's role.
   *
   * The owner cannot be demoted, and an admin may only be re-roled by the
   * owner.
   */
  const canChangeRole = (member: ChatMember): boolean => {
    if (!canAdminister) return false;
    if (member.user_id === currentUserId) return false;
    if (member.role === 'OWNER') return false;
    if (member.role === 'ADMIN' && !isOwner) return false;
    return true;
  };

  /** Whether the caller may remove this member. */
  const canRemove = (member: ChatMember): boolean => {
    if (!canAdminister) return false;
    if (member.user_id === currentUserId) return false;
    if (member.role === 'OWNER') return false;
    if (member.role === 'ADMIN' && !isOwner) return false;
    return true;
  };

  /** Only the owner may hand the ownership over. */
  const canTransferOwnership = (member: ChatMember): boolean =>
    isOwner && member.user_id !== currentUserId && member.role !== 'OWNER';

  const runAction = async (action: () => Promise<ChatMember[] | void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      const next = await action();
      if (Array.isArray(next)) {
        setMembers(next);
        onMembersChanged?.(next.length);
      } else {
        const fresh = await loadMembers();
        onMembersChanged?.(fresh.length);
      }
    } catch (err: any) {
      setError(err?.message ? err.message : 'The action failed');
    } finally {
      inFlight.current = false;
      setBusyUserId(null);
    }
  };

  const promote = (member: ChatMember) =>
    runAction(async () =>
      ApiService.setChatMemberRole(
        chatId,
        member.user_id,
        member.role === 'MEMBER' ? 'ADMIN' : 'MEMBER'
      ).then((res) => res.members)
    );

  const transferOwnership = (member: ChatMember) => {
    const confirmed = window.confirm(
      `Hand over the ownership of "${chat.title || 'this chat'}" to ${
        member.user?.display_name || member.user?.username || 'this member'
      }?\n\nYou will stay in the chat as an admin.`
    );
    if (!confirmed) return;
    setBusyUserId(member.user_id);
    runAction(async () =>
      ApiService.setChatMemberRole(chatId, member.user_id, 'OWNER').then((res) => res.members)
    );
  };

  const remove = (member: ChatMember) => {
    const name = member.user?.display_name || member.user?.username || 'this member';
    const confirmed = window.confirm(`Remove ${name} from this chat?`);
    if (!confirmed) return;
    setBusyUserId(member.user_id);
    runAction(async () => {
      await ApiService.removeChatMember(chatId, member.user_id);
    });
  };

  const search = async () => {
    setSearching(true);
    try {
      const response = await ApiService.searchUsers(query.trim());
      setCandidates(response.users || []);
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not search for people');
      setCandidates([]);
    } finally {
      setSearching(false);
    }
  };

  const toggleCandidate = (userId: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const addSelected = async () => {
    if (selected.size === 0) {
      setError('Select at least one person');
      return;
    }
    await runAction(async () =>
      ApiService.addChatMembers(chatId, Array.from(selected)).then((res) => res.members)
    );
    setSelected(new Set());
    setCandidates([]);
    setQuery('');
    setMode('members');
  };

  const leave = async () => {
    if (inFlight.current) return;
    const confirmed = window.confirm(
      `Leave "${chat.title || 'this chat'}"?\n\nYou will not see the messages any more.`
    );
    if (!confirmed) return;
    inFlight.current = true;
    setError(null);
    try {
      await ApiService.leaveChat(chatId);
      onLeft?.();
      onClose();
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not leave the chat');
    } finally {
      inFlight.current = false;
    }
  };

  const memberIds = new Set(members.map((m) => m.user_id));
  const addable = candidates.filter((u) => !memberIds.has(u.id));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md">
      <div className="w-full max-w-lg glass-modal rounded-3xl overflow-hidden shadow-2xl border border-[rgba(255,255,255,0.12)] flex flex-col max-h-[85vh]">
        {/* Top Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[rgba(255,255,255,0.06)] bg-[#17212b] flex-shrink-0">
          <div className="flex items-center space-x-2.5 min-w-0">
            {isChannel ? (
              <Radio className="w-5 h-5 text-purple-400 flex-shrink-0" />
            ) : (
              <Users className="w-5 h-5 text-[#3fc5f0] flex-shrink-0" />
            )}
            <div className="min-w-0">
              <h3 className="text-base font-bold text-white truncate">
                {isChannel ? 'Channel members' : 'Group members'}
              </h3>
              <p className="text-[10px] text-[#7f91a4]">
                {members.length} {members.length === 1 ? 'person' : 'people'}
                {ownRole ? ` · you are the ${ROLE_STYLE[ownRole].label.toLowerCase()}` : ''}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#7f91a4] hover:text-white hover:bg-[#242f3d] flex-shrink-0"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 overflow-y-auto">
          {isChannel && (
            <p className="text-[11px] leading-relaxed text-[#7f91a4] bg-[#0f1822] border border-[rgba(255,255,255,0.06)] rounded-xl px-3 py-2">
              A channel is broadcast-only: the owner and the admins post, everybody else reads.
            </p>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs">
              {error}
            </div>
          )}

          {mode === 'members' ? (
            <>
              {loading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="w-5 h-5 text-[#3fc5f0] animate-spin" />
                </div>
              ) : (
                <div className="space-y-1">
                  {members.length === 0 && (
                    <p className="text-xs text-[#7f91a4] text-center py-6">
                      Nobody is in this chat yet.
                    </p>
                  )}
                  {members.map((member) => {
                    const name =
                      member.user?.display_name || member.user?.username || 'Unknown';
                    const role = ROLE_STYLE[member.role] ?? ROLE_STYLE.MEMBER;
                    const isSelf = member.user_id === currentUserId;
                    const busy = busyUserId === member.user_id;
                    return (
                      <div
                        key={member.id}
                        data-member-id={member.user_id}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-xl hover:bg-[#1a2634] transition-colors"
                      >
                        <div className="flex items-center space-x-2.5 min-w-0">
                          <UserAvatar
                            name={name}
                            avatarUrl={member.user?.avatar_url}
                            size="sm"
                            isOnline={member.user?.is_online}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {name}
                              {isSelf && <span className="text-[#7f91a4] font-normal"> (you)</span>}
                            </div>
                            <div className="flex items-center space-x-1.5 mt-0.5">
                              <span
                                className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${role.className}`}
                              >
                                {role.label}
                              </span>
                              {member.user?.username && (
                                <span className="text-[10px] text-[#7f91a4] truncate">
                                  @{member.user.username}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 flex-shrink-0">
                          {busy ? (
                            <Loader2 className="w-4 h-4 text-[#3fc5f0] animate-spin" />
                          ) : (
                            <>
                              {member.role === 'OWNER' && (
                                <Crown className="w-4 h-4 text-amber-400" aria-label="Owner" />
                              )}
                              {canTransferOwnership(member) && (
                                <button
                                  onClick={() => transferOwnership(member)}
                                  className="p-1.5 rounded-lg text-amber-400 hover:bg-amber-500/15 transition-colors"
                                  title="Hand over the ownership"
                                >
                                  <Crown className="w-4 h-4" />
                                </button>
                              )}
                              {canChangeRole(member) && (
                                <button
                                  onClick={() => {
                                    setBusyUserId(member.user_id);
                                    promote(member);
                                  }}
                                  className="p-1.5 rounded-lg text-blue-400 hover:bg-blue-500/15 transition-colors"
                                  title={
                                    member.role === 'MEMBER'
                                      ? 'Make an admin'
                                      : 'Remove the admin role'
                                  }
                                >
                                  <ShieldCheck className="w-4 h-4" />
                                </button>
                              )}
                              {canRemove(member) && (
                                <button
                                  onClick={() => remove(member)}
                                  className="p-1.5 rounded-lg text-red-400 hover:bg-red-500/15 transition-colors"
                                  title="Remove from the chat"
                                >
                                  <UserMinus className="w-4 h-4" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Footer actions */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/5">
                {canAdminister ? (
                  <button
                    onClick={() => {
                      setMode('add');
                      setError(null);
                      if (candidates.length === 0) {
                        setQuery('');
                      }
                    }}
                    className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#3fc5f0] bg-[#2b5278] hover:bg-[#35618a] rounded-xl transition-colors"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Add people</span>
                  </button>
                ) : (
                  <span />
                )}

                {ownRole && ownRole !== 'OWNER' && (
                  <button
                    onClick={leave}
                    className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-300 hover:bg-red-500/15 rounded-xl transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Leave chat</span>
                  </button>
                )}
                {isOwner && (
                  <span className="text-[10px] text-[#7f91a4] text-right">
                    Hand over the ownership before you can leave.
                  </span>
                )}
              </div>
            </>
          ) : (
            /* ── Add people ─────────────────────────────────────────────── */
            <>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#7f91a4] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        search();
                      }
                    }}
                    placeholder="Search for a person"
                    className="w-full pl-9 pr-3.5 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.08)] rounded-xl text-white text-sm focus:border-[#2f88ff]"
                  />
                </div>
                <button
                  onClick={search}
                  disabled={searching}
                  className="px-3.5 py-2.5 text-xs font-semibold text-white bg-[#2b5278] hover:bg-[#35618a] rounded-xl transition-colors disabled:opacity-50"
                >
                  {searching ? 'Searching...' : 'Search'}
                </button>
              </div>

              {candidates.length > 0 && (
                <div className="max-h-56 overflow-y-auto space-y-1 p-2 bg-[#0f1822] rounded-xl border border-[rgba(255,255,255,0.06)]">
                  {addable.length === 0 && (
                    <p className="text-xs text-[#7f91a4] text-center py-3">
                      Everybody here is already in the chat.
                    </p>
                  )}
                  {addable.map((user) => {
                    const isSelected = selected.has(user.id);
                    return (
                      <div
                        key={user.id}
                        data-user-id={user.id}
                        onClick={() => toggleCandidate(user.id)}
                        className="flex items-center justify-between p-2 rounded-lg hover:bg-[#1a2634] cursor-pointer transition-colors"
                      >
                        <div className="flex items-center space-x-2.5 min-w-0">
                          <UserAvatar
                            name={user.display_name}
                            avatarUrl={user.avatar_url}
                            size="sm"
                            isOnline={user.is_online}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {user.display_name}
                            </div>
                            <div className="text-[10px] text-[#7f91a4] truncate">@{user.username}</div>
                          </div>
                        </div>
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center border transition-all flex-shrink-0 ${
                            isSelected
                              ? 'bg-[#2f88ff] border-[#2f88ff] text-white'
                              : 'border-[rgba(255,255,255,0.2)] bg-transparent'
                          }`}
                        >
                          {isSelected && <Check className="w-3.5 h-3.5" />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/5">
                <button
                  onClick={() => {
                    setMode('members');
                    setError(null);
                  }}
                  className="px-3 py-2 text-xs font-semibold text-[#7f91a4] hover:text-white hover:bg-[#242f3d] rounded-xl transition-colors"
                >
                  Back
                </button>
                <button
                  onClick={addSelected}
                  disabled={selected.size === 0}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] hover:opacity-95 rounded-xl transition-all disabled:opacity-40"
                >
                  Add {selected.size > 0 ? `${selected.size} ` : ''}
                  {selected.size === 1 ? 'person' : 'people'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default GroupMembersModal;
