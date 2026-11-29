import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api from '../src/services/api';
import {
  SESSION_ERROR_CODES,
  SessionsService,
} from '../src/services/sessions.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const SESSION_ID = 'sess_abc123';

/**
 * The sessions service talks to the backend through `ApiService.call`, so the
 * request building, the error mapping (`ApiError` with the server's status and
 * message) and the response parsing are all exercised for real against a fake
 * server.
 *
 * The checks pin down the contract the backend actually has — the two session
 * routes, the shape of the session rows and the failures.
 */
describe('mobile sessions service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('lists the active sessions', async () => {
    server.reply('GET', '/users/sessions', 200, {
      sessions: [
        {
          id: SESSION_ID,
          user_id: 'usr_alice_001',
          device_name: 'vivo I2202',
          device_type: 'mobile',
          client_version: '1.0.0',
          ip_address: '10.0.0.7',
          last_active_at: '2026-11-29 09:00:00',
          created_at: '2026-11-20 10:00:00',
        },
      ],
    });

    const sessions = await SessionsService.list();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toEqual({
      id: SESSION_ID,
      deviceName: 'vivo I2202',
      deviceType: 'mobile',
      ipAddress: '10.0.0.7',
      lastActiveAt: '2026-11-29 09:00:00',
      createdAt: '2026-11-20 10:00:00',
    });

    const requests = server.requestsFor('GET', '/users/sessions');
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('calls a missing device name "unknown" rather than guessing', async () => {
    server.reply('GET', '/users/sessions', 200, {
      sessions: [
        {
          id: SESSION_ID,
          user_id: 'usr_alice_001',
          device_name: null,
          device_type: null,
          ip_address: null,
          last_active_at: '2026-11-29 09:00:00',
          created_at: '2026-11-20 10:00:00',
        },
      ],
    });

    const sessions = await SessionsService.list();

    expect(sessions[0].deviceName).toBe('unknown');
    expect(sessions[0].deviceType).toBe('unknown');
    expect(sessions[0].ipAddress).toBeNull();
  });

  it('revokes a session', async () => {
    server.reply('POST', `/users/sessions/${SESSION_ID}/revoke`, 200, { success: true });

    await SessionsService.revoke(SESSION_ID);

    const requests = server.requestsFor('POST', `/users/sessions/${SESSION_ID}/revoke`);
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('does not report a revocation the server did not confirm', async () => {
    server.reply('POST', `/users/sessions/${SESSION_ID}/revoke`, 200, {});

    await expect(SessionsService.revoke(SESSION_ID)).rejects.toMatchObject({
      code: SESSION_ERROR_CODES.responseInvalid,
    });
  });

  it('refuses an empty session id and sends nothing', async () => {
    await expect(SessionsService.revoke('  ')).rejects.toMatchObject({
      code: SESSION_ERROR_CODES.invalidId,
    });
    expect(server.requests).toHaveLength(0);
  });

  it('reports a list the server did not send as a failure', async () => {
    server.reply('GET', '/users/sessions', 200, {});

    await expect(SessionsService.list()).rejects.toMatchObject({
      code: SESSION_ERROR_CODES.responseInvalid,
    });
  });

  it('surfaces the server\'s own message', async () => {
    server.reply('POST', `/users/sessions/${SESSION_ID}/revoke`, 404, {
      error: 'Session not found',
    });

    await expect(SessionsService.revoke(SESSION_ID)).rejects.toThrow('Session not found');
  });
});
