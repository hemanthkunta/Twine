import React, { useEffect, useState } from 'react';
import { View, Text, Image, TouchableOpacity, TextInput, StyleSheet, ActivityIndicator, ScrollView, Keyboard, KeyboardAvoidingView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { StatusBar } from 'expo-status-bar';
import TwoFactorChallengeModal from '../components/TwoFactorChallengeModal';
import OtpService from '../services/otp.service';
import { API_BASE } from '../services/api';
import type { LoginSession } from '../types';

const DEMO_ACCOUNTS = ['alice', 'bob', 'charlie', 'diana'];

/** Which sign-in the form is showing. */
type SignInMode = 'password' | 'code';

export default function LoginScreen() {
  const [typing, setTyping] = useState(false);
  const passwordField = React.useRef<TextInput>(null);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setTyping(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setTyping(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const { loginDemo, login, adoptSession, state } = useApp();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);

  // ── The one-time-code sign-in ──────────────────────────────────
  //
  // The identifier is a phone number **or** an email address. The server
  // classifies it and says which channel it used; the phone never guesses.
  // An email address is the free path — a commercial SMS gateway charges
  // per message, a mailbox does not.
  const [mode, setMode] = useState<SignInMode>('password');
  const [otpIdentifier, setOtpIdentifier] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpSending, setOtpSending] = useState(false);
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [otpChannel, setOtpChannel] = useState<'sms' | 'email' | null>(null);
  const [devOtpCode, setDevOtpCode] = useState<string | null>(null);
  const [resendCountdown, setResendCountdown] = useState(0);

  // Why the app sent the user back here (an expired session, for example).
  const message = error ?? state.authError;

  // The resend countdown. The server enforces the cooldown itself; this is
  // only so the button says how long is left instead of refusing afterwards.
  useEffect(() => {
    if (resendCountdown <= 0) return;
    const timer = setTimeout(() => setResendCountdown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCountdown]);

  const handleDemoLogin = async (account: string) => {
    try {
      setLoading(account);
      setError(null);
      await loginDemo(account);
    } catch (e: any) {
      setError(e.message || 'Login failed');
    } finally {
      setLoading(null);
    }
  };

  const handleLogin = async () => {
    if (!identifier.trim() || !password) {
      setError('Enter your username or phone number and your password');
      return;
    }
    try {
      setLoading('login');
      setError(null);
      const prompt = await login(identifier.trim(), password);
      if (prompt) {
        setChallengeId(prompt.challengeId);
      }
    } catch (e: any) {
      setError(e.message || 'Login failed');
    } finally {
      setLoading(null);
    }
  };

  /**
   * Ask the server to send a code to this phone number or email address.
   *
   * The same route serves a brand-new identifier: the backend creates the
   * account when it does not know the identifier, so there is no separate
   * registration step on the phone.
   */
  const handleRequestOtp = async () => {
    if (!otpIdentifier.trim()) {
      setError('Enter your phone number or email address');
      return;
    }
    try {
      setOtpSending(true);
      setError(null);
      const result = await OtpService.requestCode(otpIdentifier);
      setOtpSent(true);
      setOtpCode('');
      setOtpChannel(result.channel);
      setDevOtpCode(result.devCode);
      setResendCountdown(result.resendAfterSeconds);
    } catch (e: any) {
      setError(e.message || 'Could not send the code. Please try again.');
    } finally {
      setOtpSending(false);
    }
  };

  /**
   * Hand the code in.
   *
   * The answer is either a session or a second-factor challenge. A session
   * goes to the shell — the shell is what stores it and connects the socket;
   * a challenge opens the second-factor modal.
   */
  const handleVerifyOtp = async () => {
    try {
      setOtpVerifying(true);
      setError(null);
      const outcome = await OtpService.verifyCode(otpIdentifier, otpCode);
      if (outcome.kind === 'challenge') {
        setChallengeId(outcome.challenge.challengeId);
        return;
      }
      await adoptSession(outcome.session);
    } catch (e: any) {
      setError(e.message || 'That code was not accepted. Please try again.');
    } finally {
      setOtpVerifying(false);
    }
  };

  const handleTwoFactorCompleted = async (session: {
    user: LoginSession['user'];
    token: string;
    refreshToken?: string;
  }) => {
    // The shell owns the session: it stores it, resolves the Signal device
    // and connects the socket. The modal only answers the challenge.
    await adoptSession(session);
    setChallengeId(null);
  };

  const handleTwoFactorRestart = () => {
    // The challenge is over (expired, already used, or invalidated after too
    // many attempts). Retrying a dead challenge can never work — the sign-in
    // form comes back instead.
    setChallengeId(null);
    setError(null);
  };

  const switchMode = (next: SignInMode) => {
    if (next === mode) return;
    setMode(next);
    setError(null);
  };

  return (
    <SafeAreaView style={styles.container}>
    <KeyboardAvoidingView style={styles.container} behavior="padding" testID="login-keyboard">
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      style={styles.container} contentContainerStyle={[styles.content, typing && styles.compact]}>
      <StatusBar style="light" />
      {!typing && <View style={styles.header}>
        <Image accessible={false} style={styles.logo} source={require('../../assets/twine-logo.png')} />
        <Text style={styles.appName}>Twine</Text>
        <Text style={styles.tagline}>Your conversations, wherever you go.</Text>
      </View>}

      {challengeId ? (
        <View style={styles.demoSection}>
          <Text style={styles.sectionTitle}>Two-factor authentication</Text>
          <Text style={styles.sectionSubtitle}>
            This account has a second factor. Enter the 6-digit code from your
            authenticator app (or one of your backup codes) to finish signing in.
          </Text>
          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={() => setChallengeId(null)}
            disabled={loading !== null}
            testID="twofactor-abandon">
            <Text style={styles.primaryBtnText}>Use a different account</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {!challengeId && (
        <View style={styles.demoSection}>
          <Text style={styles.sectionTitle}>Sign in</Text>

          {/* Two ways in: a password, or a code sent to the phone number or
              the email address. The browser offers the same two (and a
              registration form), and both talk to the same backend routes. */}
          <View style={styles.modeSwitch}>
            <TouchableOpacity
              style={[styles.modeBtn, mode === 'password' ? styles.modeBtnActive : null]}
              onPress={() => switchMode('password')}
              testID="login-mode-password">
              <Text
                style={[
                  styles.modeBtnText,
                  mode === 'password' ? styles.modeBtnTextActive : null,
                ]}>
                Password
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modeBtn, mode === 'code' ? styles.modeBtnActive : null]}
              onPress={() => switchMode('code')}
              testID="login-mode-phone">
              <Text
                style={[
                  styles.modeBtnText,
                  mode === 'code' ? styles.modeBtnTextActive : null,
                ]}>
                Phone or email
              </Text>
            </TouchableOpacity>
          </View>

          {mode === 'password' ? (
            <>
              <Text style={styles.sectionSubtitle}>
                Use your username or phone number
              </Text>
              <TextInput
                style={styles.input}
                placeholder="Username or phone number"
                accessibilityLabel="Username or phone number"
                placeholderTextColor="#A8BDCF"
                value={identifier}
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => passwordField.current?.focus()}
                onChangeText={setIdentifier}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TextInput
                style={styles.input}
                placeholder="Password"
                ref={passwordField}
                returnKeyType="done"
                accessibilityLabel="Password"
                placeholderTextColor="#A8BDCF"
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoCapitalize="none"
              />
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={handleLogin}
                disabled={loading !== null}
                testID="login-submit">
                {loading === 'login' ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.primaryBtnText}>Sign in</Text>
                )}
              </TouchableOpacity>
            </>
          ) : (
            <>
              <Text style={styles.sectionSubtitle}>
                We will send you a code. If the phone number or email address
                is new, we create the account for you.
              </Text>
              <TextInput
                style={styles.input}
                placeholder="Phone number or email address"
                placeholderTextColor="#A8BDCF"
                value={otpIdentifier}
                onChangeText={(text) => setOtpIdentifier(text)}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                editable={!otpSent && !otpSending}
                testID="otp-phone-input"
              />

              {!otpSent ? (
                <TouchableOpacity
                  style={styles.primaryBtn}
                  onPress={handleRequestOtp}
                  disabled={otpSending}
                  testID="otp-request-submit">
                  {otpSending ? (
                    <ActivityIndicator color="#fff" size="small" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Send code</Text>
                  )}
                </TouchableOpacity>
              ) : (
                <>
                  <Text style={styles.otpHint} testID="otp-sent-hint">
                    Enter the code we sent to {otpIdentifier.trim()}
                    {otpChannel === 'email' ? ' by email' : ' by SMS'}.
                  </Text>
                  <TextInput
                    style={[styles.input, styles.otpCodeInput]}
                    placeholder="123456"
                    placeholderTextColor="#A8BDCF"
                    value={otpCode}
                    onChangeText={(text) => setOtpCode(text.replace(/\D/g, '').slice(0, 6))}
                    keyboardType="number-pad"
                    autoCorrect={false}
                    maxLength={6}
                    editable={!otpVerifying}
                    testID="otp-code-input"
                  />

                  {/* Outside production the backend echoes the code back so
                      the flow can be driven without an SMS provider. It is
                      labelled as what it is — a development shortcut, never a
                      substitute for a real code in production. */}
                  {devOtpCode ? (
                    <Text style={styles.devCode} testID="otp-dev-code">
                      Development code: {devOtpCode}
                    </Text>
                  ) : null}

                  <TouchableOpacity
                    style={styles.primaryBtn}
                    onPress={handleVerifyOtp}
                    disabled={otpVerifying || otpCode.length !== 6}
                    testID="otp-verify-submit">
                    {otpVerifying ? (
                      <ActivityIndicator color="#fff" size="small" />
                    ) : (
                      <Text style={styles.primaryBtnText}>Verify</Text>
                    )}
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.linkBtn}
                    onPress={handleRequestOtp}
                    disabled={otpSending || resendCountdown > 0}
                    testID="otp-resend-submit">
                    <Text style={styles.linkBtnText}>
                      {resendCountdown > 0
                        ? `Send another code in ${resendCountdown}s`
                        : 'Send another code'}
                    </Text>
                  </TouchableOpacity>
                </>
              )}
            </>
          )}
        </View>
      )}

      {message && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{message}</Text>
        </View>
      )}

      {!challengeId && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/api\/?$/.test(API_BASE) ? (
        <View style={styles.demoSection}>
          <Text style={styles.sectionTitle}>Quick Demo Login</Text>
          <Text style={styles.sectionSubtitle}>
            Select a demo account to get started instantly
          </Text>
          <View style={styles.accountGrid}>
            {DEMO_ACCOUNTS.map((name) => (
              <TouchableOpacity
                key={name}
                style={styles.accountBtn}
                onPress={() => handleDemoLogin(name)}
                disabled={loading !== null}>
                {loading === name ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <>
                    <View style={[styles.avatar, { backgroundColor: getColor(name) }]}>
                      <Text style={styles.avatarText}>{name[0].toUpperCase()}</Text>
                    </View>
                    <Text style={styles.accountName}>
                      {name.charAt(0).toUpperCase() + name.slice(1)}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            ))}
          </View>
        </View>
      ) : null}

      {/* The challenge is answered in a modal: it is a step of its own, not
          another form on the sign-in screen. It offers a backup code, says
          when the challenge is over, and hands the session to the shell. */}
      <TwoFactorChallengeModal
        visible={challengeId !== null}
        challengeId={challengeId ?? ''}
        onClose={() => setChallengeId(null)}
        onCompleted={handleTwoFactorCompleted}
        onRestart={handleTwoFactorRestart}
      />
    </ScrollView>
    </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function getColor(name: string): string {
  const colors = ['#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4'];
  const idx = ['alice', 'bob', 'charlie', 'diana'].indexOf(name.toLowerCase());
  return colors[idx >= 0 ? idx : 0];
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0E1621',
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    width: '100%',
    maxWidth: 500,
    alignSelf: 'center',
    paddingHorizontal: 20,
    paddingVertical: 24,
  },
  compact: {
    justifyContent: 'flex-start',
    paddingVertical: 8,
  },
  header: {
    alignItems: 'center',
    marginBottom: 24,
  },
  logo: {
    width: 76,
    height: 76,
    borderRadius: 21,
    marginBottom: 12,
  },
  appName: {
    fontSize: 28,
    fontWeight: '700',
    color: '#E8ECEF',
    marginBottom: 8,
  },
  tagline: {
    fontSize: 15,
    color: '#A8BDCF',
  },
  demoSection: {
    backgroundColor: '#17212B',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#293D50',
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: '#E8ECEF',
    marginBottom: 4,
    textAlign: 'center',
  },
  sectionSubtitle: {
    fontSize: 13,
    color: '#A8BDCF',
    marginBottom: 20,
    textAlign: 'center',
  },
  accountGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  accountBtn: {
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#1E2C3A',
    minWidth: 62,
    flexGrow: 1,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#4ECDC4',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  avatarText: {
    color: '#fff',
    fontSize: 20,
    fontWeight: '700',
  },
  accountName: {
    color: '#E8ECEF',
    fontSize: 13,
    fontWeight: '500',
  },
  modeSwitch: {
    flexDirection: 'row',
    backgroundColor: '#0F1822',
    borderRadius: 10,
    padding: 4,
    marginBottom: 20,
  },
  modeBtn: {
    flex: 1,
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
  },
  modeBtnActive: {
    backgroundColor: '#2B5278',
  },
  modeBtnText: {
    color: '#A8BDCF',
    fontSize: 13,
    fontWeight: '600',
  },
  modeBtnTextActive: {
    color: '#fff',
  },
  input: {
    minHeight: 50,
    backgroundColor: '#1E2C3A',
    borderRadius: 10,
    color: '#E8ECEF',
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
    marginBottom: 12,
  },
  otpCodeInput: {
    fontSize: 20,
    letterSpacing: 6,
    textAlign: 'center',
  },
  otpHint: {
    color: '#A8BDCF',
    fontSize: 13,
    marginBottom: 12,
    textAlign: 'center',
  },
  devCode: {
    color: '#E8C46A',
    fontSize: 13,
    marginBottom: 12,
    textAlign: 'center',
  },
  primaryBtn: {
    minHeight: 50,
    justifyContent: 'center',
    backgroundColor: '#1668B3',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryBtnText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  linkBtn: {
    alignItems: 'center',
    paddingVertical: 12,
  },
  linkBtnText: {
    color: '#4FC3F7',
    fontSize: 13,
    fontWeight: '600',
  },
  errorBox: {
    backgroundColor: '#3D1E1E',
    borderRadius: 8,
    padding: 12,
  },
  errorText: {
    color: '#EF5350',
    fontSize: 14,
    textAlign: 'center',
  },
});
