import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { FakeServer } from '../test/helpers/fakeServer';

const USER = 'usr_alice_001';

/**
 * The server owns the Signal device id. The client only remembers it, so a
 * stale or revoked id has to be handled without losing the installation's
 * key material — and without talking to a device that is not ours.
 */
describe('mobile device registry', () => {
  let server: FakeServer;

  beforeEach(() => {
    // The service keeps its resolved ids in module state; every test starts
    // from a clean module and a clean (in-memory) keystore.
    jest.resetModules();
    server = new FakeServer();
    server.install();
  });

  async function loadDeviceService() {
    // `require` (not a dynamic import) so the module can be reloaded after
    // `jest.resetModules()` without the ESM loader.
    const mod = require('../src/services/device') as typeof import('../src/services/device');
    return mod.DeviceService;
  }

  async function loadSignalStore() {
    const mod = require('../src/services/signalStore') as typeof import('../src/services/signalStore');
    return mod.SignalStore;
  }

  it('uses the device id the server assigned', async () => {
    const DeviceService = await loadDeviceService();
    server.reply('POST', '/devices', 200, { device: { deviceId: 5 } });

    expect(await DeviceService.ensureE2eeDeviceId(USER)).toBe(5);

    const requests = server.requestsFor('POST', '/devices');
    expect(requests).toHaveLength(1);
    expect(requests[0].body.installId).toMatch(/^mobile_/);

    // The answer is cached: no second registration.
    expect(await DeviceService.ensureE2eeDeviceId(USER)).toBe(5);
    expect(server.requestsFor('POST', '/devices')).toHaveLength(1);

    const SignalStore = await loadSignalStore();
    expect(await SignalStore.getDeviceRecord(USER)).toMatchObject({ e2eeDeviceId: 5 });
  });

  it('registers again without the stale id when the server reports a conflict', async () => {
    const DeviceService = await loadDeviceService();
    server.reply('POST', '/devices', 200, { device: { deviceId: 5 } });
    expect(await DeviceService.ensureE2eeDeviceId(USER)).toBe(5);

    // A restart: the resolved id is gone, the remembered one is not.
    DeviceService.reset();
    server.once('POST', '/devices', () => ({
      status: 409,
      body: { error: 'device belongs to another installation', code: 'DEVICE_CONFLICT' },
    }));
    server.reply('POST', '/devices', 200, { device: { deviceId: 9 } });

    expect(await DeviceService.ensureE2eeDeviceId(USER)).toBe(9);

    const requests = server.requestsFor('POST', '/devices');
    expect(requests).toHaveLength(3);
    // The stale id was sent ...
    expect(requests[1].body.deviceId).toBe(5);
    // ... and dropped when the server refused it.
    expect(requests[2].body.deviceId).toBeUndefined();
    // The installation is the same one, so its key material is not lost.
    expect(requests[2].body.installId).toBe(requests[1].body.installId);
  });

  it('comes back as a new installation when the device was revoked', async () => {
    const DeviceService = await loadDeviceService();
    server.reply('POST', '/devices', 200, { device: { deviceId: 5 } });
    expect(await DeviceService.ensureE2eeDeviceId(USER)).toBe(5);

    DeviceService.reset();
    server.once('POST', '/devices', () => ({
      status: 403,
      body: { error: 'device revoked', code: 'DEVICE_REVOKED' },
    }));
    server.reply('POST', '/devices', 200, { device: { deviceId: 12 } });

    expect(await DeviceService.ensureE2eeDeviceId(USER)).toBe(12);

    const requests = server.requestsFor('POST', '/devices');
    expect(requests).toHaveLength(3);
    // A revoked device cannot be re-enabled, so the installation comes back
    // under a fresh install id.
    expect(requests[2].body.installId).not.toBe(requests[1].body.installId);
  });
});
