import React, { useCallback, useEffect, useState } from 'react';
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
import {
  ThreadService,
  type Thread,
  type ThreadMessage,
  type ThreadReplyPayload,
} from '../services/thread.service';
import type { Chat, Message } from '../types';

interface Props {
  /** Whether the thread is on screen. */
  visible: boolean;
  /** The message the thread hangs off — shown as the head of the thread. */
  parentMessage: Message;
  /** The chat the thread belongs to. */
  chat: Chat;
  /** The account the thread is read as. */
  currentUserId: string;
  /** This installation's Signal device id. */
  deviceId: number;
  /** The other party of a direct chat; unused for groups. */
  peerUserId?: string | null;
  /** Called when the user closes the thread. */
  onClose: () => void;
  /**
   * Called with the reply the user wrote.
   *
   * The reply is not sent here — the socket belongs to the shell. The shell
   * sends it and may reject; a rejection keeps the text in the composer and
   * shows the reason, so a failed reply never silently eats what was typed.
   */
  onReply?: (payload: ThreadReplyPayload) => void | Promise<void>;
}

/**
 * ThreadView — the side branch of a conversation.
 *
 * The backend answers `GET /threads/:parentMessageId` with the parent and
 * every reply to it. The phone had no way to reach it.
 *
 * The states the user has to be able to tell apart:
 *
 *  - *loading* — the thread is being fetched.
 *  - *failed* — the server refused (or the network is down). The reason is
 *    shown. An empty thread is **not** shown behind it: "the server said no"
 *    and "there are no replies" are different facts.
 *  - *no replies* — the server answered with an empty list. That is the only
 *    honest way to say "nobody has replied".
 *  - *loaded* — the parent, the replies, and a composer.
 *
 * The replies are ciphertext like any other message, so they are opened by
 * `ThreadService` before they are rendered. A reply that cannot be opened
 * keeps its placeholder body — the user sees that it is sealed rather than
 * an empty bubble that looks like an empty message.
 */
export default function ThreadView({
  visible,
  parentMessage,
  chat,
  currentUserId,
  deviceId,
  peerUserId,
  onClose,
  onReply,
}: Props) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setThread(null);
    try {
      const loaded = await ThreadService.getThread(parentMessage.id, {
        currentUserId,
        deviceId,
        peerUserId: peerUserId ?? null,
        chat,
      });
      setThread(loaded);
    } catch (err: any) {
      setError(err?.message || 'Failed to load the thread');
    } finally {
      setLoading(false);
    }
  }, [parentMessage.id, currentUserId, deviceId, peerUserId, chat]);

  useEffect(() => {
    if (!visible) return;
    setDraft('');
    setReplyError(null);
    void load();
  }, [visible, load]);

  const handleReply = async () => {
    const payload = ThreadService.buildReplyPayload(parentMessage.id, draft);
    if (!payload || !onReply) return;
    setSending(true);
    setReplyError(null);
    try {
      await onReply(payload);
      setDraft('');
    } catch (err: any) {
      setReplyError(err?.message || 'The reply was not sent');
    } finally {
      setSending(false);
    }
  };

  const replies: ThreadMessage[] = thread?.messages ?? [];

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
      testID="thread-view"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>Thread</Text>
            <TouchableOpacity onPress={onClose} style={styles.closeButton} testID="thread-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          {loading ? (
            <View style={styles.body} testID="thread-loading">
              <ActivityIndicator color="#4FC3F7" />
              <Text style={styles.hint}>Loading the thread…</Text>
            </View>
          ) : error ? (
            <View style={styles.body} testID="thread-error">
              <Text style={styles.error}>{error}</Text>
              <TouchableOpacity style={styles.secondaryButton} onPress={() => void load()}>
                <Text style={styles.secondaryButtonText}>Try again</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.body}>
              <View style={styles.parentBlock} testID="thread-parent">
                <Text style={styles.senderName}>
                  {parentMessage.sender?.display_name ||
                    parentMessage.sender?.username ||
                    'Unknown'}
                </Text>
                <Text style={styles.messageText}>{parentMessage.content_text}</Text>
              </View>

              <Text style={styles.replyCount} testID="thread-reply-count">
                {replies.length === 1 ? '1 reply' : `${replies.length} replies`}
              </Text>

              {replies.length === 0 ? (
                <Text style={styles.empty} testID="thread-empty">
                  No replies yet
                </Text>
              ) : (
                <FlatList
                  data={replies}
                  keyExtractor={(item) => item.id}
                  style={styles.list}
                  renderItem={({ item }) => (
                    <View style={styles.replyBlock} testID={`thread-reply-${item.id}`}>
                      <Text style={styles.senderName}>
                        {item.sender?.display_name || item.sender?.username || 'Unknown'}
                      </Text>
                      <Text style={styles.messageText}>{item.content_text}</Text>
                    </View>
                  )}
                />
              )}

              {onReply ? (
                <View style={styles.composer}>
                  {replyError ? (
                    <Text style={styles.error} testID="thread-reply-error">
                      {replyError}
                    </Text>
                  ) : null}
                  <View style={styles.composerRow}>
                    <TextInput
                      style={styles.input}
                      value={draft}
                      onChangeText={setDraft}
                      placeholder="Write a reply…"
                      placeholderTextColor="#7d8b99"
                      multiline
                      testID="thread-reply-input"
                    />
                    <TouchableOpacity
                      style={styles.sendButton}
                      onPress={() => void handleReply()}
                      disabled={sending || draft.trim().length === 0}
                      testID="thread-reply-send"
                    >
                      {sending ? (
                        <ActivityIndicator color="#fff" size="small" />
                      ) : (
                        <Text style={styles.sendButtonText}>Send</Text>
                      )}
                    </TouchableOpacity>
                  </View>
                </View>
              ) : null}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'flex-end',
  },
  card: {
    backgroundColor: '#17212b',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    maxHeight: '85%',
    paddingBottom: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#2f3b47',
  },
  headerTitle: { color: '#f5f7fa', fontSize: 17, fontWeight: '600' },
  closeButton: { padding: 4 },
  closeIcon: { color: '#8b98a5', fontSize: 18 },
  body: { paddingHorizontal: 16, paddingTop: 14, gap: 10 },
  hint: { color: '#8b98a5', fontSize: 13, textAlign: 'center' },
  error: { color: '#ff6b6b', fontSize: 13 },
  empty: { color: '#8b98a5', fontSize: 14, fontStyle: 'italic', paddingVertical: 12 },
  parentBlock: {
    backgroundColor: '#202b36',
    borderRadius: 10,
    padding: 12,
    borderLeftWidth: 3,
    borderLeftColor: '#4FC3F7',
  },
  replyBlock: {
    backgroundColor: '#202b36',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  senderName: { color: '#4FC3F7', fontSize: 12, fontWeight: '600', marginBottom: 2 },
  messageText: { color: '#f5f7fa', fontSize: 14 },
  replyCount: { color: '#8b98a5', fontSize: 12, marginTop: 4 },
  list: { maxHeight: 280 },
  composer: { marginTop: 10, gap: 6 },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: {
    flex: 1,
    backgroundColor: '#202b36',
    borderRadius: 10,
    color: '#f5f7fa',
    paddingHorizontal: 12,
    paddingVertical: 10,
    maxHeight: 100,
  },
  sendButton: {
    backgroundColor: '#2AABEE',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  sendButtonText: { color: '#fff', fontWeight: '600' },
  secondaryButton: {
    borderWidth: 1,
    borderColor: '#4FC3F7',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    alignSelf: 'flex-start',
  },
  secondaryButtonText: { color: '#4FC3F7', fontSize: 13 },
});
