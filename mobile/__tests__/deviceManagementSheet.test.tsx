import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import DeviceManagementSheet from '../src/components/DeviceManagementSheet';
import api from '../src/services/api';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const USER_ID = 'usr_alice_001';
const OWN_DEVICE_ID = 7;
const OTHER_DEVICE_ID = 9;
const SESSION_ID = 'sess_abc123';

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
 * The device management sheet is where two very different revocations live,
 * and the checks below pin down the parts that must not go wrong:
 *
 *  - the device the phone is running on is marked and cannot be revoked,
 *  - a revocation asks first and says what it does,
 *  - the list is read again from the server afterwards instead of being
 *    patched locally,
 *  - a refusal shows the server's own message instead of a made-up one.
 */
describe('mobile device management sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');

    server.reply('GET', '/auth/me', 200, {
      user: {
        id: USER_ID,
        phone_number: '+10000000001',
        username: 'alice',
        display_name: 'Alice',
        created_at: '2026-01-01 00:00:00',
      },
    });
    server.reply('POST', '/devices', 200, {
      device: deviceRow({ deviceId: OWN_DEVICE_ID }),
    });
    server.reply('GET', '/users/sessions', 200, {
      sessions: [
        {
          id: SESSION_ID,
          user_id: USER_ID,
          device_name: 'vivo I2202',
          device_type: 'mobile',
          ip_address: '10.0.0.7',
          last_active_at: '2026-11-29 09:00:00',
          created_at: '2026-11-20 10:00:00',
        },
      ],
    });
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('lists the devices and marks the one this phone is running on', async () => {
    server.reply('GET', '/devices', 200, {
      devices: [
        deviceRow({ deviceId: OWN_DEVICE_ID }),
        deviceRow({ deviceId: OTHER_DEVICE_ID, deviceName: 'Chrome on Windows' }),
      ],
    });

    const screen = await render(
      <DeviceManagementSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`device-row-${OWN_DEVICE_ID}`)).toBeTruthy();
    });
    expect(screen.getByTestId(`device-current-${OWN_DEVICE_ID}`)).toBeTruthy();
    // The current device has no revoke control at all.
    expect(screen.queryByTestId(`device-revoke-${OWN_DEVICE_ID}`)).toBeNull();
    expect(screen.getByTestId(`device-row-${OTHER_DEVICE_ID}`)).toBeTruthy();
    expect(screen.getByTestId(`device-revoke-${OTHER_DEVICE_ID}`)).toBeTruthy();
  });

  it('asks before it revokes a device and re-reads the list afterwards', async () => {
    server.once('GET', '/devices', () => ({
      status: 200,
      body: {
        devices: [
          deviceRow({ deviceId: OWN_DEVICE_ID }),
          deviceRow({ deviceId: OTHER_DEVICE_ID, deviceName: 'Chrome on Windows' }),
        ],
      },
    }));
    server.reply('GET', '/devices', 200, {
      devices: [deviceRow({ deviceId: OWN_DEVICE_ID })],
    });
    server.reply('DELETE', `/devices/${OTHER_DEVICE_ID}`, 200, { success: true });

    const screen = await render(
      <DeviceManagementSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`device-revoke-${OTHER_DEVICE_ID}`)).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId(`device-revoke-${OTHER_DEVICE_ID}`));

    // The confirmation has to be asked for before anything is sent.
    expect(server.requestsFor('DELETE', `/devices/${OTHER_DEVICE_ID}`)).toHaveLength(0);
    expect(screen.getByTestId(`device-revoke-confirm-${OTHER_DEVICE_ID}`)).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`device-revoke-confirm-${OTHER_DEVICE_ID}`));

    await waitFor(() => {
      expect(server.requestsFor('DELETE', `/devices/${OTHER_DEVICE_ID}`)).toHaveLength(1);
    });

    // The list is read again from the server, not patched locally.
    await waitFor(() => {
      expect(server.requestsFor('GET', '/devices').length).toBeGreaterThanOrEqual(2);
    });
    await waitFor(() => {
      expect(screen.queryByTestId(`device-row-${OTHER_DEVICE_ID}`)).toBeNull();
    });
  });

  it('shows the server\'s own message when a revocation is refused', async () => {
    server.reply('GET', '/devices', 200, {
      devices: [deviceRow({ deviceId: OTHER_DEVICE_ID, deviceName: 'Chrome on Windows' })],
    });
    server.reply('DELETE', `/devices/${OTHER_DEVICE_ID}`, 404, {
      error: 'Device not found or already revoked',
      code: 'DEVICE_404',
    });

    const screen = await render(
      <DeviceManagementSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`device-revoke-${OTHER_DEVICE_ID}`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`device-revoke-${OTHER_DEVICE_ID}`));
    await fireEvent.press(screen.getByTestId(`device-revoke-confirm-${OTHER_DEVICE_ID}`));

    await waitFor(() => {
      expect(screen.getByTestId('devices-error')).toHaveTextContent(
        /Device not found or already revoked/,
      );
    });
  });

  it('lists the sessions and signs one out after a confirmation', async () => {
    server.reply('GET', '/devices', 200, { devices: [deviceRow()] });
    server.reply('POST', `/users/sessions/${SESSION_ID}/revoke`, 200, { success: true });

    const screen = await render(
      <DeviceManagementSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`session-row-${SESSION_ID}`)).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId(`session-revoke-${SESSION_ID}`));
    expect(server.requestsFor('POST', `/users/sessions/${SESSION_ID}/revoke`)).toHaveLength(0);
    expect(screen.getByTestId(`session-revoke-confirm-${SESSION_ID}`)).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`session-revoke-confirm-${SESSION_ID}`));

    await waitFor(() => {
      expect(server.requestsFor('POST', `/users/sessions/${SESSION_ID}/revoke`)).toHaveLength(1);
    });
  });

  it('shows the failure when the devices cannot be loaded', async () => {
    server.reply('GET', '/devices', 500, { error: 'The server is having a moment' });

    const screen = await render(
      <DeviceManagementSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('devices-error')).toHaveTextContent(
        /The server is having a moment/,
      );
    });
  });
});
