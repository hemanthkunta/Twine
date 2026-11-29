import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import ForwardService, { isPlaceholderBody } from '../services/forward.service';
import E2EEService from '../services/e2ee';
import OfflineStorageService from '../services/offlineStorage';
import type { Chat, Message } from '../types';

export interface ForwardPickerModalProps {
  /** Whether the modal is on screen. */
  visible: boolean;
  /** The message that is forwarded. */
  message: Message;
  /** The chat the message lives in — it carries the peer and the chat type. */
  sourceChat?: Chat;
  /** The chats the message can be forwarded to. */
  chats: Chat[];
  /** The account that forwards the message. */
  currentUserId: string;
  /** This installation's Signal device id. */
  deviceId: number;
  /** The user closed the modal. */
  onClose: () => void;
  /** The server created the forwarded messages. */
  onForwarded: (targetChatIds: string[], messages: Message[]) => void;
}

/** The name of a chat: its title, its peer or, as a last resort, "Chat". */
function chatTitle(chat: Chat): string {
  return (
    chat.title ||
    chat.peer_user?.display_name ||
    chat.peer_user?.username ||
    'Chat'
  );
}

/**
 * ForwardPickerModal — choose where a message is forwarded to.
 *
 * The sheet is where the user finds out what a forward will and will not do,
 * so it has to tell the truth about three things:
 *
 *  - **What is being forwarded.** The preview shows the body as it is on this
 *    device. A message that could not be opened is shown as such — the
 *    service refuses to forward it, and the sheet says so before the user
 *    presses the button.
 *  - **Where it can go.** A chat that cannot be sealed cannot receive an
 *    encrypted copy of an encrypted message, and it is marked as such and
 *    cannot be picked. Silently downgrading the message to plaintext would
 *    undo the encryption the user thought they had.
 *  - **What the server answered.** A refusal is shown in full; the sheet
 *    stays open and nothing is reported as forwarded.
 *
 * The rules themselves live in `ForwardService` — the sheet only reports them.
 */
export default function ForwardPickerModal({
  visible,
  message,
  sourceChat,
  chats,
  currentUserId,
  deviceId,
  onClose,
  onForwarded,
}: ForwardPickerModalProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hideAttribution, setHideAttribution] = useState(false);
  const [query, setQuery] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** The source was sealed: the copy has to be sealed again for every chat. */
  const sourceIsEncrypted = Boolean(message.ciphertext_payload);
  /** The body could not be opened on this device. */
  const sourceIsUnreadable =
    sourceIsEncrypted &&
    (!message.content_text || isPlaceholderBody(message.content_text));

  useEffect(() => {
    if (!visible) {
      setSelected(new Set());
      setHideAttribution(false);
      setQuery('');
      setError(null);
      setSending(false);
    }
  }, [visible]);

  const filteredChats = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return chats;
    return chats.filter((chat) => {
      const haystack = [
        chat.title,
        chat.peer_user?.display_name,
        chat.peer_user?.username,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [chats, query]);

  /** Can this chat receive a sealed copy of the message? */
  const canReceive = (chat: Chat): boolean => {
    if (!sourceIsEncrypted) return true;
    return E2EEService.canSeal(chat);
  };

  const toggle = (chat: Chat) => {
    if (!canReceive(chat)) return;
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(chat.id)) next.delete(chat.id);
      else next.add(chat.id);
      return next;
    });
  };

  const handleForward = async () => {
    if (selected.size === 0 || sending) return;
    setSending(true);
    setError(null);
    try {
      const targetChats = chats.filter((chat) => selected.has(chat.id));
      const outcome = await ForwardService.forward({
        message,
        sourceChat,
        targetChats,
        currentUserId,
        deviceId,
        hideAttribution,
      });

      // The body of a sealed copy is only known here, and a Signal body is
      // single-use — so it is kept on the device. A cache failure must not
      // undo a forward the server already made.
      try {
        await OfflineStorageService.saveMessagesLocally(
          currentUserId,
          outcome.messages,
        );
      } catch (cacheError) {
        console.warn('Forwarded messages could not be cached locally', cacheError);
      }

      onForwarded(outcome.targetChatIds, outcome.messages);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to forward the message');
    } finally {
      setSending(false);
    }
  };

  const previewText =
    message.type === 'TEXT'
      ? message.content_text || (sourceIsEncrypted ? '[Encrypted message]' : '')
      : `[${message.type.toLowerCase()}]`;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
      testID="forward-modal">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>Forward message</Text>
              <Text style={styles.preview} testID="forward-preview" numberOfLines={2}>
                {previewText}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeButton} testID="forward-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          {sourceIsEncrypted ? (
            <Text style={styles.note} testID="forward-encrypted-note">
              This message is encrypted. It is opened on this device and sealed again for every
              destination.
            </Text>
          ) : null}

          {sourceIsUnreadable ? (
            <Text style={styles.warning} testID="forward-source-warning">
              This message has not been opened on this device yet. Open it before forwarding it.
            </Text>
          ) : null}

          <TextInput
            style={styles.search}
            value={query}
            onChangeText={setQuery}
            placeholder="Search chats…"
            placeholderTextColor="#5E7A8E"
            autoCapitalize="none"
            testID="forward-search"
          />

          <Text style={styles.selectedCount} testID="forward-selected-count">
            {selected.size} selected
          </Text>

          <FlatList
            style={styles.list}
            data={filteredChats}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => {
              const isSelected = selected.has(item.id);
              const usable = canReceive(item);
              return (
                <TouchableOpacity
                  onPress={() => toggle(item)}
                  disabled={!usable}
                  activeOpacity={0.7}
                  style={[styles.row, isSelected && styles.rowSelected, !usable && styles.rowDisabled]}
                  testID={`forward-chat-${item.id}`}>
                  <View style={styles.rowText}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {chatTitle(item)}
                    </Text>
                    <Text style={styles.rowType}>{item.type.toLowerCase()}</Text>
                    {!usable ? (
                      <Text
                        style={styles.rowUnavailable}
                        testID={`forward-chat-${item.id}-unavailable`}>
                        Cannot receive encrypted forwards
                      </Text>
                    ) : null}
                  </View>
                  <View style={[styles.checkbox, isSelected && styles.checkboxSelected]}>
                    {isSelected ? (
                      <Text style={styles.checkboxIcon} testID={`forward-chat-${item.id}-selected`}>
                        ✓
                      </Text>
                    ) : null}
                  </View>
                </TouchableOpacity>
              );
            }}
            ListEmptyComponent={
              <Text style={styles.empty} testID="forward-empty">
                No chats found
              </Text>
            }
          />

          {error ? (
            <Text style={styles.error} testID="forward-error">
              {error}
            </Text>
          ) : null}

          <View style={styles.toggleRow}>
            <View style={styles.toggleText}>
              <Text style={styles.toggleTitle}>Hide sender name</Text>
              <Text style={styles.toggleHint}>
                The recipients see “Forwarded” without the original sender
              </Text>
            </View>
            <Switch
              value={hideAttribution}
              onValueChange={setHideAttribution}
              trackColor={{ false: '#2B3A4C', true: '#2F88FF' }}
              thumbColor="#E8ECEF"
              testID="forward-hide-attribution"
            />
          </View>

          <TouchableOpacity
            onPress={handleForward}
            disabled={selected.size === 0 || sending}
            style={[styles.submit, (selected.size === 0 || sending) && styles.submitDisabled]}
            testID="forward-submit">
            {sending ? (
              <ActivityIndicator color="#fff" size="small" testID="forward-sending" />
            ) : (
              <Text style={styles.submitText}>
                {selected.size > 0 ? `Forward (${selected.size})` : 'Forward'}
              </Text>
            )}
          </TouchableOpacity>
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
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderColor: '#242F3D',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 28,
    maxHeight: '90%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  headerText: {
    flex: 1,
    paddingRight: 12,
  },
  title: {
    color: '#E8ECEF',
    fontSize: 17,
    fontWeight: '700',
  },
  preview: {
    color: '#7E93A0',
    fontSize: 13,
    marginTop: 4,
  },
  closeButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeIcon: {
    color: '#7E93A0',
    fontSize: 16,
  },
  note: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 10,
  },
  warning: {
    color: '#F5B942',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 10,
  },
  search: {
    backgroundColor: '#15232E',
    borderRadius: 10,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 15,
  },
  selectedCount: {
    color: '#7E93A0',
    fontSize: 13,
    marginTop: 10,
  },
  list: {
    marginTop: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  rowSelected: {
    backgroundColor: '#1B2C3D',
  },
  rowDisabled: {
    opacity: 0.55,
  },
  rowText: {
    flex: 1,
    paddingRight: 12,
  },
  rowTitle: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '600',
  },
  rowType: {
    color: '#7E93A0',
    fontSize: 12,
    marginTop: 2,
  },
  rowUnavailable: {
    color: '#F5B942',
    fontSize: 12,
    marginTop: 4,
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
  empty: {
    color: '#7E93A0',
    fontSize: 13,
    textAlign: 'center',
    paddingVertical: 24,
  },
  error: {
    color: '#F87171',
    fontSize: 13,
    lineHeight: 18,
    marginTop: 12,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 14,
  },
  toggleText: {
    flex: 1,
    paddingRight: 12,
  },
  toggleTitle: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  toggleHint: {
    color: '#7E93A0',
    fontSize: 11,
    marginTop: 2,
  },
  submit: {
    backgroundColor: '#2B5278',
    marginTop: 16,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  submitDisabled: {
    opacity: 0.5,
  },
  submitText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
});
