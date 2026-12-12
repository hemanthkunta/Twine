import React from 'react';
import { BackHandler, Text, TouchableOpacity, View, StyleSheet } from 'react-native';
import { Chat } from '../types';
import { useApp } from '../context/AppContext';
import LoginScreen from '../screens/LoginScreen';
import ChatListScreen from '../screens/ChatListScreen';
import ChatScreen from '../screens/ChatScreen';
import SettingsScreen from '../screens/SettingsScreen';
import SearchScreen from '../components/SearchScreen';

type Screen =
  | { name: 'login' }
  | { name: 'chatList' }
  | { name: 'chat'; chat: Chat }
  | { name: 'settings' }
  | { name: 'search' };

export default function AppNavigator() {
  const { state } = useApp();
  const [screen, setScreen] = React.useState<Screen>({ name: 'login' });

  // Auto-navigate to chat list when logged in
  React.useEffect(() => {
    if (state.user && screen.name === 'login') {
      setScreen({ name: 'chatList' });
    }
    if (!state.user) {
      setScreen({ name: 'login' });
    }
  }, [state.user]);

  /**
   * The Android back gesture goes **back**, it does not leave the app.
   *
   * The phone's screens are a flat stack — chat list, conversation, search,
   * settings — and every one of them is reachable from the chat list. A
   * back press on a nested screen therefore returns to the chat list; on
   * the chat list itself it is left to the platform, which closes the app
   * (the expected behaviour at the root).
   *
   * Without this the gesture **killed the app** from the conversation or
   * the settings: the user pressed "back", the app disappeared, and the
   * message they were reading was gone. The subscription is removed when
   * the navigator unmounts.
   */
  React.useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen.name === 'chatList' || screen.name === 'login') {
        // The root: let the platform do what it does at the root.
        return false;
      }
      setScreen({ name: 'chatList' });
      return true;
    });
    return () => subscription.remove();
  }, [screen.name]);

  switch (screen.name) {
    case 'login':
      return <LoginScreen />;

    case 'chatList':
      return (
        <ChatListScreen
          onChatPress={(chat) => setScreen({ name: 'chat', chat })}
          onSettings={() => setScreen({ name: 'settings' })}
          onSearch={() => setScreen({ name: 'search' })}
        />
      );

    case 'search':
      return (
        <View style={styles.searchScreen}>
          <View style={styles.searchHeader}>
            <TouchableOpacity
              onPress={() => setScreen({ name: 'chatList' })}
              style={styles.backButton}
              accessibilityRole="button"
              accessibilityLabel="Close search"
              testID="close-global-search">
              <Text style={styles.backIcon}>←</Text>
            </TouchableOpacity>
          </View>
          <SearchScreen onSelectResult={() => setScreen({ name: 'chatList' })} />
        </View>
      );

    case 'chat':
      return (
        <ChatScreen
          chat={screen.chat}
          onBack={() => setScreen({ name: 'chatList' })}
          // A question asked in a sealed conversation is answered in the
          // assistant's own conversation — the reader is taken there to read
          // the answer.
          onOpenAssistantChat={(chat) => setScreen({ name: 'chat', chat })}
        />
      );

    case 'settings':
      return (
        <SettingsScreen onBack={() => setScreen({ name: 'chatList' })} />
      );

    default:
      return <LoginScreen />;
  }
}

const styles = StyleSheet.create({
  searchScreen: {
    flex: 1,
    backgroundColor: '#0a0f14',
  },
  searchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 48,
    paddingBottom: 8,
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#17212b',
  },
  backIcon: {
    color: '#e8edf2',
    fontSize: 18,
  },
});
