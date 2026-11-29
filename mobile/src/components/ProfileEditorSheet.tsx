import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  ProfileService,
  type ProfileDraft,
} from '../services/profile.service';
import type { User } from '../types';

interface Props {
  /** Whether the sheet is on screen. */
  visible: boolean;
  /** The profile being edited. */
  user: User | null | undefined;
  /** Called when the user closes the sheet. */
  onClose: () => void;
  /** Called with the profile the server confirmed. */
  onSaved?: (user: User) => void;
  /**
   * How the draft is saved.
   *
   * The shell passes its own `updateProfile`, so the saved profile lands in
   * the app's state in the same way every other profile change does. Without
   * it the sheet uses {@link ProfileService.save} directly.
   */
  onSave?: (draft: ProfileDraft) => Promise<User>;
}

/**
 * ProfileEditorSheet — the phone's answer to "edit my profile".
 *
 * The browser can change a display name, a username, a bio and an avatar.
 * The phone could only change a display name and an avatar, so the other two
 * fields are here now.
 *
 * Two details the sheet is explicit about:
 *
 *  - the **username** is checked before the request leaves the device (the
 *    server checks that it is unique, the app checks that it is well-formed),
 *  - the **bio** shows how much room is left, because the server stores
 *    whatever it is given.
 */
export default function ProfileEditorSheet({ visible, user, onClose, onSaved, onSave }: Props) {
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [bio, setBio] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  /**
   * Whether a save is on its way — as a ref, not as state.
   *
   * The state drives the disabled look; the ref is the *guard*. Two taps in
   * the same tick would both read the old state, so the ref is what actually
   * stops a second request from leaving the phone.
   */
  const inFlight = useRef(false);

  useEffect(() => {
    if (!visible) return;
    setDisplayName(user?.display_name || '');
    setUsername(user?.username || '');
    setBio(user?.bio || '');
    setError(null);
    setFieldErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, user?.id]);

  const handleSave = async () => {
    if (inFlight.current) return;
    inFlight.current = true;

    const draft: ProfileDraft = { displayName, username, bio };
    const errors = ProfileService.validate(draft, user);
    if (errors.length > 0) {
      const mapped: Record<string, string> = {};
      for (const issue of errors) mapped[issue.field] = issue.message;
      setFieldErrors(mapped);
      setError(errors[0].message);
      inFlight.current = false;
      return;
    }
    setFieldErrors({});

    setSaving(true);
    setError(null);
    try {
      const saved = onSave
        ? await onSave(draft)
        : await ProfileService.save(draft, user);
      onSaved?.(saved);
      onClose();
    } catch (err: any) {
      setError(err?.message ? err.message : 'Could not save the profile');
    } finally {
      setSaving(false);
      inFlight.current = false;
    }
  };

  const bioRemaining = MAX_BIO_LENGTH - bio.length;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} testID="profile-editor">
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>Edit profile</Text>
            <TouchableOpacity onPress={onClose} style={styles.headerButton} testID="profile-editor-close">
              <Text style={styles.headerButtonText}>Cancel</Text>
            </TouchableOpacity>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled">
            {error ? (
              <View style={styles.errorBox} testID="profile-editor-error">
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            <View style={styles.field}>
              <Text style={styles.label}>Display name</Text>
              <TextInput
                style={styles.input}
                value={displayName}
                onChangeText={setDisplayName}
                placeholder="Your name"
                placeholderTextColor="#5E7A8E"
                maxLength={MAX_DISPLAY_NAME_LENGTH}
                testID="profile-display-name"
              />
              {fieldErrors.displayName ? (
                <Text style={styles.fieldError}>{fieldErrors.displayName}</Text>
              ) : null}
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Username</Text>
              <TextInput
                style={styles.input}
                value={username}
                onChangeText={setUsername}
                placeholder="yourname"
                placeholderTextColor="#5E7A8E"
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={32}
                testID="profile-username"
              />
              <Text style={styles.hint}>
                3–32 characters. Letters, digits, dots, underscores and hyphens. The username has to
                be unique.
              </Text>
              {fieldErrors.username ? (
                <Text style={styles.fieldError}>{fieldErrors.username}</Text>
              ) : null}
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Bio</Text>
              <TextInput
                style={[styles.input, styles.bioInput]}
                value={bio}
                onChangeText={setBio}
                placeholder="Tell people about yourself"
                placeholderTextColor="#5E7A8E"
                multiline
                maxLength={MAX_BIO_LENGTH}
                testID="profile-bio"
              />
              <Text style={styles.hint}>
                {bioRemaining} character{bioRemaining === 1 ? '' : 's'} left
              </Text>
              {fieldErrors.bio ? <Text style={styles.fieldError}>{fieldErrors.bio}</Text> : null}
            </View>

            <TouchableOpacity
              style={styles.saveBtn}
              onPress={handleSave}
              disabled={saving}
              testID="profile-save">
              {saving ? (
                <ActivityIndicator color="#E8ECEF" size="small" />
              ) : (
                <Text style={styles.saveBtnText}>Save</Text>
              )}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    justifyContent: 'flex-end',
  },
  card: {
    backgroundColor: '#17212B',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderColor: '#242F3D',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 28,
    maxHeight: '90%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  title: {
    color: '#E8ECEF',
    fontSize: 17,
    fontWeight: '700',
  },
  headerButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  headerButtonText: {
    color: '#7E93A0',
    fontSize: 14,
  },
  errorBox: {
    backgroundColor: '#3D1E1E',
    borderWidth: 1,
    borderColor: '#EF5350',
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  errorText: {
    color: '#EF5350',
    fontSize: 13,
  },
  field: {
    marginBottom: 14,
  },
  label: {
    color: '#7E93A0',
    fontSize: 13,
    marginBottom: 6,
  },
  input: {
    backgroundColor: '#1E2C3A',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 16,
  },
  bioInput: {
    minHeight: 88,
    textAlignVertical: 'top',
  },
  hint: {
    color: '#5E7A8E',
    fontSize: 12,
    marginTop: 6,
  },
  fieldError: {
    color: '#EF5350',
    fontSize: 12,
    marginTop: 6,
  },
  saveBtn: {
    marginTop: 4,
    backgroundColor: '#2B5278',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    color: '#E8ECEF',
    fontSize: 15,
    fontWeight: '600',
  },
});
