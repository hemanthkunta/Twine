import api, { ApiError } from './api';
import type { LoginSession, TwoFactorChallenge } from '../types';

/**
 * The machine-readable codes this service raises.
 *
 * They exist so the UI can tell its own refusals apart from the server's:
 *
 *  - `OTP_INVALID_IDENTIFIER` — no phone number or email address was
 *    entered. Nothing was sent.
 *  - `OTP_INVALID_CODE` — the code is not six digits. Nothing was sent.
 *  - `OTP_RESPONSE_INVALID` — a 2xx answer that carried nothing the client
 *    can use (no session, no challenge).
 */
export const OTP_ERROR_CODES = {
  invalidIdentifier: 'OTP_INVALID_IDENTIFIER',
  invalidCode: 'OTP_INVALID_CODE',
  responseInvalid: 'OTP_RESPONSE_INVALID',
} as const;

/** A code is six digits. */
const CODE_PATTERN = /^\d{6}$/;

/**
 * The code the user typed, cleaned up.
 *
 * People type a code with a space ("123 456") or from a keyboard that adds
 * one, so the spaces go — but nothing else does. A seven-digit number is
 * **not** truncated into a six-digit one: that would send a code the user
 * never received.
 */
export function normaliseCode(raw: string): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, '') : '';
}

/**
 * Which channel the server delivered the code over.
 *
 * The **server** classifies the identifier; the phone never guesses. An
 * email address is the free path — a commercial SMS gateway charges per
 * message, a mailbox does not.
 */
export type OtpChannel = 'sms' | 'email';

/**
 * What the server says about a code it has just sent.
 */
export interface OtpRequestResult {
  /** The identifier the code was sent to, as the server saw it. */
  identifier: string;
  /** The channel the server used. */
  channel: OtpChannel;
  /** The number — present on the SMS channel. */
  phoneNumber?: string;
  /** The address — present on the email channel. */
  email?: string;
  /** How long the code is valid, in seconds. */
  expiresInSeconds: number;
  /** How long the user has to wait before another code may be sent. */
  resendAfterSeconds: number;
  /**
   * The code itself — **outside production only**.
   *
   * The backend echoes it back so the flow can be driven without an SMS
   * provider. It is `null` in production, where the code only ever travels
   * by SMS or email. The UI shows it as a development hint and says where it
   * came from; it is never sent anywhere but the screen.
   */
  devCode: string | null;
}

/**
 * The answer to a verification.
 *
 * The server answers **either** a session **or** a challenge, depending on
 * whether the account has two-factor authentication enabled. The caller has
 * to tell the two apart before it tries to store a session that does not
 * exist.
 */
export type OtpVerificationOutcome =
  | { kind: 'session'; session: LoginSession }
  | { kind: 'challenge'; challenge: TwoFactorChallenge };

/**
 * OtpService — the phone's side of the backend's one-time-code routes.
 *
 * The backend has served `POST /auth/request-otp` and `POST /auth/verify-otp`
 * for a long time, and the browser drives both. The phone could not: it had
 * no way to ask for a code and no way to hand one in, so a phone-number
 * account was an account the phone could not sign into at all.
 *
 * Four things the service is careful about:
 *
 *  - **The identifier is the key.** The backend stores the code under the
 *    identifier exactly as it was typed (trimmed) — it does not normalise
 *    punctuation or country codes. So the phone does not invent a
 *    normalisation of its own either: a number that is "the same" to a
 *    human but a different string to the server would simply never find
 *    its code.
 *  - **Phone or email, and the server decides.** The client sends one
 *    `identifier` field; the server classifies it and answers with the
 *    channel it used. The phone never second-guesses that.
 *  - **A challenge is not a session.** An account with two-factor
 *    authentication enabled gets `{ requiresTwoFactor: true, challengeId }`
 *    instead of a session; handing that to the session store would sign the
 *    user in without the second factor.
 *  - **Nothing secret is logged.** The code never reaches the console.
 */
export class OtpService {
  /**
   * Ask the server to send a code.
   *
   * The identifier is a phone number **or** an email address.
   *
   * The route is unauthenticated and rate-limited by the server; the client
   * only reports what it says.
   */
  static async requestCode(identifier: string): Promise<OtpRequestResult> {
    const value = typeof identifier === 'string' ? identifier.trim() : '';
    if (!value) {
      throw new ApiError(
        'Enter your phone number or email address',
        undefined,
        OTP_ERROR_CODES.invalidIdentifier,
      );
    }

    const response = await api.call<Partial<OtpRequestResult>>(
      'POST',
      '/auth/request-otp',
      { identifier: value },
      false,
    );

    if (!response || typeof response.identifier !== 'string' || !response.identifier) {
      throw new ApiError(
        'The server did not confirm that a code was sent',
        undefined,
        OTP_ERROR_CODES.responseInvalid,
      );
    }

    return {
      identifier: response.identifier,
      channel: response.channel === 'email' ? 'email' : 'sms',
      phoneNumber: typeof response.phoneNumber === 'string' ? response.phoneNumber : undefined,
      email: typeof response.email === 'string' ? response.email : undefined,
      expiresInSeconds:
        typeof response.expiresInSeconds === 'number' && Number.isFinite(response.expiresInSeconds)
          ? response.expiresInSeconds
          : 300,
      resendAfterSeconds:
        typeof response.resendAfterSeconds === 'number' &&
        Number.isFinite(response.resendAfterSeconds)
          ? response.resendAfterSeconds
          : 30,
      devCode: typeof response.devCode === 'string' ? response.devCode : null,
    };
  }

  /**
   * Hand the code in.
   *
   * The answer is either a session or a second-factor challenge; the caller
   * gets both, told apart.
   */
  static async verifyCode(
    identifier: string,
    otp: string,
  ): Promise<OtpVerificationOutcome> {
    const value = typeof identifier === 'string' ? identifier.trim() : '';
    if (!value) {
      throw new ApiError(
        'Enter your phone number or email address',
        undefined,
        OTP_ERROR_CODES.invalidIdentifier,
      );
    }

    const code = normaliseCode(otp);
    if (!CODE_PATTERN.test(code)) {
      throw new ApiError(
        'Enter the 6-digit code',
        undefined,
        OTP_ERROR_CODES.invalidCode,
      );
    }

    const response = await api.call<unknown>(
      'POST',
      '/auth/verify-otp',
      { identifier: value, otp: code },
      false,
    );

    if (OtpService.isChallenge(response)) {
      return { kind: 'challenge', challenge: response };
    }

    const session = response as Partial<LoginSession> | null;
    if (!session || !session.user || !session.token) {
      throw new ApiError(
        'The server did not return a session',
        undefined,
        OTP_ERROR_CODES.responseInvalid,
      );
    }

    return { kind: 'session', session: session as LoginSession };
  }

  /**
   * Is this answer a challenge rather than a session?
   */
  static isChallenge(value: unknown): value is TwoFactorChallenge {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Partial<TwoFactorChallenge>;
    return (
      candidate.requiresTwoFactor === true &&
      typeof candidate.challengeId === 'string' &&
      candidate.challengeId.length > 0
    );
  }
}

export default OtpService;
