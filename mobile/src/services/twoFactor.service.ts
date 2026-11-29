import api, { ApiError } from './api';
import type { LoginSession, TwoFactorChallenge } from '../types';

/**
 * The machine-readable codes this service raises.
 *
 * They exist so the UI can tell its own refusals apart from the server's:
 *
 *  - `TWO_FACTOR_INVALID_TOKEN` — the code the user typed is not even a
 *    plausible second factor (a TOTP is six digits, a backup code is eight
 *    letters or digits). Nothing was sent.
 *  - `TWO_FACTOR_RESPONSE_INVALID` — a 2xx answer that carried nothing the
 *    client can use (no secret, no session, no codes).
 */
export const TWO_FACTOR_ERROR_CODES = {
  invalidToken: 'TWO_FACTOR_INVALID_TOKEN',
  responseInvalid: 'TWO_FACTOR_RESPONSE_INVALID',
} as const;

/** How the backend reports the account's second-factor state. */
export interface TwoFactorStatus {
  /** 2FA is active: the next sign-in asks for a second factor. */
  enabled: boolean;
  /** When it was activated. */
  enabledAt: string | null;
  /**
   * How many unused backup codes are left.
   *
   * `null` means the server did not say — not "none left". A client that
   * turns an unknown number into a zero tells the user their backup codes
   * are gone when it simply does not know.
   */
  backupCodesRemaining: number | null;
  /** A setup was started but never confirmed: 2FA is **not** active. */
  pending: boolean;
}

/** The material of a started setup. */
export interface TwoFactorSetup {
  /** The base32 secret the authenticator app is seeded with. */
  secret: string;
  /** The `otpauth://` URI — what the QR code encodes. */
  qrCodeUri: string;
  /** The QR code as a PNG data URL, ready for an `<Image>`. */
  qrCodeDataUrl: string;
}

/** The answer to a setup-confirmation attempt. */
export interface TwoFactorVerifyResult {
  /** Did the server accept the code? */
  valid: boolean;
  /** Did this confirmation switch 2FA on? */
  activated: boolean;
}

/** A TOTP is six digits. */
const TOTP_PATTERN = /^\d{6}$/;
/** A backup code is eight letters or digits. */
const BACKUP_CODE_PATTERN = /^[A-Z0-9]{8}$/;

/**
 * The code the user typed, cleaned up.
 *
 * A TOTP is six digits — people type it with a space ("123 456") or from a
 * keyboard that adds one. A backup code is eight letters or digits; people
 * copy it with the dash the list is printed with, and in lower case.
 *
 * The two are told apart by their shape, not by a flag the user has to
 * remember to set.
 */
export function normaliseToken(raw: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  const withoutSpaces = value.replace(/\s+/g, '');
  if (TOTP_PATTERN.test(withoutSpaces)) return withoutSpaces;
  return withoutSpaces.replace(/-/g, '').toUpperCase();
}

/** Is this a plausible authenticator code? */
export function isTotpToken(token: string): boolean {
  return TOTP_PATTERN.test(normaliseToken(token));
}

/** Is this a plausible backup code? */
export function isBackupCode(token: string): boolean {
  return BACKUP_CODE_PATTERN.test(normaliseToken(token));
}

/**
 * The backup codes as one block of text.
 *
 * One code per line: that is the shape a password manager wants, and it is
 * what the copy button puts on the clipboard.
 */
export function formatBackupCodes(codes: string[]): string {
  if (!Array.isArray(codes)) return '';
  return codes.filter((code) => typeof code === 'string' && code.length > 0).join('\n');
}

/**
 * TwoFactorService — the mobile client's side of the backend's 2FA routes.
 *
 * The backend has had a complete TOTP + backup-code second factor for a
 * while (`backend/src/test/2fa_flow.test.ts`). The phone could not set it up,
 * could not show a sign-in challenge and could not turn it off — an account
 * with 2FA enabled was an account the phone could not sign into at all.
 *
 * Three things the service is careful about:
 *
 *  - **A wrong code during setup is not an exception.** The server answers
 *    `200 { valid: false }` for a code it does not accept; that is a normal
 *    answer, not a failure. Throwing on it would make "your code is wrong"
 *    look like "the server is broken".
 *  - **A 2xx without the value the caller needs is a failure.** A setup
 *    without a secret, a challenge without a session, a request for backup
 *    codes that came back empty: none of them is a success.
 *  - **Nothing secret is logged.** The TOTP secret, the codes and the backup
 *    codes never reach the console — they are the account's second factor.
 */
export class TwoFactorService {
  /**
   * The account's second-factor state.
   */
  static async status(): Promise<TwoFactorStatus> {
    const response = await api.call<Partial<TwoFactorStatus>>('GET', '/auth/2fa/status');

    if (!response || typeof response.enabled !== 'boolean') {
      throw new ApiError(
        'The server did not report the two-factor status',
        undefined,
        TWO_FACTOR_ERROR_CODES.responseInvalid,
      );
    }

    return {
      enabled: response.enabled,
      enabledAt: typeof response.enabledAt === 'string' ? response.enabledAt : null,
      backupCodesRemaining:
        typeof response.backupCodesRemaining === 'number' &&
        Number.isFinite(response.backupCodesRemaining)
          ? response.backupCodesRemaining
          : null,
      pending: Boolean(response.pending),
    };
  }

  /**
   * Start a setup.
   *
   * The secret is stored **pending**: 2FA is not active until a code is
   * confirmed, so a half-finished setup cannot lock anybody out.
   *
   * The backup codes are *not* returned here — the server does not hand them
   * out at this point. They are fetched (and the old ones replaced) through
   * `regenerateBackupCodes` once 2FA is active.
   */
  static async enable(): Promise<TwoFactorSetup> {
    const response = await api.call<Partial<TwoFactorSetup>>('POST', '/auth/2fa/enable');

    if (!response || typeof response.secret !== 'string' || response.secret.length === 0) {
      throw new ApiError(
        'The server did not return a setup key',
        undefined,
        TWO_FACTOR_ERROR_CODES.responseInvalid,
      );
    }

    return {
      secret: response.secret,
      qrCodeUri: typeof response.qrCodeUri === 'string' ? response.qrCodeUri : '',
      qrCodeDataUrl:
        typeof response.qrCodeDataUrl === 'string' ? response.qrCodeDataUrl : '',
    };
  }

  /**
   * Confirm a setup with a code.
   *
   * A code the server does not accept resolves with `{ valid: false }` — it
   * is not an error. Only a transport failure (or a 400 for a missing token)
   * throws.
   */
  static async verifySetup(token: string): Promise<TwoFactorVerifyResult> {
    const value = normaliseToken(token);
    if (!value) {
      throw new ApiError(
        'Enter the code from your authenticator app',
        undefined,
        TWO_FACTOR_ERROR_CODES.invalidToken,
      );
    }

    const response = await api.call<Partial<TwoFactorVerifyResult>>(
      'POST',
      '/auth/2fa/verify',
      { token: value },
    );

    if (!response || typeof response.valid !== 'boolean') {
      throw new ApiError(
        'The server did not answer the verification',
        undefined,
        TWO_FACTOR_ERROR_CODES.responseInvalid,
      );
    }

    return {
      valid: response.valid,
      activated: Boolean(response.activated),
    };
  }

  /**
   * Turn 2FA off.
   *
   * The server wants a valid authenticator code **or** an unused backup
   * code: turning the second factor off must not be easier than turning it on.
   */
  static async disable(token: string): Promise<boolean> {
    const value = normaliseToken(token);
    if (!value) {
      throw new ApiError(
        'Enter a 6-digit code or one of your backup codes',
        undefined,
        TWO_FACTOR_ERROR_CODES.invalidToken,
      );
    }

    const response = await api.call<{ success?: boolean }>('POST', '/auth/2fa/disable', {
      token: value,
    });

    if (!response?.success) {
      throw new ApiError(
        'The server did not disable two-factor authentication',
        undefined,
        TWO_FACTOR_ERROR_CODES.responseInvalid,
      );
    }
    return true;
  }

  /**
   * Generate a fresh set of backup codes.
   *
   * This **replaces** the previous codes: the old ones stop working. The UI
   * has to say so before the user does it, because the codes it replaces are
   * the ones that let them back in if they lose their authenticator.
   */
  static async regenerateBackupCodes(token: string): Promise<string[]> {
    const value = normaliseToken(token);
    if (!value) {
      throw new ApiError(
        'Enter the 6-digit code from your authenticator app',
        undefined,
        TWO_FACTOR_ERROR_CODES.invalidToken,
      );
    }

    const response = await api.call<{ backupCodes?: string[] }>(
      'POST',
      '/auth/2fa/backup-codes',
      { token: value },
    );

    const codes = response?.backupCodes;
    if (!Array.isArray(codes) || codes.length === 0) {
      throw new ApiError(
        'The server did not return backup codes',
        undefined,
        TWO_FACTOR_ERROR_CODES.responseInvalid,
      );
    }
    return codes.filter((code): code is string => typeof code === 'string');
  }

  /**
   * Finish a sign-in challenge.
   *
   * The challenge is short-lived (five minutes) and allows five attempts.
   * When it is over the server says so, and the user has to sign in again —
   * the modal offers that through `onRestart`.
   */
  static async completeChallenge(
    challengeId: string,
    token: string,
  ): Promise<LoginSession> {
    const id = typeof challengeId === 'string' ? challengeId.trim() : '';
    if (!id) {
      throw new ApiError(
        'The sign-in challenge is missing',
        undefined,
        TWO_FACTOR_ERROR_CODES.responseInvalid,
      );
    }

    const value = normaliseToken(token);
    if (!value) {
      throw new ApiError(
        'Enter the code from your authenticator app',
        undefined,
        TWO_FACTOR_ERROR_CODES.invalidToken,
      );
    }

    // The challenge route is unauthenticated: there is no session to renew.
    const response = await api.call<LoginSession>(
      'POST',
      '/auth/2fa/challenge',
      { challengeId: id, token: value },
      false,
    );

    if (!response || !response.user || !response.token) {
      throw new ApiError(
        'The server did not return a session',
        undefined,
        TWO_FACTOR_ERROR_CODES.responseInvalid,
      );
    }
    return response;
  }

  /**
   * Is this login answer a challenge rather than a session?
   *
   * `POST /auth/login` and `POST /auth/verify-otp` answer **either** a
   * session **or** a challenge, depending on whether the account has 2FA
   * enabled. The shell has to tell the two apart before it tries to store a
   * session that does not exist.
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

export default TwoFactorService;
