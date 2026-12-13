import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { File } from 'expo-file-system';
import { useApp } from '../context/AppContext';
import UserAvatar from '../components/UserAvatar';
import TwoFactorSetupSheet from '../components/TwoFactorSetupSheet';
import ProfileEditorSheet from '../components/ProfileEditorSheet';
import DeviceManagementSheet from '../components/DeviceManagementSheet';
import BlockedContactsSheet from '../components/BlockedContactsSheet';
import HistoryTransferSheet from '../components/HistoryTransferSheet';
import PushUnavailableNotice from '../components/PushUnavailableNotice';
import { PushService } from '../services/push.service';
import api from '../services/api';
import { LockContext } from '../components/DeviceLock';

interface Props {
  /**
   * Called when the user leaves the settings.
   *
   * The settings are a **full screen**, not a sheet, so they need a way
   * back. Without one the screen is a dead end: the Android back gesture
   * leaves the app entirely, and the only other way out is signing out.
   */
  onBack?: () => void;
}

export default function SettingsScreen({ onBack }: Props = {}) {
  const { state, logout, updateProfile, unblockUser, loadChats, loadMessages } =
    useApp();
  const user = state.user;
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTwoFactor, setShowTwoFactor] = useState(false);
  const [showProfileEditor, setShowProfileEditor] = useState(false);
  const [showDevices, setShowDevices] = useState(false);
  const [showBlocked, setShowBlocked] = useState(false);
  const [showHistoryTransfer, setShowHistoryTransfer] = useState(false);
  /**
   * The push notice.
   *
   * A build without the push SDK never shows a notification, so the phone
   * says so where the user looks for notification settings — instead of
   * leaving them to wonder why a message that arrived while the app was
   * closed was silent.
   */
  const [showPushNotice, setShowPushNotice] = useState(false);
  /** What this build can deliver. */
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
  const pushCapability = PushService.capability({ nativeModuleAvailable: Boolean(projectId && Platform.OS !== 'web') });
  const registerPush = async (enable: boolean) => {
    try {
      let token: string | null = null;
      if (enable) {
        const notifications = require('expo-notifications') as typeof import('expo-notifications');
        if (Platform.OS === 'android') {
          await notifications.setNotificationChannelAsync('default', {
            name: 'Messages', importance: notifications.AndroidImportance.HIGH,
          });
        }
        if (!(await notifications.requestPermissionsAsync()).granted) {
          Alert.alert('Allow notifications in device settings to enable alerts.');
          return;
        }
        token = (await notifications.getExpoPushTokenAsync({ projectId })).data;
      }
      await api.call('PUT', '/push/mobile', { token });
      Alert.alert(enable ? 'Registered for message alerts' : 'Message alerts disabled for this session');
    } catch { Alert.alert('Could not change notifications', 'Check your network and native build configuration.'); }
  };

  /**
   * A history transfer recovered bodies for some conversations.
   *
   * The bodies are in the local cache, but the chat list and an open
   * conversation are **server-driven**: they are read from the server and
   * decrypted on the way in, and the cache is only consulted for a message
   * the server still knows. A conversation whose messages were imported has
   * to be read again, or it keeps showing the placeholder the transfer just
   * replaced.
   */
  const handleHistoryImported = useCallback(
    (chatIds: string[]) => {
      void loadChats();
      const activeChatId = state.activeChatId;
      if (activeChatId && chatIds.includes(activeChatId)) {
        void loadMessages(activeChatId);
      }
    },
    [loadChats, loadMessages, state.activeChatId],
  );

  const handleChangePhoto = async () => {
    if (uploading) return;
    setError(null);

    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setError('Photo library permission denied');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.8,
      });
      if (result.canceled || !result.assets?.[0]) return;

      const asset = result.assets[0];
      const mimeType = asset.mimeType || 'image/jpeg';
      const fileName = asset.fileName || asset.uri.split('/').pop() || 'avatar.jpg';

      setUploading(true);
      const base64 = await new File(asset.uri).base64();
      const uploaded = await api.uploadMedia(base64, fileName, mimeType);
      const mediaUrl = uploaded.media?.url;
      if (!mediaUrl) throw new Error('Upload did not return a media URL');

      await updateProfile({ avatarUrl: mediaUrl });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the profile photo');
    } finally {
      setUploading(false);
    }
  };

  const handleSaveProfile = async (draft: {
    displayName?: string;
    username?: string;
    bio?: string;
  }) => {
    setError(null);
    return updateProfile(draft);
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        {/*
          The way back. The settings are a full screen, so they carry their
          own back control — the same shape as the conversation's, so the
          gesture is learnable: press the arrow and you are where you came
          from.
        */}
        {onBack ? (
          <TouchableOpacity
            onPress={onBack}
            style={styles.backBtn}
            accessibilityRole="button"
            accessibilityLabel="Back to chats"
            testID="settings-back">
            <Text style={styles.backIcon}>←</Text>
          </TouchableOpacity>
        ) : null}
        <Text style={styles.headerTitle}>Settings</Text>
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        {/* Profile Card */}
        <View style={styles.profileCard}>
          <TouchableOpacity
            onPress={handleChangePhoto}
            disabled={uploading}
            style={styles.avatarTap}>
            <UserAvatar
              uri={user?.avatar_url}
              name={user?.display_name || user?.username || '?'}
              size={72}
              showStatus={false}
            />
            {uploading && (
              <View style={styles.avatarOverlay}>
                <ActivityIndicator color="#4FC3F7" size="small" />
              </View>
            )}
          </TouchableOpacity>
          <Text style={styles.profileName}>
            {user?.display_name || user?.username}
          </Text>
          <Text style={styles.profileStatus}>
            {state.isConnected ? '🟢 Connected' : '🔴 Disconnected'}
          </Text>
          <TouchableOpacity
            style={styles.photoBtn}
            onPress={handleChangePhoto}
            disabled={uploading}>
            {uploading ? (
              <ActivityIndicator color="#4FC3F7" size="small" />
            ) : (
              <Text style={styles.photoBtnText}>Change Photo</Text>
            )}
          </TouchableOpacity>
        </View>

        {/* Error box */}
        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {/* Profile */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Profile</Text>
          <TouchableOpacity
            style={styles.securityRow}
            onPress={() => setShowProfileEditor(true)}
            testID="open-profile-editor">
            <Text style={styles.securityLabel}>Display name, username and bio</Text>
            <Text style={styles.securityHint}>
              {user?.bio?.trim()
                ? user.bio.trim()
                : 'Add a username and a bio so people know who you are'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Security */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Security</Text>
          <TouchableOpacity
            style={styles.securityRow}
            onPress={() => setShowTwoFactor(true)}
            testID="open-two-factor">
            <Text style={styles.securityLabel}>Two-factor authentication</Text>
            <Text style={styles.securityHint}>
              Set up, turn off or replace your backup codes
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.securityRow}
            onPress={() => setShowDevices(true)}
            testID="open-device-management">
            <Text style={styles.securityLabel}>Devices and sessions</Text>
            <Text style={styles.securityHint}>
              Revoke an installation that holds your keys, or sign a client out
            </Text>
          </TouchableOpacity>
        </View>

        {/* Privacy */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Privacy</Text>
          <TouchableOpacity
            style={styles.securityRow}
            onPress={() => setShowBlocked(true)}
            testID="open-blocked-contacts">
            <Text style={styles.securityLabel}>Blocked contacts</Text>
            <Text style={styles.securityHint}>
              People you blocked — blocking stops delivery on both sides
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.securityRow}
            onPress={() => setShowHistoryTransfer(true)}
            testID="open-history-transfer">
            <Text style={styles.securityLabel}>Transfer history</Text>
            <Text style={styles.securityHint}>
              Move your message history to another device with a one-time code
            </Text>
          </TouchableOpacity>
        </View>

        {/* Notifications */}
        <LockContext.Consumer>{lock => lock && (
          <TouchableOpacity style={styles.securityRow} onPress={lock.toggle}>
            <Text style={styles.securityLabel}>App lock · {lock.enabled ? 'On' : 'Off'}</Text>
            <Text style={styles.securityHint}>Require device authentication after leaving Twine</Text>
          </TouchableOpacity>
        )}</LockContext.Consumer>
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Notifications</Text>
          <TouchableOpacity
            style={styles.securityRow}
            onPress={() => pushCapability.available
              ? Alert.alert('Message alerts', 'Expo delivers a generic alert without message text. Choose a setting for this session.', [
                  { text: 'Enable', onPress: () => registerPush(true) },
                  { text: 'Disable', onPress: () => registerPush(false) },
                  { text: 'Cancel', style: 'cancel' },
                ])
              : setShowPushNotice(true)}
            testID="open-push-notice">
            <Text style={styles.securityLabel}>Push notifications</Text>
            <Text style={styles.securityHint}>
              {pushCapability.available
                ? 'Manage alerts for this device'
                : 'Not available in this build — tap to see what this build can deliver'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Info */}
        <View style={styles.section}>
          <View style={styles.row}>
            <Text style={styles.label}>User ID</Text>
            <Text style={styles.value}>{user?.id}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Phone</Text>
            <Text style={styles.value}>{user?.phone_number || 'Demo user'}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Username</Text>
            <Text style={styles.value}>@{user?.username}</Text>
          </View>
        </View>

        {/* Logout */}
        <TouchableOpacity style={styles.logoutBtn} onPress={logout}>
          <Text style={styles.logoutText}>Log Out</Text>
        </TouchableOpacity>

        <Text style={styles.version}>Mobile v1.0.0</Text>
      </ScrollView>

      <TwoFactorSetupSheet
        visible={showTwoFactor}
        onClose={() => setShowTwoFactor(false)}
      />

      <ProfileEditorSheet
        visible={showProfileEditor}
        user={user}
        onClose={() => setShowProfileEditor(false)}
        onSave={handleSaveProfile}
      />

      <DeviceManagementSheet
        visible={showDevices}
        onClose={() => setShowDevices(false)}
      />

      <BlockedContactsSheet
        visible={showBlocked}
        knownContacts={state.chats
          .filter((chat) => chat.type === 'DIRECT' && chat.peer_user)
          .map((chat) => ({
            id: chat.peer_user!.id,
            name:
              chat.peer_user!.display_name || chat.peer_user!.username || chat.peer_user!.id,
          }))}
        onClose={() => setShowBlocked(false)}
        onUnblock={async (userId) => {
          // The app context owns the request *and* the state: the chat list
          // is read again, so the conversation comes back.
          await unblockUser(userId);
          return userId;
        }}
      />

      <HistoryTransferSheet
        visible={showHistoryTransfer}
        onClose={() => setShowHistoryTransfer(false)}
        userId={user?.id ?? ''}
        deviceId={state.e2eeDeviceId}
        onImported={handleHistoryImported}
      />

      {/*
        The push answer. It promises nothing it cannot keep: messages still
        arrive while the app is open (they come over the WebSocket), and a
        message that arrives while the app is closed produces no notification
        in this build.
      */}
      <PushUnavailableNotice
        visible={showPushNotice}
        reason={pushCapability.reason}
        onClose={() => setShowPushNotice(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0E1621',
  },
  header: {
    paddingHorizontal: 16,
    paddingTop: 50,
    paddingBottom: 12,
    backgroundColor: '#17212B',
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1E2A38',
    marginBottom: 8,
  },
  backIcon: {
    color: '#E8ECEF',
    fontSize: 18,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: '#E8ECEF',
  },
  scroll: {
    paddingBottom: 40,
  },
  profileCard: {
    alignItems: 'center',
    paddingVertical: 32,
    backgroundColor: '#17212B',
    marginHorizontal: 16,
    marginTop: 16,
    borderRadius: 16,
  },
  avatarTap: {
    position: 'relative',
  },
  avatarOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileName: {
    fontSize: 20,
    fontWeight: '600',
    color: '#E8ECEF',
    marginTop: 12,
  },
  profileStatus: {
    fontSize: 14,
    color: '#7E93A0',
    marginTop: 4,
  },
  photoBtn: {
    marginTop: 16,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: '#2B5278',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 120,
  },
  photoBtnText: {
    color: '#E8ECEF',
    fontSize: 14,
    fontWeight: '600',
  },
  errorBox: {
    backgroundColor: '#3D1E1E',
    borderWidth: 1,
    borderColor: '#EF5350',
    borderRadius: 12,
    marginHorizontal: 16,
    marginTop: 16,
    padding: 12,
  },
  errorText: {
    color: '#EF5350',
    fontSize: 13,
  },
  section: {
    backgroundColor: '#17212B',
    marginHorizontal: 16,
    marginTop: 16,
    borderRadius: 12,
    padding: 16,
  },
  sectionTitle: {
    fontSize: 14,
    color: '#7E93A0',
    marginBottom: 10,
  },
  input: {
    backgroundColor: '#1E2C3A',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 16,
  },
  saveBtn: {
    marginTop: 12,
    backgroundColor: '#2B5278',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '600',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 0.5,
    borderBottomColor: '#242F3D',
  },
  securityRow: {
    paddingVertical: 8,
  },
  securityLabel: {
    fontSize: 15,
    color: '#E8ECEF',
    fontWeight: '500',
  },
  securityHint: {
    fontSize: 12,
    color: '#7E93A0',
    marginTop: 2,
  },
  label: {
    fontSize: 14,
    color: '#7E93A0',
  },
  value: {
    fontSize: 14,
    color: '#E8ECEF',
    fontWeight: '500',
    maxWidth: '60%',
    textAlign: 'right',
  },
  logoutBtn: {
    backgroundColor: '#3D1E1E',
    marginHorizontal: 16,
    marginTop: 24,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  logoutText: {
    color: '#EF5350',
    fontSize: 16,
    fontWeight: '600',
  },
  version: {
    textAlign: 'center',
    color: '#5A7388',
    fontSize: 12,
    marginTop: 24,
  },
});
