import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { FakeServer, FakeReply } from '../test/helpers/fakeServer';

/**
 * The session lifecycle of the mobile client.
 *
 * A renewal is a round trip: while it is in flight the user can sign out, or
 * sign in as somebody else. The answer belongs to the session that asked for
 * it — the server **rotates** the refresh token, so a stale answer applied to
 * the wrong session is not a cosmetic problem: it puts the previous account's
 * credentials into the current account's session, so the UI shows Bob while
 * every request goes out as Alice, and the keystore stores Bob's identity
 * with Alice's credentials.
 *
 * The second half of this file covers the other way a session ends: only the
 * statuses the backend uses for a *credential* rejection may end it. The old
 * rule ("any 4xx") signed the user out — and threw the stored refresh token
 * away — over an ordinary permission error such as "not a member of this
 * chat" (403) or a missing key-directory entry (404).
 */
describe('mobile session lifecycle', () => {
  let server: FakeServer;

  const bearer = (request: { headers: Record<string, string> }) =>
    request.headers['Authorization'];

  /** A JWT whose `exp` claim is at the given moment. */
  function tokenExpiringAt(expiresAtMs: number, label = 'x'): string {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    return [
      encode({ alg: 'HS256', typ: 'JWT' }),
      encode({ exp: Math.floor(expiresAtMs / 1000), label }),
      'signature',
    ].join('.');
  }

  /** A promise the test resolves by hand. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  async function loadApi() {
    const mod = require('../src/services/api') as typeof import('../src/services/api');
    return mod.default;
  }

  async function loadApiModule() {
    return require('../src/services/api') as typeof import('../src/services/api');
  }

  beforeEach(() => {
    jest.resetModules();
    server = new FakeServer();
    server.install();
  });

  it('does not restore a session that was signed out while the renewal was in flight', async () => {
    const api = await loadApi();
    const expired = tokenExpiringAt(Date.now() - 1000, 'alice');
    api.setSession(expired, 'alice-refresh');

    const refreshEntered = deferred<void>();
    const release = deferred<void>();
    server.on('POST', '/auth/refresh', async () => {
      refreshEntered.resolve();
      await release.promise;
      return {
        status: 200,
        body: {
          token: tokenExpiringAt(Date.now() + 900_000, 'alice'),
          refreshToken: 'alice-refresh-2',
        },
      } as FakeReply;
    });

    const expiredEvents: Array<Error> = [];
    api.onSessionExpired((reason) => expiredEvents.push(reason));
    const renewed: Array<{ token: string }> = [];
    api.onSessionRenewed((session) => renewed.push(session));

    const pending = api.ensureFreshToken().catch((e) => e);
    await refreshEntered.promise;

    // The user signs out while the renewal is on the wire.
    api.clearSession();

    release.resolve();
    const error = await pending;

    // The answer belonged to the session that was just signed out: it must
    // not put the credentials back.
    expect(api.getAccessToken()).toBeNull();
    expect(api.getRefreshToken()).toBeNull();
    expect(renewed).toHaveLength(0);
    // A deliberate sign-out is not an expiry — the user must not be told
    // that their session ended.
    expect(expiredEvents).toHaveLength(0);
    expect((error as Error).message).toMatch(/session changed/i);
  });

  it('does not let a stale renewal overwrite the credentials of a new account', async () => {
    const api = await loadApi();
    api.setSession(tokenExpiringAt(Date.now() - 1000, 'alice'), 'alice-refresh');

    const refreshEntered = deferred<void>();
    const release = deferred<void>();
    server.on('POST', '/auth/refresh', async () => {
      refreshEntered.resolve();
      await release.promise;
      return {
        status: 200,
        body: {
          token: tokenExpiringAt(Date.now() + 900_000, 'alice'),
          refreshToken: 'alice-refresh-2',
        },
      } as FakeReply;
    });

    const renewed: Array<{ token: string; refreshToken: string | null }> = [];
    api.onSessionRenewed((session) => renewed.push(session));

    const pending = api.ensureFreshToken().catch((e) => e);
    await refreshEntered.promise;

    // The user signs in as somebody else while Alice's renewal is on the wire.
    const bobToken = tokenExpiringAt(Date.now() + 900_000, 'bob');
    api.setSession(bobToken, 'bob-refresh');

    release.resolve();
    await pending;

    // Bob's credentials are still Bob's.
    expect(api.getAccessToken()).toBe(bobToken);
    expect(api.getRefreshToken()).toBe('bob-refresh');
    // And Alice's renewed pair was never reported — the app would have
    // written it to the keystore as Bob's session.
    expect(renewed).toHaveLength(0);
  });

  it('does not report a session as expired when the refusal belongs to an old session', async () => {
    const api = await loadApi();
    api.setSession(tokenExpiringAt(Date.now() - 1000, 'alice'), 'alice-refresh');

    const refreshEntered = deferred<void>();
    const release = deferred<void>();
    server.on('POST', '/auth/refresh', async () => {
      refreshEntered.resolve();
      await release.promise;
      return { status: 401, body: { error: 'Invalid or revoked refresh token' } } as FakeReply;
    });

    const expiredEvents: Array<Error> = [];
    api.onSessionExpired((reason) => expiredEvents.push(reason));

    const pending = api.ensureFreshToken().catch((e) => e);
    await refreshEntered.promise;

    // A new session is started while the refusal is on the wire.
    const bobToken = tokenExpiringAt(Date.now() + 900_000, 'bob');
    api.setSession(bobToken, 'bob-refresh');

    release.resolve();
    await pending;

    // The refusal belongs to Alice's session. It must not tear down Bob's.
    expect(expiredEvents).toHaveLength(0);
    expect(api.getAccessToken()).toBe(bobToken);
    expect(api.getRefreshToken()).toBe('bob-refresh');
  });

  it('ends the session when the refresh token of the current session is refused', async () => {
    const api = await loadApi();
    api.setSession(tokenExpiringAt(Date.now() - 1000), 'alice-refresh');

    const expiredEvents: Array<Error> = [];
    api.onSessionExpired((reason) => expiredEvents.push(reason));

    server.reply('POST', '/auth/refresh', 401, {
      error: 'Invalid or revoked refresh token',
    });

    await expect(api.ensureFreshToken()).rejects.toThrow('Invalid or revoked refresh token');

    expect(expiredEvents).toHaveLength(1);
    expect(api.getAccessToken()).toBeNull();
  });

  it('ends the session only for the statuses the backend uses for a credential rejection', async () => {
    const { isSessionGoneError, ApiError } = await loadApiModule();

    // The backend's credential rejections: an invalid or revoked refresh
    // token (401) and every authentication failure (419).
    expect(isSessionGoneError(new ApiError('invalid refresh token', 401))).toBe(true);
    expect(isSessionGoneError(new ApiError('expired token', 419))).toBe(true);

    // Authorization and validation failures say nothing about the session.
    expect(isSessionGoneError(new ApiError('not a member', 403))).toBe(false);
    expect(isSessionGoneError(new ApiError('device revoked', 403, 'DEVICE_REVOKED'))).toBe(false);
    expect(isSessionGoneError(new ApiError('not found', 404, 'DEVICE_404'))).toBe(false);
    expect(isSessionGoneError(new ApiError('bad request', 400))).toBe(false);

    // Temporary failures.
    expect(isSessionGoneError(new ApiError('rate limited', 429))).toBe(false);
    expect(isSessionGoneError(new ApiError('server down', 503))).toBe(false);
    // No status at all: the request never reached the server.
    expect(isSessionGoneError(new ApiError('fetch failed'))).toBe(false);
  });

  it('ends the session on the server when the user signs out', async () => {
    const api = await loadApi();
    const token = tokenExpiringAt(Date.now() + 900_000);
    api.setSession(token, 'alice-refresh');

    server.reply('POST', '/auth/logout', 200, { success: true });

    await api.logout();

    const requests = server.requestsFor('POST', '/auth/logout');
    expect(requests).toHaveLength(1);
    // The request carries the token of the session that is being ended.
    expect(bearer(requests[0])).toBe(`Bearer ${token}`);
  });

  it('does not renew the session on the way out', async () => {
    const api = await loadApi();
    const expired = tokenExpiringAt(Date.now() - 1000);
    api.setSession(expired, 'alice-refresh');

    server.reply('POST', '/auth/logout', 419, { error: 'Invalid or expired token' });

    await expect(api.logout()).rejects.toThrow('Invalid or expired token');

    // A sign-out must not rotate the refresh token: the renewal would
    // report a renewed session while the user is leaving, and the renewed
    // token would be written back to the keystore.
    expect(server.requestsFor('POST', '/auth/refresh')).toHaveLength(0);
  });
});
