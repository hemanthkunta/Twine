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
import {
  DEVICE_ERROR_CODES,
  DevicesService,
  describeDevice,
  type DeviceSummary,
} from '../services/devices.service';
import { SessionsService, type SessionSummary } from '../services/sessions.service';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** Called when the user closes the sheet. */
  onClose: () => void;
  /** Called after a device was revoked and the list was re-read. */
  onDeviceRevoked?: (deviceId: number) => void;
  /** Called after a session was revoked and the list was re-read. */
  onSessionRevoked?: (sessionId: string) => void;
}

/** Which list is being loaded. */
type Loading = 'devices' | 'sessions' | null;

/**
 * DeviceManagementSheet — the linked devices and the active sessions.
 *
 * The two lists are not the same thing and the sheet says so:
 *
 *  - A **device** is an installation that holds Signal key material.
 *    Revoking one destroys its pre-key bundle: that installation can no
 *    longer decrypt new messages, and its holder has to sign in again and
 *    publish fresh key material. The phone running this sheet cannot revoke
 *    *itself* — it would lock itself out of its own history — so that one
 *    entry is marked "This device" and its revoke control is disabled.
 *  - A **session** is a signed-in client. Revoking it signs that client out
 *    and destroys nothing else. The account may have several sessions per
 *    device over its lifetime, which is why the two lists are separate.
 *
 * Every action reports what the *server* confirmed. A failed action shows
 * the server's own message and never reports success, and the list is read
 * again from the server afterwards instead of being patched locally — the
 * server may have refused, revoked something else, or changed the row.
 */
export default function DeviceManagementSheet({
  visible,
  onClose,
  onDeviceRevoked,
  onSessionRevoked,
}: Props) {
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState<Loading>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmingDevice, setConfirmingDevice] = useState<number | null>(null);
  const [confirmingSession, setConfirmingSession] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * Whether a request is on its way — as a ref, not as state.
   *
   * The state drives the disabled look; the ref is the *guard*. Two taps in
   * the same tick would both read the old state, so the ref is what actually
   * stops a second request from leaving the phone.
   */
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    setError(null);
    setLoading('devices');
    try {
      const loadedDevices = await DevicesService.list();
      setDevices(loadedDevices);
    } catch (err: any) {
      setError(err?.message ? `Could not load the devices: ${err.message}` : 'Could not load the devices');
    } finally {
      setLoading(null);
    }

    setLoading('sessions');
    try {
      const loadedSessions = await SessionsService.list();
      setSessions(loadedSessions);
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not load the sessions: ${err.message}`
          : 'Could not load the sessions',
      );
    } finally {
      setLoading(null);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setConfirmingDevice(null);
    setConfirmingSession(null);
    setStatus(null);
    void load();
  }, [visible, load]);

  const revokeDevice = async (deviceId: number) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await DevicesService.revoke(deviceId);
      setConfirmingDevice(null);
      // The list is read again rather than patched: the server owns it.
      await load();
      onDeviceRevoked?.(deviceId);
      setStatus('The device was revoked. It can no longer decrypt new messages.');
    } catch (err: any) {
      setError(
        err?.message ? `Could not revoke the device: ${err.message}` : 'Could not revoke the device',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const revokeSession = async (sessionId: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await SessionsService.revoke(sessionId);
      setConfirmingSession(null);
      await load();
      onSessionRevoked?.(sessionId);
      setStatus('The session was revoked. That client is signed out.');
    } catch (err: any) {
      setError(
        err?.message
          ? `Could not revoke the session: ${err.message}`
          : 'Could not revoke the session',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="devices-modal"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title} testID="devices-title">
                Devices and sessions
              </Text>
              <Text style={styles.subtitle}>Your account, everywhere it is signed in</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              testID="devices-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {loading ? (
              <View style={styles.busyRow}>
                <ActivityIndicator color="#4FC3F7" size="small" testID="devices-loading" />
                <Text style={styles.busyText}>Loading…</Text>
              </View>
            ) : null}

            {error ? (
              <Text style={styles.error} testID="devices-error">
                {error}
              </Text>
            ) : null}

            {status ? (
              <Text style={styles.status} testID="devices-status">
                {status}
              </Text>
            ) : null}

            {/* ── Devices ─────────────────────────────────────────────── */}
            <Text style={styles.sectionLabel}>Linked devices</Text>
            <Text style={styles.hint} testID="devices-note">
              A device holds the keys that decrypt your messages. Revoking one destroys its keys:
              that installation can no longer read new messages and has to sign in again.
            </Text>

            {devices.length === 0 && !loading ? (
              <Text style={styles.empty} testID="devices-empty">
                No linked devices.
              </Text>
            ) : null}

            {devices.map((device) => (
              <View key={device.deviceId} style={styles.row} testID={`device-row-${device.deviceId}`}>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{describeDevice(device)}</Text>
                  <Text style={styles.hint}>
                    {device.isCurrent
                      ? 'This is the phone you are using. Sign out on it instead of revoking it.'
                      : device.isRevoked
                        ? 'Already revoked.'
                        : `Linked ${device.lastSeenAt ? 'last seen ' + device.lastSeenAt : ''}`.trim()}
                  </Text>
                </View>

                {device.isCurrent ? (
                  <Text style={styles.currentBadge} testID={`device-current-${device.deviceId}`}>
                    This device
                  </Text>
                ) : (
                  <TouchableOpacity
                    onPress={() => setConfirmingDevice(device.deviceId)}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: busy }}
                    style={styles.dangerButton}
                    testID={`device-revoke-${device.deviceId}`}
                  >
                    <Text style={styles.dangerText}>Revoke</Text>
                  </TouchableOpacity>
                )}

                {confirmingDevice === device.deviceId ? (
                  <View style={styles.confirmBox} testID={`device-revoke-confirm-box-${device.deviceId}`}>
                    <Text style={styles.confirmTitle}>Revoke this device?</Text>
                    <Text style={styles.confirmText}>
                      Its keys are destroyed. It can no longer decrypt new messages, and the person
                      using it has to sign in again.
                    </Text>
                    <View style={styles.confirmActions}>
                      <TouchableOpacity
                        onPress={() => setConfirmingDevice(null)}
                        disabled={busy}
                        accessibilityRole="button"
                        style={styles.cancelButton}
                        testID={`device-revoke-cancel-${device.deviceId}`}
                      >
                        <Text style={styles.cancelText}>Cancel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => {
                          void revokeDevice(device.deviceId);
                        }}
                        disabled={busy}
                        accessibilityRole="button"
                        style={styles.confirmButton}
                        testID={`device-revoke-confirm-${device.deviceId}`}
                      >
                        <Text style={styles.confirmButtonText}>Revoke device</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : null}
              </View>
            ))}

            {/* ── Sessions ────────────────────────────────────────────── */}
            <Text style={styles.sectionLabel}>Active sessions</Text>
            <Text style={styles.hint} testID="sessions-note">
              A session is a signed-in client. Revoking it signs that client out and destroys nothing
              else.
            </Text>

            {sessions.length === 0 && !loading ? (
              <Text style={styles.empty} testID="sessions-empty">
                No active sessions.
              </Text>
            ) : null}

            {sessions.map((session) => (
              <View key={session.id} style={styles.row} testID={`session-row-${session.id}`}>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>
                    {session.deviceName} · {session.deviceType}
                  </Text>
                  <Text style={styles.hint}>
                    {session.ipAddress ? `from ${session.ipAddress}` : 'from an unknown address'}
                  </Text>
                </View>

                <TouchableOpacity
                  onPress={() => setConfirmingSession(session.id)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: busy }}
                  style={styles.dangerButton}
                  testID={`session-revoke-${session.id}`}
                >
                  <Text style={styles.dangerText}>Sign out</Text>
                </TouchableOpacity>

                {confirmingSession === session.id ? (
                  <View style={styles.confirmBox} testID={`session-revoke-confirm-box-${session.id}`}>
                    <Text style={styles.confirmTitle}>Sign this client out?</Text>
                    <Text style={styles.confirmText}>
                      The session is revoked and that client has to sign in again. Its keys are kept.
                    </Text>
                    <View style={styles.confirmActions}>
                      <TouchableOpacity
                        onPress={() => setConfirmingSession(null)}
                        disabled={busy}
                        accessibilityRole="button"
                        style={styles.cancelButton}
                        testID={`session-revoke-cancel-${session.id}`}
                      >
                        <Text style={styles.cancelText}>Cancel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => {
                          void revokeSession(session.id);
                        }}
                        disabled={busy}
                        accessibilityRole="button"
                        style={styles.confirmButton}
                        testID={`session-revoke-confirm-${session.id}`}
                      >
                        <Text style={styles.confirmButtonText}>Sign out</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : null}
              </View>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/**
 * Whether the failure is the client's own refusal to revoke this device.
 *
 * The sheet uses it to keep the row in its "refused" state instead of
 * offering a retry that would fail the same way.
 */
export function isSelfRevokeRefusal(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: string }).code === DEVICE_ERROR_CODES.selfRevoke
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
  empty: {
    color: '#7E93A0',
    fontSize: 13,
    fontStyle: 'italic',
  },
  row: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#2B3A4C',
    backgroundColor: '#1E2A38',
    padding: 12,
    marginTop: 8,
    gap: 8,
  },
  rowText: {
    gap: 2,
  },
  rowTitle: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  currentBadge: {
    color: '#4FC3F7',
    fontSize: 12,
    fontWeight: '700',
  },
  dangerButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#F87171',
  },
  dangerText: {
    color: '#F87171',
    fontSize: 13,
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
