import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import UserAvatar from './UserAvatar';
import api from '../services/api';
import InviteControls from './InviteControls';
import {
  GroupAdminService,
  type MemberRole,
} from '../services/groupAdmin.service';
import type { Chat, ChatBan, ChatMember, UserSummary } from '../types';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The chat whose members are shown. */
  chat: Chat | null;
  /** The account that is looking at the sheet. */
  currentUserId: string | null | undefined;
  /** Called when the user closes the sheet. */
  onClose: () => void;
  /** Called after the caller left the chat. */
  onLeft?: () => void;
}

/** What the sheet is showing. */
type Mode = 'members' | 'add' | 'bans';

/**
 * GroupMembersSheet — the member list, and the administration behind it.
 *
 * The sheet does three things, and it is explicit about which is which:
 *
 *  - it **shows** who is in the chat and what their role is,
 *  - it lets an owner or an admin **add**, **promote**, **demote**,
 *    **remove** and **ban** members — the rules are the backend's, and the
 *    phone refuses the actions the backend would refuse anyway, so the user
 *    gets an answer without a round trip,
 *  - it lets a member **leave**. The owner cannot: a chat without an owner
 *    has nobody who could administer it, so the ownership has to be handed
 *    over first.
 *
 * For a **channel** the sheet says what a channel is — broadcast-only, the
 * owner and the admins post, everybody else reads — because that is the
 * difference between a group and a channel, and it is not obvious later.
 *
 * The **ban** is the moderation half: a *ban* is a removal with a
 * consequence. A removed member can be added straight back; a banned one
 * cannot be added back until the ban is lifted, so the ban is the thing that
 * actually keeps somebody out.
 */
export default function GroupMembersSheet({
  visible,
  chat,
  currentUserId,
  onClose,
  onLeft,
}: Props) {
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
   * The state drives the disabled look; the ref is the *guard*. Two taps in
   * the same tick would both read the old state, so the ref is what actually
   * stops a second request from leaving the phone.
   */
  const inFlight = useRef(false);

  const chatId = chat?.id ?? '';

  const loadMembers = useCallback(async () => {
    if (!chatId) return;
    setLoading(true);
    setError(null);
    try {
      setMembers(await GroupAdminService.getMembers(chatId));
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not load the members');
    } finally {
      setLoading(false);
    }
  }, [chatId]);

  /**
   * Read the ban list.
   *
   * Only an administrator may read it — it names who was kept out and why —
   * so a plain member gets an error here. That is the backend's rule.
   */
  const loadBans = useCallback(async () => {
    if (!chatId) return;
    try {
      setBans(await GroupAdminService.getBans(chatId));
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not load the bans');
      setBans([]);
    }
  }, [chatId]);

  useEffect(() => {
    if (!visible) return;
    setMembers([]);
    setBans([]);
    setMode('members');
    setQuery('');
    setCandidates([]);
    setSelected(new Set());
    setError(null);
    loadMembers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, chatId]);

  const search = useCallback(async () => {
    if (!query.trim()) {
      setCandidates([]);
      return;
    }
    setSearching(true);
    try {
      const response = await api.searchUsers(query.trim());
      setCandidates(response.users || []);
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not search for people');
      setCandidates([]);
    } finally {
      setSearching(false);
    }
  }, [query]);

  /** The caller's own role in this chat. */
  const ownRole = members.find((m) => m.user_id === currentUserId)?.role;
  const canAdminister = ownRole === 'OWNER' || ownRole === 'ADMIN';
  const isOwner = ownRole === 'OWNER';

  /**
   * Run an administration action and refresh what it changed.
   *
   * The member list comes back from the reload, not from the state: the
   * removal route answers with `{ success: true }` and no list, so the count
   * has to come from the reload.
   *
   * The action returns the fresh **member** list when it has one; the ban
   * routes return the ban list instead, so they are run through
   * `runBanAction` below rather than being guessed at here.
   */
  const runAction = async (action: () => Promise<ChatMember[] | void>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setError(null);
    try {
      const next = await action();
      if (Array.isArray(next)) setMembers(next);
      else await loadMembers();
      return true;
    } catch (err: any) {
      setError(err?.message ? err.message : 'The action failed');
      return false;
    } finally {
      inFlight.current = false;
      setBusyUserId(null);
    }
  };

  /**
   * Run a ban action.
   *
   * A ban removes the member as well, so the member list has to be reloaded
   * too; the ban routes answer with the fresh ban list.
   */
  const runBanAction = async (action: () => Promise<ChatBan[]>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      setBans(await action());
      await loadMembers();
    } catch (err: any) {
      setError(err?.message ? err.message : 'The action failed');
    } finally {
      inFlight.current = false;
      setBusyUserId(null);
    }
  };

  const promote = (member: ChatMember) =>
    runAction(async () =>
      GroupAdminService.setRole(chatId, member.user_id, member.role === 'MEMBER' ? 'ADMIN' : 'MEMBER'),
    );

  const remove = (member: ChatMember) =>
    runAction(async () => {
      await GroupAdminService.removeMember(chatId, member.user_id);
    });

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

  /**
   * Ban a member.
   *
   * A ban is a removal with a consequence: the person cannot be added back
   * until the ban is lifted, so the button says so.
   */
  const ban = (member: ChatMember) =>
    runBanAction(() => GroupAdminService.banMember(chatId, member.user_id));

  /** Lift a ban. The person stays out; only the ban is lifted. */
  const unban = (banEntry: ChatBan) =>
    runBanAction(() => GroupAdminService.unbanMember(chatId, banEntry.user_id));

  const addSelected = async () => {
    if (selected.size === 0) {
      setError('Select at least one person');
      return;
    }
    const added = await runAction(async () =>
      GroupAdminService.addMembers(chatId, Array.from(selected)),
    );
    // A refusal (the person is banned, for instance) leaves the picker as it
    // was — the selection and the search are still there, so the user can
    // correct the mistake instead of starting over. The server's reason is
    // shown at the top of the sheet.
    if (!added) return;
    setSelected(new Set());
    setCandidates([]);
    setQuery('');
    setMode('members');
  };

  const leave = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      await GroupAdminService.leave(chatId);
      onLeft?.();
      onClose();
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not leave the chat');
    } finally {
      inFlight.current = false;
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

  const memberIds = new Set(members.map((m) => m.user_id));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} testID="group-members">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>
              {chat?.type === 'CHANNEL' ? 'Channel members' : 'Group members'}
            </Text>
            <TouchableOpacity onPress={onClose} style={styles.headerButton} testID="group-members-close">
              <Text style={styles.headerButtonText}>Close</Text>
            </TouchableOpacity>
          </View>

          {chat?.type === 'CHANNEL' ? (
            <Text style={styles.channelNote} testID="channel-note">
              A channel is broadcast-only: the owner and the admins post, everybody else reads.
            </Text>
          ) : null}

          {error ? (
            <View style={styles.errorBox} testID="group-members-error">
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          {mode === 'members' ? (
            <>
              {loading ? (
                <ActivityIndicator color="#4FC3F7" style={styles.loader} />
              ) : (
                <FlatList
                  data={members}
                  ListHeaderComponent={visible && canAdminister ?
                    <InviteControls key={chatId} admin={{ id: chatId, channel: chat?.type === 'CHANNEL', refresh: loadMembers }} />
                    : null}
                  keyExtractor={(member) => member.id}
                  style={styles.list}
                  ListEmptyComponent={
                    <Text style={styles.empty}>Nobody is in this chat yet.</Text>
                  }
                  renderItem={({ item }) => (
                    <View style={styles.memberRow} testID={`member-${item.user_id}`}>
                      <UserAvatar
                        uri={item.user?.avatar_url}
                        name={item.user?.display_name || item.user?.username || '?'}
                        size={36}
                        showStatus={false}
                      />
                      <View style={styles.memberInfo}>
                        <Text style={styles.memberName}>
                          {item.user?.display_name || item.user?.username || item.user_id}
                          {item.user_id === currentUserId ? ' (you)' : ''}
                        </Text>
                        <Text style={styles.memberRole}>{item.role}</Text>
                      </View>
                      {canAdminister && item.user_id !== currentUserId ? (
                        <View style={styles.memberActions}>
                          {item.role !== 'OWNER' ? (
                            <TouchableOpacity
                              style={styles.actionButton}
                              onPress={() => {
                                setBusyUserId(item.user_id);
                                promote(item);
                              }}
                              disabled={busyUserId === item.user_id}
                              testID={`promote-${item.user_id}`}>
                              <Text style={styles.actionText}>
                                {item.role === 'ADMIN' ? 'Demote' : 'Make admin'}
                              </Text>
                            </TouchableOpacity>
                          ) : null}
                          {item.role !== 'OWNER' ? (
                            <TouchableOpacity
                              style={[styles.actionButton, styles.dangerButton]}
                              onPress={() => {
                                setBusyUserId(item.user_id);
                                remove(item);
                              }}
                              disabled={busyUserId === item.user_id}
                              testID={`remove-${item.user_id}`}>
                              <Text style={[styles.actionText, styles.dangerText]}>Remove</Text>
                            </TouchableOpacity>
                          ) : null}
                          {canBan(item) ? (
                            <TouchableOpacity
                              style={[styles.actionButton, styles.banButton]}
                              onPress={() => {
                                setBusyUserId(item.user_id);
                                ban(item);
                              }}
                              disabled={busyUserId === item.user_id}
                              testID={`ban-${item.user_id}`}>
                              <Text style={[styles.actionText, styles.banText]}>Ban</Text>
                            </TouchableOpacity>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  )}
                />
              )}

              <View style={styles.footer}>
                {canAdminister ? (
                  <View style={styles.footerRow}>
                    <TouchableOpacity
                      style={styles.primaryBtn}
                      onPress={() => {
                        // Every visit to the picker is a fresh one: the old
                        // selection and the old search result are dropped, so
                        // a name that is still selected cannot be
                        // *deselected* by the next tap.
                        setMode('add');
                        setError(null);
                        setSelected(new Set());
                        setCandidates([]);
                        setQuery('');
                      }}
                      testID="open-add-members">
                      <Text style={styles.primaryBtnText}>Add people</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.secondaryBtn}
                      onPress={() => {
                        setMode('bans');
                        loadBans();
                      }}
                      testID="open-banned-members">
                      <Text style={styles.secondaryBtnText}>
                        Banned{bans.length > 0 ? ` (${bans.length})` : ''}
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
                {ownRole && ownRole !== 'OWNER' ? (
                  <TouchableOpacity
                    style={styles.secondaryBtn}
                    onPress={leave}
                    disabled={busyUserId === 'leave'}
                    testID="leave-chat">
                    <Text style={styles.secondaryBtnText}>Leave this chat</Text>
                  </TouchableOpacity>
                ) : null}
                {ownRole === 'OWNER' ? (
                  <Text style={styles.hint}>
                    You own this chat. Hand the ownership over before you can leave it.
                  </Text>
                ) : null}
              </View>
            </>
          ) : mode === 'add' ? (
            <>
              <TextInput
                style={styles.input}
                value={query}
                onChangeText={setQuery}
                onSubmitEditing={search}
                placeholder="Search for people"
                placeholderTextColor="#5E7A8E"
                autoCapitalize="none"
                autoCorrect={false}
                testID="member-search-input"
              />
              <TouchableOpacity style={styles.searchBtn} onPress={search} testID="member-search-button">
                <Text style={styles.searchBtnText}>{searching ? 'Searching…' : 'Search'}</Text>
              </TouchableOpacity>

              <FlatList
                data={candidates}
                keyExtractor={(user) => user.id}
                style={styles.list}
                ListEmptyComponent={
                  <Text style={styles.empty}>Search for somebody to add them.</Text>
                }
                renderItem={({ item }) => {
                  const already = memberIds.has(item.id);
                  return (
                    <TouchableOpacity
                      style={styles.memberRow}
                      onPress={() => !already && toggleCandidate(item.id)}
                      disabled={already}
                      testID={`candidate-${item.id}`}>
                      <UserAvatar
                        uri={item.avatar_url}
                        name={item.display_name || item.username || '?'}
                        size={36}
                        showStatus={false}
                      />
                      <View style={styles.memberInfo}>
                        <Text style={styles.memberName}>
                          {item.display_name || item.username}
                        </Text>
                        <Text style={styles.memberRole}>
                          {already ? 'Already in this chat' : `@${item.username}`}
                        </Text>
                      </View>
                      {selected.has(item.id) ? <Text style={styles.check}>✓</Text> : null}
                    </TouchableOpacity>
                  );
                }}
              />

              <View style={styles.footer}>
                <TouchableOpacity
                  style={styles.primaryBtn}
                  onPress={addSelected}
                  testID="add-members-confirm">
                  <Text style={styles.primaryBtnText}>
                    {selected.size > 0 ? `Add ${selected.size}` : 'Add people'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={() => {
                    // Leaving the picker drops the selection as well — the
                    // next visit starts from scratch.
                    setMode('members');
                    setError(null);
                    setSelected(new Set());
                    setCandidates([]);
                    setQuery('');
                  }}
                  testID="add-members-cancel">
                  <Text style={styles.secondaryBtnText}>Back</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            /* ── Banned people ──────────────────────────────────────────── */
            <>
              <Text style={styles.channelNote} testID="bans-note">
                A banned person is out of the chat and cannot be added back until
                the ban is lifted. Lifting the ban does not add them back — that is
                the "Add people" action.
              </Text>

              <FlatList
                data={bans}
                keyExtractor={(entry) => entry.id}
                style={styles.list}
                ListEmptyComponent={
                  <Text style={styles.empty}>Nobody is banned from this chat.</Text>
                }
                renderItem={({ item }) => (
                  <View style={styles.memberRow} testID={`ban-${item.user_id}`}>
                    <UserAvatar
                      uri={item.user?.avatar_url}
                      name={item.user?.display_name || item.user?.username || '?'}
                      size={36}
                      showStatus={false}
                    />
                    <View style={styles.memberInfo}>
                      <Text style={styles.memberName}>
                        {item.user?.display_name || item.user?.username || item.user_id}
                      </Text>
                      <Text style={styles.memberRole}>
                        {item.reason ? `Banned — ${item.reason}` : 'Banned'}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={styles.actionButton}
                      onPress={() => {
                        setBusyUserId(item.user_id);
                        unban(item);
                      }}
                      disabled={busyUserId === item.user_id}
                      testID={`unban-${item.user_id}`}>
                      <Text style={styles.actionText}>Lift ban</Text>
                    </TouchableOpacity>
                  </View>
                )}
              />

              <View style={styles.footer}>
                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={() => {
                    setMode('members');
                    setError(null);
                  }}
                  testID="bans-back">
                  <Text style={styles.secondaryBtnText}>Back</Text>
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    justifyContent: 'flex-end',
  },
  card: {
    backgroundColor: '#17212B',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderColor: '#242F3D',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 24,
    maxHeight: '90%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  title: {
    color: '#E8ECEF',
    fontSize: 17,
    fontWeight: '700',
  },
  headerButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  headerButtonText: {
    color: '#7E93A0',
    fontSize: 14,
  },
  channelNote: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 10,
  },
  errorBox: {
    backgroundColor: '#3D1E1E',
    borderWidth: 1,
    borderColor: '#EF5350',
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
  },
  errorText: {
    color: '#EF5350',
    fontSize: 13,
  },
  loader: {
    marginVertical: 20,
  },
  list: {
    maxHeight: 340,
  },
  empty: {
    color: '#5E7A8E',
    fontSize: 13,
    paddingVertical: 16,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 0.5,
    borderBottomColor: '#242F3D',
  },
  memberInfo: {
    flex: 1,
    marginLeft: 10,
  },
  memberName: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '500',
  },
  memberRole: {
    color: '#7E93A0',
    fontSize: 12,
    marginTop: 2,
  },
  memberActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  actionButton: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    marginLeft: 6,
    backgroundColor: '#1E2A38',
  },
  actionText: {
    color: '#E8ECEF',
    fontSize: 12,
  },
  dangerButton: {
    backgroundColor: '#3D1E1E',
  },
  dangerText: {
    color: '#EF5350',
  },
  banButton: {
    backgroundColor: '#3D2A16',
  },
  banText: {
    color: '#FFB74D',
  },
  footerRow: {
    flexDirection: 'row',
    gap: 8,
  },
  check: {
    color: '#4FC3F7',
    fontSize: 16,
    fontWeight: '700',
    paddingHorizontal: 8,
  },
  footer: {
    marginTop: 12,
    gap: 8,
  },
  primaryBtn: {
    backgroundColor: '#2B5278',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  secondaryBtn: {
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  secondaryBtnText: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  hint: {
    color: '#7E93A0',
    fontSize: 12,
    textAlign: 'center',
  },
  input: {
    backgroundColor: '#1E2C3A',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 15,
    marginTop: 6,
  },
  searchBtn: {
    alignSelf: 'flex-end',
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 8,
  },
  searchBtnText: {
    color: '#4FC3F7',
    fontSize: 13,
    fontWeight: '600',
  },
});
