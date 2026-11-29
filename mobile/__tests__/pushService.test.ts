import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api from '../src/services/api';
import {
  PUSH_ERROR_CODES,
  PushService,
  type PushSubscription,
} from '../src/services/push.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const SUBSCRIPTION: PushSubscription = {
  endpoint: 'https://push.example.com/subscription/abc',
  keys: {
    p256dh: 'p256dh-key',
    auth: 'auth-key',
  },
};

/**
 * The push service talks to the backend through `ApiService.call`, so the
 * request building, the error mapping (`ApiError` with the server's status and
 * message) and the response parsing are all exercised for real against a fake
 * server.
 *
 * The checks pin down the contract the backend actually has — the three push
 * routes — and the two places where the client has to be stricter:
 *
 *  - a server without a VAPID key is reported as "no key", not as a key that
 *    happens to be empty,
 *  - a 2xx answer that did not confirm the subscription is a failure.
 */
describe('mobile push service', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('reads the server configuration', async () => {
    server.reply('GET', '/push/config', 200, { publicKey: 'vapid-public-key' });

    const config = await PushService.getConfig();

    expect(config.publicKey).toBe('vapid-public-key');
    const requests = server.requestsFor('GET', '/push/config');
    expect(requests).toHaveLength(1);
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('reports a server without a VAPID key as "no key"', async () => {
    server.reply('GET', '/push/config', 200, { publicKey: null });

    const config = await PushService.getConfig();

    expect(config.publicKey).toBeNull();
    await expect(PushService.getPublicKey()).rejects.toMatchObject({
      code: PUSH_ERROR_CODES.noPublicKey,
    });
  });

  it('subscribes a device', async () => {
    server.reply('POST', '/push/subscribe', 200, { success: true });

    await PushService.subscribe(SUBSCRIPTION);

    const requests = server.requestsFor('POST', '/push/subscribe');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ subscription: SUBSCRIPTION });
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');
  });

  it('refuses an incomplete subscription and sends nothing', async () => {
    await expect(
      PushService.subscribe({ endpoint: '', keys: { p256dh: 'a', auth: 'b' } }),
    ).rejects.toMatchObject({ code: PUSH_ERROR_CODES.invalidSubscription });
    await expect(
      PushService.subscribe({
        endpoint: 'https://push.example.com/x',
        keys: { p256dh: '', auth: 'b' },
      }),
    ).rejects.toMatchObject({ code: PUSH_ERROR_CODES.invalidSubscription });
    expect(server.requests).toHaveLength(0);
  });

  it('does not report a subscription the server did not confirm', async () => {
    server.reply('POST', '/push/subscribe', 200, {});

    await expect(PushService.subscribe(SUBSCRIPTION)).rejects.toMatchObject({
      code: PUSH_ERROR_CODES.responseInvalid,
    });
  });

  it('removes a subscription', async () => {
    server.reply('DELETE', '/push/subscribe', 200, { success: true });

    await PushService.unsubscribe(SUBSCRIPTION.endpoint);

    const requests = server.requestsFor('DELETE', '/push/subscribe');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ endpoint: SUBSCRIPTION.endpoint });
  });

  it('refuses an empty endpoint and sends nothing', async () => {
    await expect(PushService.unsubscribe('  ')).rejects.toMatchObject({
      code: PUSH_ERROR_CODES.invalidEndpoint,
    });
    expect(server.requests).toHaveLength(0);
  });

  it("surfaces the server's own message", async () => {
    server.reply('POST', '/push/subscribe', 400, { error: 'Invalid subscription' });

    await expect(PushService.subscribe(SUBSCRIPTION)).rejects.toThrow(
      'Invalid subscription',
    );
  });

  it('does not promise push in a build that cannot deliver it', () => {
    const capability = PushService.capability();

    expect(capability.available).toBe(false);
    expect(capability.reason).toMatch(/cannot be delivered/i);
    // The detail has to name the real cause, not hide it.
    expect(capability.detail).toMatch(/expo-notifications/i);
    expect(capability.detail).toMatch(/Expo Go/i);
    // The app is honest about what still works.
    expect(capability.detail).toMatch(/WebSocket/i);
  });

  it('reports push as available only when the build can deliver it', () => {
    const capability = PushService.capability({ nativeModuleAvailable: true });

    expect(capability.available).toBe(true);
    expect(capability.reason).toBeNull();
  });
});
