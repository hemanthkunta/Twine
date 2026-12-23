import React, { useState, useEffect } from 'react';
import {
  User as UserIcon,
  Shield,
  Palette,
  Volume2,
  X,
  Check,
  Smartphone,
  Laptop,
  Trash2,
  Settings,
  Sparkles,
  CheckCircle2,
  Ban,
  UserCheck,
  Heart,
  Bell,
  BellRing,
  Play,
  AtSign,
  Compass,
  Radio,
} from 'lucide-react';
import { User, UserSession, UserSummary } from '../types/index';
import { enablePush } from '../services/push';
import { ApiService, TwoFactorStatus } from '../services/api';
import { THEME_PRESETS, ThemeService, ThemeDefinition } from '../services/theme.service';
import { WALLPAPER_PRESETS, WallpaperService, WallpaperDefinition } from '../services/wallpaper.service';
import { NOTIFICATION_SOUNDS, NotificationSoundId, sounds } from '../services/sound';
import { NotificationPrefs } from '../services/notificationPrefs';
import { UserAvatar } from './UserAvatar';
import { TwoFactorModal } from './TwoFactorModal';
import { appConfirm } from './DialogProvider';

interface SettingsModalProps {
  currentUser: User;
  currentTheme: string;
  onThemeChange: (themeId: string) => void;
  onClose: () => void;
  onProfileUpdated: (user: User) => void;
  onOpenLinkDevice?: () => void;
  onOpenMeshRadar?: () => void;
  onOpenLoRaBridge?: () => void;
  onOpenFederationBridge?: () => void;
}

function AccountRequests() {
  const [rows,setRows] = React.useState<{id:string;kind:string;status:string}[]>([]);
  const [subject,setSubject] = React.useState('');
  const [busy,setBusy] = React.useState(false);
  const [error,setError] = React.useState('');
  async function load(kind?:string) {
    if (kind && !(await appConfirm({ title: 'Submit request', message: 'Submit this request for manual review?', confirmLabel: 'Submit' }))) return;
    setBusy(true);
    setError('');
    try { setRows((await ApiService.supportRequests(kind,subject.trim())).requests); }
    catch { setError('Could not confirm your request. Check status before retrying.'); }
    finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="space-y-2 text-sm text-white">
    <legend>Account requests</legend>
    <p>Requests require manual review. Your account stays active while you wait.</p>
    <div className="flex flex-wrap gap-3 text-sky-300">
      <button type="button" onClick={()=>load('export')}>Request export</button>
      <button type="button" onClick={()=>load('deletion')}>Request deletion</button>
      <button type="button" onClick={()=>load()}>Check status</button>
    </div>
    <input aria-label="Reported username or ID" className="p-2 rounded bg-slate-800" value={subject} maxLength={64}
      placeholder="Reported username or ID" onChange={e=>setSubject(e.target.value)}/>
    <button className="ml-2 text-sky-300" type="button" disabled={!subject.trim()} onClick={()=>load('abuse')}>Report abuse</button>
    <div aria-live="polite">{error}{rows.map(r=><p key={r.id} className="break-all">{r.kind} · {r.status} · {r.id}</p>)}</div>
  </fieldset>;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  currentUser,
  currentTheme,
  onThemeChange,
  onClose,
  onProfileUpdated,
  onOpenLinkDevice,
  onOpenMeshRadar,
  onOpenLoRaBridge,
  onOpenFederationBridge,
}) => {
  const [tab, setTab] = useState<'profile' | 'notifications' | 'sessions' | 'appearance' | 'blocked' | 'security' | 'experimental'>('profile');
  const [displayName, setDisplayName] = useState(currentUser.display_name);
  const [username, setUsername] = useState(currentUser.username);
  const [bio, setBio] = useState(currentUser.bio || '');
  const [avatarUrl, setAvatarUrl] = useState(currentUser.avatar_url || '');
  const [avatarUploading, setAvatarUploading] = useState(false);
  const avatarInputRef = React.useRef<HTMLInputElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [blockedUserIds, setBlockedUserIds] = useState<string[]>([]);
  const [allUsers, setAllUsers] = useState<UserSummary[]>([]);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [privacy, setPrivacy] = useState<Awaited<ReturnType<typeof ApiService.privacy>> | null>(null);
  const [savingPrivacy, setSavingPrivacy] = useState(false);
  useEffect(() => {
    if (tab !== 'security') return;
    let active = true;
    ApiService.privacy().then(value => { if (active) setPrivacy(value); })
      .catch(() => { if (active) setErrorMsg('Could not load privacy settings'); });
    return () => { active = false; };
  }, [tab]);
  const [wpEnabled, setWpEnabled] = useState<boolean>(WallpaperService.isEnabled());
  const [wpId, setWpId] = useState<string>(WallpaperService.getSelectedId());
  const [pushPermission, setPushPermission] = useState<NotificationPermission>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default'
  );
  const [isSubscribingPush, setIsSubscribingPush] = useState(false);
  const [pushRegistered, setPushRegistered] = useState(false);
  const [twoFactorStatus, setTwoFactorStatus] = useState<TwoFactorStatus | null>(null);
  const [twoFactorModal, setTwoFactorModal] = useState<'setup' | 'disable' | 'backup-codes' | null>(null);

  // Sounds & Notifications (client-side, persisted via NotificationPrefs)
  const [globalSound, setGlobalSound] = useState<NotificationSoundId>(
    NotificationPrefs.getGlobalSound()
  );
  const [mentionsOnly, setMentionsOnly] = useState<boolean>(
    NotificationPrefs.getGlobalMentionsOnly()
  );

  const selectGlobalSound = (id: NotificationSoundId) => {
    setGlobalSound(id);
    NotificationPrefs.setGlobalSound(id);
  };

  const toggleMentionsOnly = () => {
    const next = !mentionsOnly;
    setMentionsOnly(next);
    NotificationPrefs.setGlobalMentionsOnly(next);
  };

  const handleRequestPushPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setErrorMsg('Push notifications are not supported in this browser environment.');
      return;
    }
    setIsSubscribingPush(true);
    try {
      await enablePush();
      setPushRegistered(true);
      setPushPermission(Notification.permission);
      setSuccessMsg('Push subscription registered.');
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to enable notifications');
    } finally {
      setIsSubscribingPush(false);
    }
  };

  const toggleWallpaper = () => {
    const next = !wpEnabled;
    setWpEnabled(next);
    WallpaperService.setEnabled(next);
  };
  const selectWallpaper = (id: string) => {
    setWpId(id);
    setWpEnabled(true);
    WallpaperService.setWallpaper(id);
  };

  const [glassOn, setGlassOn] = useState<boolean>(WallpaperService.isGlassEnabled());
  const toggleGlass = () => {
    const next = !glassOn;
    setGlassOn(next);
    WallpaperService.setGlassEnabled(next);
  };

  useEffect(() => {
    if (tab === 'sessions') {
      ApiService.getSessions()
        .then((res) => setSessions(res.sessions))
        .catch((err) => console.error('Failed to load sessions', err));
    } else if (tab === 'blocked') {
      ApiService.getBlockedUsers()
        .then((res) => setBlockedUserIds(res.blockedUserIds || []))
        .catch(() => {});
      ApiService.getDemoUsers()
        .then((res) => setAllUsers(res.users || []))
        .catch(() => {});
    } else if (tab === 'security') {
      loadTwoFactorStatus();
    }
  }, [tab]);

  const handleProfileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await ApiService.updateProfile({
        displayName,
        username,
        bio,
        avatarUrl,
      });
      onProfileUpdated(res.user);
      setSuccessMsg('Profile updated successfully');
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to update profile');
    } finally {
      setLoading(false);
    }
  };

  const handleAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Please choose an image file');
      return;
    }
    setAvatarUploading(true);
    setErrorMsg(null);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolve((reader.result as string).split(',')[1] ?? '');
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });
      const res = await ApiService.uploadMedia({
        base64Data,
        fileName: file.name,
        mimeType: file.type,
      });
      if (!res?.media?.url) throw new Error('Server did not return a media URL.');
      const newUrl = res.media.url;
      setAvatarUrl(newUrl);
      // Persist immediately so the new photo shows everywhere at once.
      const updated = await ApiService.updateProfile({ avatarUrl: newUrl });
      onProfileUpdated(updated.user);
      setSuccessMsg('Profile photo updated');
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to upload photo');
    } finally {
      setAvatarUploading(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    if (!(await appConfirm({ title: 'Revoke session', message: 'Are you sure you want to revoke this session?', confirmLabel: 'Revoke', destructive: true }))) return;
    try {
      await ApiService.revokeSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    } catch (err) {
      console.error(err);
    }
  };

  const handleUnblockUser = async (userId: string) => {
    try {
      await ApiService.unblockUser(userId);
      setBlockedUserIds((prev) => prev.filter((id) => id !== userId));
      setSuccessMsg('User unblocked successfully');
      setTimeout(() => setSuccessMsg(null), 2500);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to unblock user');
    }
  };

  const blockedUsersList = allUsers.filter((u) => blockedUserIds.includes(u.id));

  const loadTwoFactorStatus = async () => {
    try {
      const status = await ApiService.getTwoFactorStatus();
      setTwoFactorStatus(status);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to load two-factor status');
    }
  };

  const handleTwoFactorSuccess = (message: string) => {
    setTwoFactorModal(null);
    setSuccessMsg(message);
    setTimeout(() => setSuccessMsg(null), 3000);
    loadTwoFactorStatus();
  };

  const closeTwoFactorModal = () => {
    setTwoFactorModal(null);
    loadTwoFactorStatus();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in pointer-events-none">
      <div className="w-full max-w-lg glass-modal rounded-3xl overflow-hidden shadow-2xl border border-[rgba(255,255,255,0.12)] flex flex-col pointer-events-auto">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-theme-active/40 border border-[#2b5278]/60 text-[#3fc5f0]">
              <Settings className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">Settings & Privacy</h2>
              <p className="text-xs text-theme-secondary">Account, appearance and security options</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl text-theme-secondary hover:text-white hover:bg-theme-hover transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-[rgba(255,255,255,0.06)] bg-[#111922] px-3 sm:px-4 py-2 space-x-1.5 overflow-x-auto select-none">
          <button
            onClick={() => setTab('profile')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all flex-shrink-0 ${
              tab === 'profile'
                ? 'bg-theme-active text-white shadow'
                : 'text-theme-secondary hover:text-white hover:bg-theme-input'
            }`}
          >
            <UserIcon className="w-3.5 h-3.5" />
            <span>Profile</span>
          </button>

          <button
            onClick={() => setTab('blocked')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all flex-shrink-0 ${
              tab === 'blocked'
                ? 'bg-theme-active text-white shadow'
                : 'text-theme-secondary hover:text-white hover:bg-theme-input'
            }`}
          >
            <Ban className="w-3.5 h-3.5 text-red-400" />
            <span>Blocked ({blockedUserIds.length})</span>
          </button>

          <button
            onClick={() => setTab('security')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all flex-shrink-0 ${
              tab === 'security'
                ? 'bg-theme-active text-white shadow'
                : 'text-theme-secondary hover:text-white hover:bg-theme-input'
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            <span>Security</span>
          </button>

          <button
            onClick={() => setTab('notifications')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all flex-shrink-0 ${
              tab === 'notifications'
                ? 'bg-theme-active text-white shadow'
                : 'text-theme-secondary hover:text-white hover:bg-theme-input'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            <span>Notifications</span>
          </button>

          <button
            onClick={() => setTab('appearance')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all flex-shrink-0 ${
              tab === 'appearance'
                ? 'bg-theme-active text-white shadow'
                : 'text-theme-secondary hover:text-white hover:bg-theme-input'
            }`}
          >
            <Palette className="w-3.5 h-3.5" />
            <span>Themes</span>
          </button>

          <button
            onClick={() => setTab('sessions')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all flex-shrink-0 ${
              tab === 'sessions'
                ? 'bg-theme-active text-white shadow'
                : 'text-theme-secondary hover:text-white hover:bg-theme-input'
            }`}
          >
            <Laptop className="w-3.5 h-3.5" />
            <span>Sessions</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('experimental')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all flex-shrink-0 ${
              tab === 'experimental'
                ? 'bg-theme-active text-theme-primary shadow'
                : 'text-theme-secondary hover:text-theme-primary hover:bg-theme-input'
            }`}
          >
            <Compass className="w-3.5 h-3.5" />
            <span>Experimental</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="p-4 sm:p-6 max-h-[75vh] max-h-[75dvh] overflow-y-auto">
          {successMsg && (
            <div className="mb-4 p-3 bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs rounded-xl flex items-center space-x-2">
              <Check className="w-4 h-4" />
              <span>{successMsg}</span>
            </div>
          )}
          {errorMsg && (
            <div className="mb-4 p-3 bg-red-500/15 border border-red-500/30 text-red-300 text-xs rounded-xl">
              {errorMsg}
            </div>
          )}

          {tab === 'profile' && (
            <form onSubmit={handleProfileSubmit} className="space-y-4">
              {/* Profile photo */}
              <div className="flex items-center space-x-4">
                <UserAvatar
                  name={displayName || 'User'}
                  avatarUrl={avatarUrl || undefined}
                  size="lg"
                />
                <div>
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handleAvatarFile}
                  />
                  <button
                    type="button"
                    disabled={avatarUploading}
                    onClick={() => avatarInputRef.current?.click()}
                    className="px-3.5 py-2 bg-theme-active hover:bg-[#34618f] disabled:opacity-50 rounded-xl text-white text-xs font-semibold transition-all"
                  >
                    {avatarUploading ? 'Uploading...' : 'Change photo'}
                  </button>
                  <p className="text-[10px] text-theme-secondary mt-1.5">
                    JPG/PNG/GIF, uploaded to your account immediately.
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-theme-secondary uppercase tracking-wider mb-1.5">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-theme-deep border border-theme rounded-xl text-white text-xs focus:border-[#2f88ff]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-theme-secondary uppercase tracking-wider mb-1.5">
                  Username (@handle)
                </label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-theme-deep border border-theme rounded-xl text-white text-xs focus:border-[#2f88ff]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-theme-secondary uppercase tracking-wider mb-1.5">
                  Bio
                </label>
                <textarea
                  rows={2}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="A few words about yourself..."
                  className="w-full px-3.5 py-2.5 bg-theme-deep border border-theme rounded-xl text-white text-xs focus:border-[#2f88ff] resize-none"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] font-bold text-white rounded-xl text-xs shadow-md transition-all"
              >
                {loading ? 'Saving...' : 'Save Profile Changes'}
              </button>
            </form>
          )}

          {tab === 'notifications' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] text-xs text-theme-secondary leading-relaxed">
                A push is sent when a message arrives for you while you are offline. The server
                needs its VAPID keys configured for delivery to work, and nothing else is pushed
                today — calls and mentions are not.
              </div>

              <div className="p-4 bg-theme-deep border border-[rgba(255,255,255,0.06)] rounded-2xl flex items-center justify-between">
                <div className="flex items-center space-x-3 min-w-0 mr-2">
                  <div className="p-2.5 rounded-xl bg-[#2f88ff]/20 text-[#3fc5f0] flex-shrink-0">
                    {pushPermission === 'granted' ? <BellRing className="w-5 h-5 text-emerald-400" /> : <Bell className="w-5 h-5" />}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white">Browser Push Notifications</p>
                    <p className="text-[11px] text-theme-secondary">
                      {pushRegistered
                        ? 'Subscription registered for this browser. Delivery needs push credentials on the server.'
                        : pushPermission === 'denied'
                        ? 'Blocked in browser settings.'
                        : 'Not enabled — click to grant permission.'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isSubscribingPush}
                  onClick={handleRequestPushPermission}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex-shrink-0 ${
                    pushPermission === 'granted'
                      ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 cursor-default'
                      : 'bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] hover:opacity-95 text-white shadow-md'
                  }`}
                >
                  {isSubscribingPush
                    ? 'Enabling...'
                    : pushRegistered
                    ? 'Enabled ✓'
                    : 'Enable Push'}
                </button>
              </div>

              {/* Sounds & Notifications */}
              <div className="p-4 bg-theme-deep border border-[rgba(255,255,255,0.06)] rounded-2xl space-y-3">
                <div className="flex items-center space-x-2.5">
                  <div className="p-2 rounded-xl bg-[#2f88ff]/20 text-[#3fc5f0] flex-shrink-0">
                    <Volume2 className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white">Sounds & Notifications</p>
                    <p className="text-[11px] text-theme-secondary">
                      Pick the tone played for incoming messages. Per-chat overrides live in each chat's header.
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  {NOTIFICATION_SOUNDS.map((s) => {
                    const isSelected = globalSound === s.id;
                    return (
                      <div
                        key={s.id}
                        className={`flex items-center justify-between px-3 py-2 rounded-xl border transition-all ${
                          isSelected
                            ? 'bg-theme-secondary border-[#3fc5f0] ring-1 ring-[#3fc5f0]/40'
                            : 'bg-theme-deep border-[rgba(255,255,255,0.06)] hover:border-[rgba(255,255,255,0.15)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => selectGlobalSound(s.id)}
                          className="flex items-center space-x-2.5 min-w-0 text-left flex-1"
                        >
                          <span
                            className={`w-3.5 h-3.5 rounded-full border flex-shrink-0 flex items-center justify-center ${
                              isSelected ? 'border-[#3fc5f0]' : 'border-[#3a4a5c]'
                            }`}
                          >
                            {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-[#3fc5f0]" />}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs font-semibold text-white">{s.name}</span>
                            <span className="block text-[10px] text-theme-secondary truncate">{s.description}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => sounds.previewSound(s.id)}
                          title={`Preview ${s.name}`}
                          className="p-1.5 ml-2 rounded-lg text-theme-secondary hover:text-white hover:bg-theme-input transition-colors flex-shrink-0"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between border-t border-white/5 mt-1 pt-3">
                  <div className="flex items-center space-x-2.5 min-w-0 mr-2">
                    <AtSign className="w-4 h-4 text-[#3fc5f0] flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white">Notify on mentions only</p>
                      <p className="text-[10px] text-theme-secondary leading-relaxed">
                        Only play a sound when someone @mentions you or replies to your message.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={mentionsOnly}
                    onClick={toggleMentionsOnly}
                    title={mentionsOnly ? 'Notify on all messages' : 'Notify on mentions only'}
                    className={`relative w-11 h-6 rounded-full flex-shrink-0 transition-colors ${
                      mentionsOnly ? 'bg-[#3fc5f0]' : 'bg-[#2b3543]'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                        mentionsOnly ? 'translate-x-5' : ''
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'blocked' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] text-xs text-theme-secondary leading-relaxed">
                Blocked users cannot send you messages, see your online presence, or start voice & video calls with you.
              </div>

              {blockedUserIds.length === 0 ? (
                <div className="py-8 text-center space-y-2">
                  <div className="w-12 h-12 rounded-full bg-[#1c2836] mx-auto flex items-center justify-center text-emerald-400">
                    <UserCheck className="w-6 h-6" />
                  </div>
                  <p className="text-sm font-semibold text-white">No Blocked Contacts</p>
                  <p className="text-xs text-theme-secondary">
                    You can block unwanted contacts anytime using the 3-dots menu inside any direct chat.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {blockedUserIds.map((userId) => {
                    const user = allUsers.find((u) => u.id === userId);
                    return (
                      <div
                        key={userId}
                        className="p-3 bg-theme-deep border border-[rgba(255,255,255,0.06)] rounded-2xl flex items-center justify-between"
                      >
                        <div className="flex items-center space-x-3">
                          <UserAvatar name={user?.display_name || 'User'} avatarUrl={user?.avatar_url} size="sm" />
                          <div>
                            <p className="text-xs font-bold text-white">{user?.display_name || userId}</p>
                            <p className="text-[11px] text-theme-secondary">@{user?.username || 'user'}</p>
                          </div>
                        </div>
                        <button
                          onClick={() => handleUnblockUser(userId)}
                          className="px-3 py-1.5 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 text-xs font-semibold hover:bg-emerald-500/30 transition-all flex items-center space-x-1"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          <span>Unblock</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'security' && (
            <div className="space-y-4">
              <AccountRequests />
              {privacy && <fieldset disabled={savingPrivacy} className="space-y-3 text-sm text-white">
                <legend className="font-semibold">Allow other people to</legend>
                {([['calls', 'Call me'], ['additions', 'Add me directly to groups and channels'],
                   ['phone', 'Find me by phone number'], ['photo', 'See my profile photo'],
                   ['lastSeen', 'See my last seen time']] as const).map(([key, label]) =>
                  <label key={key} className="flex items-center gap-2">
                    <input type="checkbox" checked={privacy[key]} onChange={async e => {
                      setSavingPrivacy(true);
                      try { setPrivacy(await ApiService.privacy({ ...privacy, [key]: e.target.checked })); }
                      catch { setErrorMsg('Could not update privacy settings'); }
                      finally { setSavingPrivacy(false); }
                    }} />
                    {label}
                  </label>)}
              </fieldset>}
              <div className="p-3.5 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] text-xs text-theme-secondary leading-relaxed">
                Two-factor authentication adds a second step to sign-in: a 6-digit code from your
                authenticator app, or one of your single-use backup codes.
              </div>

              <div className="p-4 bg-theme-deep border border-[rgba(255,255,255,0.06)] rounded-2xl flex items-center justify-between">
                <div className="flex items-center space-x-3 min-w-0 mr-2">
                  <div className="p-2.5 rounded-xl bg-theme-active/40 border border-[#2b5278]/60 text-[#3fc5f0] flex-shrink-0">
                    <Shield className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white">Two-Factor Authentication</p>
                    <p className="text-[11px] text-theme-secondary">
                      {!twoFactorStatus
                        ? 'Loading status...'
                        : twoFactorStatus.enabled
                        ? `Enabled${
                              twoFactorStatus.enabledAt
                                ? ` since ${new Date(twoFactorStatus.enabledAt).toLocaleDateString()}`
                                : ''
                            } — ${twoFactorStatus.backupCodesRemaining} backup code(s) left`
                        : twoFactorStatus.pending
                        ? 'Setup pending — confirm a code to finish enabling it.'
                        : 'Not enabled'}
                    </p>
                  </div>
                </div>
                <span
                  className={`px-2 py-1 rounded-lg text-[10px] font-bold flex-shrink-0 ${
                    twoFactorStatus?.enabled
                      ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                      : twoFactorStatus?.pending
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-[#1c2836] text-theme-secondary border border-theme'
                  }`}
                >
                  {twoFactorStatus?.enabled
                    ? 'Enabled'
                    : twoFactorStatus?.pending
                    ? 'Pending'
                    : 'Off'}
                </span>
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => setTwoFactorModal('setup')}
                  disabled={!!twoFactorStatus?.enabled}
                  className="w-full py-2.5 bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] hover:opacity-95 font-bold text-white rounded-xl text-xs shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Enable Two-Factor Authentication
                </button>

                <button
                  type="button"
                  onClick={() => setTwoFactorModal('disable')}
                  disabled={!twoFactorStatus?.enabled}
                  className="w-full py-2.5 bg-theme-active hover:bg-[#34618f] disabled:opacity-50 disabled:cursor-not-allowed font-semibold text-white rounded-xl text-xs transition-all"
                >
                  Disable Two-Factor Authentication
                </button>

                <button
                  type="button"
                  onClick={() => setTwoFactorModal('backup-codes')}
                  disabled={!twoFactorStatus?.enabled}
                  className="w-full py-2.5 bg-theme-deep border border-theme hover:border-[rgba(255,255,255,0.15)] disabled:opacity-50 disabled:cursor-not-allowed font-semibold text-white rounded-xl text-xs transition-all"
                >
                  Regenerate Backup Codes
                </button>
              </div>
            </div>
          )}

          {tab === 'sessions' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-theme-secondary uppercase tracking-wider">
                  Active Devices & Web Sessions
                </span>
                {onOpenLinkDevice && (
                  <button
                    onClick={onOpenLinkDevice}
                    className="px-3 py-1 bg-theme-active hover:bg-[#356391] text-white text-xs font-semibold rounded-lg transition-colors flex items-center space-x-1"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    <span>Link New Device</span>
                  </button>
                )}
              </div>

              {sessions.map((s) => (
                <div
                  key={s.id}
                  className="p-3.5 bg-theme-deep border border-[rgba(255,255,255,0.06)] rounded-2xl flex items-center justify-between"
                >
                  <div className="flex items-center space-x-3">
                    <div className="p-2 rounded-xl bg-[#1c2836] text-[#3fc5f0]">
                      <Laptop className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center space-x-2">
                        <span className="text-xs font-bold text-white">
                          {s.device_name || 'Browser Web Client'}
                        </span>
                        {s.is_current && (
                          <span className="px-1.5 py-0.5 bg-[#22c55e]/20 text-[#22c55e] text-[10px] font-bold rounded">
                            Current Session
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-theme-secondary flex items-center space-x-1.5 mt-0.5">
                        <span>{s.ip_address || '127.0.0.1'}</span>
                        <span>•</span>
                        <span>{new Date(s.created_at).toLocaleDateString()}</span>
                      </div>
                    </div>
                  </div>

                  {!s.is_current && (
                    <button
                      onClick={() => handleRevokeSession(s.id)}
                      className="p-2 text-theme-secondary hover:text-[#ff3b30] hover:bg-[#ff3b30]/10 rounded-xl transition-all"
                      title="Terminate Session"
                     aria-label="Terminate Session">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {tab === 'appearance' && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-theme-secondary uppercase tracking-wider mb-2.5">
                  Select Visual Theme
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {THEME_PRESETS.map((t: ThemeDefinition) => {
                    const isSelected = currentTheme === t.id;
                    return (
                      <button
                        key={t.id}
                        onClick={() => onThemeChange(t.id)}
                        className={`p-3 rounded-2xl border text-left transition-all ${
                          isSelected
                            ? 'bg-theme-secondary border-[#3fc5f0] ring-1 ring-[#3fc5f0]/40 shadow-lg'
                            : 'bg-theme-deep border-[rgba(255,255,255,0.06)] hover:border-[rgba(255,255,255,0.15)]'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center space-x-2">
                            <div className="flex -space-x-1">
                              <span
                                className="w-3.5 h-3.5 rounded-full border border-white/20"
                                style={{ backgroundColor: t.previewColors.bg }}
                              />
                              <span
                                className="w-3.5 h-3.5 rounded-full border border-white/20"
                                style={{ backgroundColor: t.previewColors.bubbleOut }}
                              />
                              <span
                                className="w-3.5 h-3.5 rounded-full border border-white/20"
                                style={{ backgroundColor: t.previewColors.accent }}
                              />
                            </div>
                            <span className="text-xs font-bold text-white">{t.name}</span>
                          </div>

                          {isSelected && <Check className="w-4 h-4 text-[#3fc5f0]" />}
                        </div>

                        <p className="text-[10px] text-theme-secondary leading-relaxed line-clamp-2">
                          {t.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Live Couples Wallpaper */}
              <div>
                <div className="flex items-center justify-between mb-2.5">
                  <label className="flex items-center space-x-1.5 text-xs font-bold text-theme-secondary uppercase tracking-wider">
                    <Heart className="w-3.5 h-3.5 text-[#ff7aa2]" />
                    <span>Live Chat Wallpaper</span>
                  </label>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={wpEnabled}
                    onClick={toggleWallpaper}
                    title={wpEnabled ? 'Disable live wallpaper' : 'Enable live wallpaper'}
                    className={`relative w-11 h-6 rounded-full transition-colors ${
                      wpEnabled ? 'bg-[#ff7aa2]' : 'bg-[#2b3543]'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                        wpEnabled ? 'translate-x-5' : ''
                      }`}
                    />
                  </button>
                </div>
                <div
                  className={`grid grid-cols-1 sm:grid-cols-2 gap-2.5 transition-opacity ${
                    wpEnabled ? '' : 'opacity-40 pointer-events-none'
                  }`}
                >
                  {WALLPAPER_PRESETS.map((w: WallpaperDefinition) => {
                    const isSel = wpId === w.id && wpEnabled;
                    return (
                      <button
                        key={w.id}
                        onClick={() => selectWallpaper(w.id)}
                        className={`p-3 rounded-2xl border text-left transition-all ${
                          isSel
                            ? 'border-[#ff7aa2] ring-1 ring-[#ff7aa2]/40 shadow-lg'
                            : 'bg-theme-deep border-[rgba(255,255,255,0.06)] hover:border-[rgba(255,255,255,0.15)]'
                        }`}
                        style={isSel ? { background: w.gradient } : undefined}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center space-x-2">
                            <span className="flex -space-x-1">
                              <span
                                className="w-3.5 h-3.5 rounded-full border border-white/20"
                                style={{ backgroundColor: w.preview[0] }}
                              />
                              <span
                                className="w-3.5 h-3.5 rounded-full border border-white/20"
                                style={{ backgroundColor: w.preview[1] }}
                              />
                            </span>
                            <span className="text-xs font-bold text-white">{w.name}</span>
                          </div>
                          {isSel && <Check className="w-4 h-4 text-[#ff7aa2]" />}
                        </div>
                        <p
                          className={`text-[10px] leading-relaxed line-clamp-2 ${
                            isSel ? 'text-white/80' : 'text-theme-secondary'
                          }`}
                        >
                          {w.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Liquid Glass Bubbles */}
              <div className="p-3.5 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] flex items-center justify-between">
                <div className="flex items-center space-x-2.5 min-w-0">
                  <Sparkles className="w-4 h-4 text-[#ff7aa2] flex-shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">Liquid Glass Bubbles</div>
                    <div className="text-[10px] text-theme-secondary leading-relaxed">
                      Frosted, translucent message bubbles with a drifting sheen — best with a live wallpaper behind them.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={glassOn}
                  onClick={toggleGlass}
                  title={glassOn ? 'Disable glass bubbles' : 'Enable glass bubbles'}
                  className={`relative w-11 h-6 rounded-full flex-shrink-0 ml-3 transition-colors ${
                    glassOn ? 'bg-[#ff7aa2]' : 'bg-[#2b3543]'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      glassOn ? 'translate-x-5' : ''
                    }`}
                  />
                </button>
              </div>

              {/* Synthesized Audio */}
              <div className="p-3.5 rounded-2xl bg-theme-deep border border-[rgba(255,255,255,0.06)] flex items-center justify-between">
                <div className="flex items-center space-x-2.5">
                  <Volume2 className="w-4 h-4 text-[#3fc5f0]" />
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Synthesized Audio Effects
                    </div>
                    <div className="text-[10px] text-theme-secondary">
                      Subtle sound synthesis on sent & received messages
                    </div>
                  </div>
                </div>
                <span className="text-xs text-[#22c55e] font-semibold">Enabled</span>
              </div>
            </div>
          )}

          {tab === 'experimental' && (
            <div className="space-y-3">
              <div className="p-3 bg-amber-500/10 border border-amber-500/25 rounded-xl text-xs text-amber-200">
                These features are experimental previews or placeholders and are not required for everyday messaging.
              </div>

              {onOpenMeshRadar && (
                <div className="p-4 bg-theme-input/50 border border-theme rounded-2xl flex items-center justify-between gap-3">
                  <div className="flex items-center space-x-3">
                    <Compass className="w-5 h-5 text-purple-400 flex-shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-theme-primary">P2P Mesh Radar</div>
                      <div className="text-[11px] text-theme-secondary">Experimental local Bluetooth / peer discovery demo.</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenMeshRadar}
                    className="px-3 py-1.5 rounded-xl bg-theme-active hover:opacity-90 text-xs font-semibold text-white flex-shrink-0"
                  >
                    Open
                  </button>
                </div>
              )}

              {onOpenLoRaBridge && (
                <div className="p-4 bg-theme-input/50 border border-theme rounded-2xl flex items-center justify-between gap-3">
                  <div className="flex items-center space-x-3">
                    <Radio className="w-5 h-5 text-amber-400 flex-shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-theme-primary">Meshtastic LoRa Bridge</div>
                      <div className="text-[11px] text-theme-secondary">Experimental demo — no radio packet protocol yet.</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenLoRaBridge}
                    className="px-3 py-1.5 rounded-xl bg-theme-active hover:opacity-90 text-xs font-semibold text-white flex-shrink-0"
                  >
                    Open
                  </button>
                </div>
              )}

              {onOpenFederationBridge && (
                <div className="p-4 bg-theme-input/50 border border-theme rounded-2xl flex items-center justify-between gap-3">
                  <div className="flex items-center space-x-3">
                    <Radio className="w-5 h-5 text-cyan-400 flex-shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-theme-primary">Matrix / XMPP Bridge</div>
                      <div className="text-[11px] text-theme-secondary">Status view — no homeserver or gateway configured.</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenFederationBridge}
                    className="px-3 py-1.5 rounded-xl bg-theme-active hover:opacity-90 text-xs font-semibold text-white flex-shrink-0"
                  >
                    Open
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

        {twoFactorModal === 'setup' && (
          <TwoFactorModal
            mode="setup"
            onClose={closeTwoFactorModal}
            onSuccess={() => handleTwoFactorSuccess('Two-factor authentication enabled')}
          />
        )}

        {twoFactorModal === 'disable' && (
          <TwoFactorModal
            mode="disable"
            onClose={closeTwoFactorModal}
            onSuccess={() => handleTwoFactorSuccess('Two-factor authentication disabled')}
          />
        )}

        {twoFactorModal === 'backup-codes' && (
          <TwoFactorModal
            mode="backup-codes"
            onClose={closeTwoFactorModal}
            onSuccess={() => handleTwoFactorSuccess('New backup codes generated')}
          />
        )}
    </div>
  );
};
