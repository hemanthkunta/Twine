import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import TwoFactorChallengeModal from '../src/components/TwoFactorChallengeModal';
import TwoFactorSetupSheet from '../src/components/TwoFactorSetupSheet';
import api from '../src/services/api';
import type { LoginSession } from '../src/types';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

/** The clipboard is a native module — the sheet only needs it to copy text. */
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));

const SESSION = {
  user: { id: 'usr_alice_001', username: 'alice', display_name: 'Alice' },
  token: 'access-token',
  accessToken: 'access-token',
  sessionId: 'ses_1',
  refreshToken: 'refresh-token',
};

/**
 * The two 2FA sheets on the phone.
 *
 * The checks are about the moments where the user can be misled:
 *
 *  - a setup that is **not** active yet must not look active,
 *  - a code the server rejects must say so and must not activate anything,
 *  - a challenge that is over must offer a way back to the sign-in form,
 *  - and a success must reach the shell as a session.
 */
describe('mobile two-factor sheets', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('says that two-factor authentication is off and starts a setup', async () => {
    server.reply('GET', '/auth/2fa/status', 200, {
      enabled: false,
      enabledAt: null,
      backupCodesRemaining: 0,
      pending: false,
    });
    server.reply('POST', '/auth/2fa/enable', 200, {
      secret: 'JBSWY3DPEHPK3PXP',
      qrCodeUri: 'otpauth://totp/Twine:alice?secret=JBSWY3DPEHPK3PXP',
      qrCodeDataUrl: 'data:image/png;base64,AAAA',
      pending: true,
    });

    const screen = await render(
      <TwoFactorSetupSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-status')).toHaveTextContent(
        /protected by your password only/i,
      );
    });

    await fireEvent.press(screen.getByTestId('twofactor-begin-setup'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-secret')).toHaveTextContent(
        /JBSWY3DPEHPK3PXP/,
      );
    });
    expect(screen.getByTestId('twofactor-qr').props.source.uri).toBe(
      'data:image/png;base64,AAAA',
    );
  });

  it('says that a setup which was never confirmed is not active', async () => {
    server.reply('GET', '/auth/2fa/status', 200, {
      enabled: false,
      enabledAt: null,
      backupCodesRemaining: 0,
      pending: true,
    });

    const screen = await render(
      <TwoFactorSetupSheet visible onClose={() => {}} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-status')).toHaveTextContent(
        /not active yet/i,
      );
    });
    expect(screen.getByTestId('twofactor-begin-setup')).toHaveTextContent(
      /Start the setup again/i,
    );
  });

  it('refuses a code the server does not accept and activates nothing', async () => {
    server.reply('GET', '/auth/2fa/status', 200, {
      enabled: false,
      enabledAt: null,
      backupCodesRemaining: 0,
      pending: false,
    });
    server.reply('POST', '/auth/2fa/enable', 200, {
      secret: 'JBSWY3DPEHPK3PXP',
      qrCodeUri: 'otpauth://totp/Twine:alice',
      qrCodeDataUrl: 'data:image/png;base64,AAAA',
      pending: true,
    });
    server.reply('POST', '/auth/2fa/verify', 200, { valid: false, activated: false });

    const onEnabled = jest.fn();
    const screen = await render(
      <TwoFactorSetupSheet visible onClose={() => {}} onEnabled={onEnabled} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-begin-setup')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId('twofactor-begin-setup'));
    await waitFor(() => {
      expect(screen.getByTestId('twofactor-setup-code')).toBeTruthy();
    });

    await fireEvent.changeText(screen.getByTestId('twofactor-setup-code'), '000000');
    await fireEvent.press(screen.getByTestId('twofactor-setup-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-error')).toHaveTextContent(
        /was not accepted/i,
      );
    });
    expect(onEnabled).not.toHaveBeenCalled();
  });

  it('activates two-factor authentication when the code is right', async () => {
    server.reply('POST', '/auth/2fa/enable', 200, {
      secret: 'JBSWY3DPEHPK3PXP',
      qrCodeUri: 'otpauth://totp/Twine:alice',
      qrCodeDataUrl: 'data:image/png;base64,AAAA',
      pending: true,
    });
    server.reply('POST', '/auth/2fa/verify', 200, { valid: true, activated: true });
    // The status is read twice: once when the sheet opens, once after the
    // setup was confirmed. The first answer says "off", the second "on".
    let statusReads = 0;
    server.on('GET', '/auth/2fa/status', () => {
      statusReads += 1;
      return {
        status: 200,
        body:
          statusReads === 1
            ? {
                enabled: false,
                enabledAt: null,
                backupCodesRemaining: 0,
                pending: false,
              }
            : {
                enabled: true,
                enabledAt: '2026-11-29T10:00:00.000Z',
                backupCodesRemaining: 10,
                pending: false,
              },
      };
    });

    const onEnabled = jest.fn();
    const screen = await render(
      <TwoFactorSetupSheet visible onClose={() => {}} onEnabled={onEnabled} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-begin-setup')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId('twofactor-begin-setup'));
    await waitFor(() => {
      expect(screen.getByTestId('twofactor-setup-code')).toBeTruthy();
    });
    await fireEvent.changeText(screen.getByTestId('twofactor-setup-code'), '123456');
    await fireEvent.press(screen.getByTestId('twofactor-setup-confirm'));

    await waitFor(() => {
      expect(onEnabled).toHaveBeenCalledTimes(1);
    });
    // The status handed to the shell is the one read **after** the
    // activation — the sheet's previous copy still said "off".
    expect(onEnabled.mock.calls[0][0]).toMatchObject({
      enabled: true,
      backupCodesRemaining: 10,
    });
  });

  it('warns that new backup codes invalidate the old ones and shows them once', async () => {
    server.reply('GET', '/auth/2fa/status', 200, {
      enabled: true,
      enabledAt: '2026-11-20T09:00:00.000Z',
      backupCodesRemaining: 7,
      pending: false,
    });
    server.reply('POST', '/auth/2fa/backup-codes', 200, {
      backupCodes: ['ABCD1234', 'EFGH5678'],
    });

    const onBackupCodesGenerated = jest.fn();
    const screen = await render(
      <TwoFactorSetupSheet
        visible
        onClose={() => {}}
        onBackupCodesGenerated={onBackupCodesGenerated}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-open-backup-codes')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId('twofactor-open-backup-codes'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-codes-warning')).toHaveTextContent(
        /invalidates the backup codes you have now/i,
      );
    });

    await fireEvent.changeText(
      screen.getByTestId('twofactor-backup-code-input'),
      '123456',
    );
    await fireEvent.press(screen.getByTestId('twofactor-generate-codes'));

    await waitFor(() => {
      expect(screen.getAllByTestId('twofactor-backup-code')).toHaveLength(2);
    });
    expect(screen.getByTestId('twofactor-codes-warning')).toHaveTextContent(
      /shown only once/i,
    );
    expect(onBackupCodesGenerated).toHaveBeenCalledWith(['ABCD1234', 'EFGH5678']);
  });

  it('turns two-factor authentication off only with a code', async () => {
    server.reply('GET', '/auth/2fa/status', 200, {
      enabled: true,
      enabledAt: '2026-11-20T09:00:00.000Z',
      backupCodesRemaining: 7,
      pending: false,
    });
    server.reply('POST', '/auth/2fa/disable', 200, { success: true });

    const onDisabled = jest.fn();
    const screen = await render(
      <TwoFactorSetupSheet visible onClose={() => {}} onDisabled={onDisabled} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-open-disable')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId('twofactor-open-disable'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-disable-warning')).toHaveTextContent(
        /protected by your password only/i,
      );
    });

    // No code yet: the server is not asked.
    await fireEvent.press(screen.getByTestId('twofactor-disable-confirm'));
    expect(screen.getByTestId('twofactor-error')).toHaveTextContent(
      /6-digit code or one of your backup codes/i,
    );
    expect(server.requestsFor('POST', '/auth/2fa/disable')).toHaveLength(0);

    await fireEvent.changeText(screen.getByTestId('twofactor-disable-code'), '123456');
    await fireEvent.press(screen.getByTestId('twofactor-disable-confirm'));

    await waitFor(() => {
      expect(onDisabled).toHaveBeenCalledTimes(1);
    });
    expect(server.requestsFor('POST', '/auth/2fa/disable')[0].body).toEqual({
      token: '123456',
    });
  });

  it('shows the server\'s reason when a challenge code is wrong', async () => {
    server.reply('POST', '/auth/2fa/challenge', 400, {
      error: 'Invalid token or backup code',
    });

    const onCompleted = jest.fn((_session: LoginSession) => {});
    const screen = await render(
      <TwoFactorChallengeModal
        visible
        challengeId="chal_1"
        onClose={() => {}}
        onCompleted={onCompleted}
      />,
    );

    await fireEvent.changeText(
      screen.getByTestId('twofactor-challenge-input'),
      '000000',
    );
    await fireEvent.press(screen.getByTestId('twofactor-challenge-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-challenge-error')).toHaveTextContent(
        /Invalid token or backup code/,
      );
    });
    expect(onCompleted).not.toHaveBeenCalled();
    // The modal stays open — a wrong code is not the end of the sign-in.
    expect(screen.getByTestId('twofactor-challenge-input')).toBeTruthy();
  });

  it('hands the session to the shell when the challenge is answered', async () => {
    server.reply('POST', '/auth/2fa/challenge', 200, SESSION);

    const onCompleted = jest.fn((_session: LoginSession) => {});
    const screen = await render(
      <TwoFactorChallengeModal
        visible
        challengeId="chal_1"
        onClose={() => {}}
        onCompleted={onCompleted}
      />,
    );

    await fireEvent.changeText(
      screen.getByTestId('twofactor-challenge-input'),
      '123456',
    );
    await fireEvent.press(screen.getByTestId('twofactor-challenge-submit'));

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });
    expect(onCompleted.mock.calls[0][0]).toMatchObject({ token: 'access-token' });
    expect(server.requestsFor('POST', '/auth/2fa/challenge')[0].body).toEqual({
      challengeId: 'chal_1',
      token: '123456',
    });
  });

  it('offers a way back when the challenge is over', async () => {
    server.reply('POST', '/auth/2fa/challenge', 400, {
      error: 'Two-factor challenge expired or already used',
    });

    const onRestart = jest.fn();
    const screen = await render(
      <TwoFactorChallengeModal
        visible
        challengeId="chal_1"
        onClose={() => {}}
        onCompleted={() => {}}
        onRestart={onRestart}
      />,
    );

    await fireEvent.changeText(
      screen.getByTestId('twofactor-challenge-input'),
      '123456',
    );
    await fireEvent.press(screen.getByTestId('twofactor-challenge-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-challenge-restart')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId('twofactor-challenge-restart'));
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('switches between the authenticator and a backup code', async () => {
    const screen = await render(
      <TwoFactorChallengeModal
        visible
        challengeId="chal_1"
        onClose={() => {}}
        onCompleted={() => {}}
      />,
    );

    expect(screen.getByTestId('twofactor-challenge-input').props.placeholder).toBe(
      '123456',
    );
    await fireEvent.press(screen.getByTestId('twofactor-challenge-toggle'));
    expect(screen.getByTestId('twofactor-challenge-input').props.placeholder).toBe(
      'ABCD1234',
    );
  });
});
