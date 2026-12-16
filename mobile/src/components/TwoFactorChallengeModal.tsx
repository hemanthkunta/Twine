import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  TwoFactorService,
  isBackupCode,
  isTotpToken,
  normaliseToken,
} from '../services/twoFactor.service';
import type { LoginSession } from '../types';

interface Props {
  /** Whether the challenge is on screen. */
  visible: boolean;
  /** The challenge the server handed out at sign-in. */
  challengeId: string;
  /** Which factor the server expects first. */
  method?: 'totp' | 'backup';
  /** Called when the user backs out of the challenge. */
  onClose: () => void;
  /**
   * Called with the session the server issued.
   *
   * The **shell** owns the session: it has to write it to the keystore and
   * connect the socket. This modal never stores anything — a session that is
   * handed on and dropped is a sign-in that appears to work and does not.
   */
  onCompleted: (session: LoginSession) => void | Promise<void>;
  /**
   * Called when the challenge is over — expired, already used or too many
   * wrong attempts. The shell shows the sign-in form again.
   */
  onRestart?: () => void;
}

/** The server's wording for a challenge that cannot be used any more. */
const EXPIRED_HINTS = ['expired', 'already used', 'too many', 'invalidated'];

/**
 * TwoFactorChallengeModal — the second factor at sign-in.
 *
 * The backend hands out a challenge instead of a session when the account has
 * two-factor authentication enabled (`POST /auth/login` and
 * `POST /auth/verify-otp` answer `{ requiresTwoFactor: true, challengeId }`).
 * The phone had no way to answer it, so an account with 2FA enabled was an
 * account the phone could not sign into at all.
 *
 * The modal keeps three things apart:
 *
 *  - **A wrong code** — the server's own words, and the modal stays open so
 *    the user can try again. The challenge allows five attempts; the server
 *    counts them, not the phone.
 *  - **A challenge that is over** — expired, already used, or invalidated
 *    after too many attempts. The modal says so and offers "Start over",
 *    because retrying a dead challenge can never work.
 *  - **A success** — the session is handed to the shell, which owns it.
 */
export default function TwoFactorChallengeModal({
  visible,
  challengeId,
  method = 'totp',
  onClose,
  onCompleted,
  onRestart,
}: Props) {
  const [useBackup, setUseBackup] = useState(method === 'backup');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  /** A second request must not leave the phone while one is in flight. */
  const inFlight = useRef(false);

  useEffect(() => {
    if (!visible) return;
    setUseBackup(method === 'backup');
    setCode('');
    setError(null);
    setExpired(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, challengeId]);

  const handleSubmit = async () => {
    if (inFlight.current) return;

    const value = normaliseToken(code);
    if (useBackup && !isBackupCode(value)) {
      setError('A backup code is 8 letters or digits.');
      return;
    }
    if (!useBackup && !isTotpToken(value)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setExpired(false);
    try {
      const session = await TwoFactorService.completeChallenge(challengeId, value);
      await onCompleted(session);
    } catch (err: any) {
      const message = err?.message || 'Verification failed. Please try again.';
      setError(message);
      setExpired(
        EXPIRED_HINTS.some((hint) => message.toLowerCase().includes(hint)),
      );
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const switchFactor = () => {
    setUseBackup((previous) => !previous);
    setCode('');
    setError(null);
    setExpired(false);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="twofactor-challenge-modal"
    >
      <KeyboardAvoidingView behavior="padding" style={{flex: 1}}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>Two-factor authentication</Text>
            <Text style={styles.subtitle}>Confirm it is you</Text>
          </View>

          <Text style={styles.hint}>
            {useBackup
              ? 'Enter one of your unused backup codes.'
              : 'Enter the 6-digit code from your authenticator app.'}
          </Text>

          <TextInput
            style={[styles.input, useBackup ? styles.inputBackup : null]}
            value={code}
            onChangeText={(text) =>
              setCode(
                useBackup
                  ? text.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()
                  : text.replace(/\D/g, '').slice(0, 6),
              )
            }
            placeholder={useBackup ? 'ABCD1234' : '123456'}
            placeholderTextColor="#7d8b99"
            autoCapitalize={useBackup ? 'characters' : 'none'}
            autoCorrect={false}
            keyboardType={useBackup ? 'default' : 'number-pad'}
            editable={!submitting}
            testID="twofactor-challenge-input"
          />

          {error ? (
            <Text style={styles.error} testID="twofactor-challenge-error">
              {error}
            </Text>
          ) : null}

          {expired && onRestart ? (
            <TouchableOpacity
              style={styles.secondaryButton}
              onPress={onRestart}
              testID="twofactor-challenge-restart"
            >
              <Text style={styles.secondaryButtonText}>Start over</Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            style={[styles.primaryButton, submitting ? styles.buttonDisabled : null]}
            onPress={() => void handleSubmit()}
            disabled={submitting}
            testID="twofactor-challenge-submit"
          >
            {submitting ? (
              <ActivityIndicator color="#fff" size="small" testID="twofactor-challenge-busy" />
            ) : (
              <Text style={styles.primaryButtonText}>Verify</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.linkButton}
            onPress={switchFactor}
            disabled={submitting}
            testID="twofactor-challenge-toggle"
          >
            <Text style={styles.linkButtonText}>
              {useBackup
                ? 'Use your authenticator app instead'
                : 'Use a backup code instead'}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flexGrow: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#17212b',
    borderRadius: 16,
    padding: 20,
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#2f3b47',
  },
  header: { gap: 2 },
  title: { color: '#f5f7fa', fontSize: 17, fontWeight: '600' },
  subtitle: { color: '#8b98a5', fontSize: 12 },
  hint: { color: '#8b98a5', fontSize: 13 },
  input: {
    backgroundColor: '#202b36',
    borderRadius: 10,
    color: '#f5f7fa',
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 18,
    letterSpacing: 4,
  },
  inputBackup: { letterSpacing: 2 },
  error: { color: '#ff6b6b', fontSize: 13 },
  primaryButton: {
    backgroundColor: '#2AABEE',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
  },
  buttonDisabled: { opacity: 0.6 },
  primaryButtonText: { color: '#fff', fontWeight: '600' },
  secondaryButton: {
    borderWidth: 1,
    borderColor: '#4FC3F7',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  secondaryButtonText: { color: '#4FC3F7', fontSize: 13, fontWeight: '600' },
  linkButton: { alignItems: 'center', paddingVertical: 4 },
  linkButtonText: { color: '#4FC3F7', fontSize: 12 },
});
