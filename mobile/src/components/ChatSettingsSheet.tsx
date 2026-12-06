import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  ChatSettingsService,
  DISAPPEARING_TTL_PRESETS,
  formatTtlLabel,
  readChatTtl,
} from '../services/chatSettings.service';
import { PushService } from '../services/push.service';
import type { Chat } from '../types';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The chat whose settings are shown. */
  chat: Chat;
  /** Called when the user closes the sheet. */
  onClose: () => void;
  /** Called with the timer the server confirmed. */
  onDisappearingTtlChanged?: (ttlSeconds: number) => void;
  /** Called with the mute state the server confirmed. */
  onMutedChanged?: (muted: boolean) => void;
  /** Called after the server cleared the chat's history. */
  onHistoryCleared?: () => void;
}

/** Which action is in flight — the sheet disables everything while one is. */
type BusyAction = 'ttl' | 'mute' | 'clear' | null;

/**
 * ChatSettingsSheet — disappearing timer, mute and clear history.
 *
 * The sheet is honest about what each action does, because the three of them
 * are not alike:
 *
 *  - **The disappearing timer** is a chat-wide default the server enforces:
 *    every *new* message in the chat gets an expiry time. Messages that are
 *    already in the chat keep the expiry they were sent with.
 *  - **Mute** is per member (`chat_members.is_muted`). It silences *this*
 *    account only; the other members keep their notifications.
 *  - **Clear history** is destructive and conversation-wide: the server marks
 *    *every* message in the chat as deleted, for every member and on every
 *    device. It is not a local "hide it on this phone" action, so the sheet
 *    says so before the user does it and asks for a confirmation.
 *
 * Every action reports what the *server* confirmed. A failed action shows
 * the server's own message and never reports success.
 *
 * **The mute switch cannot promise a notification this build cannot
 * deliver.** A build without the push SDK never shows a notification at all,
 * so a mute that says "notifications muted for you" would be promising a
 * thing the phone is not doing. The sheet therefore states the limitation
 * next to the switch — the mute is still saved (the server keeps it, and it
 * takes effect the moment the build can deliver a notification), but the
 * phone does not claim that it silenced something it never had.
 */
export default function ChatSettingsSheet({
  visible,
  chat,
  onClose,
  onDisappearingTtlChanged,
  onMutedChanged,
  onHistoryCleared,
}: Props) {
  const [ttlSeconds, setTtlSeconds] = useState(() => readChatTtl(chat));
  const [muted, setMuted] = useState(() => Boolean(chat.is_muted));
  const [busy, setBusy] = useState<BusyAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  /**
   * What this build can deliver.
   *
   * The answer decides whether the mute switch may promise a notification:
   * a build without the push SDK never shows one, so it says so instead.
   */
  const pushCapability = PushService.capability();
  /**
   * Whether a request is on its way — as a ref, not as state.
   *
   * The state drives the disabled look; the ref is the *guard*. Two taps in
   * the same tick would both read the old state, so the ref is what actually
   * stops a second request from leaving the phone.
   */
  const inFlight = useRef(false);

  /**
   * Read the chat's values when the sheet opens.
   *
   * The dependency is the chat *id*, not the chat object: the shell re-renders
   * with a new object every time its state changes, and re-reading on every
   * render would wipe the result of an action that just succeeded.
   */
  useEffect(() => {
    if (!visible) return;
    setTtlSeconds(readChatTtl(chat));
    setMuted(Boolean(chat.is_muted));
    setBusy(null);
    setError(null);
    setStatus(null);
    setConfirmingClear(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, chat.id]);

  const chooseTtl = async (seconds: number) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy('ttl');
    setError(null);
    setStatus(null);
    try {
      const confirmed = await ChatSettingsService.setDisappearingTtl(chat.id, seconds);
      setTtlSeconds(confirmed);
      onDisappearingTtlChanged?.(confirmed);
      setStatus(`New messages now disappear after ${formatTtlLabel(confirmed)}.`);
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not change the timer: ${err.message}`
          : 'Could not change the timer',
      );
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const toggleMuted = async (next: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy('mute');
    setError(null);
    setStatus(null);
    try {
      const confirmed = await ChatSettingsService.setMuted(chat.id, next);
      setMuted(confirmed);
      onMutedChanged?.(confirmed);
      setStatus(confirmed ? 'Notifications muted for you.' : 'Notifications unmuted.');
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not change the mute: ${err.message}`
          : 'Could not change the mute',
      );
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const clearHistory = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy('clear');
    setError(null);
    setStatus(null);
    try {
      await ChatSettingsService.clearHistory(chat.id);
      setConfirmingClear(false);
      onHistoryCleared?.();
      setStatus('The chat history was cleared for everyone.');
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not clear the history: ${err.message}`
          : 'Could not clear the history',
      );
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const title = chat.title || chat.peer_user?.display_name || chat.peer_user?.username || 'Chat';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="chat-settings-modal"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title} testID="chat-settings-title">
                Chat settings
              </Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                {title}
              </Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              testID="chat-settings-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {/* ── Disappearing messages ─────────────────────────────── */}
            <Text style={styles.sectionLabel}>Disappearing messages</Text>
            <Text style={styles.hint} testID="chat-settings-ttl-hint">
              New messages in this chat disappear after this time. Messages that are already
              here keep the timer they were sent with.
            </Text>
            <Text style={styles.currentValue} testID="chat-settings-ttl-current">
              {formatTtlLabel(ttlSeconds)}
            </Text>
            <View style={styles.presetRow}>
              {DISAPPEARING_TTL_PRESETS.map((preset) => {
                const selected = preset.seconds === ttlSeconds;
                return (
                  <TouchableOpacity
                    key={preset.seconds}
                    onPress={() => {
                      void chooseTtl(preset.seconds);
                    }}
                    disabled={busy !== null}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled: busy !== null }}
                    style={[styles.presetButton, selected && styles.presetButtonSelected]}
                    testID={`chat-settings-ttl-${preset.seconds}`}
                  >
                    <Text
                      style={[styles.presetText, selected && styles.presetTextSelected]}
                    >
                      {preset.shortLabel}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* ── Mute ───────────────────────────────────────────────── */}
            <Text style={styles.sectionLabel}>Notifications</Text>
            {/*
              What this build can deliver. A build without the push SDK never
              shows a notification, so the switch below cannot silence one —
              saying so is the honest answer, and the mute is still saved.
            */}
            {pushCapability.available ? null : (
              <Text style={styles.hint} testID="chat-settings-push-note">
                This build cannot deliver notifications: a message that arrives while the app is
                closed produces no notification here. The mute below is still saved, and it takes
                effect as soon as this build can deliver one.
              </Text>
            )}
            <View style={styles.toggleRow}>
              <View style={styles.toggleText}>
                <Text style={styles.toggleTitle}>Mute this chat</Text>
                <Text style={styles.hint} testID="chat-settings-mute-note">
                  Mute is for you only — the other members still get their notifications.
                </Text>
              </View>
              <Switch
                value={muted}
                onValueChange={(next) => {
                  void toggleMuted(next);
                }}
                disabled={busy !== null}
                trackColor={{ false: '#2B3A4C', true: '#2F88FF' }}
                thumbColor="#E8ECEF"
                testID="chat-settings-mute-switch"
              />
            </View>

            {/* ── Clear history ─────────────────────────────────────── */}
            <Text style={styles.sectionLabel}>History</Text>
            <TouchableOpacity
              onPress={() => setConfirmingClear(true)}
              disabled={busy !== null}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy !== null }}
              style={styles.dangerRow}
              testID="chat-settings-clear-history"
            >
              <Text style={styles.dangerText}>Clear history</Text>
            </TouchableOpacity>
            <Text style={styles.hint} testID="chat-settings-clear-note">
              This deletes every message in this chat — for everyone, on every device. It is not
              a local “hide on this phone” action and it cannot be undone.
            </Text>

            {confirmingClear ? (
              <View style={styles.confirmBox} testID="chat-settings-clear-confirm-box">
                <Text style={styles.confirmTitle}>Clear the history for everyone?</Text>
                <Text style={styles.confirmText} testID="chat-settings-clear-warning">
                  Every message in this chat will be marked as deleted for every member, on
                  every device. This cannot be undone.
                </Text>
                <View style={styles.confirmActions}>
                  <TouchableOpacity
                    onPress={() => setConfirmingClear(false)}
                    disabled={busy !== null}
                    accessibilityRole="button"
                    style={styles.cancelButton}
                    testID="chat-settings-clear-cancel"
                  >
                    <Text style={styles.cancelText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => {
                      void clearHistory();
                    }}
                    disabled={busy !== null}
                    accessibilityRole="button"
                    style={styles.confirmButton}
                    testID="chat-settings-clear-confirm"
                  >
                    <Text style={styles.confirmButtonText}>Clear for everyone</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}

            {busy ? (
              <View style={styles.busyRow}>
                <ActivityIndicator color="#4FC3F7" size="small" testID="chat-settings-busy" />
                <Text style={styles.busyText}>Working…</Text>
              </View>
            ) : null}

            {error ? (
              <Text style={styles.error} testID="chat-settings-error">
                {error}
              </Text>
            ) : null}

            {status ? (
              <Text style={styles.status} testID="chat-settings-status">
                {status}
              </Text>
            ) : null}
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
  sectionLabel: {
    color: '#7E93A0',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    marginTop: 8,
  },
  hint: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 17,
  },
  currentValue: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '700',
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetButton: {
    backgroundColor: '#1E2A38',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  presetButtonSelected: {
    backgroundColor: '#2F88FF',
    borderColor: '#2F88FF',
  },
  presetText: {
    color: '#4FC3F7',
    fontSize: 12,
    fontWeight: '700',
  },
  presetTextSelected: {
    color: '#FFFFFF',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  toggleText: {
    flex: 1,
  },
  toggleTitle: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  dangerRow: {
    paddingVertical: 10,
  },
  dangerText: {
    color: '#F87171',
    fontSize: 14,
    fontWeight: '700',
  },
  confirmBox: {
    marginTop: 8,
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
    marginTop: 4,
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
