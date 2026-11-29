import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { BlockService } from '../services/block.service';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The contact to block. */
  targetUserId: string;
  /** The contact's name, when the client knows it. */
  targetUserName?: string;
  /** The signed-in account's own id — blocking yourself is refused. */
  selfUserId?: string | null;
  /** Called when the user closes the sheet. */
  onClose: () => void;
  /** Called with the id the server confirmed as blocked. */
  onBlocked?: (userId: string) => void;
  /**
   * Performs the block.
   *
   * The default is `BlockService.block` — the sheet owns the request. A
   * caller that has to keep its own state in step (the chat list has to
   * lose the conversation) passes its own handler here; it must resolve with
   * the id the server confirmed, and reject when the server refused.
   */
  onBlock?: (userId: string) => Promise<string>;
}

/**
 * BlockContactSheet — blocking one contact.
 *
 * The sheet says exactly what blocking does, because "block" is usually
 * promised to mean more than it does:
 *
 *  - The server refuses the delivery in **both** directions
 *    (`BlockService.isBlocked` is symmetric): neither of you can send
 *    messages to the other, and calls are refused.
 *  - The conversation is **not** deleted. The client hides the chat from the
 *    chat list while the contact is blocked, and unblocking brings it back.
 *  - The other side is **not** told. The backend has no notification for it,
 *    so the sheet does not claim one.
 */
export default function BlockContactSheet({
  visible,
  targetUserId,
  targetUserName,
  selfUserId,
  onClose,
  onBlocked,
  onBlock,
}: Props) {
  const [confirming, setConfirming] = useState(false);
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

  useEffect(() => {
    if (!visible) return;
    setConfirming(false);
    setError(null);
    setStatus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, targetUserId]);

  const block = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const blocked = onBlock
        ? await onBlock(targetUserId)
        : await BlockService.block(targetUserId, selfUserId);
      setConfirming(false);
      onBlocked?.(blocked);
      setStatus('The contact was blocked.');
    } catch (err: any) {
      setError(
        err?.message ? `Could not block the contact: ${err.message}` : 'Could not block the contact',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const name = targetUserName?.trim() || 'this contact';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="block-contact-modal"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title} testID="block-contact-title">
              Block {name}?
            </Text>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              testID="block-contact-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.body}>
            <Text style={styles.note} testID="block-contact-note">
              Messages in both directions are refused, and calls are refused. Your chat with them
              is hidden from your chat list. The conversation itself is not deleted — unblocking
              brings it back. They are not told that you blocked them.
            </Text>

            {confirming ? (
              <View style={styles.confirmBox} testID="block-contact-confirm-box">
                <Text style={styles.confirmTitle}>Block {name}?</Text>
                <Text style={styles.confirmText}>
                  You will not be able to message each other until you unblock them.
                </Text>
                <View style={styles.confirmActions}>
                  <TouchableOpacity
                    onPress={() => setConfirming(false)}
                    disabled={busy}
                    accessibilityRole="button"
                    style={styles.cancelButton}
                    testID="block-contact-cancel"
                  >
                    <Text style={styles.cancelText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => {
                      void block();
                    }}
                    disabled={busy}
                    accessibilityRole="button"
                    style={styles.confirmButton}
                    testID="block-contact-confirm"
                  >
                    <Text style={styles.confirmButtonText}>Block contact</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <TouchableOpacity
                onPress={() => setConfirming(true)}
                disabled={busy}
                accessibilityRole="button"
                accessibilityState={{ disabled: busy }}
                style={styles.actionButton}
                testID="block-contact-action"
              >
                <Text style={styles.actionText}>Block contact</Text>
              </TouchableOpacity>
            )}

            {busy ? (
              <View style={styles.busyRow}>
                <ActivityIndicator color="#4FC3F7" size="small" testID="block-contact-busy" />
                <Text style={styles.busyText}>Working…</Text>
              </View>
            ) : null}

            {error ? (
              <Text style={styles.error} testID="block-contact-error">
                {error}
              </Text>
            ) : null}

            {status ? (
              <Text style={styles.status} testID="block-contact-status">
                {status}
              </Text>
            ) : null}
          </View>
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
  title: {
    flex: 1,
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
  body: {
    padding: 16,
    gap: 12,
  },
  note: {
    color: '#E8ECEF',
    fontSize: 13,
    lineHeight: 19,
  },
  actionButton: {
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#E5484D',
  },
  actionText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  confirmBox: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#F87171',
    backgroundColor: '#2A1C1C',
    padding: 12,
    gap: 8,
  },
  confirmTitle: {
    color: '#F87171',
    fontSize: 14,
    fontWeight: '700',
  },
  confirmText: {
    color: '#E8ECEF',
    fontSize: 12,
    lineHeight: 17,
  },
  confirmActions: {
    flexDirection: 'row',
    gap: 8,
  },
  cancelButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  cancelText: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
  confirmButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#E5484D',
  },
  confirmButtonText: {
    color: '#FFFFFF',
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
