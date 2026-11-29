import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api from '../src/services/api';
import {
  DEVICE_ERROR_CODES,
  DevicesService,
  describeDevice,
  formatDeviceDate,
  type DeviceSummary,
} from '../src/services/devices.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const USER_ID = 'usr_alice_001';
const OWN_DEVICE_ID = 7;
const OTHER_DEVICE_ID = 9;

function user() {
  return {
    user: {
      id: USER_ID,
      phone_number: '+10000000001',
      username: 'alice',
      display_name: 'Alice',
      created_at: '2026-01-01 00:00:00',
    },
  };
}

function deviceRow(overrides: Record<string, unknown> = {}) {
  return {
    userId: USER_ID,
    deviceId: OWN_DEVICE_ID,
    deviceName: 'Mobile',
    publicKey: 'public-key',
    installId: 'mobile_install',
    isRevoked: false,
    createdAt: '2026-11-20 10:00:00',
    lastSeenAt: '2026-11-29 09:00:00',
    ...overrides,
  };
}

/**
 * The devices service talks to the backend through `ApiService.call`, so the
 * request building, the error mapping (`ApiError` with the server's status and
 * message) and the response parsing are all exercised for real against a fake
 * server.
 *
 * The checks pin down the contract the backend actually has — the two device
 * routes, the shape of `DeviceInfo` and the failures — and the two places
 * where the client has to be stricter than the server:
 *
 *  - the phone refuses to revoke the device it is running on, because the
 *    backend has no guard for that and a revoked device cannot decrypt
 *    anything any more,
 *  - the phone never marks a device as "this one" unless it can resolve its
 *    own device id.
 */
describe('mobile devices service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
    server.reply('GET', '/auth/me', 200, user());
    server.reply('POST', '/devices', 200, {
      device: deviceRow({ deviceId: OWN_DEVICE_ID }),
    });
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('lists the linked devices and marks the one this phone is running on', async () => {
    server.reply('GET', '/devices', 200, {
      devices: [
        deviceRow({ deviceId: OWN_DEVICE_ID }),
        deviceRow({ deviceId: OTHER_DEVICE_ID, deviceName: 'Chrome on Windows' }),
      ],
    });

    const devices = await DevicesService.list();

    expect(devices).toHaveLength(2);
    expect(devices[0].deviceId).toBe(OWN_DEVICE_ID);
    expect(devices[0].isCurrent).toBe(true);
    expect(devices[1].deviceId).toBe(OTHER_DEVICE_ID);
    expect(devices[1].isCurrent).toBe(false);
    expect(devices[1].deviceName).toBe('Chrome on Windows');

    // The request carries the access token, so it goes through the API client.
    const requests = server.requestsFor('GET', '/devices');
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('never marks a device as current when the phone cannot resolve its own id', async () => {
    // The account cannot be read, so the installation's own id is unknown.
    server.reply('GET', '/auth/me', 500, { error: 'boom' });
    server.reply('GET', '/devices', 200, {
      devices: [deviceRow({ deviceId: OWN_DEVICE_ID })],
    });

    const devices = await DevicesService.list();

    expect(devices).toHaveLength(1);
    expect(devices[0].isCurrent).toBe(false);
  });

  it('refuses to revoke the device this phone is running on, and sends nothing', async () => {
    server.reply('GET', '/devices', 200, {
      devices: [deviceRow({ deviceId: OWN_DEVICE_ID })],
    });
    const devices = await DevicesService.list();

    await expect(DevicesService.revoke(devices[0].deviceId)).rejects.toMatchObject({
      code: DEVICE_ERROR_CODES.selfRevoke,
    });
    await expect(DevicesService.revoke(devices[0].deviceId)).rejects.toThrow(
      /cannot revoke this device/i,
    );
    expect(server.requestsFor('DELETE', `/devices/${OWN_DEVICE_ID}`)).toHaveLength(0);
  });

  it('revokes another device', async () => {
    server.reply('DELETE', `/devices/${OTHER_DEVICE_ID}`, 200, { success: true });

    await DevicesService.revoke(OTHER_DEVICE_ID);

    const requests = server.requestsFor('DELETE', `/devices/${OTHER_DEVICE_ID}`);
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('surfaces the server\'s own message when the device is gone', async () => {
    server.reply('DELETE', `/devices/${OTHER_DEVICE_ID}`, 404, {
      error: 'Device not found or already revoked',
      code: 'DEVICE_404',
    });

    await expect(DevicesService.revoke(OTHER_DEVICE_ID)).rejects.toThrow(
      'Device not found or already revoked',
    );
  });

  it('does not report a revocation the server did not confirm', async () => {
    server.reply('DELETE', `/devices/${OTHER_DEVICE_ID}`, 200, {});

    await expect(DevicesService.revoke(OTHER_DEVICE_ID)).rejects.toMatchObject({
      code: DEVICE_ERROR_CODES.responseInvalid,
    });
  });

  it('refuses an id that is not a device id', async () => {
    await expect(DevicesService.revoke(0)).rejects.toMatchObject({
      code: DEVICE_ERROR_CODES.invalidId,
    });
    expect(server.requests).toHaveLength(0);
  });

  it('reports a list the server did not send as a failure', async () => {
    server.reply('GET', '/devices', 200, {});

    await expect(DevicesService.list()).rejects.toMatchObject({
      code: DEVICE_ERROR_CODES.responseInvalid,
    });
  });

  it('describes a device without inventing what the server did not send', () => {
    const summary: DeviceSummary = {
      deviceId: OTHER_DEVICE_ID,
      deviceName: null,
      createdAt: '2026-11-02 00:00:00',
      lastSeenAt: null,
      isRevoked: false,
      isCurrent: false,
    };

    expect(describeDevice(summary)).toBe('unknown · 2 Nov 2026');
    expect(
      describeDevice({ ...summary, deviceName: 'Android', isCurrent: true }),
    ).toBe('This device');
    expect(
      describeDevice({ ...summary, createdAt: 'not a date' }),
    ).toBe('unknown · unknown');
  });

  it('reads the date out of the server timestamp instead of shifting it', () => {
    // The server stores UTC as `YYYY-MM-DD HH:MM:SS`. Parsing it as a local
    // time would move the day on some engines.
    expect(formatDeviceDate('2026-11-02 23:30:00')).toBe('2 Nov 2026');
    expect(formatDeviceDate('2026-11-02T23:30:00.000Z')).toBe('2 Nov 2026');
    expect(formatDeviceDate(null)).toBe('unknown');
  });
});
