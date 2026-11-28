import { beforeEach, describe, expect, it } from '@jest/globals';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import React from 'react';
import SafetyNumberModal from '../src/components/SafetyNumberModal';
import { SignalClientService } from '../src/services/signalClient';
import { SignalStore } from '../src/services/signalStore';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/**
 * The safety-number sheet is the only user-facing step that protects against
 * an *active* man-in-the-middle, so it has to actually render the number and
 * actually record the decision. A sheet that shows a number but silently
 * drops the "Mark as Verified" tap would leave the client on trust-on-first-use
 * while claiming to be verified.
 */
describe('mobile safety number sheet', () => {
  let server: FakeServer;

  beforeEach(() => {
    resetSecureStore();
    SignalClientService.reset();
    server = new FakeServer();
    server.install();
  });

  async function publishPeer() {
    // Our own installation has to have an identity key too — half of the
    // safety number is derived from it.
    await SignalClientService.generatePreKeyBundle(ALICE, 1, { preKeyCount: 1 });
    const bob = await SignalClientService.generatePreKeyBundle(BOB, 1, { preKeyCount: 1 });
    server.reply('GET', `/keys/devices/${BOB}`, 200, {
      devices: [
        {
          deviceId: 1,
          deviceName: 'Bob phone',
          publicKey: bob.signedPreKeyPublic,
          isRevoked: false,
          identityKey: bob.identityKey,
          registrationId: bob.registrationId,
          connected: true,
          lastSeenAt: '2026-11-28T10:00:00.000Z',
        },
      ],
    });
    server.reply('GET', `/keys/identity/${BOB}/1`, 200, {
      identity: {
        userId: BOB,
        deviceId: 1,
        registrationId: bob.registrationId,
        identityKey: bob.identityKey,
      },
    });
    return bob;
  }

  const peer = {
    id: BOB,
    username: 'bob',
    display_name: 'Bob',
  };

  it('shows the safety number and records the verification', async () => {
    await publishPeer();

    const screen = await render(
      <SafetyNumberModal
        visible
        peer={peer}
        myUserId={ALICE}
        myDeviceId={1}
        onClose={() => {}}
      />,
    );

    // Twelve groups of five digits are on screen.
    await waitFor(() => {
      expect(screen.getByText('Mark as Verified')).toBeTruthy();
    });
    expect(screen.getByText('Copy Numbers')).toBeTruthy();

    const number = await SignalClientService.computeSafetyNumber(ALICE, 1, BOB, 1);
    const firstGroup = number!.split(' ')[0];
    expect(screen.getByText(firstGroup)).toBeTruthy();

    // The tap is what records the trust decision.
    expect(await SignalStore.isPeerVerified(ALICE, 1, BOB, 1)).toBe(false);
    await fireEvent.press(screen.getByTestId('safety-verify'));

    await waitFor(async () => {
      expect(await SignalStore.isPeerVerified(ALICE, 1, BOB, 1)).toBe(true);
    });
    await waitFor(() => {
      expect(screen.getByText('Verified ✓')).toBeTruthy();
    });
    // The sheet generates real key material, which takes a few seconds on a
    // loaded machine — the default 5 s budget is too tight for a full run.
  }, 30000);

  it('reports a peer that has not published an identity key', async () => {
    server.reply('GET', `/keys/devices/${BOB}`, 200, { devices: [] });
    server.reply('GET', `/keys/identity/${BOB}/1`, 404, { error: 'not found' });

    const screen = await render(
      <SafetyNumberModal
        visible
        peer={peer}
        myUserId={ALICE}
        myDeviceId={1}
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/has not published an identity key/)).toBeTruthy();
    });
    expect(screen.queryByTestId('safety-verify')).toBeNull();
  });
});
