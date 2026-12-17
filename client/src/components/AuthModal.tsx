import { AccountDialog } from './AccountDialog';
import React, { useState, useEffect } from 'react';
import { UserCheck, Smartphone, Lock, User as UserIcon, X, Sparkles, Download, Check, KeyRound } from 'lucide-react';
import { User } from '../types/index';
import { ApiService } from '../services/api';
import { AppInstallerService } from '../services/appInstaller.service';
import { TwineGlowingLogo } from './TwineGlowingLogo';
import { TwoFactorModal } from './TwoFactorModal';
import { AndroidDownload } from './AndroidDownload';
import QRCode from 'qrcode';

interface AuthModalProps {
  onSuccess: (user: User) => void;
  onClose?: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({ onSuccess, onClose }) => {
  const [tab, setTab] = useState<'login' | 'register' | 'phone'>('login');
  const [loading, setLoading] = useState(false);
  const [error, updateError] = useState<string | null>(null);
  const setError = (message: string | null) => updateError(
    message && /failed to fetch|networkerror|network request failed|load failed/i.test(message)
      ? 'Could not reach Twine. Check your connection and try again.'
      : message
  );
  const [linking, setLinking] = useState(false);
  const [qr, setQr] = useState<{ image: string; number: string } | null>(null);
  useEffect(() => {
    if (!linking || tab !== 'login') return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function link() {
      try {
        const { id, secret, number } = await ApiService.startLink();
        const image = await QRCode.toDataURL(location.origin + '/#device=' + id, { width: 200 });
        if (!active) return;
        setQr({ image, number });
        while (active) {
          await new Promise<void>(resolve => { timer = setTimeout(resolve, 2500); });
          if (!active) return;
          const result = await ApiService.pollLink(id, secret);
          if (!active) return;
          if ('pending' in result) continue;
          setLinking(false);
          if ('requiresTwoFactor' in result) {
            setTwoFactorChallenge({ challengeId: result.challengeId, method: result.method });
          } else {
            ApiService.setToken(result.token, result.refreshToken);
            onSuccess(result.user);
          }
          return;
        }
      } catch (err: any) {
        if (active) { setLinking(false); setError(err.message); }
      }
    }
    void link();
    return () => { active = false; clearTimeout(timer); setQr(null); };
  }, [linking, tab]);

  // Login Form fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Register Form fields
  const [phoneNumber, setPhoneNumber] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [regPassword, setRegPassword] = useState('');

  // One-time-code form fields.
  //
  // The identifier is a phone number **or** an email address: the server
  // classifies it and says which channel it used. An email address is the
  // free path — a commercial SMS gateway charges per message.
  const [otpIdentifier, setOtpIdentifier] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpSending, setOtpSending] = useState(false);
  const [otpChannel, setOtpChannel] = useState<'sms' | 'email' | null>(null);
  const [resendCountdown, setResendCountdown] = useState(0);
  const [devOtpCode, setDevOtpCode] = useState<string | null>(null);
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<{ challengeId: string; method: 'totp' | 'backup' } | null>(null);

  const handleCustomLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim()) {
      setError('Please enter your phone number or username');
      return;
    }
    if (!password) {
      setError('Please enter your password');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await ApiService.login(identifier.trim(), password);
      if ('requiresTwoFactor' in res) {
        setTwoFactorChallenge({ challengeId: res.challengeId, method: res.method });
        return;
      }
      onSuccess(res.user);
    } catch (err: any) {
      setError(err.message || 'Sign in failed. Check your credentials.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneNumber.trim() || !displayName.trim()) {
      setError('Phone number and display name are required');
      return;
    }
    if (!regPassword) {
      setError('Please enter a password');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await ApiService.register({
        phoneNumber: phoneNumber.trim(),
        username: (username || displayName).toLowerCase().replace(/\s+/g, '_'),
        displayName: displayName.trim(),
        password: regPassword,
      });
      onSuccess(res.user);
    } catch (err: any) {
      setError(err.message || 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  // Resend-code countdown ticker
  useEffect(() => {
    if (resendCountdown <= 0) return;
    const timer = setTimeout(() => setResendCountdown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCountdown]);

  const sendOTPCode = async () => {
    const value = otpIdentifier.trim();
    if (!value) {
      setError('Please enter your phone number or email address');
      return;
    }
    setOtpSending(true);
    setError(null);
    try {
      const res = await ApiService.requestOTP(value);
      setOtpSent(true);
      requestAnimationFrame(() => body.current?.querySelector<HTMLInputElement>('#auth-code')?.focus());
      setOtpCode('');
      setOtpChannel(res.channel ?? null);
      setDevOtpCode(res.devCode ?? null);
      setResendCountdown(res.resendAfterSeconds ?? 30);
    } catch (err: any) {
      setError(err.message || 'Failed to send the verification code. Please try again.');
    } finally {
      setOtpSending(false);
    }
  };

  const handleRequestOTP = (e: React.FormEvent) => {
    e.preventDefault();
    sendOTPCode();
  };

  const handleVerifyOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = otpIdentifier.trim();
    const code = otpCode.trim();
    if (!value) {
      setError('Please enter your phone number or email address');
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setError('Please enter the 6-digit verification code');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await ApiService.verifyOTPAndSignIn({ identifier: value, otp: code });
      if ('requiresTwoFactor' in res) {
        setTwoFactorChallenge({ challengeId: res.challengeId, method: res.method });
        return;
      }
      onSuccess(res.user);
    } catch (err: any) {
      setError(err.message || 'Invalid or expired code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const body = React.useRef<HTMLDivElement>(null);
  const destination = React.useRef<HTMLInputElement>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [appInstalled, setAppInstalled] = useState(() => AppInstallerService.installed());
  const [installing, setInstalling] = useState(false);
  const [installHint, setInstallHint] = useState('');

  React.useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    setShowPassword(false);
  }, [tab]);

  React.useLayoutEffect(() => {
    if (error) body.current?.querySelector<HTMLElement>('[role="alert"]')?.focus();
  }, [error]);

  useEffect(() => {
    const installed = () => { setAppInstalled(true); setInstallHint(''); };
    window.addEventListener('appinstalled', installed);
    return () => window.removeEventListener('appinstalled', installed);
  }, []);

  const handleInstallApp = async () => {
    if (!AppInstallerService.canInstall()) {
      setInstallHint('If available, choose Install app or Add to Home Screen in your browser menu.');
      return;
    }
    setInstalling(true);
    setInstallHint('');
    try {
      const accepted = await AppInstallerService.promptInstall();
      setInstallHint(accepted ? 'Waiting for your browser to confirm installation.' : 'Installation canceled.');
    } catch {
      setInstallHint('Could not open the install prompt. Try your browser menu.');
    } finally {
      setInstalling(false);
    }
  };

  return (
    <>
      <AccountDialog title="Twine sign in" onClose={onClose}>
      {/* Modal Container */}
      <div className="w-full max-w-md max-h-[94vh] max-h-[94dvh] flex flex-col glass-modal rounded-3xl overflow-hidden shadow-2xl border border-[rgba(255,255,255,0.12)] relative my-auto pointer-events-auto">
        
        {/* Optional Close Button (Only if already logged in / switch account mode) */}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="absolute top-3.5 right-3.5 z-30 p-2 rounded-xl bg-[#17212b] hover:bg-[#243242] text-white border border-white/15 transition-all shadow-lg"
            title="Close"
          >
            <X className="w-5 h-5 text-[#adc2d5] hover:text-white" />
          </button>
        )}

        {/* Header Branding */}
        <div className="auth-brand flex-shrink-0 relative px-3 sm:px-6 pt-5 pb-3 text-center bg-gradient-to-b from-[#1b102b] to-[#17212b] border-b border-[rgba(255,255,255,0.06)]">
          <div className="flex justify-center mb-1.5">
            <TwineGlowingLogo size="md" />
          </div>
          <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] bg-clip-text text-transparent">
            Twine Messenger
          </h2>
          <p className="text-xs text-[#adc2d5] mt-1 font-normal flex items-center justify-center space-x-1">
            <Sparkles className="w-3.5 h-3.5 text-pink-400" />
                  <span>Real-time messaging for friends and groups</span>
          </p>

          {/* Navigation Tabs (Sign In & Register) */}
          <div className="flex bg-[#0f1822] p-1 rounded-xl mt-3.5 border border-[rgba(255,255,255,0.06)]">
            <button
              aria-pressed={tab === 'login'} disabled={loading || otpSending}
              onClick={() => { setTab('login'); setError(null); setLinking(false); }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                tab === 'login' ? 'bg-[#2b5278] text-white shadow' : 'text-[#adc2d5] hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              aria-pressed={tab === 'register'} disabled={loading || otpSending}
              onClick={() => { setTab('register'); setError(null); setLinking(false); }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                tab === 'register' ? 'bg-[#2b5278] text-white shadow' : 'text-[#adc2d5] hover:text-white'
              }`}
            >
              Register
            </button>
            <button
              aria-pressed={tab === 'phone'} disabled={loading || otpSending}
              onClick={() => { setTab('phone'); setError(null); setLinking(false); }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                tab === 'phone' ? 'bg-[#2b5278] text-white shadow' : 'text-[#adc2d5] hover:text-white'
              }`}
            >
              Phone or Email
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 scrollbar-thin space-y-4">
          {error && (
            <div role="alert" tabIndex={-1} className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs flex items-center space-x-2">
              <span className="w-1.5 h-1.5 rounded-full bg-red-400"></span>
              <span>{error}</span>
            </div>
          )}

          {tab === 'login' && (
            <form onSubmit={handleCustomLogin} className="space-y-3.5">
              <div>
                <label htmlFor="auth-identifier" className="block text-xs font-medium text-[#adc2d5] mb-1.5">Username or Phone</label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-[#adc2d5] absolute left-3.5 top-3.5" />
                  <input id="auth-identifier" type="text"
                    required
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="Username (e.g. alice or bob)"
                    className="w-full pl-10 pr-4 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.1)] rounded-xl text-white text-sm focus:border-[#2f88ff] focus:ring-1 focus:ring-[#2f88ff] transition-all"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="auth-password" className="block text-xs font-medium text-[#adc2d5] mb-1.5">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#adc2d5] absolute left-3.5 top-3.5" />
                  <input id="auth-password" type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className="w-full pl-10 pr-16 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.1)] rounded-xl text-white text-sm focus:border-[#2f88ff] focus:ring-1 focus:ring-[#2f88ff] transition-all"
                  />
                  <button type="button" aria-pressed={showPassword}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 px-3 text-xs font-semibold text-sky-300"
                    onClick={() => setShowPassword(value => !value)}>
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 px-4 bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] hover:opacity-95 font-semibold text-white rounded-xl text-sm shadow-lg shadow-[#ff007f]/25 transition-all flex items-center justify-center space-x-2"
              >
                {loading ? <span className="animate-spin text-sm">⏳</span> : <UserCheck className="w-4 h-4" />}
                <span>Sign In</span>
              </button>
              <button type="button" className="w-full text-sm text-[#3fc5f0]"
                onClick={() => { setError(null); setLinking(!linking); }}>
                {linking ? 'Cancel QR sign-in' : 'Sign in with a QR code'}
              </button>
              {linking && qr && <div className="text-center text-sm text-white">
                <img src={qr.image} alt="Scan with your signed-in browser" className="mx-auto rounded-xl" />
                <p>Scan with a device signed in to Twine in its browser. Enter this number there within 90 seconds.</p>
                <strong className="text-xl tracking-widest">{qr.number}</strong>
              </div>}
            </form>
          )}

          {tab === 'register' && (
            <form onSubmit={handleRegister} className="space-y-3">
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-[#adc2d5] mb-1">Display Name</label>
                <input id="auth-name" type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g. Alice Walker"
                  className="w-full px-3.5 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.1)] rounded-xl text-white text-sm focus:border-[#2f88ff]"
                />
              </div>

              <div>
                <label htmlFor="auth-handle" className="block text-xs font-medium text-[#adc2d5] mb-1">Username</label>
                <input id="auth-handle" type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. alice_walker"
                  className="w-full px-3.5 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.1)] rounded-xl text-white text-sm focus:border-[#2f88ff]"
                />
              </div>

              <div>
                <label htmlFor="auth-phone" className="block text-xs font-medium text-[#adc2d5] mb-1">Phone Number</label>
                <div className="relative">
                  <Smartphone className="w-4 h-4 text-[#adc2d5] absolute left-3 top-3" />
                  <input id="auth-phone" type="tel"
                    required
                    value={phoneNumber}
                    onChange={(e) => setPhoneNumber(e.target.value)}
                    placeholder="+12345678901"
                    className="w-full pl-9 pr-3.5 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.1)] rounded-xl text-white text-sm focus:border-[#2f88ff]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="auth-new-password" className="block text-xs font-medium text-[#adc2d5] mb-1">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#adc2d5] absolute left-3.5 top-3" />
                  <input id="auth-new-password" type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    placeholder="Create a password"
                    className="w-full pl-10 pr-16 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.1)] rounded-xl text-white text-sm focus:border-[#2f88ff]"
                  />
                  <button type="button" aria-pressed={showPassword}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 px-3 text-xs font-semibold text-sky-300"
                    onClick={() => setShowPassword(value => !value)}>
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 px-4 mt-2 bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] hover:opacity-95 font-semibold text-white rounded-xl text-sm shadow-lg transition-all"
              >
                {loading ? 'Creating account...' : 'Create Account & Start Chatting'}
              </button>
            </form>
          )}

          {tab === 'phone' && (
            <form onSubmit={otpSent ? handleVerifyOTP : handleRequestOTP} className="space-y-3.5">
              <div>
                <label htmlFor="auth-destination" className="block text-xs font-medium text-[#adc2d5] mb-1.5">
                  Phone Number or Email Address
                </label>
                <div className="relative">
                  <Smartphone className="w-4 h-4 text-[#adc2d5] absolute left-3.5 top-3.5" />
                  <input id="auth-destination" type="text"
                    required
                    ref={destination} readOnly={otpSent}
                    value={otpIdentifier}
                    onChange={(e) => {
                      setOtpIdentifier(e.target.value);
                      if (otpSent) setOtpSent(false);
                    }}
                    disabled={otpSending || loading}
                    placeholder="Phone or email"
                    autoComplete="username"
                    className="w-full pl-10 pr-4 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.1)] rounded-xl text-white text-sm focus:border-[#2f88ff] focus:ring-1 focus:ring-[#2f88ff] transition-all disabled:opacity-60"
                  />
                </div>
                <p className="text-xs text-[#aabed1] mt-1.5 leading-relaxed">
                  We’ll send a code by email or SMS, depending on what you enter.
                </p>
              </div>

              {!otpSent ? (
                <button
                  type="submit"
                  disabled={otpSending}
                  className="w-full py-3 px-4 bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] hover:opacity-95 font-semibold text-white rounded-xl text-sm shadow-lg shadow-[#ff007f]/25 transition-all flex items-center justify-center space-x-2"
                >
                  {otpSending ? <span className="animate-spin text-sm">⏳</span> : <Smartphone className="w-4 h-4" />}
                  <span>{otpSending ? 'Sending code...' : 'Send Verification Code'}</span>
                </button>
              ) : (
                <>
                  <p className="text-xs text-[#adc2d5] leading-relaxed">
                    We sent a 6-digit code to <span className="text-[#3fc5f0]">{otpIdentifier.trim()}</span>
                    {otpChannel === 'email' ? ' by email' : ' by SMS'}.
                  </p>

                  <div>
                    <label htmlFor="auth-code" className="block text-xs font-medium text-[#adc2d5] mb-1.5">Verification Code</label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-[#adc2d5] absolute left-3.5 top-3.5" />
                      <input id="auth-code" type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        required
                        autoFocus
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="123456"
                        className="w-full pl-10 pr-4 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.1)] rounded-xl text-white text-sm font-mono tracking-[0.45em] focus:border-[#2f88ff] focus:ring-1 focus:ring-[#2f88ff] transition-all"
                      />
                    </div>
                  </div>

                  {devOtpCode ? (
                    <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[#0f1822] border border-[#3fc5f0]/30">
                      <span className="text-xs text-[#adc2d5]">
                        Dev code:{' '}
                        <span className="font-mono text-[#3fc5f0] tracking-[0.25em]">
                          {devOtpCode}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setOtpCode(devOtpCode)}
                        className="text-xs font-semibold text-[#3fc5f0] hover:text-[#7fd8f7] transition-colors"
                      >
                        Autofill
                      </button>
                    </div>
                  ) : (
                    import.meta.env.DEV && (
                      <p className="text-xs text-[#adc2d5] leading-relaxed">
                        Dev mode: the 6-digit code is printed in the backend server console.
                      </p>
                    )
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3 px-4 bg-gradient-to-r from-[#ff007f] via-[#ff758c] to-[#b829ea] hover:opacity-95 font-semibold text-white rounded-xl text-sm shadow-lg shadow-[#ff007f]/25 transition-all flex items-center justify-center space-x-2"
                  >
                    {loading ? <span className="animate-spin text-sm">⏳</span> : <UserCheck className="w-4 h-4" />}
                    <span>{loading ? 'Verifying...' : 'Verify & Sign In'}</span>
                  </button>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      disabled={loading || otpSending}
                      onClick={() => { setOtpSent(false); setOtpCode(''); setDevOtpCode(null); setError(null);
                        setResendCountdown(0);
                        destination.current?.focus({ preventScroll: true });
                        destination.current?.select();
                        if (body.current) body.current.scrollTop = 0; }}
                      className="text-xs font-medium text-[#adc2d5] hover:text-white transition-colors"
                    >
                      ← Use a different number or email
                    </button>
                    <button
                      type="button"
                      disabled={resendCountdown > 0 || otpSending || loading}
                      onClick={() => sendOTPCode()}
                      className="text-xs font-medium text-[#3fc5f0] hover:text-[#7fd8f7] transition-colors disabled:text-[#adc2d5] disabled:cursor-not-allowed"
                    >
                      {resendCountdown > 0 ? `Resend code in ${resendCountdown}s` : 'Resend code'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          {/* Install the web app on this device */}
          <div className="pt-2 border-t border-[rgba(255,255,255,0.08)]">
            <div className="p-3 bg-gradient-to-r from-[#1a0a20] via-[#1b102b] to-[#0f111a] border border-[#ff007f]/30 rounded-2xl flex flex-col gap-3 sm:flex-row sm:items-center justify-between shadow-md">
              <div className="flex items-center space-x-2.5 min-w-0 mr-2">
                <div className="p-2 rounded-xl bg-gradient-to-tr from-[#ff007f]/20 to-[#b829ea]/20 border border-[#ff007f]/30 text-[#ff758c] flex-shrink-0">
                  <Smartphone className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white flex items-center space-x-1.5">
                    <span>Install Twine</span>
                    <span className="rounded bg-pink-500/15 px-1.5 py-0.5 text-[10px] text-pink-300">Web app</span>
                  </div>
                  <p className="text-xs text-[#aabed1] leading-relaxed">
                    Add Twine to your home screen
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={appInstalled || installing} onClick={handleInstallApp}
                className="px-3.5 py-3 justify-center bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] hover:opacity-95 text-slate-950 font-bold text-xs rounded-xl shadow-md shadow-[#2f88ff]/25 flex items-center space-x-1.5 flex-shrink-0 transition-all active:scale-95"
              >
                {appInstalled ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-300" />
                    <span>Installed</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    <span>{installing ? 'Opening…' : 'Install app'}</span>
                  </>
                )}
              </button>
            </div>
            {!appInstalled && installHint && <p role="status" className="mt-2 text-sm text-sky-200">{installHint}</p>}
            <AndroidDownload />
          </div>
        </div>
      </div>
      </AccountDialog>
      {twoFactorChallenge && (
        <TwoFactorModal
          mode="challenge"
          challengeId={twoFactorChallenge.challengeId}
          method={twoFactorChallenge.method}
          onClose={() => setTwoFactorChallenge(null)}
          onSuccess={(user) => {
            setTwoFactorChallenge(null);
            onSuccess(user);
          }}
        />
      )}
    </>
  );
};
