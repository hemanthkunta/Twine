import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { BlockService } from '../services/block.service';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /**
   * The names the client already knows.
   *
   * The backend's blocked list is a list of **ids** — there is no route that
   * resolves a user profile by id. So the names come from the chat list the
   * client already holds; a contact it does not know is shown by id rather
   * than by a made-up name.
   */
  knownContacts?: Array<{ id: string; name: string }>;
  /** Called when the user closes the sheet. */
  onClose: () => void;
  /** Called with the id the server confirmed as unblocked. */
  onUnblocked?: (userId: string) => void;
  /**
   * Performs the unblock.
   *
   * The default is `BlockService.unblock` — the sheet owns the request. A
   * caller that has to keep its own state in step (the chat list has to get
   * the conversation back) passes its own handler here; it must resolve with
   * the id the server confirmed, and reject when the server refused.
   */
  onUnblock?: (userId: string) => Promise<string>;
}

/**
 * BlockedContactsSheet — the contacts this account has blocked.
 *
 * The sheet lists what the server says is blocked and offers one way out:
 * unblocking. It does not claim that anything was deleted when the contact
 * was blocked — the conversation is still on the server and comes back when
 * the contact is unblocked.
 */
export default function BlockedContactsSheet({
  visible,
  knownContacts,
  onClose,
  onUnblocked,
  onUnblock,
}: Props) {
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  /**
   * Whether a request is on its way — as a ref, not as state.
   *
   * The state drives the disabled look; the ref is the *guard*. Two taps in
   * the same tick would both read the old state, so the ref is what actually
   * stops a second request from leaving the phone.
   */
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setBlockedIds(await BlockService.list());
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not load the blocked contacts: ${err.message}`
          : 'Could not load the blocked contacts',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setStatus(null);
    void load();
  }, [visible, load]);

  const unblock = async (userId: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const unblocked = onUnblock
        ? await onUnblock(userId)
        : await BlockService.unblock(userId);
      // The list is read again rather than patched: the server owns it.
      await load();
      onUnblocked?.(unblocked);
      setStatus('The contact was unblocked. Your chat with them is back.');
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not unblock the contact: ${err.message}`
          : 'Could not unblock the contact',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const nameOf = (userId: string): string => {
    const known = knownContacts?.find((contact) => contact.id === userId);
    return known?.name?.trim() || userId;
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="blocked-contacts-modal"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title} testID="blocked-contacts-title">
                Blocked contacts
              </Text>
              <Text style={styles.subtitle}>Messages in both directions are refused</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              testID="blocked-contacts-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {loading ? (
              <View style={styles.busyRow}>
                <ActivityIndicator color="#4FC3F7" size="small" testID="blocked-contacts-loading" />
                <Text style={styles.busyText}>Loading…</Text>
              </View>
            ) : null}

            {error ? (
              <Text style={styles.error} testID="blocked-contacts-error">
                {error}
              </Text>
            ) : null}

            {status ? (
              <Text style={styles.status} testID="blocked-contacts-status">
                {status}
              </Text>
            ) : null}

            {!loading && blockedIds.length === 0 ? (
              <Text style={styles.empty} testID="blocked-contacts-empty">
                You have not blocked anybody.
              </Text>
            ) : null}

            {blockedIds.map((userId) => (
              <View key={userId} style={styles.row} testID={`blocked-contact-row-${userId}`}>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{nameOf(userId)}</Text>
                  <Text style={styles.hint}>{userId}</Text>
                </View>
                <TouchableOpacity
                  onPress={() => {
                    void unblock(userId);
                  }}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: busy }}
                  style={styles.actionButton}
                  testID={`blocked-contact-unblock-${userId}`}
                >
                  <Text style={styles.actionText}>Unblock</Text>
                </TouchableOpacity>
              </View>
            ))}
          </ScrollView>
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
    maxHeight: '90%',
    backgroundColor: '#17212B',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#242F3D',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  headerText: {
    flex: 1,
  },
  title: {
    color: '#E8ECEF',
    fontSize: 16,
    fontWeight: '700',
  },
  subtitle: {
    color: '#7E93A0',
    fontSize: 12,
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
  body: {
    flexGrow: 0,
  },
  bodyContent: {
    padding: 16,
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    backgroundColor: '#1E2A38',
    padding: 12,
    marginTop: 8,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  hint: {
    color: '#7E93A0',
    fontSize: 11,
  },
  empty: {
    color: '#7E93A0',
    fontSize: 13,
    fontStyle: 'italic',
  },
  actionButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2F88FF',
  },
  actionText: {
    color: '#4FC3F7',
    fontSize: 13,
    fontWeight: '700',
  },
  busyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  busyText: {
    color: '#7E93A0',
    fontSize: 12,
  },
  error: {
    color: '#F87171',
    fontSize: 12,
    lineHeight: 17,
  },
  status: {
    color: '#31C48D',
    fontSize: 12,
    lineHeight: 17,
  },
});
