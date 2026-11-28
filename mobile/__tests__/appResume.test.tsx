import { beforeEach, describe, expect, it } from '@jest/globals';
import { render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppProvider, useApp } from '../src/context/AppContext';
import { SessionService } from '../src/services/session';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

/**
 * A launch that cannot reach the backend.
 *
 * The app resumes the session it stored in the keystore. A *temporary*
 * failure — no network, a server that is restarting — must not sign the user
 * out: the stored refresh token is the user's session, and throwing it away
 * means they have to type their password again for a tunnel that was closed
 * for thirty seconds.
 *
 * This is the behaviour the phone showed after the on-device run: the app was
 * launched while the route to the backend was cut, and it went straight back
 * to the sign-in screen.
 */
describe('mobile session resume', () => {
  let server: FakeServer;

  const ALICE = {
    id: 'usr_alice_001',
    username: 'alice',
    display_name: 'Alice',
  };

  /** A JWT whose access token expired an hour ago. */
  const expiredToken = (() => {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const header = encode({ alg: 'HS256', typ: 'JWT' });
    const payload = encode({ sub: ALICE.id, exp: Math.floor(Date.now() / 1000) - 3600 });
    return `${header}.${payload}.signature`;
  })();

  beforeEach(() => {
    resetSecureStore();
    server = new FakeServer();
    server.install();
  });

  /** Renders the provider and hands the context to the caller. */
  async function renderApp() {
    let latest: ReturnType<typeof useApp> | null = null;
    function Probe() {
      latest = useApp();
      return null;
    }
    const screen = render(
      <AppProvider>
        <Probe />
      </AppProvider>,
    );
    // Let the resume effect run.
    await waitFor(() => {
      expect(latest).not.toBeNull();
    });
    return { screen, context: () => latest! };
  }

  it('keeps the session when the backend cannot be reached', async () => {
    await SessionService.save({
      user: ALICE as any,
      token: expiredToken,
      refreshToken: 'refresh-token',
    });

    // The whole backend is unreachable.
    server.failAll();

    const { context } = await renderApp();

    await waitFor(() => {
      expect(context().state.user?.id).toBe(ALICE.id);
    });
    // The stored session is still there — it is the user's session, and the
    // app comes back to life as soon as the network does.
    expect(await SessionService.load()).not.toBeNull();
  }, 30000);

  it('ends the session when the server refuses the refresh token', async () => {
    await SessionService.save({
      user: ALICE as any,
      token: expiredToken,
      refreshToken: 'refresh-token',
    });

    // The server rejects the credentials: that *is* the end of the session.
    server.reply('POST', '/auth/refresh', 401, { error: 'Invalid refresh token' });

    const { context } = await renderApp();

    await waitFor(() => {
      expect(context().state.user).toBeNull();
    });
    expect(await SessionService.load()).toBeNull();
  }, 30000);

  it('stores the rotated refresh token, so the next launch can resume', async () => {
    await SessionService.save({
      user: ALICE as any,
      token: expiredToken,
      refreshToken: 'refresh-token',
    });

    // The server rotates the refresh token: the one that was used is
    // revoked. The stored session has to be rewritten, or the next launch
    // comes back with a refresh token the server refuses.
    const rotated = (() => {
      const encode = (value: object) =>
        Buffer.from(JSON.stringify(value))
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '');
      const header = encode({ alg: 'HS256', typ: 'JWT' });
      const payload = encode({
        sub: ALICE.id,
        exp: Math.floor(Date.now() / 1000) + 900,
      });
      return `${header}.${payload}.signature`;
    })();

    server.reply('POST', '/auth/refresh', 200, {
      token: rotated,
      refreshToken: 'rotated-refresh-token',
    });
    // The rest of the launch has to reach the backend too: the device is
    // registered and the socket fetches the chat list.
    server.reply('POST', '/devices', 200, { device: { deviceId: 7 } });
    server.reply('GET', '/chats?limit=100&offset=0', 200, {
      chats: [],
      total: 0,
      has_more: false,
    });

    const { context } = await renderApp();

    await waitFor(() => {
      expect(context().state.user?.id).toBe(ALICE.id);
    });
    await waitFor(async () => {
      const stored = await SessionService.load();
      expect(stored?.refreshToken).toBe('rotated-refresh-token');
      expect(stored?.token).toBe(rotated);
    });
  }, 30000);
});
