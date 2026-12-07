import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import LoginScreen from '../src/screens/LoginScreen';
import { useApp } from '../src/context/AppContext';
import OtpService from '../src/services/otp.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

/**
 * The one-time-code sign-in on the phone.
 *
 * The backend has served `POST /auth/request-otp` and `POST /auth/verify-otp`
 * for a long time, and the browser drives both. The phone could not: it had no
 * way to ask for a code and no way to hand one in, so a phone-number account
 * was an account the phone could not sign into at all.
 *
 * The identifier is **a phone number or an email address**. The server
 * classifies it and says which channel it used; the phone never guesses. An
 * email address is the free path — a commercial SMS gateway charges per
 * message, a mailbox does not.
 *
 * The checks drive the real service and the real screen against the fake
 * server, so the request building, the error mapping (`ApiError` with status
 * and code) and the response parsing are all exercised for real.
 *
 * The app context is mocked here on purpose: this check is about the wiring
 * between the screen and the shell, not about the session machinery (which
 * has its own suite).
 */
jest.mock('../src/context/AppContext', () => ({
  useApp: jest.fn(),
}));

const mockedUseApp = useApp as unknown as jest.Mock<typeof useApp>;

const PHONE = '+15550100';
const EMAIL = 'alice@example.com';

const SESSION = {
  user: {
    id: 'usr_alice_001',
    phone_number: PHONE,
    username: 'alice',
    display_name: 'Alice',
  },
  token: 'access-token',
  refreshToken: 'refresh-token',
};

describe('OtpService — asking for a code', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.clearAllMocks();
  });

  it('asks the server to send a code to the number', async () => {
    server.reply('POST', '/auth/request-otp', 200, {
      identifier: PHONE,
      phoneNumber: PHONE,
      channel: 'sms',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });

    const result = await OtpService.requestCode(`  ${PHONE}  `);

    const requests = server.requestsFor('POST', '/auth/request-otp');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ identifier: PHONE });
    expect(result).toMatchObject({
      identifier: PHONE,
      channel: 'sms',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });
    // Production never echoes the code back.
    expect(result.devCode).toBeNull();
  });

  it('asks the server to send a code to an email address', async () => {
    server.reply('POST', '/auth/request-otp', 200, {
      identifier: EMAIL,
      email: EMAIL,
      channel: 'email',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });

    const result = await OtpService.requestCode(` ${EMAIL} `);

    expect(server.requestsFor('POST', '/auth/request-otp')[0].body).toEqual({
      identifier: EMAIL,
    });
    expect(result).toMatchObject({ identifier: EMAIL, channel: 'email' });
    expect(result.email).toBe(EMAIL);
    expect(result.phoneNumber).toBeUndefined();
  });

  it('reports the development code the server echoed back', async () => {
    server.reply('POST', '/auth/request-otp', 200, {
      identifier: PHONE,
      phoneNumber: PHONE,
      channel: 'sms',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
      devCode: '123456',
    });

    const result = await OtpService.requestCode(PHONE);
    expect(result.devCode).toBe('123456');
  });

  it('refuses an empty identifier without asking the server', async () => {
    await expect(OtpService.requestCode('   ')).rejects.toMatchObject({
      code: 'OTP_INVALID_IDENTIFIER',
    });
    expect(server.requestsFor('POST', '/auth/request-otp')).toHaveLength(0);
  });

  it("shows the server's refusal", async () => {
    server.reply('POST', '/auth/request-otp', 400, {
      error: 'Please wait 30s before requesting another code',
    });

    await expect(OtpService.requestCode(PHONE)).rejects.toThrow(
      'Please wait 30s before requesting another code',
    );
  });

  it('refuses a 2xx answer that carried no identifier', async () => {
    server.reply('POST', '/auth/request-otp', 200, { ok: true });

    await expect(OtpService.requestCode(PHONE)).rejects.toMatchObject({
      code: 'OTP_RESPONSE_INVALID',
    });
  });
});

describe('OtpService — handing the code in', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('returns the session the server issued', async () => {
    server.reply('POST', '/auth/verify-otp', 200, SESSION);

    const outcome = await OtpService.verifyCode(PHONE, '123456');

    expect(outcome.kind).toBe('session');
    if (outcome.kind !== 'session') throw new Error('expected a session');
    expect(outcome.session.token).toBe('access-token');
    expect(server.requestsFor('POST', '/auth/verify-otp')[0].body).toEqual({
      identifier: PHONE,
      otp: '123456',
    });
  });

  it('hands in an email address the same way', async () => {
    server.reply('POST', '/auth/verify-otp', 200, SESSION);

    const outcome = await OtpService.verifyCode(EMAIL, '123456');

    expect(outcome.kind).toBe('session');
    expect(server.requestsFor('POST', '/auth/verify-otp')[0].body).toEqual({
      identifier: EMAIL,
      otp: '123456',
    });
  });

  it('reports a second-factor challenge instead of a session', async () => {
    server.reply('POST', '/auth/verify-otp', 200, {
      requiresTwoFactor: true,
      challengeId: 'chal_otp',
      method: 'totp',
    });

    const outcome = await OtpService.verifyCode(PHONE, '123456');

    expect(outcome.kind).toBe('challenge');
    if (outcome.kind !== 'challenge') throw new Error('expected a challenge');
    expect(outcome.challenge.challengeId).toBe('chal_otp');
  });

  it('shows the server’s refusal for a wrong code', async () => {
    server.reply('POST', '/auth/verify-otp', 400, { error: 'Invalid or expired OTP' });

    await expect(OtpService.verifyCode(PHONE, '000000')).rejects.toThrow(
      'Invalid or expired OTP',
    );
  });

  it('sends the code without the whitespace a person types', async () => {
    server.reply('POST', '/auth/verify-otp', 200, SESSION);

    await OtpService.verifyCode(PHONE, ' 123 456 ');

    expect(server.requestsFor('POST', '/auth/verify-otp')[0].body).toEqual({
      identifier: PHONE,
      otp: '123456',
    });
  });

  it('refuses a code that is not six digits without asking the server', async () => {
    await expect(OtpService.verifyCode(PHONE, '12345')).rejects.toMatchObject({
      code: 'OTP_INVALID_CODE',
    });
    await expect(OtpService.verifyCode(PHONE, '1234567')).rejects.toMatchObject({
      code: 'OTP_INVALID_CODE',
    });
    expect(server.requestsFor('POST', '/auth/verify-otp')).toHaveLength(0);
  });

  it('refuses an empty identifier without asking the server', async () => {
    await expect(OtpService.verifyCode('  ', '123456')).rejects.toMatchObject({
      code: 'OTP_INVALID_IDENTIFIER',
    });
    expect(server.requestsFor('POST', '/auth/verify-otp')).toHaveLength(0);
  });

  it('refuses a 2xx answer that carried no session', async () => {
    server.reply('POST', '/auth/verify-otp', 200, { ok: true });

    await expect(OtpService.verifyCode(PHONE, '123456')).rejects.toMatchObject({
      code: 'OTP_RESPONSE_INVALID',
    });
  });
});

describe('the one-time-code form on the sign-in screen', () => {
  let server: FakeServer;

  const context = {
    state: { authError: null },
    loginDemo: jest.fn(async () => {}),
    login: jest.fn(async () => null),
    adoptSession: jest.fn(async (_session: unknown) => {}),
  };

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    mockedUseApp.mockReturnValue(context as unknown as ReturnType<typeof useApp>);
  });

  afterEach(() => {
    uninstallFakeServer();
    jest.clearAllMocks();
  });

  const openPhoneMode = async () => {
    const screen = await render(<LoginScreen />);
    await fireEvent.press(screen.getByTestId('login-mode-phone'));
    return screen;
  };

  it('asks for a code and shows the code field', async () => {
    server.reply('POST', '/auth/request-otp', 200, {
      identifier: PHONE,
      phoneNumber: PHONE,
      channel: 'sms',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
      devCode: '123456',
    });

    const screen = await openPhoneMode();

    await fireEvent.changeText(screen.getByTestId('otp-phone-input'), PHONE);
    await fireEvent.press(screen.getByTestId('otp-request-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('otp-code-input')).toBeTruthy();
    });
    expect(server.requestsFor('POST', '/auth/request-otp')[0].body).toEqual({
      identifier: PHONE,
    });
    expect(screen.getByTestId('otp-sent-hint')).toHaveTextContent(/\+15550100/);
    // The development code is labelled as what it is.
    expect(screen.getByTestId('otp-dev-code')).toHaveTextContent(/123456/);
  });

  it('says when the code went by email', async () => {
    server.reply('POST', '/auth/request-otp', 200, {
      identifier: EMAIL,
      email: EMAIL,
      channel: 'email',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });

    const screen = await openPhoneMode();

    await fireEvent.changeText(screen.getByTestId('otp-phone-input'), EMAIL);
    await fireEvent.press(screen.getByTestId('otp-request-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('otp-code-input')).toBeTruthy();
    });
    expect(screen.getByTestId('otp-sent-hint')).toHaveTextContent(/by email/);
  });

  it('hands the session to the shell when the code is accepted', async () => {
    server.reply('POST', '/auth/request-otp', 200, {
      identifier: PHONE,
      phoneNumber: PHONE,
      channel: 'sms',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });
    server.reply('POST', '/auth/verify-otp', 200, SESSION);

    const screen = await openPhoneMode();

    await fireEvent.changeText(screen.getByTestId('otp-phone-input'), PHONE);
    await fireEvent.press(screen.getByTestId('otp-request-submit'));
    await waitFor(() => expect(screen.getByTestId('otp-code-input')).toBeTruthy());

    await fireEvent.changeText(screen.getByTestId('otp-code-input'), '123456');
    await fireEvent.press(screen.getByTestId('otp-verify-submit'));

    await waitFor(() => {
      expect(context.adoptSession).toHaveBeenCalledTimes(1);
    });
    expect(context.adoptSession.mock.calls[0][0]).toMatchObject({
      token: 'access-token',
    });
    expect(server.requestsFor('POST', '/auth/verify-otp')[0].body).toEqual({
      identifier: PHONE,
      otp: '123456',
    });
  });

  it('opens the second-factor challenge when the account has one', async () => {
    server.reply('POST', '/auth/request-otp', 200, {
      identifier: PHONE,
      phoneNumber: PHONE,
      channel: 'sms',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });
    server.reply('POST', '/auth/verify-otp', 200, {
      requiresTwoFactor: true,
      challengeId: 'chal_otp',
      method: 'totp',
    });

    const screen = await openPhoneMode();

    await fireEvent.changeText(screen.getByTestId('otp-phone-input'), PHONE);
    await fireEvent.press(screen.getByTestId('otp-request-submit'));
    await waitFor(() => expect(screen.getByTestId('otp-code-input')).toBeTruthy());

    await fireEvent.changeText(screen.getByTestId('otp-code-input'), '123456');
    await fireEvent.press(screen.getByTestId('otp-verify-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('twofactor-challenge-modal')).toBeTruthy();
    });
    // The account is still locked — no session was handed over.
    expect(context.adoptSession).not.toHaveBeenCalled();
  });

  it('shows the server’s refusal and keeps the form', async () => {
    server.reply('POST', '/auth/request-otp', 200, {
      identifier: PHONE,
      phoneNumber: PHONE,
      channel: 'sms',
      expiresInSeconds: 300,
      resendAfterSeconds: 30,
    });
    server.reply('POST', '/auth/verify-otp', 400, { error: 'Invalid or expired OTP' });

    const screen = await openPhoneMode();

    await fireEvent.changeText(screen.getByTestId('otp-phone-input'), PHONE);
    await fireEvent.press(screen.getByTestId('otp-request-submit'));
    await waitFor(() => expect(screen.getByTestId('otp-code-input')).toBeTruthy());

    await fireEvent.changeText(screen.getByTestId('otp-code-input'), '000000');
    await fireEvent.press(screen.getByTestId('otp-verify-submit'));

    await waitFor(() => {
      expect(screen.getByText('Invalid or expired OTP')).toBeTruthy();
    });
    expect(context.adoptSession).not.toHaveBeenCalled();
    // The form is still there — the user can try again.
    expect(screen.getByTestId('otp-code-input')).toBeTruthy();
  });
});
