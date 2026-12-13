import React from 'react';
import { Text } from 'react-native';
import { expect, it, jest, afterEach } from '@jest/globals';
import { render, fireEvent } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { DeviceLock } from '../src/components/DeviceLock';

const mockAuthenticate = jest.fn<() => Promise<{ success: boolean; error?: string }>>();
jest.mock('expo-local-authentication', () => ({
  authenticateAsync: () => mockAuthenticate(),
}));

afterEach(async () => {
  await SecureStore.deleteItemAsync('twine.deviceLock');
  mockAuthenticate.mockReset();
});

it('hides the signed-in view until device authentication succeeds', async () => {
  await SecureStore.setItemAsync('twine.deviceLock', 'on');
  mockAuthenticate.mockResolvedValueOnce({ success: false, error: 'user_cancel' })
    .mockResolvedValueOnce({ success: true });
  const screen = await render(<DeviceLock><Text>Private conversation</Text></DeviceLock>);
  expect(screen.queryByText('Private conversation')).toBeNull();
  await fireEvent.press(await screen.findByText(/unlock twine/i));
  expect(screen.queryByText('Private conversation')).toBeNull();
  await fireEvent.press(screen.getByText(/unlock twine/i));
  expect(await screen.findByText('Private conversation')).toBeTruthy();
});
