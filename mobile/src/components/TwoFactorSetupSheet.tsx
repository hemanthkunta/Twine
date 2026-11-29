import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  TwoFactorService,
  formatBackupCodes,
  isBackupCode,
  isTotpToken,
  normaliseToken,
  type TwoFactorSetup,
  type TwoFactorStatus,
} from '../services/twoFactor.service';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** Called when the user closes the sheet. */
  onClose: () => void;
  /** Called after 2FA was switched on. */
  onEnabled?: (status: TwoFactorStatus) => void;
  /** Called after 2FA was switched off. */
  onDisabled?: () => void;
  /** Called with a freshly generated set of backup codes. */
  onBackupCodesGenerated?: (codes: string[]) => void;
}

/** Which part of the sheet is on screen. */
type SheetView = 'status' | 'setup' | 'backup-codes' | 'disable';

/**
 * TwoFactorSetupSheet — the account's second factor, on the phone.
 *
 * The backend has had a complete TOTP + backup-code second factor for a
 * while. The phone could not set it up, could not show a sign-in challenge
 * and could not turn it off.
 *
 * The sheet is honest about the two moments where the user can lose access:
 *
 *  - **The setup is not active until a code is confirmed.** The server keeps
 *    the secret *pending*, so a half-finished setup cannot lock anybody out.
 *    The sheet says "not active yet" while that is the case.
 *  - **Backup codes are shown once.** The server only hands them out when
 *    they are generated, and generating a new set **invalidates the old
 *    one**. The sheet says that before it generates them and says again
 *    where they are.
 */
export default function TwoFactorSetupSheet({
  visible,
  onClose,
  onEnabled,
  onDisabled,
  onBackupCodesGenerated,
}: Props) {
  const [view, setView] = useState<SheetView>('status');
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  /** A second request must not leave the phone while one is in flight. */
  const inFlight = useRef(false);

  const loadStatus = useCallback(async (): Promise<TwoFactorStatus | null> => {
    try {
      const loaded = await TwoFactorService.status();
      setStatus(loaded);
      return loaded;
    } catch (err: any) {
      setError(err?.message || 'Could not read the two-factor status');
      return null;
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setView('status');
    setSetup(null);
    setCodes(null);
    setCode('');
    setError(null);
    setCopied(false);
    void loadStatus();
  }, [visible, loadStatus]);

  const beginSetup = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const started = await TwoFactorService.enable();
      setSetup(started);
      setView('setup');
    } catch (err: any) {
      setError(err?.message || 'Could not start the two-factor setup');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const confirmSetup = async () => {
    if (inFlight.current) return;
    const value = normaliseToken(code);
    if (!isTotpToken(value)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await TwoFactorService.verifySetup(value);
      if (result.activated) {
        setView('status');
        setSetup(null);
        setCode('');
        // The status is read **again** after the activation: the one the
        // sheet holds is the one from before, and handing that to the shell
        // would report "off" for an account that is now on.
        const fresh = await loadStatus();
        onEnabled?.(
          fresh ?? {
            enabled: true,
            enabledAt: new Date().toISOString(),
            backupCodesRemaining: null,
            pending: false,
          },
        );
        return;
      }
      if (result.valid) {
        setError('Two-factor authentication is already active for this account.');
        return;
      }
      // A code the server does not accept is a normal answer, not a failure.
      setError('That code was not accepted. Check your authenticator app and try again.');
    } catch (err: any) {
      setError(err?.message || 'Could not verify the code');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const generateBackupCodes = async () => {
    if (inFlight.current) return;
    const value = normaliseToken(code);
    if (!isTotpToken(value)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const generated = await TwoFactorService.regenerateBackupCodes(value);
      setCodes(generated);
      setCode('');
      onBackupCodesGenerated?.(generated);
    } catch (err: any) {
      setError(err?.message || 'Could not generate backup codes');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const disableTwoFactor = async () => {
    if (inFlight.current) return;
    const value = normaliseToken(code);
    if (!isTotpToken(value) && !isBackupCode(value)) {
      setError('Enter a 6-digit code or one of your backup codes.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await TwoFactorService.disable(value);
      setCode('');
      setView('status');
      await loadStatus();
      onDisabled?.();
    } catch (err: any) {
      setError(err?.message || 'Could not turn two-factor authentication off');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const copySecret = async () => {
    if (!setup) return;
    await Clipboard.setStringAsync(setup.secret);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const copyCodes = async () => {
    if (!codes) return;
    await Clipboard.setStringAsync(formatBackupCodes(codes));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      testID="twofactor-setup-modal"
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>Two-factor authentication</Text>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              testID="twofactor-setup-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Text style={styles.closeIcon}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {view === 'status' ? (
              <>
                <Text style={styles.hint} testID="twofactor-status">
                  {status
                    ? status.enabled
                      ? `Two-factor authentication is on${
                          status.enabledAt
                            ? ` since ${new Date(status.enabledAt).toLocaleDateString()}`
                            : ''
                        }. ${
                          status.backupCodesRemaining === null
                            ? 'The number of unused backup codes is unknown.'
                            : `${status.backupCodesRemaining} backup code(s) left.`
                        }`
                      : status.pending
                        ? 'A setup was started but never confirmed — two-factor authentication is not active yet.'
                        : 'Two-factor authentication is off. Your account is protected by your password only.'
                    : 'Reading the two-factor status…'}
                </Text>

                {status?.enabled ? (
                  <>
                    <TouchableOpacity
                      style={styles.secondaryButton}
                      onPress={() => {
                        setCode('');
                        setError(null);
                        setView('backup-codes');
                      }}
                      testID="twofactor-open-backup-codes"
                    >
                      <Text style={styles.secondaryButtonText}>Regenerate backup codes</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.dangerButton}
                      onPress={() => {
                        setCode('');
                        setError(null);
                        setView('disable');
                      }}
                      testID="twofactor-open-disable"
                    >
                      <Text style={styles.dangerButtonText}>Turn off two-factor authentication</Text>
                    </TouchableOpacity>
                  </>
                ) : (
                  <TouchableOpacity
                    style={styles.primaryButton}
                    onPress={() => void beginSetup()}
                    disabled={busy}
                    testID="twofactor-begin-setup"
                  >
                    {busy ? (
                      <ActivityIndicator color="#fff" size="small" />
                    ) : (
                      <Text style={styles.primaryButtonText}>
                        {status?.pending ? 'Start the setup again' : 'Set up two-factor authentication'}
                      </Text>
                    )}
                  </TouchableOpacity>
                )}
              </>
            ) : null}

            {view === 'setup' && setup ? (
              <>
                <Text style={styles.hint}>
                  Scan this with your authenticator app, then type the 6-digit code it
                  shows. Two-factor authentication is not active until you do.
                </Text>

                {setup.qrCodeDataUrl ? (
                  <View style={styles.qrBox}>
                    <Image
                      source={{ uri: setup.qrCodeDataUrl }}
                      style={styles.qr}
                      resizeMode="contain"
                      testID="twofactor-qr"
                      accessibilityLabel="Two-factor authentication QR code"
                    />
                  </View>
                ) : null}

                <Text style={styles.label}>Setup key</Text>
                <Text style={styles.secret} testID="twofactor-secret">
                  {setup.secret}
                </Text>
                <TouchableOpacity
                  style={styles.linkButton}
                  onPress={() => void copySecret()}
                  testID="twofactor-copy-secret"
                >
                  <Text style={styles.linkButtonText}>
                    {copied ? 'Copied' : 'Copy the setup key'}
                  </Text>
                </TouchableOpacity>

                <Text style={styles.label}>Verification code</Text>
                <TextInput
                  style={styles.input}
                  value={code}
                  onChangeText={(text) => setCode(text.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  placeholderTextColor="#7d8b99"
                  keyboardType="number-pad"
                  editable={!busy}
                  testID="twofactor-setup-code"
                />

                <TouchableOpacity
                  style={[styles.primaryButton, busy ? styles.buttonDisabled : null]}
                  onPress={() => void confirmSetup()}
                  disabled={busy}
                  testID="twofactor-setup-confirm"
                >
                  {busy ? (
                    <ActivityIndicator color="#fff" size="small" testID="twofactor-busy" />
                  ) : (
                    <Text style={styles.primaryButtonText}>Confirm</Text>
                  )}
                </TouchableOpacity>
              </>
            ) : null}

            {view === 'backup-codes' ? (
              <>
                {codes ? (
                  <>
                    <Text style={styles.warning} testID="twofactor-codes-warning">
                      These codes are shown only once. Save them now — they are the only way
                      back into your account if you lose your authenticator app.
                    </Text>
                    {codes.map((backupCode) => (
                      <Text key={backupCode} style={styles.backupCode} testID="twofactor-backup-code">
                        {backupCode}
                      </Text>
                    ))}
                    <TouchableOpacity
                      style={styles.secondaryButton}
                      onPress={() => void copyCodes()}
                      testID="twofactor-copy-codes"
                    >
                      <Text style={styles.secondaryButtonText}>
                        {copied ? 'Copied' : 'Copy all codes'}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.primaryButton}
                      onPress={() => {
                        setCodes(null);
                        setView('status');
                      }}
                      testID="twofactor-codes-done"
                    >
                      <Text style={styles.primaryButtonText}>Done</Text>
                    </TouchableOpacity>
                  </>
                ) : (
                  <>
                    <Text style={styles.warning} testID="twofactor-codes-warning">
                      Generating a new set invalidates the backup codes you have now.
                    </Text>
                    <Text style={styles.label}>Verification code</Text>
                    <TextInput
                      style={styles.input}
                      value={code}
                      onChangeText={(text) => setCode(text.replace(/\D/g, '').slice(0, 6))}
                      placeholder="123456"
                      placeholderTextColor="#7d8b99"
                      keyboardType="number-pad"
                      editable={!busy}
                      testID="twofactor-backup-code-input"
                    />
                    <TouchableOpacity
                      style={[styles.primaryButton, busy ? styles.buttonDisabled : null]}
                      onPress={() => void generateBackupCodes()}
                      disabled={busy}
                      testID="twofactor-generate-codes"
                    >
                      {busy ? (
                        <ActivityIndicator color="#fff" size="small" testID="twofactor-busy" />
                      ) : (
                        <Text style={styles.primaryButtonText}>Generate codes</Text>
                      )}
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.linkButton}
                      onPress={() => {
                        setCode('');
                        setError(null);
                        setView('status');
                      }}
                      testID="twofactor-backup-codes-cancel"
                    >
                      <Text style={styles.linkButtonText}>Cancel</Text>
                    </TouchableOpacity>
                  </>
                )}
              </>
            ) : null}

            {view === 'disable' ? (
              <>
                <Text style={styles.warning} testID="twofactor-disable-warning">
                  After this, your account is protected by your password only.
                </Text>
                <Text style={styles.label}>Verification code or backup code</Text>
                <TextInput
                  style={styles.input}
                  value={code}
                  onChangeText={(text) =>
                    setCode(text.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase())
                  }
                  placeholder="123456"
                  placeholderTextColor="#7d8b99"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={!busy}
                  testID="twofactor-disable-code"
                />
                <TouchableOpacity
                  style={[styles.dangerButton, busy ? styles.buttonDisabled : null]}
                  onPress={() => void disableTwoFactor()}
                  disabled={busy}
                  testID="twofactor-disable-confirm"
                >
                  {busy ? (
                    <ActivityIndicator color="#fff" size="small" testID="twofactor-busy" />
                  ) : (
                    <Text style={styles.dangerButtonText}>Turn off two-factor authentication</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.linkButton}
                  onPress={() => {
                    setCode('');
                    setError(null);
                    setView('status');
                  }}
                  testID="twofactor-disable-cancel"
                >
                  <Text style={styles.linkButtonText}>Cancel</Text>
                </TouchableOpacity>
              </>
            ) : null}

            {error ? (
              <Text style={styles.error} testID="twofactor-error">
                {error}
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
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    maxHeight: '90%',
    backgroundColor: '#17212b',
    borderRadius: 16,
    padding: 20,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#2f3b47',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  title: { color: '#f5f7fa', fontSize: 17, fontWeight: '600' },
  closeButton: { padding: 4 },
  closeIcon: { color: '#8b98a5', fontSize: 18 },
  body: { flexGrow: 0 },
  bodyContent: { gap: 10, paddingBottom: 8 },
  hint: { color: '#8b98a5', fontSize: 13, lineHeight: 18 },
  label: {
    color: '#7d8b99',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  secret: {
    color: '#f5f7fa',
    fontSize: 13,
    fontFamily: 'monospace',
    backgroundColor: '#202b36',
    borderRadius: 8,
    padding: 10,
  },
  qrBox: { alignItems: 'center', paddingVertical: 6 },
  qr: { width: 180, height: 180, backgroundColor: '#fff', borderRadius: 10 },
  input: {
    backgroundColor: '#202b36',
    borderRadius: 10,
    color: '#f5f7fa',
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 18,
    letterSpacing: 4,
  },
  error: { color: '#ff6b6b', fontSize: 13 },
  warning: { color: '#f2c14e', fontSize: 13, lineHeight: 18 },
  backupCode: {
    color: '#f5f7fa',
    fontSize: 14,
    fontFamily: 'monospace',
    letterSpacing: 2,
    backgroundColor: '#202b36',
    borderRadius: 8,
    padding: 10,
    textAlign: 'center',
  },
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
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryButtonText: { color: '#4FC3F7', fontSize: 13, fontWeight: '600' },
  dangerButton: {
    backgroundColor: '#8f2f34',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
  },
  dangerButtonText: { color: '#fff', fontWeight: '600' },
  linkButton: { alignItems: 'center', paddingVertical: 4 },
  linkButtonText: { color: '#4FC3F7', fontSize: 12 },
});
