import React, { useState } from 'react';
import {
  View,
  TextInput,
  TouchableOpacity,
  Text,
  StyleSheet,
  ActivityIndicator,
  ActionSheetIOS,
  Alert,
  Platform,
} from 'react-native';
import { MediaKind } from '../types';

interface Props {
  onSend: (text: string) => void;
  onSendImage?: () => Promise<void>;
  onSendMedia?: (kind: MediaKind) => Promise<void>;
  onTyping?: (isTyping: boolean) => void;
  placeholder?: string;
}

export default function MessageInput({
  onSend,
  onSendImage,
  onSendMedia,
  onTyping,
  placeholder = 'Message...',
}: Props) {
  const [text, setText] = useState('');
  const [uploading, setUploading] = useState(false);

  const handleSend = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setText('');
    onTyping?.(false);
  };

  const pickMedia = async (kind: MediaKind) => {
    if (uploading) return;
    setUploading(true);
    try {
      if (kind === 'image' && !onSendMedia && onSendImage) {
        await onSendImage();
      } else if (onSendMedia) {
        await onSendMedia(kind);
      } else {
        Alert.alert('Attachments unavailable', 'No attachment handler is configured.');
      }
    } catch (e) {
      Alert.alert(
        'Attachment failed',
        e instanceof Error ? e.message : 'Could not attach the selected media.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleAttach = () => {
    if (uploading) return;

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ['Cancel', 'Photo', 'Video', 'File'],
          cancelButtonIndex: 0,
          userInterfaceStyle: 'dark',
        },
        (index) => {
          if (index === 0) return;
          const kinds: MediaKind[] = ['image', 'video', 'file'];
          void pickMedia(kinds[index - 1]);
        },
      );
      return;
    }

    Alert.alert('Attach', 'Choose what to send', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Photo', onPress: () => void pickMedia('image') },
      { text: 'Video', onPress: () => void pickMedia('video') },
      { text: 'File', onPress: () => void pickMedia('file') },
    ]);
  };

  return (
    <View style={styles.container}>
      <TouchableOpacity
        style={styles.attachBtn}
        onPress={handleAttach}
        disabled={uploading}>
        {uploading ? (
          <ActivityIndicator color="#4FC3F7" size="small" />
        ) : (
          <Text style={styles.attachIcon}>📎</Text>
        )}
      </TouchableOpacity>
      <TextInput
        style={styles.input}
        value={text}
        onChangeText={(val) => {
          setText(val);
          // An emptied composer means "I stopped typing". Announcing typing
          // here would keep the peer's indicator alive for its full expiry
          // after the text is already gone.
          onTyping?.(val.trim().length > 0);
        }}
        placeholder={placeholder}
        placeholderTextColor="#5E7A8E"
        multiline
        maxLength={4096}
      />
      {text.trim().length > 0 && (
        <TouchableOpacity style={styles.sendBtn} onPress={handleSend}>
          <Text style={styles.sendIcon}>↑</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: '#1E2C3A',
    borderTopWidth: 1,
    borderTopColor: '#2A3A4A',
  },
  attachBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#15232E',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 6,
  },
  attachIcon: {
    fontSize: 16,
  },
  input: {
    flex: 1,
    backgroundColor: '#15232E',
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
    color: '#E8ECEF',
    fontSize: 16,
    maxHeight: 100,
  },
  sendBtn: {
    marginLeft: 8,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#2B5278',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendIcon: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
});
