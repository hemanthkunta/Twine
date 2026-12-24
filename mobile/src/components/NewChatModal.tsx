import React, { useEffect, useState } from 'react';
import InviteControls from './InviteControls';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  StyleSheet,
} from 'react-native';
import { User, Chat } from '../types';
import { useApp } from '../context/AppContext';
import api from '../services/api';
import { GroupAdminService } from '../services/groupAdmin.service';
import UserAvatar from './UserAvatar';

/** The chat types the modal can create. */
export type NewChatType = 'GROUP' | 'CHANNEL';

/** What the modal hands to whoever creates the chat. */
export interface NewChatGroupParams {
  title: string;
  memberIds: string[];
  type: NewChatType;
}

interface Props {
  visible: boolean;
  onClose: () => void;
  onOpenChat: (chat: Chat) => void;
  /**
   * Optional seam for the caller that owns the chat list.
   *
   * The modal creates the chat itself when this is absent (through the group
   * administration service, which is the same `POST /groups/create` the
   * browser uses), and adds it to the list through the app context. A caller
   * that wants to own the creation passes it here; that caller is then
   * responsible for the chat list.
   */
  onCreateGroup?: (params: NewChatGroupParams) => Promise<Chat>;
}

type Mode = 'direct' | 'group' | 'channel';

export default function NewChatModal({
  visible,
  onClose,
  onOpenChat,
  onCreateGroup,
}: Props) {
  const { createDirectChat, dispatch } = useApp();
  const [mode, setMode] = useState<Mode>('direct');
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [chatTitle, setChatTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchFailed, setSearchFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setUsers([]);
      setSelected(new Set());
      setChatTitle('');
      setError(null);
      setMode('direct');
      return;
    }
    let active = true;
    setLoading(true);
    setSearchFailed(false);
    const timer = setTimeout(() => {
      api.searchUsers(query.trim()).then(res => {
        if (active) setUsers(res.users || []);
      }).catch(() => {
        if (active) setSearchFailed(true);
      }).finally(() => { if (active) setLoading(false); });
    }, query ? 200 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [visible, query, attempt]);

  const toggleSelected = (userId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const openDirect = async (user: User) => {
    try {
      setCreating(true);
      setError(null);
      const chat = await createDirectChat(user.id);
      onClose();
      onOpenChat(chat);
    } catch (e: any) {
      setError(e.message || 'Failed to create chat');
    } finally {
      setCreating(false);
    }
  };

  /**
   * Create the group or the channel the tabs ask for.
   *
   * The backend takes both through the same route (`POST /groups/create`);
   * the `type` says whether everybody may post or only the admins. The
   * channel is broadcast-only, and the modal says so before the chat exists.
   */
  const createChat = async () => {
    const type: NewChatType = mode === 'channel' ? 'CHANNEL' : 'GROUP';
    const label = type === 'CHANNEL' ? 'Channel' : 'Group';
    if (!chatTitle.trim()) {
      setError(`${label} name is required`);
      return;
    }
    if (selected.size < 1) {
      setError('Select at least one member');
      return;
    }
    try {
      setCreating(true);
      setError(null);
      const title = chatTitle.trim();
      const memberIds = Array.from(selected);
      let chat: Chat;
      if (onCreateGroup) {
        chat = await onCreateGroup({ title, memberIds, type });
      } else {
        chat = await GroupAdminService.createGroup({ title, type, memberIds });
        // The chat list is the app context's; the created chat goes in front
        // of it, exactly as it did when the context created the group.
        dispatch({ type: 'ADD_CHAT', chat });
      }
      onClose();
      onOpenChat(chat);
    } catch (e: any) {
      setError(e.message || `Failed to create ${label.toLowerCase()}`);
    } finally {
      setCreating(false);
    }
  };

  const directoryStatus = loading ? (
    <ActivityIndicator color="#4FC3F7" style={styles.loader} />
  ) : searchFailed ? (
    <View style={styles.errorBox}>
      <Text accessibilityRole="alert" style={styles.errorText}>Could not search for people.</Text>
      <TouchableOpacity accessibilityRole="button" onPress={() => setAttempt(n => n + 1)}>
        <Text style={{ color: '#4FC3F7', padding: 12 }}>Retry search</Text>
      </TouchableOpacity>
    </View>
  ) : null;


  /** A channel is broadcast-only — the tabs say so before the chat exists. */
  const isChannel = mode === 'channel';

  return (
    <Modal visible={visible} animationType="slide" transparent={false} onRequestClose={onClose}>
      <View style={styles.container}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} style={styles.backButton}>
            <Text style={styles.backIcon}>←</Text>
          </TouchableOpacity>
          <Text style={styles.title}>New Chat</Text>
          <View style={styles.placeholder} />
        </View>

        <View style={styles.modeTabs}>
          <TouchableOpacity
            testID="new-chat-tab-direct"
            style={[styles.tab, mode === 'direct' && styles.tabActive]}
            onPress={() => setMode('direct')}>
            <Text style={[styles.tabText, mode === 'direct' && styles.tabTextActive]}>
              Direct
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            testID="new-chat-tab-group"
            style={[styles.tab, mode === 'group' && styles.tabActive]}
            onPress={() => setMode('group')}>
            <Text style={[styles.tabText, mode === 'group' && styles.tabTextActive]}>
              Group
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            testID="new-chat-tab-channel"
            style={[styles.tab, mode === 'channel' && styles.tabActive]}
            onPress={() => setMode('channel')}>
            <Text style={[styles.tabText, mode === 'channel' && styles.tabTextActive]}>
              Channel
            </Text>
          </TouchableOpacity>
        </View>

        {mode === 'direct' ? (
          <>
            {visible && <InviteControls />}
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder="Search by name or @username"
              placeholderTextColor="#5E7A8E"
              autoCapitalize="none"
            />

            {directoryStatus ?? (
              <FlatList
                data={users}
                keyExtractor={(item) => item.id}
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={styles.userRow}
                    disabled={creating}
                    onPress={() => openDirect(item)}
                    activeOpacity={0.7}>
                    <UserAvatar
                      uri={item.avatar_url}
                      name={item.display_name || item.username}
                      size={44}
                      isOnline={item.is_online}
                    />
                    <View style={styles.userInfo}>
                      <Text style={styles.userName} numberOfLines={1}>
                        {item.display_name || item.username}
                      </Text>
                      <Text style={styles.userHandle}>@{item.username}</Text>
                    </View>
                  </TouchableOpacity>
                )}
                ListEmptyComponent={
                  <View style={styles.empty}>
                    <Text style={styles.emptyTitle}>No users found</Text>
                    <Text style={styles.emptySubtitle}>Try a different search</Text>
                  </View>
                }
              />
            )}
          </>
        ) : (
          <View style={styles.groupContainer}>
            <TextInput
              testID="new-chat-title-input"
              style={styles.searchInput}
              value={chatTitle}
              onChangeText={setChatTitle}
              placeholder={isChannel ? 'Channel name' : 'Group name'}
              placeholderTextColor="#5E7A8E"
            />
            {isChannel && (
              <Text style={styles.channelHint} testID="new-chat-channel-hint">
                A channel is broadcast-only: admins post, everyone reads.
              </Text>
            )}
            <TextInput accessibilityLabel="Search members" style={styles.searchInput}
              value={query} onChangeText={setQuery} placeholder="Search by name or @username"
              placeholderTextColor="#5E7A8E" autoCapitalize="none" />
            <Text style={styles.selectedCount}>
              {selected.size} selected
            </Text>
            <FlatList
              data={directoryStatus ? [] : users}
              ListEmptyComponent={directoryStatus ?? <Text style={styles.emptyTitle}>No matching members</Text>}
              keyExtractor={(item) => item.id}
              renderItem={({ item }) => {
                const isSelected = selected.has(item.id);
                return (
                  <TouchableOpacity
                    testID={`new-chat-member-${item.id}`}
                    style={[styles.userRow, isSelected && styles.userRowSelected]}
                    onPress={() => toggleSelected(item.id)}
                    activeOpacity={0.7}>
                    <UserAvatar
                      uri={item.avatar_url}
                      name={item.display_name || item.username}
                      size={40}
                    />
                    <View style={styles.userInfo}>
                      <Text style={styles.userName} numberOfLines={1}>
                        {item.display_name || item.username}
                      </Text>
                      <Text style={styles.userHandle}>@{item.username}</Text>
                    </View>
                    <View style={[styles.checkbox, isSelected && styles.checkboxSelected]}>
                      {isSelected && <Text style={styles.checkboxIcon}>✓</Text>}
                    </View>
                  </TouchableOpacity>
                );
              }}
            />
            <TouchableOpacity
              testID="new-chat-create-button"
              style={[styles.createButton, creating && styles.createButtonDisabled]}
              onPress={createChat}
              disabled={creating}>
              {creating ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.createButtonText}>
                  {isChannel ? 'Create Channel' : 'Create Group'}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        )}

        {error && (
          <View style={styles.errorBox} testID="new-chat-error">
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}
      </View>
    </Modal>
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
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: 50,
    paddingBottom: 12,
    backgroundColor: '#17212B',
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  backButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backIcon: {
    color: '#E8ECEF',
    fontSize: 22,
  },
  title: {
    color: '#E8ECEF',
    fontSize: 18,
    fontWeight: '700',
  },
  placeholder: {
    width: 36,
  },
  modeTabs: {
    flexDirection: 'row',
    padding: 8,
    gap: 8,
    backgroundColor: '#17212B',
  },
  tab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: '#1E2C3A',
  },
  tabActive: {
    backgroundColor: '#2B5278',
  },
  tabText: {
    color: '#7E93A0',
    fontWeight: '600',
  },
  tabTextActive: {
    color: '#fff',
  },
  searchInput: {
    backgroundColor: '#15232E',
    borderRadius: 10,
    marginHorizontal: 12,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 15,
  },
  loader: {
    marginTop: 24,
  },
  userRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 0.5,
    borderBottomColor: '#242F3D',
  },
  userRowSelected: {
    backgroundColor: '#1B2C3D',
  },
  userInfo: {
    flex: 1,
    marginLeft: 12,
  },
  userName: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '600',
  },
  userHandle: {
    color: '#7E93A0',
    fontSize: 13,
    marginTop: 2,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#5E7A8E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxSelected: {
    backgroundColor: '#2B5278',
    borderColor: '#2B5278',
  },
  checkboxIcon: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  groupContainer: {
    flex: 1,
  },
  selectedCount: {
    color: '#7E93A0',
    fontSize: 13,
    marginHorizontal: 14,
    marginTop: 8,
  },
  channelHint: {
    color: '#7E93A0',
    fontSize: 12,
    marginHorizontal: 14,
    marginTop: 8,
  },
  createButton: {
    backgroundColor: '#2B5278',
    margin: 12,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  createButtonDisabled: {
    opacity: 0.6,
  },
  createButtonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
  empty: {
    alignItems: 'center',
    paddingTop: 60,
  },
  emptyTitle: {
    color: '#E8ECEF',
    fontSize: 16,
    fontWeight: '600',
  },
  emptySubtitle: {
    color: '#7E93A0',
    fontSize: 13,
    marginTop: 4,
  },
  errorBox: {
    backgroundColor: '#3D1E1E',
    margin: 12,
    padding: 10,
    borderRadius: 8,
  },
  errorText: {
    color: '#EF5350',
    textAlign: 'center',
    fontSize: 13,
  },
});
