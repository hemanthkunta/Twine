import React from 'react';
import { Alert, AppState, Button, Platform, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const key = 'twine.deviceLock';
export const LockContext = React.createContext<{ enabled: boolean; toggle(): void } | null>(null);

export function DeviceLock({ children }: React.PropsWithChildren) {
  const [enabled, setEnabled] = React.useState<boolean | null>(null);
  const [locked, setLocked] = React.useState(true);
  const busy = React.useRef(false);
  const load = async () => {
    try {
      setEnabled(Platform.OS !== 'web' && await SecureStore.getItemAsync(key) === 'on');
    } catch { Alert.alert('Cannot read app lock', 'Try again after unlocking the device.'); }
  };
  React.useEffect(() => {
    void load();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') setLocked(true);
    });
    return () => subscription.remove();
  }, []);
  const authenticate = async (toggle: boolean) => {
    if (busy.current || enabled === null) return;
    busy.current = true;
    try {
      const auth = require('expo-local-authentication') as typeof import('expo-local-authentication');
      const result = await auth.authenticateAsync({ promptMessage: 'Unlock Twine', fallbackLabel: 'Use device passcode' });
      if (!result.success) {
        if (result.error !== 'user_cancel') Alert.alert('Authentication failed', 'Check your device passcode and biometric settings.');
        return;
      }
      if (toggle) {
        await SecureStore.setItemAsync(key, enabled ? 'off' : 'on');
        setEnabled(!enabled);
      }
      setLocked(false);
    } catch { Alert.alert('Device authentication unavailable'); }
    finally { busy.current = false; }
  };
  if (enabled === null || (enabled && locked)) {
    return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: '#101924' }}>
      <Button title={enabled === null ? 'Load Twine' : 'Unlock Twine'}
        onPress={() => enabled === null ? load() : authenticate(false)} />
    </View>;
  }
  return <LockContext.Provider value={Platform.OS === 'web' ? null : { enabled, toggle: () => authenticate(true) }}>
    {children}
  </LockContext.Provider>;
}
