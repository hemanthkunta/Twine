import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { DeviceEventEmitter } from 'react-native';
import { act } from '@testing-library/react-native';
import LoginScreen from '../src/screens/LoginScreen';
import { useApp } from '../src/context/AppContext';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

/**
 * The sign-in challenge on the phone.
 *
 * The backend hands out a challenge instead of a session when the account has
 * two-factor authentication enabled. The phone has to show it, answer it and
 * then hand the session to the shell — the shell is what stores the session
 * and connects the socket, so a challenge that is answered but never adopted
 * is a sign-in that appears to work and does not.
 *
 * The app context is mocked here on purpose: this check is about the wiring
 * between the screen and the shell, not about the session machinery (which
 * has its own suite).
 */
jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const SESSION = {
  user: { id: 'usr_alice_001', username: 'alice', display_name: 'Alice' },
  token: 'access-token',
  refreshToken: 'refresh-token',
};

describe('mobile sign-in challenge', () => {
  let server: FakeServer;

  const context = {
    state: { authError: null },
    loginDemo: jest.fn(async () => {}),
    login: jest.fn(async () => ({
      requiresTwoFactor: true as const,
      challengeId: 'chal_1',
      method: 'totp' as const,
    })),
    adoptSession: jest.fn(async (_session: unknown) => {}),
  };

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.clearAllMocks();
  });

  it('makes room for sign-in fields and restores the header when the keyboard closes', async () => {
    const screen = await render(<LoginScreen />);
    const tagline = 'Your conversations, wherever you go.';
    expect(screen.getByText(tagline)).toBeTruthy();
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidShow', {endCoordinates:{screenY:400,height:400}});
    });
    expect(screen.queryByText(tagline)).toBeNull();
    expect(screen.getByPlaceholderText('Username or phone number').props.returnKeyType).toBe('next');
    expect(screen.getByPlaceholderText('Password')).toBeTruthy();
    expect(screen.getByTestId('login-submit')).toBeTruthy();
    await act(async () => { DeviceEventEmitter.emit('keyboardDidHide', {}); });
    expect(screen.getByText(tagline)).toBeTruthy();
  });

  it('shows the challenge when the account has a second factor', async () => {
    const screen = await render(<LoginScreen />);

    await fireEvent.changeText(
      screen.getByPlaceholderText('Username or phone number'),
      'alice',
    );
    await fireEvent.changeText(screen.getByPlaceholderText('Password'), 'password123');
    await fireEvent.press(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-challenge-modal')).toBeTruthy();
    });
    expect(context.login).toHaveBeenCalledWith('alice', 'password123');
    // The session is not adopted yet — the account is still locked.
    expect(context.adoptSession).not.toHaveBeenCalled();
  });

  it('hands the session to the shell when the challenge is answered', async () => {
    server.reply('POST', '/auth/2fa/challenge', 200, SESSION);

    const screen = await render(<LoginScreen />);

    await fireEvent.changeText(
      screen.getByPlaceholderText('Username or phone number'),
      'alice',
    );
    await fireEvent.changeText(screen.getByPlaceholderText('Password'), 'password123');
    await fireEvent.press(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-challenge-input')).toBeTruthy();
    });
    await fireEvent.changeText(screen.getByTestId('twofactor-challenge-input'), '123456');
    await fireEvent.press(screen.getByTestId('twofactor-challenge-submit'));

    await waitFor(() => {
      expect(context.adoptSession).toHaveBeenCalledTimes(1);
    });
    expect(context.adoptSession.mock.calls[0][0]).toMatchObject({
      token: 'access-token',
    });
    expect(server.requestsFor('POST', '/auth/2fa/challenge')[0].body).toEqual({
      challengeId: 'chal_1',
      token: '123456',
    });
  });

  it('keeps the sign-in form usable after the challenge is abandoned', async () => {
    const screen = await render(<LoginScreen />);

    await fireEvent.changeText(
      screen.getByPlaceholderText('Username or phone number'),
      'alice',
    );
    await fireEvent.changeText(screen.getByPlaceholderText('Password'), 'password123');
    await fireEvent.press(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-challenge-modal')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId('twofactor-abandon'));

    await waitFor(() => {
      expect(screen.getByTestId('login-submit')).toBeTruthy();
    });
    expect(context.adoptSession).not.toHaveBeenCalled();
  });
});
