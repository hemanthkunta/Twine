import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { LoadFailure } from '../services/api';

interface Props {
  /** What went wrong — the server's own words, or the transport caption. */
  failure: LoadFailure;
  /** Try the load again. */
  onRetry: () => void;
  /** The element id the tests look for. */
  testID?: string;
}

/**
 * The honest face of a failed load.
 *
 * A load that failed is **not** an empty list. The phone used to answer a
 * server it could not reach with "No chats yet" and "No messages yet" — two
 * claims about the user's data that were simply false, and the user had no
 * way to tell the difference between "you have no conversations" and "the
 * server is down".
 *
 * This notice says what actually happened and offers the one thing that
 * helps: another attempt. The browser says the same thing ("Connection lost"
 * + "Retry") when the session cannot be restored.
 */
export default function LoadFailureNotice({ failure, onRetry, testID }: Props) {
  return (
    <View style={styles.container} testID={testID ?? 'load-failure-notice'}>
      <Text style={styles.icon}>{failure.offline ? '📡' : '⚠️'}</Text>
      <Text style={styles.title} testID="load-failure-title">
        {failure.offline ? 'Connection lost' : 'Could not load'}
      </Text>
      <Text style={styles.message} testID="load-failure-message">
        {failure.message}
      </Text>
      <TouchableOpacity
        onPress={onRetry}
        style={styles.retryBtn}
        accessibilityRole="button"
        accessibilityLabel="Retry"
        testID="load-failure-retry">
        <Text style={styles.retryText}>Retry</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
    paddingTop: 60,
  },
  icon: {
    fontSize: 40,
    marginBottom: 12,
  },
  title: {
    fontSize: 18,
    fontWeight: '600',
    color: '#E8ECEF',
    marginBottom: 8,
    textAlign: 'center',
  },
  message: {
    fontSize: 14,
    color: '#7E93A0',
    textAlign: 'center',
    marginBottom: 20,
  },
  retryBtn: {
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderRadius: 20,
    backgroundColor: '#2B5278',
  },
  retryText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
});
