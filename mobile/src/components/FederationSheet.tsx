import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import FederationService from '../services/federation.service';
import type { FederationStatus } from '../types';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The sheet was closed. */
  onClose: () => void;
}

/** What the sheet shows where the server has no value. */
const NOT_CONFIGURED = 'Not configured';

/**
 * The federation bridge status.
 *
 * The sheet asks the server for the state of the bridge and shows **exactly**
 * what the server answered. The bridge is not configured on this deployment:
 * no Matrix homeserver, no XMPP gateway, no relayed event — and the server
 * says so in its own `note`, which the sheet shows verbatim.
 *
 * Two rules the sheet keeps:
 *
 *  - **A `null` is "Not configured", not a failure and not a zero.** The
 *    homeserver, the room alias and the gateway are three different things;
 *    a missing one is shown as missing.
 *  - **The badge follows the server.** A configured, connected bridge reads
 *    `CONNECTED` on this very sheet — the phone does not paint a green badge
 *    over an unconfigured bridge.
 */
export default function FederationSheet({ visible, onClose }: Props) {
  const [status, setStatus] = useState<FederationStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setStatus(null);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setStatus(null);

    FederationService.getStatus()
      .then((result) => {
        if (!cancelled) setStatus(result);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'The federation status could not be loaded.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [visible]);

  const connected = Boolean(status?.enabled && status?.federationConnected);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="federation-modal">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>🌐 Matrix & XMPP federation</Text>
              <Text style={styles.subtitle}>Decentralised interop gateway</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close"
              testID="federation-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {loading ? (
              <View style={styles.stateBox} testID="federation-loading">
                <ActivityIndicator color="#4FC3F7" />
                <Text style={styles.stateText}>Loading the bridge status…</Text>
              </View>
            ) : error ? (
              <View style={styles.stateBox} testID="federation-error">
                <Text style={styles.errorTitle}>The status could not be loaded</Text>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : status ? (
              <>
                <View style={styles.statusCard}>
                  <View style={styles.statusRow}>
                    <Text style={styles.statusTitle}>Federation status</Text>
                    <View
                      style={[
                        styles.badge,
                        connected ? styles.badgeOn : styles.badgeOff,
                      ]}
                      testID="federation-badge">
                      <Text
                        style={[
                          styles.badgeText,
                          connected ? styles.badgeTextOn : styles.badgeTextOff,
                        ]}>
                        {connected ? 'CONNECTED' : 'NOT CONFIGURED'}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.note} testID="federation-note">
                    {status.note ??
                      'The server reports the state of the bridge. No gateway is configured, so nothing is bridged.'}
                  </Text>
                </View>

                <View style={styles.field}>
                  <Text style={styles.fieldLabel}>MATRIX HOMESERVER</Text>
                  <Text style={styles.fieldValue} testID="federation-homeserver">
                    {status.homeserver ?? NOT_CONFIGURED}
                  </Text>
                </View>

                <View style={styles.field}>
                  <Text style={styles.fieldLabel}>FEDERATED ROOM ALIAS</Text>
                  <Text style={styles.fieldValue} testID="federation-room-alias">
                    {status.roomAlias ?? NOT_CONFIGURED}
                  </Text>
                </View>

                <View style={styles.field}>
                  <Text style={styles.fieldLabel}>XMPP GATEWAY</Text>
                  <Text style={styles.fieldValue} testID="federation-xmpp">
                    {status.xmppBridge ?? NOT_CONFIGURED}
                  </Text>
                </View>

                <View style={styles.fieldRow}>
                  <Text style={styles.rowLabel}>Events relayed to a federated network</Text>
                  <Text style={styles.rowValue} testID="federation-events">
                    {status.syncedEventsCount} events
                  </Text>
                </View>

                <View style={styles.fieldRow}>
                  <Text style={styles.rowLabel}>Last sync</Text>
                  <Text style={styles.rowValue} testID="federation-last-sync">
                    {status.lastSyncTime ?? 'Never'}
                  </Text>
                </View>

                {status.supportedProtocols.length > 0 ? (
                  <View style={styles.field}>
                    <Text style={styles.fieldLabel}>
                      PROTOCOLS THIS BRIDGE IS PLANNED FOR
                    </Text>
                    <Text style={styles.protocols} testID="federation-protocols">
                      {status.supportedProtocols.join(' · ')}
                    </Text>
                  </View>
                ) : null}

                {!connected ? (
                  <View style={styles.warning} testID="federation-warning">
                    <Text style={styles.warningText}>
                      No message leaves the app through this bridge. Set up a Matrix homeserver or
                      an XMPP gateway on the server before any channel can federate.
                    </Text>
                  </View>
                ) : null}

                <View style={styles.explainer}>
                  <Text style={styles.explainerText}>
                    Every value on this screen comes from the server&apos;s status route; none of
                    them is a placeholder.
                  </Text>
                </View>
              </>
            ) : null}
          </ScrollView>

          <TouchableOpacity
            onPress={onClose}
            style={styles.footerButton}
            accessibilityRole="button"
            testID="federation-done">
            <Text style={styles.footerText}>Close</Text>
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
    justifyContent: 'center',
    padding: 16,
  },
  card: {
    backgroundColor: '#17212B',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#2A3A4A',
    maxHeight: '85%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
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
    marginTop: 2,
  },
  closeButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  closeIcon: {
    color: '#7E93A0',
    fontSize: 16,
  },
  body: {
    paddingHorizontal: 16,
  },
  bodyContent: {
    paddingVertical: 14,
    gap: 8,
  },
  stateBox: {
    alignItems: 'center',
    paddingVertical: 28,
    gap: 8,
  },
  stateText: {
    color: '#7E93A0',
    fontSize: 13,
  },
  errorTitle: {
    color: '#F87171',
    fontSize: 15,
    fontWeight: '700',
  },
  errorText: {
    color: '#EF5350',
    fontSize: 13,
    textAlign: 'center',
  },
  statusCard: {
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 12,
    gap: 8,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  statusTitle: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '700',
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  badgeOn: {
    backgroundColor: 'rgba(49,196,141,0.15)',
    borderColor: 'rgba(49,196,141,0.35)',
  },
  badgeOff: {
    backgroundColor: 'rgba(245,158,11,0.15)',
    borderColor: 'rgba(245,158,11,0.35)',
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  badgeTextOn: {
    color: '#31C48D',
  },
  badgeTextOff: {
    color: '#FCD34D',
  },
  note: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 18,
  },
  field: {
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 12,
    gap: 3,
  },
  fieldLabel: {
    color: '#7E93A0',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  fieldValue: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  rowLabel: {
    color: '#7E93A0',
    fontSize: 12,
    flex: 1,
  },
  rowValue: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '700',
  },
  protocols: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 18,
  },
  warning: {
    backgroundColor: 'rgba(245,158,11,0.10)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.35)',
    padding: 12,
  },
  warningText: {
    color: '#FCD34D',
    fontSize: 12,
    lineHeight: 18,
  },
  explainer: {
    backgroundColor: '#0F1822',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#243444',
    padding: 12,
  },
  explainerText: {
    color: '#7E93A0',
    fontSize: 11,
    lineHeight: 17,
  },
  footerButton: {
    margin: 16,
    marginTop: 0,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#28384B',
    alignItems: 'center',
  },
  footerText: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
});
