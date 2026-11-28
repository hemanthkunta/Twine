import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SignalClientService } from '../services/signalClient';
import type { UserSummary } from '../types';

interface Props {
  visible: boolean;
  peer: UserSummary;
  myUserId: string;
  myDeviceId: number;
  onClose: () => void;
}

/**
 * SafetyNumberModal — "Mark as Verified" for the mobile client.
 *
 * This is the phone's counterpart of the browser's `SafetyNumberModal`, and it
 * is the only protection against an *active* man-in-the-middle: a server that
 * substitutes its own identity key cannot change the number both ends see.
 *
 * How it works:
 *
 * 1. The peer device is resolved (the live installation, or the most recently
 *    seen one). A safety number identifies a link between two *devices*, so it
 *    has to be computed for one concrete installation.
 * 2. The 60-digit number is derived from both identity keys and shown as twelve
 *    groups of five digits, the way Signal shows it.
 * 3. The user compares it with the peer in person or over a trusted channel
 *    and taps "Mark as Verified".
 * 4. That records an explicit trust decision for *that device link* and adopts
 *    the key the number was derived from. From then on the pin never moves on
 *    its own: a changed key is refused until the user verifies again.
 *
 * Without this step the client only has trust-on-first-use, which protects
 * against passive eavesdropping but not against a server that substitutes a
 * key on first contact.
 */
export default function SafetyNumberModal({
  visible,
  peer,
  myUserId,
  myDeviceId,
  onClose,
}: Props) {
  const [safetyNumber, setSafetyNumber] = useState<string | null>(null);
  const [isVerified, setIsVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peerDeviceId, setPeerDeviceId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSafetyNumber(null);
    setIsVerified(false);
    setPeerDeviceId(null);

    try {
      const targetDeviceId = await SignalClientService.resolvePeerDeviceForLink(peer.id);
      if (!targetDeviceId) {
        setError(
          'Unable to compute the safety number. The peer has not published an identity key yet.',
        );
        return;
      }
      setPeerDeviceId(targetDeviceId);

      const number = await SignalClientService.computeSafetyNumber(
        myUserId,
        myDeviceId,
        peer.id,
        targetDeviceId,
      );
      if (!number) {
        setError(
          'Unable to compute the safety number. The peer has not published an identity key yet.',
        );
        return;
      }
      setSafetyNumber(number);

      const verified = await SignalClientService.isPeerVerified(
        myUserId,
        myDeviceId,
        peer.id,
        targetDeviceId,
      );
      setIsVerified(verified);
    } catch (err: any) {
      setError(err?.message || 'Failed to load the safety number');
    } finally {
      setLoading(false);
    }
  }, [peer.id, myUserId, myDeviceId]);

  useEffect(() => {
    if (visible) {
      void load();
    }
  }, [visible, load]);

  const toggleVerified = async () => {
    if (!peerDeviceId) return;
    const next = !isVerified;
    try {
      setSaving(true);
      setError(null);
      await SignalClientService.setPeerVerified(
        myUserId,
        myDeviceId,
        peer.id,
        peerDeviceId,
        next,
      );
      setIsVerified(next);
    } catch (err: any) {
      setError(err?.message || 'Failed to update the verification status');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!safetyNumber) return;
    await Clipboard.setStringAsync(safetyNumber.replace(/\s/g, ''));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const groups = safetyNumber ? safetyNumber.split(' ') : [];

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>Verify Safety Number</Text>
            <TouchableOpacity onPress={onClose} style={styles.closeButton} testID="safety-close">
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          {loading ? (
            <View style={styles.body}>
              <ActivityIndicator color="#4FC3F7" />
              <Text style={styles.hint}>Loading cryptographic fingerprint…</Text>
            </View>
          ) : (
            <View style={styles.body}>
              {error ? (
                <Text style={styles.error}>{error}</Text>
              ) : (
                <>
                  <Text style={styles.hint}>
                    Compare this 60-digit number with {peer.display_name || peer.username} in
                    person to confirm that nobody is intercepting this conversation.
                  </Text>

                  <View style={styles.grid}>
                    {groups.map((group, index) => (
                      <View key={index} style={styles.groupBox}>
                        <Text style={styles.groupText}>{group}</Text>
                      </View>
                    ))}
                  </View>

                  <View style={styles.actions}>
                    <TouchableOpacity
                      style={styles.secondaryButton}
                      onPress={handleCopy}
                      testID="safety-copy">
                      <Text style={styles.secondaryButtonText}>
                        {copied ? 'Copied!' : 'Copy Numbers'}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.primaryButton, isVerified && styles.primaryButtonVerified]}
                      onPress={toggleVerified}
                      disabled={saving || !peerDeviceId}
                      testID="safety-verify">
                      {saving ? (
                        <ActivityIndicator color="#fff" size="small" />
                      ) : (
                        <Text style={styles.primaryButtonText}>
                          {isVerified ? 'Verified ✓' : 'Mark as Verified'}
                        </Text>
                      )}
                    </TouchableOpacity>
                  </View>

                  {isVerified ? (
                    <Text style={styles.verifiedHint}>
                      This device link is verified. A changed identity key is refused until you
                      verify it again.
                    </Text>
                  ) : null}
                </>
              )}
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
    backgroundColor: 'rgba(0,0,0,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 420,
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
  headerTitle: {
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
    gap: 14,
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
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
  },
  groupBox: {
    width: '30%',
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#0F1822',
    alignItems: 'center',
  },
  groupText: {
    color: '#31C48D',
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 1,
    fontVariant: ['tabular-nums'],
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  secondaryButtonText: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
  primaryButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#2F88FF',
  },
  primaryButtonVerified: {
    backgroundColor: '#31C48D',
  },
  primaryButtonText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  verifiedHint: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
  },
});
