import React from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

interface Props {
  /** Whether the notice is on screen. */
  visible: boolean;
  /** Why push is unavailable, when the caller knows more than the default. */
  reason?: string | null;
  /** Called when the user closes the notice. */
  onClose?: () => void;
}

/**
 * PushUnavailableNotice — the honest answer when push cannot be delivered.
 *
 * The notice promises nothing it cannot keep:
 *
 *  - messages still arrive while the app is open, because they come over the
 *    WebSocket,
 *  - a message that arrives while the app is closed produces **no**
 *    notification in this build,
 *  - a custom development build with the push SDK is what changes that.
 */
export default function PushUnavailableNotice({ visible, reason, onClose }: Props) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="push-notice"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>Push notifications</Text>

          <Text style={styles.reason} testID="push-notice-reason">
            {reason?.trim() ||
              'Push notifications cannot be delivered in this build.'}
          </Text>

          <Text style={styles.detail}>
            Messages still arrive while the app is open — they come over the WebSocket. A message
            that arrives while the app is closed produces no notification here. A custom
            development build with the push SDK is needed for background push.
          </Text>

          {onClose ? (
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              testID="push-notice-close"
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
