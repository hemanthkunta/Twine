import React, { useEffect, useRef, useState } from 'react';
import { View, FlatList, Text, TouchableOpacity, StyleSheet, KeyboardAvoidingView, Platform } from 'react-native';
import { Chat, Message } from '../types';
import { useApp } from '../context/AppContext';
import MessageBubble from '../components/MessageBubble';
import MessageInput from '../components/MessageInput';
import TypingIndicator from '../components/TypingIndicator';
import UserAvatar from '../components/UserAvatar';
import SafetyNumberModal from '../components/SafetyNumberModal';

interface Props {
  chat: Chat;
  onBack: () => void;
}

export default function ChatScreen({ chat, onBack }: Props) {
  const { state, loadMessages, sendMessage, sendMediaMessage, sendTyping, markRead, clearE2eeError } = useApp();
  const flatRef = useRef<FlatList>(null);
  const [showSafetyNumber, setShowSafetyNumber] = useState(false);
  const messages = state.messages[chat.id] || [];
  const typingUsers = state.typingUsers[chat.id] || [];
  const isOnline = chat.type === 'DIRECT' ? chat.peer_user?.is_online : undefined;
  /**
   * A safety number identifies a link between two *devices*, so the modal is
   * only available where that link exists: a direct chat with a peer that has
   * published an identity key. Groups use sender keys instead and have no
   * per-peer safety number.
   */
  const canVerifySafetyNumber =
    chat.type === 'DIRECT' &&
    !chat.is_saved_messages &&
    Boolean(chat.peer_user?.id) &&
    state.e2eeDeviceId > 0;

  const title =
    chat.type === 'DIRECT'
      ? chat.peer_user?.display_name || chat.peer_user?.username || 'Unknown'
      : chat.title || 'Group';
  const avatarName =
    chat.type === 'DIRECT'
      ? chat.peer_user?.display_name || chat.peer_user?.username || '?'
      : chat.title || 'G';
  const avatarUrl =
    chat.type === 'DIRECT' ? chat.peer_user?.avatar_url : chat.avatar_url;

  useEffect(() => {
    loadMessages(chat.id);
    // Mark messages as read when opening chat
    markRead(chat.id);
  }, [chat.id, loadMessages, markRead]);

  const handleSend = (text: string) => {
    void sendMessage(chat.id, text);
  };

  const handleReply = (msg: Message) => {
    // For a real app, show a reply bar above the input
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Text style={styles.backIcon}>←</Text>
        </TouchableOpacity>
        <UserAvatar
          uri={avatarUrl}
          name={avatarName}
          size={36}
          isOnline={isOnline}
          showStatus={true}
        />
        <View style={styles.headerInfo}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {title}
          </Text>
          {typingUsers.length > 0 ? (
            <Text style={styles.typingText}>
              {typingUsers.map((u) => u.display_name).join(', ')} typing...
            </Text>
          ) : isOnline !== undefined ? (
            <Text style={[styles.statusText, { color: isOnline ? '#31C48D' : '#7E93A0' }]}>
              {isOnline ? 'online' : 'offline'}
            </Text>
          ) : null}
        </View>
        {canVerifySafetyNumber && (
          <TouchableOpacity
            onPress={() => setShowSafetyNumber(true)}
            style={styles.safetyBtn}
            accessibilityRole="button"
            accessibilityLabel="Verify Safety Number"
            testID="open-safety-number">
            <Text style={styles.safetyIcon}>🛡</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Encryption failure notice */}
      {state.e2eeError && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{state.e2eeError}</Text>
          <TouchableOpacity onPress={clearE2eeError}>
            <Text style={styles.errorDismiss}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Messages */}
      <FlatList
        ref={flatRef}
        data={messages}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <MessageBubble
            message={item}
            isOwn={item.sender_id === state.user?.id}
            onReply={handleReply}
          />
        )}
        contentContainerStyle={styles.messageList}
        onContentSizeChange={() =>
          flatRef.current?.scrollToEnd({ animated: true })
        }
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyText}>No messages yet</Text>
            <Text style={styles.emptySubtext}>Send a message to start the conversation</Text>
          </View>
        }
      />

      {/* Typing indicator */}
      {typingUsers.length > 0 && (
        <TypingIndicator name={typingUsers[0].display_name} />
      )}

      {/* Input */}
      <MessageInput
        onSend={handleSend}
        onSendMedia={(kind) => sendMediaMessage(chat.id, kind)}
        onTyping={(isTyping) => sendTyping(chat.id, isTyping)}
      />

      {showSafetyNumber && chat.peer_user && state.user && (
        <SafetyNumberModal
          visible={showSafetyNumber}
          peer={chat.peer_user}
          myUserId={state.user.id}
          myDeviceId={state.e2eeDeviceId}
          onClose={() => setShowSafetyNumber(false)}
        />
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0E1621',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingTop: 50,
    paddingBottom: 8,
    backgroundColor: '#17212B',
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  backBtn: {
    paddingRight: 10,
    paddingVertical: 4,
  },
  backIcon: {
    fontSize: 22,
    color: '#E8ECEF',
  },
  headerInfo: {
    flex: 1,
    marginLeft: 10,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '600',
    color: '#E8ECEF',
  },
  typingText: {
    fontSize: 12,
    color: '#4FC3F7',
    fontStyle: 'italic',
  },
  statusText: {
    fontSize: 12,
  },
  safetyBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  safetyIcon: {
    fontSize: 18,
  },
  messageList: {
    flexGrow: 1,
    paddingVertical: 8,
  },
  emptyState: {
    alignItems: 'center',
    paddingTop: 80,
  },
  emptyText: {
    fontSize: 16,
    color: '#7E93A0',
    marginBottom: 4,
  },
  emptySubtext: {
    fontSize: 13,
    color: '#5A7388',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#3D1E1E',
    marginHorizontal: 10,
    marginTop: 8,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorText: {
    flex: 1,
    color: '#EF5350',
    fontSize: 13,
  },
  errorDismiss: {
    color: '#EF5350',
    fontSize: 15,
    paddingHorizontal: 6,
  },
});
