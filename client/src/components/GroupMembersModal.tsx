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
  Ban,
  ShieldOff,
} from 'lucide-react';
import { ApiService } from '../services/api';
import { Chat, ChatBan, ChatMember, UserSummary, UserRole } from '../types/index';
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
type Mode = 'members' | 'add' | 'bans';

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
 *
 * The **moderation** half lives here too: a *ban* is a removal with a
 * consequence. A removed member can be added straight back; a banned one
 * cannot be added back until the ban is lifted, so the ban is the thing that
 * actually keeps somebody out. The rules are the backend's, as usual.
 */
export const GroupMembersModal: React.FC<GroupMembersModalProps> = ({
  chat,
  currentUserId,
  onClose,
  onLeft,
  onMembersChanged,
}) => {
  const [members, setMembers] = useState<ChatMember[]>([]);
  const [bans, setBans] = useState<ChatBan[]>([]);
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

  /**
   * Read the ban list.
   *
   * Only an administrator may read it — it names who was kept out and why —
   * so a plain member gets an error here. That is the backend's rule, not
   * this client's; the modal simply does not offer the section to somebody
   * who cannot open it.
   */
  const loadBans = useCallback(async (): Promise<ChatBan[]> => {
    try {
      const { bans: list } = await ApiService.getChatBans(chatId);
      const fresh = Array.isArray(list) ? list : [];
      setBans(fresh);
      return fresh;
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not load the bans');
      setBans([]);
      return [];
    }
  }, [chatId]);

  useEffect(() => {
    setMembers([]);
    setBans([]);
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
  const [slowMode, setSlowMode] = useState<number | null>(null);
  const [savingMode, setSavingMode] = useState(false);
  const [invite, setInvite] = useState('');
  const [issued,setIssued] = useState('');
  const [lifetime, setLifetime] = useState(86400);
  const [issuing, setIssuing] = useState(false);
  const [pending, setPending] = useState<Awaited<ReturnType<typeof ApiService.listJoinRequests>>['requests'] | null>(null);
  const [links,setLinks] = useState<{digest:string;expires:number}[]>([]);
  useEffect(() => { setInvite(''); setPending(null); setLinks([]); }, [chatId]);
  const showRequests = async () => {
    try {
      const result = await ApiService.listJoinRequests(chatId);
      setPending(result.requests);
      setLinks(result.links ?? []);
    }
    catch (err: any) { setError(err.message); }
  };
  useEffect(() => {
    let active = true;
    setSlowMode(null);
    if (canAdminister && !isChannel) {
      ApiService.groupSlowMode(chatId).then(({ seconds }) => {
        if (active) setSlowMode(seconds);
      }).catch(() => { if (active) setError('Could not load slow mode'); });
    }
    return () => { active = false; };
  }, [chatId, canAdminister, isChannel]);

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

  /**
   * Whether the caller may ban this member.
   *
   * The same rules as a removal, with one addition: an admin may not ban
   * another admin — only the owner may. (The backend refuses it either way;
   * this is only so the button is not offered for something that cannot
   * work.)
   */
  const canBan = (member: ChatMember): boolean => {
    if (!canAdminister) return false;
    if (member.user_id === currentUserId) return false;
    if (member.role === 'OWNER') return false;
    if (member.role === 'ADMIN' && !isOwner) return false;
    return true;
  };

  /** Only the owner may hand the ownership over. */
  const canTransferOwnership = (member: ChatMember): boolean =>
    isOwner && member.user_id !== currentUserId && member.role !== 'OWNER';

  /**
   * Run an administration action and refresh what it changed.
   *
   * The member list comes back from the reload, not from the state: the
   * removal route answers with `{ success: true }` and no list, so the count
   * the caller is told about has to come from the reload — reading it from
   * the state would report the count *before* the removal.
   *
   * `reloadBans` is separate because the ban list is only readable by an
   * administrator: asking for it as a plain member would produce an error
   * that has nothing to do with the action.
   */
  const runAction = async (
    action: () => Promise<ChatMember[] | void>,
    reloadBans = false
  ): Promise<boolean> => {
    if (inFlight.current) return false;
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
      if (reloadBans) {
        await loadBans();
      }
      return true;
    } catch (err: any) {
      setError(err?.message ? err.message : 'The action failed');
      return false;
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

  /**
   * Ban a member.
   *
   * The warning says what the ban actually does, because "remove" and "ban"
   * are different buttons: a removed member can be added straight back, a
   * banned one cannot be added back until the ban is lifted.
   */
  const ban = (member: ChatMember) => {
    const name = member.user?.display_name || member.user?.username || 'this member';
    const confirmed = window.confirm(
      `Ban ${name} from this chat?\n\nThey are removed now and cannot be added back until the ban is lifted.`
    );
    if (!confirmed) return;
    setBusyUserId(member.user_id);
    runAction(async () => {
      await ApiService.banChatMember(chatId, member.user_id);
    }, true);
  };

  /** Lift a ban. The person stays out; only the ban is lifted. */
  const unban = (banEntry: ChatBan) => {
    const name =
      banEntry.user?.display_name || banEntry.user?.username || 'this person';
    const confirmed = window.confirm(
      `Lift the ban on ${name}?\n\nThey stay out of the chat until somebody adds them back.`
    );
    if (!confirmed) return;
    setBusyUserId(banEntry.user_id);
    runAction(async () => {
      await ApiService.unbanChatMember(chatId, banEntry.user_id);
    }, true);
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
    const added = await runAction(async () =>
      ApiService.addChatMembers(chatId, Array.from(selected)).then((res) => res.members)
    );
    // A refusal (the person is banned, for instance) leaves the picker as it
    // was — the selection and the search are still there, so the user can
    // correct the mistake instead of starting over. The server's reason is
    // shown at the top of the modal.
    if (!added) return;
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

          {canAdminister && mode === 'members' && (
            <section className="space-y-2 text-xs text-white">
              <div className="flex flex-wrap gap-3 text-[#3fc5f0]">
                <button onClick={async () => {
                  try {
                    setIssuing(true);
                    const { code, digest } = await ApiService.createInvite(chatId, lifetime);
                    setIssued(digest?.slice(0,8) ?? '');
                    setInvite(window.location.origin + '/#join=' + code);
                  } catch (err: any) { setError(err.message); } finally { setIssuing(false); }
                }} disabled={issuing}>Create single-use invite</button>
                <select className="rounded bg-[#242f3d] text-white p-2" aria-label="Invite lifetime" value={lifetime}
                  disabled={issuing} onChange={e => {setInvite(''); setLifetime(Number(e.target.value));}}>
                  <option value={900}>15 minutes</option>
                  <option value={3600}>1 hour</option>
                  <option value={86400}>24 hours</option>
                </select>
                <button onClick={showRequests}>Review join requests</button>
                <button onClick={showRequests}>Manage active links</button>
              </div>
              {invite && <label>{issued && 'Link '+issued+' · '}Single use · Requires approval before expiry
                <input aria-label="Invite link" readOnly value={invite} onFocus={e => e.target.select()}
                  className="w-full rounded bg-[#242f3d] text-white p-2" />
              </label>}
              {links.map(({digest,expires})=><div key={digest} className="flex flex-wrap gap-2 items-center">
                <span>Link {digest.slice(0,8)} · expires {new Date(expires*1000).toLocaleString()}</span>
                <button className="text-red-300" onClick={async()=>{
                  if (!window.confirm('Revoke link '+digest.slice(0,8)+' and cancel its pending request?')) return;
                  try {
                    await ApiService.revokeInvite(chatId,digest);
                    setInvite('');
                    await showRequests();
                  } catch(err:any) { setError(err.message); }
                }}>Revoke link</button>
              </div>)}
              {pending?.length === 0 && <p>No pending requests</p>}
              {pending?.map(person => (
                <div className="flex items-center gap-2" key={person.digest}>
                  <span className="flex-1 truncate">{person.display_name} (@{person.username})</span>
                  {[true, false].map(approve => <button key={String(approve)} onClick={async () => {
                    try {
                      await ApiService.decideMembership(chatId, person.digest, approve);
                      await showRequests();
                      if (approve) await loadMembers();
                    } catch (err: any) { setError(err.message); }
                  }}>{approve ? 'Approve' : 'Decline'}</button>)}
                </div>
              ))}
            </section>
          )}
          {canAdminister && !isChannel && mode === 'members' && slowMode !== null && (
            <label className="flex items-center justify-between gap-2 text-sm text-white">
              Slow mode for members
              <select className="rounded-lg p-2 bg-[#242f3d] text-white" value={slowMode} disabled={savingMode}
                onChange={async event => {
                  setSavingMode(true);
                  try {
                    const result = await ApiService.groupSlowMode(chatId, Number(event.target.value));
                    setSlowMode(result.seconds);
                  } catch { setError('Could not update slow mode'); }
                  finally { setSavingMode(false); }
                }}>
                <option value={0}>Off</option><option value={10}>10 seconds</option>
                <option value={30}>30 seconds</option><option value={60}>1 minute</option>
                <option value={300}>5 minutes</option><option value={3600}>1 hour</option>
              </select>
            </label>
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
                        className="flex max-[420px]:flex-col max-[420px]:items-stretch items-center justify-between gap-2 p-2.5 rounded-xl hover:bg-[#1a2634] transition-colors"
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
                              {canBan(member) && (
                                <button
                                  onClick={() => ban(member)}
                                  data-testid={`ban-member-${member.user_id}`}
                                  className="p-1.5 rounded-lg text-orange-400 hover:bg-orange-500/15 transition-colors"
                                  title="Ban from the chat (cannot be added back)"
                                >
                                  <Ban className="w-4 h-4" />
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
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/5">
                {canAdminister ? (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        // Every visit to the picker is a fresh one: the old
                        // selection and the old search result are dropped, so
                        // a name that is still selected cannot be
                        // *deselected* by the next click (which would read as
                        // "the picker is broken").
                        setMode('add');
                        setError(null);
                        setSelected(new Set());
                        setCandidates([]);
                        setQuery('');
                      }}
                      className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#3fc5f0] bg-[#2b5278] hover:bg-[#35618a] rounded-xl transition-colors"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>Add people</span>
                    </button>
                    <button
                      onClick={() => {
                        setMode('bans');
                        setError(null);
                        loadBans();
                      }}
                      data-testid="show-banned-people"
                      className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-orange-300 hover:bg-orange-500/15 rounded-xl transition-colors"
                      title="The people who are banned from this chat"
                    >
                      <ShieldOff className="w-3.5 h-3.5" />
                      <span>Banned{bans.length > 0 ? ` (${bans.length})` : ''}</span>
                    </button>
                  </div>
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
          ) : mode === 'add' ? (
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
                    // Leaving the picker drops the selection as well — the
                    // next visit starts from scratch.
                    setMode('members');
                    setError(null);
                    setSelected(new Set());
                    setCandidates([]);
                    setQuery('');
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
          ) : (
            /* ── Banned people ──────────────────────────────────────────── */
            <>
              <p className="text-[11px] leading-relaxed text-[#7f91a4] bg-[#0f1822] border border-[rgba(255,255,255,0.06)] rounded-xl px-3 py-2">
                A banned person is out of the chat and cannot be added back until
                the ban is lifted. Lifting the ban does not add them back — that is
                the "add people" action.
              </p>

              {bans.length === 0 ? (
                <p className="text-xs text-[#7f91a4] text-center py-6">
                  Nobody is banned from this chat.
                </p>
              ) : (
                <div className="space-y-1">
                  {bans.map((banEntry) => {
                    const name =
                      banEntry.user?.display_name ||
                      banEntry.user?.username ||
                      'Unknown';
                    const busy = busyUserId === banEntry.user_id;
                    return (
                      <div
                        key={banEntry.id}
                        data-ban-id={banEntry.user_id}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-xl hover:bg-[#1a2634] transition-colors"
                      >
                        <div className="flex items-center space-x-2.5 min-w-0">
                          <UserAvatar
                            name={name}
                            avatarUrl={banEntry.user?.avatar_url}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {name}
                            </div>
                            <div className="flex items-center space-x-1.5 mt-0.5">
                              <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border text-orange-300 bg-orange-500/15 border-orange-500/40">
                                Banned
                              </span>
                              {banEntry.reason && (
                                <span className="text-[10px] text-[#7f91a4] truncate">
                                  {banEntry.reason}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 flex-shrink-0">
                          {busy ? (
                            <Loader2 className="w-4 h-4 text-[#3fc5f0] animate-spin" />
                          ) : (
                            <button
                              onClick={() => unban(banEntry)}
                              data-testid={`unban-member-${banEntry.user_id}`}
                              className="px-2.5 py-1.5 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/15 rounded-lg transition-colors"
                              title="Lift the ban"
                            >
                              Lift ban
                            </button>
                          )}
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
                  data-testid="bans-back"
                  className="px-3 py-2 text-xs font-semibold text-[#7f91a4] hover:text-white hover:bg-[#242f3d] rounded-xl transition-colors"
                >
                  Back
                </button>
                <button
                  onClick={() => loadBans()}
                  className="px-3 py-2 text-xs font-semibold text-[#7f91a4] hover:text-white hover:bg-[#242f3d] rounded-xl transition-colors"
                >
                  Refresh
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
