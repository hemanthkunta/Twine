import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  parseScheduledAt,
  ScheduledMessageService,
  type ScheduledMessage,
} from '../services/scheduled.service';

interface Props {
  chatId: string;
  onClose: () => void;
}

/** The scheduled time, as the user should read it. */
function formatWhen(value: string): string {
  const date = parseScheduledAt(value);
  if (!date) return value;
  return date.toLocaleString();
}

/**
 * ScheduledMessagesSheet — the pending scheduled messages of one chat.
 *
 * The sheet renders an always-visible modal: the parent renders it only when
 * it wants it on screen.
 *
 * The list is the caller's own pending messages — the server answers with
 * the rows *this* user still has to send in *this* chat (`sent_message_id IS
 * NULL`), earliest first. Three states are told apart on purpose:
 *
 *  - **loading** — the list is on its way;
 *  - **empty** — the server answered with no pending message;
 *  - **error** — the server refused (or the phone is offline). An empty
 *    screen is never shown for a failed request: "nothing is scheduled" and
 *    "we could not find out" are different answers.
 *
 * Cancelling a message asks the server to delete the row. The row only
 * disappears when the server says so — a refused cancel keeps the message on
 * screen, because it is still queued.
 */
export default function ScheduledMessagesSheet({ chatId, onClose }: Props) {
  const [items, setItems] = useState<ScheduledMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await ScheduledMessageService.listPending(chatId));
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not load scheduled messages: ${err.message}`
          : 'Could not load scheduled messages',
      );
    } finally {
      setLoading(false);
    }
  }, [chatId]);

  useEffect(() => {
    void load();
  }, [load]);

  const cancel = async (id: string) => {
    if (cancellingId) return;
    setCancellingId(id);
    setCancelError(null);
    try {
      await ScheduledMessageService.cancel(id);
      // The server deleted the row — only now is it gone.
      setItems((current) => current.filter((item) => item.id !== id));
    } catch (err: any) {
      setCancelError(
        err?.message
          ? `Could not cancel the scheduled message: ${err.message}`
          : 'Could not cancel the scheduled message',
      );
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="scheduled-sheet-modal"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>Scheduled Messages</Text>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              testID="scheduled-sheet-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          {loading ? (
            <View style={styles.centered} testID="scheduled-loading">
              <ActivityIndicator color="#4FC3F7" />
              <Text style={styles.hint}>Loading scheduled messages…</Text>
            </View>
          ) : error ? (
            <View style={styles.centered} testID="scheduled-error">
              <Text style={styles.error}>{error}</Text>
              <TouchableOpacity
                onPress={() => void load()}
                style={styles.retryButton}
                testID="scheduled-retry"
                accessibilityRole="button"
              >
                <Text style={styles.retryText}>Try again</Text>
              </TouchableOpacity>
            </View>
          ) : items.length === 0 ? (
            <View style={styles.centered} testID="scheduled-empty">
              <Text style={styles.hint}>
                No scheduled messages in this chat yet.
              </Text>
            </View>
          ) : (
            <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
              {items.map((item) => (
                <View key={item.id} style={styles.row} testID={`scheduled-row-${item.id}`}>
                  <View style={styles.rowText}>
                    <Text style={styles.rowContent} numberOfLines={3}>
                      {item.content_text}
                    </Text>
                    <Text style={styles.rowTime} testID={`scheduled-time-${item.id}`}>
                      {formatWhen(item.scheduled_at)}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => void cancel(item.id)}
                    disabled={cancellingId !== null}
                    accessibilityRole="button"
                    accessibilityLabel="Cancel scheduled message"
                    accessibilityState={{ disabled: cancellingId !== null }}
                    style={styles.cancelButton}
                    testID={`scheduled-cancel-${item.id}`}
                  >
                    <Text style={styles.cancelText}>
                      {cancellingId === item.id ? '…' : 'Cancel'}
                    </Text>
                  </TouchableOpacity>
                </View>
              ))}
            </ScrollView>
          )}

          {cancelError ? (
            <Text style={styles.error} testID="scheduled-cancel-error">
              {cancelError}
            </Text>
          ) : null}

          <Text style={styles.footer} testID="scheduled-sheet-note">
            The server keeps these messages in plaintext and sends them when its sweep runs —
            about every 15 seconds after their time.
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    maxHeight: '80%',
    backgroundColor: '#17212B',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#242F3D',
    padding: 16,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    color: '#E8ECEF',
    fontSize: 16,
    fontWeight: '700',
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
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 28,
    gap: 10,
  },
  hint: {
    color: '#7E93A0',
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  error: {
    color: '#F87171',
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  retryButton: {
    backgroundColor: '#1E2A38',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  retryText: {
    color: '#4FC3F7',
    fontSize: 12,
    fontWeight: '700',
  },
  list: {
    maxHeight: 360,
  },
  listContent: {
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#242F3D',
    padding: 12,
  },
  rowText: {
    flex: 1,
    gap: 4,
  },
  rowContent: {
    color: '#E8ECEF',
    fontSize: 14,
    lineHeight: 19,
  },
  rowTime: {
    color: '#4FC3F7',
    fontSize: 11,
    fontWeight: '700',
  },
  cancelButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  cancelText: {
    color: '#F87171',
    fontSize: 12,
    fontWeight: '700',
  },
  footer: {
    color: '#7E93A0',
    fontSize: 11,
    lineHeight: 16,
  },
});
