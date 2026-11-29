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
import VoiceRecorder from './VoiceRecorder';
import type { VoiceRecording } from '../services/voiceNote.service';

interface Props {
  /**
   * Sends the text.
   *
   * The second argument is the message this one replies to, if the composer
   * is in a reply.
   */
  onSend: (text: string, replyToId?: string) => void;
  onSendImage?: () => Promise<void>;
  onSendMedia?: (kind: MediaKind) => Promise<void>;
  /** Sends a finished recording as a voice note. */
  onSendVoiceNote?: (recording: VoiceRecording) => Promise<void>;
  /** The message the composer replies to. */
  replyTo?: { id: string; senderName?: string; preview?: string } | null;
  /** The reply was abandoned. */
  onCancelReply?: () => void;
  /** Opens the poll composer. */
  onCreatePoll?: () => void;
  /** Opens the scheduled-message sheet. */
  onScheduleMessage?: () => void;
  /** Opens the list of the pending scheduled messages. */
  onShowScheduled?: () => void;
  onTyping?: (isTyping: boolean) => void;
  placeholder?: string;
}

export default function MessageInput({
  onSend,
  onSendImage,
  onSendMedia,
  onSendVoiceNote,
  replyTo,
  onCancelReply,
  onCreatePoll,
  onScheduleMessage,
  onShowScheduled,
  onTyping,
  placeholder = 'Message...',
}: Props) {
  const [text, setText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);

  const handleSend = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSend(trimmed, replyTo?.id);
    setText('');
    onTyping?.(false);
    onCancelReply?.();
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

    // The poll and the scheduled message live in the same menu as the
    // attachments: they are all the things a message can be besides text.
    const options: Array<{ key: string; label: string }> = [];
    if (onSendMedia || onSendImage) {
      options.push({ key: 'image', label: 'Photo' });
      options.push({ key: 'video', label: 'Video' });
      options.push({ key: 'file', label: 'File' });
    }
    if (onCreatePoll) options.push({ key: 'poll', label: 'Poll' });
    if (onScheduleMessage) options.push({ key: 'schedule', label: 'Schedule' });
    if (onShowScheduled) options.push({ key: 'scheduled', label: 'Scheduled' });

    if (options.length === 0) return;

    const run = (key: string) => {
      if (key === 'poll') {
        onCreatePoll?.();
        return;
      }
      if (key === 'schedule') {
        onScheduleMessage?.();
        return;
      }
      if (key === 'scheduled') {
        onShowScheduled?.();
        return;
      }
      void pickMedia(key as MediaKind);
    };

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ['Cancel', ...options.map((option) => option.label)],
          cancelButtonIndex: 0,
          userInterfaceStyle: 'dark',
        },
        (index) => {
          if (index === 0) return;
          run(options[index - 1].key);
        },
      );
      return;
    }

    Alert.alert(
      'Attach',
      'Choose what to send',
      [
        { text: 'Cancel', style: 'cancel' },
        ...options.map((option) => ({
          text: option.label,
          onPress: () => run(option.key),
        })),
      ],
    );
  };

  const handleVoiceRecorded = async (recordingResult: VoiceRecording) => {
    if (!onSendVoiceNote) {
      Alert.alert('Voice messages unavailable', 'No voice-note handler is configured.');
      return;
    }
    try {
      await onSendVoiceNote(recordingResult);
    } catch (e) {
      Alert.alert(
        'Voice message failed',
        e instanceof Error ? e.message : 'Could not send the voice message.',
      );
    }
  };

  return (
    <View style={styles.wrapper}>
      {replyTo ? (
        <View style={styles.replyBar} testID="composer-reply-bar">
          <View style={styles.replyBarContent}>
            <Text style={styles.replyBarTitle} numberOfLines={1}>
              {replyTo.senderName ? `Reply to ${replyTo.senderName}` : 'Reply'}
            </Text>
            {replyTo.preview ? (
              <Text style={styles.replyBarPreview} numberOfLines={1}>
                {replyTo.preview}
              </Text>
            ) : null}
          </View>
          <TouchableOpacity
            style={styles.replyCancel}
            onPress={() => onCancelReply?.()}
            testID="composer-cancel-reply"
            accessibilityLabel="Cancel reply">
            <Text style={styles.replyCancelIcon}>✕</Text>
          </TouchableOpacity>
        </View>
      ) : null}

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
      {text.trim().length > 0 ? (
        <TouchableOpacity style={styles.sendBtn} onPress={handleSend} testID="send-button">
          <Text style={styles.sendIcon}>↑</Text>
        </TouchableOpacity>
      ) : onSendVoiceNote ? (
        <TouchableOpacity
          style={styles.micBtn}
          onPress={() => setRecording(true)}
          disabled={uploading}
          testID="open-voice-recorder">
          <Text style={styles.micIcon}>🎙</Text>
        </TouchableOpacity>
      ) : null}

      <VoiceRecorder
        visible={recording}
        onRecorded={handleVoiceRecorded}
        onCancel={() => setRecording(false)}
        onError={(message) => Alert.alert('Voice message failed', message)}
      />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: '#1E2C3A',
    borderTopWidth: 1,
    borderTopColor: '#2A3A4A',
  },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#182533',
    borderLeftWidth: 3,
    borderLeftColor: '#4FC3F7',
  },
  replyBarContent: {
    flex: 1,
  },
  replyBarTitle: {
    color: '#4FC3F7',
    fontSize: 12,
    fontWeight: '600',
  },
  replyBarPreview: {
    color: '#7E93A0',
    fontSize: 12,
  },
  replyCancel: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  replyCancelIcon: {
    color: '#7E93A0',
    fontSize: 14,
  },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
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
  micBtn: {
    marginLeft: 8,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#2B5278',
    alignItems: 'center',
    justifyContent: 'center',
  },
  micIcon: {
    fontSize: 16,
  },
});
