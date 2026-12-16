import { beforeEach, describe, expect, it } from '@jest/globals';
import { resetSecureStore, peekSecureStore } from '../test/mocks/expo-secure-store';

/**
 * The session has to survive an app restart.
 *
 * The access token lives for 15 minutes and the refresh token is what renews
 * it, so both belong in the keystore. A client that keeps them only in
 * memory comes back after a restart as a signed-in UI whose every request
 * goes out unauthenticated.
 */
describe('mobile session storage', () => {
  beforeEach(() => {
    resetSecureStore();
  });

  async function loadService() {
    const mod = require('../src/services/session') as typeof import('../src/services/session');
    return mod.SessionService;
  }

  const USER = {
    id: 'usr_alice_001',
    username: 'alice',
    display_name: 'Alice Walker',
    phone_number: '+12345678901',
    avatar_url: null,
    bio: null,
    is_bot: false,
    is_2fa_enabled: false,
    created_at: '2026-11-17T14:53:49Z',
    updated_at: '2026-11-17T14:53:49Z',
  } as any;

  it('keeps the session — with the refresh token — in the keystore', async () => {
    const SessionService = await loadService();

    await SessionService.save({
      user: USER,
      token: 'access-token',
      refreshToken: 'refresh-token',
    });

    const stored = await SessionService.load();
    expect(stored).toEqual({
      user: USER,
      token: 'access-token',
      refreshToken: 'refresh-token',
    });
  });

  it('forgets the session on sign-out', async () => {
    const SessionService = await loadService();

    await SessionService.save({ user: USER, token: 'access-token', refreshToken: null });
    await SessionService.clear();

    expect(await SessionService.load()).toBeNull();
    expect(peekSecureStore('session.v1')).toBeNull();
  });

  it('rejects invalid account IDs and blank access tokens on restart', async () => {
    const service = await loadService();
    const { setItemAsync } = require('expo-secure-store') as typeof import('expo-secure-store');
    for (const [id,token] of [[42,'token'],['   ','token'],[USER.id,''],[USER.id,'   ']]) {
      await setItemAsync('session.v1', JSON.stringify({user:{id},token}));
      expect(await service.load()).toBeNull();
    }
    await service.save({user:USER,token:'access-token',refreshToken:'  '});
    expect((await service.load())?.refreshToken).toBeNull();
  });

  it('ignores a stored session it cannot read', async () => {
    const SessionService = await loadService();

    // A half-written or corrupted entry must not become a broken sign-in.
    const mod = require('../src/services/session') as typeof import('../src/services/session');
    await mod.SessionService.save({ user: USER, token: 'access-token', refreshToken: null });
    const raw = peekSecureStore('session.v1');
    expect(raw).toBeTruthy();

    const { setItemAsync } = require('expo-secure-store') as typeof import('expo-secure-store');
    await setItemAsync('session.v1', '{"token":"only-a-token"}');

    expect(await SessionService.load()).toBeNull();
  });
});
