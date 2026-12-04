import React from 'react';
import { Text, TouchableOpacity, View, StyleSheet } from 'react-native';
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
        />
      );

    case 'settings':
      return (
        <SettingsScreen />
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
