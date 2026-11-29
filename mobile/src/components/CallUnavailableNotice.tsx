import React from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

interface Props {
  /** Whether the notice is on screen. */
  visible: boolean;
  /** Why calls are unavailable, when the caller knows more than the default. */
  reason?: string | null;
  /** Called when the user closes the notice. */
  onClose?: () => void;
}

/**
 * CallUnavailableNotice — the honest answer when a call cannot be placed.
 *
 * The notice deliberately does **not** look like a call screen: there is no
 * avatar, no timer and no hang-up button, because there is no call to hang
 * up. It says what is missing (a native module that Expo Go cannot load)
 * and what would fix it (a custom development build).
 */
export default function CallUnavailableNotice({ visible, reason, onClose }: Props) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="call-notice"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>Calls are not available in this build</Text>

          <Text style={styles.reason} testID="call-notice-reason">
            {reason?.trim() || 'Calls need a custom development build.'}
          </Text>

          <Text style={styles.detail}>
            Calls use react-native-webrtc, which is a native module. Expo Go cannot load it, so
            calls cannot work here. Build a custom development build (npx expo run:android, or npx
            expo prebuild followed by a native build) with react-native-webrtc added. Messages work
            as usual.
          </Text>

          {onClose ? (
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              testID="call-notice-close"
            >
              <Text style={styles.closeText}>Close</Text>
            </TouchableOpacity>
          ) : null}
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
    padding: 16,
    gap: 10,
  },
  title: {
    color: '#E8ECEF',
    fontSize: 16,
    fontWeight: '700',
  },
  reason: {
    color: '#F5C26B',
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 19,
  },
  detail: {
    color: '#7E93A0',
    fontSize: 12,
    lineHeight: 18,
  },
  closeButton: {
    marginTop: 4,
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#1E2A38',
    borderWidth: 1,
    borderColor: '#2B3A4C',
  },
  closeText: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '600',
  },
});
