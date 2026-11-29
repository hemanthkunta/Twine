import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import api from '../src/services/api';
import {
  TwoFactorService,
  formatBackupCodes,
  isBackupCode,
  isTotpToken,
  normaliseToken,
} from '../src/services/twoFactor.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

/**
 * The 2FA service against the fake backend.
 *
 * The checks pin the contract the backend actually has — the six routes, the
 * response shapes, and the three ways a request can be refused — and the two
 * places where a wrong answer must *not* be treated as a failure.
 *
 * The service talks to the backend through `ApiService.call`, so the request
 * building, the auth header and the error mapping (`ApiError` with the
 * server's status and message) are exercised for real.
 */
describe('mobile two-factor service', () => {
  let server: FakeServer;

  const SESSION = {
    user: { id: 'usr_alice_001', username: 'alice', display_name: 'Alice' },
    token: 'access-token',
    accessToken: 'access-token',
    sessionId: 'ses_1',
    refreshToken: 'refresh-token',
  };

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('reads the two-factor status', async () => {
    server.reply('GET', '/auth/2fa/status', 200, {
      enabled: true,
      enabledAt: '2026-11-20T09:00:00.000Z',
      backupCodesRemaining: 7,
      pending: false,
    });

    const status = await TwoFactorService.status();

    expect(status.enabled).toBe(true);
    expect(status.enabledAt).toBe('2026-11-20T09:00:00.000Z');
    expect(status.backupCodesRemaining).toBe(7);
    expect(status.pending).toBe(false);
    expect(server.requestsFor('GET', '/auth/2fa/status')).toHaveLength(1);
  });

  it('does not read a 200 without a status as "off"', async () => {
    server.reply('GET', '/auth/2fa/status', 200, {});

    await expect(TwoFactorService.status()).rejects.toThrow(
      /did not report the two-factor status/i,
    );
  });

  it('does not turn an unknown number of backup codes into zero', async () => {
    // "The server did not say" is not "there are none left" — a client that
    // says zero tells the user their backup codes are gone.
    server.reply('GET', '/auth/2fa/status', 200, {
      enabled: true,
      enabledAt: null,
      pending: false,
    });

    const status = await TwoFactorService.status();

    expect(status.enabled).toBe(true);
    expect(status.backupCodesRemaining).toBeNull();
  });

  it('starts a setup and returns the secret, the URI and the QR code', async () => {
    server.reply('POST', '/auth/2fa/enable', 200, {
      secret: 'JBSWY3DPEHPK3PXP',
      qrCodeUri: 'otpauth://totp/Twine:alice?secret=JBSWY3DPEHPK3PXP',
      qrCodeDataUrl: 'data:image/png;base64,AAAA',
      pending: true,
    });

    const setup = await TwoFactorService.enable();

    expect(setup.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(setup.qrCodeUri).toContain('otpauth://totp/');
    expect(setup.qrCodeDataUrl).toBe('data:image/png;base64,AAAA');
    expect(server.requestsFor('POST', '/auth/2fa/enable')).toHaveLength(1);
  });

  it('surfaces "2FA is already enabled" when the setup is refused', async () => {
    server.reply('POST', '/auth/2fa/enable', 400, { error: '2FA is already enabled' });

    await expect(TwoFactorService.enable()).rejects.toThrow('2FA is already enabled');
  });

  it('does not read a 200 without a secret as a setup', async () => {
    server.reply('POST', '/auth/2fa/enable', 200, { pending: true });

    await expect(TwoFactorService.enable()).rejects.toThrow(/did not return a setup key/i);
  });

  it('treats a code the server rejects as an answer, not a failure', async () => {
    server.reply('POST', '/auth/2fa/verify', 200, { valid: false, activated: false });

    // A wrong code during setup is a normal answer. Throwing on it would make
    // "your code is wrong" look like "the server is broken".
    const result = await TwoFactorService.verifySetup('000000');

    expect(result.valid).toBe(false);
    expect(result.activated).toBe(false);
    expect(server.requestsFor('POST', '/auth/2fa/verify')[0].body).toEqual({
      token: '000000',
    });
  });

  it('reports an activated setup', async () => {
    server.reply('POST', '/auth/2fa/verify', 200, { valid: true, activated: true });

    const result = await TwoFactorService.verifySetup('123456');

    expect(result.valid).toBe(true);
    expect(result.activated).toBe(true);
  });

  it('refuses an empty code without asking the server', async () => {
    await expect(TwoFactorService.verifySetup('   ')).rejects.toThrow(/authenticator app/i);
    expect(server.requests).toHaveLength(0);
  });

  it('turns two-factor authentication off', async () => {
    server.reply('POST', '/auth/2fa/disable', 200, { success: true });

    await expect(TwoFactorService.disable('123456')).resolves.toBe(true);
    expect(server.requestsFor('POST', '/auth/2fa/disable')[0].body).toEqual({
      token: '123456',
    });
  });

  it('surfaces the server\'s refusal when the disable code is wrong', async () => {
    server.reply('POST', '/auth/2fa/disable', 400, {
      error: 'Invalid token or backup code',
    });

    await expect(TwoFactorService.disable('000000')).rejects.toThrow(
      'Invalid token or backup code',
    );
  });

  it('generates backup codes', async () => {
    server.reply('POST', '/auth/2fa/backup-codes', 200, {
      backupCodes: ['ABCD1234', 'EFGH5678'],
    });

    const codes = await TwoFactorService.regenerateBackupCodes('123456');

    expect(codes).toEqual(['ABCD1234', 'EFGH5678']);
    expect(server.requestsFor('POST', '/auth/2fa/backup-codes')[0].body).toEqual({
      token: '123456',
    });
  });

  it('does not read a 200 without codes as a generated set', async () => {
    server.reply('POST', '/auth/2fa/backup-codes', 200, { backupCodes: [] });

    await expect(TwoFactorService.regenerateBackupCodes('123456')).rejects.toThrow(
      /did not return backup codes/i,
    );
  });

  it('finishes a sign-in challenge and returns the session', async () => {
    server.reply('POST', '/auth/2fa/challenge', 200, SESSION);

    const session = await TwoFactorService.completeChallenge('chal_1', '123456');

    expect(session.token).toBe('access-token');
    expect(session.user.id).toBe('usr_alice_001');
    expect(server.requestsFor('POST', '/auth/2fa/challenge')[0].body).toEqual({
      challengeId: 'chal_1',
      token: '123456',
    });
  });

  it('surfaces an expired challenge', async () => {
    server.reply('POST', '/auth/2fa/challenge', 400, {
      error: 'Two-factor challenge expired or already used',
    });

    await expect(TwoFactorService.completeChallenge('chal_1', '123456')).rejects.toThrow(
      'Two-factor challenge expired or already used',
    );
  });

  it('refuses a challenge without an id without asking the server', async () => {
    await expect(TwoFactorService.completeChallenge('', '123456')).rejects.toThrow(
      /challenge is missing/i,
    );
    expect(server.requests).toHaveLength(0);
  });

  it('tells a challenge apart from a session', () => {
    expect(
      TwoFactorService.isChallenge({
        requiresTwoFactor: true,
        challengeId: 'chal_1',
        method: 'totp',
      }),
    ).toBe(true);
    expect(TwoFactorService.isChallenge(SESSION)).toBe(false);
    expect(TwoFactorService.isChallenge(null)).toBe(false);
    expect(TwoFactorService.isChallenge({ requiresTwoFactor: true })).toBe(false);
  });

  it('cleans up a code without losing what it is', () => {
    // A TOTP is six digits, with or without a space.
    expect(normaliseToken(' 123 456 ')).toBe('123456');
    expect(isTotpToken('123 456')).toBe(true);
    // A backup code is eight letters or digits, copied in lower case and
    // sometimes with the dash the list is printed with.
    expect(normaliseToken('abcd-1234')).toBe('ABCD1234');
    expect(isBackupCode('abcd-1234')).toBe(true);
    expect(isTotpToken('ABCD1234')).toBe(false);
    expect(isBackupCode('123456')).toBe(false);
  });

  it('lays the backup codes out one per line', () => {
    expect(formatBackupCodes(['ABCD1234', 'EFGH5678'])).toBe('ABCD1234\nEFGH5678');
    expect(formatBackupCodes([])).toBe('');
  });
});
