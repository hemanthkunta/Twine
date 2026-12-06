import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { NETWORK_ERROR_CODE } from '../src/services/api';
import { FakeServer } from '../test/helpers/fakeServer';

/**
 * The access token lives for 15 minutes.
 *
 * A mobile client that was open longer than that used to fail every single
 * request with "invalid or expired token" — the chat list stopped loading,
 * the peer directory could not be read (so an incoming message showed
 * "[Untrusted identity — no public key]"), and sends failed too. The
 * session itself was still alive, so the fix is to renew the access token
 * with the refresh token the server handed out at sign-in.
 */
describe('mobile session renewal', () => {
  let server: FakeServer;

  const bearer = (request: { headers: Record<string, string> }) =>
    request.headers['Authorization'];

  /** A JWT whose `exp` claim is at the given moment. */
  function tokenExpiringAt(expiresAtMs: number): string {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    return [
      encode({ alg: 'HS256', typ: 'JWT' }),
      encode({ exp: Math.floor(expiresAtMs / 1000) }),
      'signature',
    ].join('.');
  }

  async function loadApi() {
    const mod = require('../src/services/api') as typeof import('../src/services/api');
    return mod.default;
  }

  beforeEach(() => {
    jest.resetModules();
    server = new FakeServer();
    server.install();
  });

  it('renews an expired access token and retries the call', async () => {
    const api = await loadApi();
    const expired = tokenExpiringAt(Date.now() - 1000);
    const fresh = tokenExpiringAt(Date.now() + 15 * 60 * 1000);

    api.setSession(expired, 'refresh-1');

    server.on('GET', '/chats?limit=100&offset=0', (request) =>
      bearer(request) === `Bearer ${fresh}`
        ? { status: 200, body: { chats: [{ id: 'chat_1' }], has_more: false } }
        : { status: 419, body: { error: 'Invalid or expired token', code: 'AUTH_003' } },
    );
    server.reply('POST', '/auth/refresh', 200, {
      token: fresh,
      refreshToken: 'refresh-2',
    });

    const { chats } = await api.getChats();

    expect(chats).toHaveLength(1);
    expect(server.requestsFor('POST', '/auth/refresh')).toHaveLength(1);
    // The refresh token is rotated by the server, so the new one is kept.
    expect(api.getRefreshToken()).toBe('refresh-2');
    expect(api.getAccessToken()).toBe(fresh);
  });

  it('shares one renewal between calls that failed at the same time', async () => {
    const api = await loadApi();
    api.setSession(tokenExpiringAt(Date.now() - 1000), 'refresh-1');

    server.reply('GET', '/chats?limit=100&offset=0', 419, {
      error: 'Invalid or expired token',
    });
    server.reply('POST', '/auth/refresh', 200, {
      token: tokenExpiringAt(Date.now() + 900_000),
      refreshToken: 'refresh-2',
    });

    // Two calls in parallel: the refresh token must not be rotated twice.
    const first = api.getChats().catch((e) => e);
    const second = api.getChats().catch((e) => e);
    await Promise.all([first, second]);

    expect(server.requestsFor('POST', '/auth/refresh')).toHaveLength(1);
  });

  it('ends the session when the refresh token is refused', async () => {
    const api = await loadApi();
    api.setSession(tokenExpiringAt(Date.now() - 1000), 'refresh-1');

    const expired: Array<Error> = [];
    api.onSessionExpired((reason) => expired.push(reason));

    server.reply('GET', '/chats?limit=100&offset=0', 419, {
      error: 'Invalid or expired token',
    });
    server.reply('POST', '/auth/refresh', 401, {
      error: 'Invalid or revoked refresh token',
    });

    await expect(api.getChats()).rejects.toThrow('Invalid or revoked refresh token');

    expect(expired).toHaveLength(1);
    expect(api.getAccessToken()).toBeNull();
    expect(api.getRefreshToken()).toBeNull();
  });

  it('keeps the session when the network is down', async () => {
    const api = await loadApi();
    const expired = tokenExpiringAt(Date.now() - 1000);
    api.setSession(expired, 'refresh-1');

    const ended: Array<Error> = [];
    api.onSessionExpired((reason) => ended.push(reason));

    server.reply('GET', '/chats?limit=100&offset=0', 419, {
      error: 'Invalid or expired token',
    });
    // The phone has no network: the renewal cannot even be attempted.
    server.fail('POST', '/auth/refresh', 'fetch failed');

    // The request never reached the server: the failure carries the
    // transport code and **no** HTTP status.
    await expect(api.getChats()).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });

    // The credentials were never refused — only unreachable. Ending the
    // session here would sign the user out every time the phone loses
    // coverage for a moment.
    expect(ended).toHaveLength(0);
    expect(api.getAccessToken()).toBe(expired);
    expect(api.getRefreshToken()).toBe('refresh-1');
  });

  it('keeps the session when the server is broken', async () => {
    const api = await loadApi();
    api.setSession(tokenExpiringAt(Date.now() - 1000), 'refresh-1');

    const ended: Array<Error> = [];
    api.onSessionExpired((reason) => ended.push(reason));

    server.reply('GET', '/chats?limit=100&offset=0', 419, {
      error: 'Invalid or expired token',
    });
    server.reply('POST', '/auth/refresh', 503, { error: 'Service unavailable' });

    await expect(api.getChats()).rejects.toThrow('Service unavailable');

    expect(ended).toHaveLength(0);
    expect(api.getRefreshToken()).toBe('refresh-1');
  });

  it('keeps a token that is still valid', async () => {
    const api = await loadApi();
    const valid = tokenExpiringAt(Date.now() + 10 * 60 * 1000);
    api.setSession(valid, 'refresh-1');

    expect(await api.ensureFreshToken()).toBe(valid);
    expect(server.requestsFor('POST', '/auth/refresh')).toHaveLength(0);
  });

  it('renews a token that is about to expire', async () => {
    const api = await loadApi();
    const almostExpired = tokenExpiringAt(Date.now() + 5_000);
    const fresh = tokenExpiringAt(Date.now() + 15 * 60 * 1000);
    api.setSession(almostExpired, 'refresh-1');

    server.reply('POST', '/auth/refresh', 200, {
      token: fresh,
      refreshToken: 'refresh-2',
    });

    expect(await api.ensureFreshToken()).toBe(fresh);
    expect(server.requestsFor('POST', '/auth/refresh')).toHaveLength(1);
  });

  it('refuses to hand out a token it cannot renew', async () => {
    const api = await loadApi();
    api.setSession(tokenExpiringAt(Date.now() - 1000));

    await expect(api.ensureFreshToken()).rejects.toThrow('sign in again');
  });

  it('reports the rotated session, so the stored one can be rewritten', async () => {
    const api = await loadApi();
    api.setSession(tokenExpiringAt(Date.now() - 1000), 'refresh-1');

    const renewed: Array<{ token: string; refreshToken: string | null }> = [];
    api.onSessionRenewed((session) => renewed.push(session));

    const fresh = tokenExpiringAt(Date.now() + 15 * 60 * 1000);
    server.reply('POST', '/auth/refresh', 200, {
      token: fresh,
      refreshToken: 'refresh-2',
    });

    await api.ensureFreshToken();

    // The server rotates the refresh token: the one that was used is
    // revoked. A client that keeps the old one comes back with a refresh
    // token the server refuses ("Invalid or revoked refresh token"), so the
    // app has to be told about the new pair.
    expect(renewed).toEqual([{ token: fresh, refreshToken: 'refresh-2' }]);
  });
});
