import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider } from './src/context/AppContext';
import AppNavigator from './src/navigation/AppNavigator';
import { DeviceLock } from './src/components/DeviceLock';
import { NativeCalls } from './src/components/NativeCalls';

export default function App() {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <DeviceLock><NativeCalls><AppNavigator /></NativeCalls></DeviceLock>
      </AppProvider>
    </SafeAreaProvider>
  );
}
