import React, { useEffect, useState } from 'react';
import { View, FlatList, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Chat } from '../types';
import { useApp } from '../context/AppContext';
import ChatListItem from '../components/ChatListItem';
import LoadFailureNotice from '../components/LoadFailureNotice';
import NewChatModal from '../components/NewChatModal';

interface Props {
  onChatPress: (chat: Chat) => void;
  onSettings: () => void;
  /** Opens the search across every conversation. */
  onSearch: () => void;
}

export default function ChatListScreen({ onChatPress, onSettings, onSearch }: Props) {
  const { state, loadChats } = useApp();
  const [newChatVisible, setNewChatVisible] = useState(false);

  useEffect(() => {
    loadChats();
  }, [loadChats]);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Chats</Text>
        <View style={styles.headerRight}>
          <View style={styles.connectionDot}>
            <Text style={{ fontSize: 10 }}>{state.isConnected ? '🟢' : '🔴'}</Text>
          </View>
          <TouchableOpacity
            onPress={onSearch}
            style={styles.settingsBtn}
            accessibilityRole="button"
            accessibilityLabel="Search all messages"
            testID="open-global-search">
            <Text style={styles.settingsIcon}>🔍</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setNewChatVisible(true)}
            style={styles.newChatBtn}>
            <Text style={styles.newChatIcon}>+</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={onSettings}
            style={styles.settingsBtn}
            accessibilityRole="button"
            accessibilityLabel="Settings"
            testID="open-settings">
            <Text style={styles.settingsIcon}>⚙</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/*
        A refresh that failed while conversations are already on screen: the
        list stays, and the reason it may be out of date is stated above it.
      */}
      {state.chatsError && state.chats.length > 0 ? (
        <View style={styles.failureBanner} testID="chats-failure-banner">
          <Text style={styles.failureBannerText}>
            {state.chatsError.offline
              ? 'Connection lost — this list may be out of date.'
              : state.chatsError.message}
          </Text>
          <TouchableOpacity
            onPress={() => void loadChats()}
            accessibilityRole="button"
            accessibilityLabel="Retry"
            testID="chats-failure-retry">
            <Text style={styles.failureBannerAction}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <FlatList
        data={state.chats}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <ChatListItem chat={item} onPress={onChatPress} />
        )}
        contentContainerStyle={state.chats.length === 0 ? styles.emptyContainer : undefined}
        ListEmptyComponent={
          state.chatsError ? (
            // The list could not be loaded — that is not the same as an empty
            // list, and the screen must not say "no chats yet".
            <LoadFailureNotice
              failure={state.chatsError}
              onRetry={() => void loadChats()}
              testID="chats-load-failure"
            />
          ) : (
            <View style={styles.emptyState}>
              <Text style={styles.emptyIcon}>💬</Text>
              <Text style={styles.emptyTitle}>No chats yet</Text>
              <Text style={styles.emptySubtitle}>
                Tap + to start a new conversation
              </Text>
            </View>
          )
        }
      />

      <NewChatModal
        visible={newChatVisible}
        onClose={() => setNewChatVisible(false)}
        onOpenChat={(chat) => {
          loadChats();
          onChatPress(chat);
        }}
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
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 50,
    paddingBottom: 12,
    backgroundColor: '#17212B',
    borderBottomWidth: 1,
    borderBottomColor: '#242F3D',
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: '#E8ECEF',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  connectionDot: {},
  newChatBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#2B5278',
    alignItems: 'center',
    justifyContent: 'center',
  },
  newChatIcon: {
    color: '#fff',
    fontSize: 20,
    fontWeight: '700',
  },
  settingsBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#1E2C3A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingsIcon: {
    color: '#C5E9FF',
    fontSize: 18,
  },
  emptyContainer: {
    flex: 1,
  },
  failureBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#2A1F2B',
    borderBottomWidth: 1,
    borderBottomColor: '#3D2B3A',
  },
  failureBannerText: {
    flex: 1,
    fontSize: 13,
    color: '#E8C9D8',
    marginRight: 12,
  },
  failureBannerAction: {
    fontSize: 13,
    fontWeight: '600',
    color: '#7FB4E8',
  },
  emptyState: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 80,
  },
  emptyIcon: {
    fontSize: 48,
    marginBottom: 12,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: '#E8ECEF',
    marginBottom: 6,
  },
  emptySubtitle: {
    fontSize: 14,
    color: '#7E93A0',
    textAlign: 'center',
    paddingHorizontal: 40,
  },
});
