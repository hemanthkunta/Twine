import api, { ApiError } from './api';
import type { User } from '../types';

/**
 * The machine-readable codes the profile service raises.
 *
 *  - `PROFILE_INVALID_DISPLAY_NAME` — the display name is empty.
 *  - `PROFILE_INVALID_USERNAME` — the username does not match the rule the
 *    app enforces (see {@link USERNAME_RULE}).
 *  - `PROFILE_USERNAME_TAKEN` — the server refused the username because
 *    another account already has it.
 *  - `PROFILE_BIO_TOO_LONG` — the bio is longer than {@link MAX_BIO_LENGTH}.
 *  - `PROFILE_NOTHING_TO_SAVE` — nothing the user typed differs from the
 *    profile they already have.
 *  - `PROFILE_RESPONSE_INVALID` — a 2xx answer that did not carry a user.
 */
export const PROFILE_ERROR_CODES = {
  invalidDisplayName: 'PROFILE_INVALID_DISPLAY_NAME',
  invalidUsername: 'PROFILE_INVALID_USERNAME',
  usernameTaken: 'PROFILE_USERNAME_TAKEN',
  bioTooLong: 'PROFILE_BIO_TOO_LONG',
  nothingToSave: 'PROFILE_NOTHING_TO_SAVE',
  responseInvalid: 'PROFILE_RESPONSE_INVALID',
} as const;

/** The longest bio the app accepts. */
export const MAX_BIO_LENGTH = 200;

/** The longest display name the app accepts. */
export const MAX_DISPLAY_NAME_LENGTH = 64;

/**
 * The username rule the app enforces.
 *
 * The server enforces **uniqueness** (case-insensitively) and lowercases what
 * it stores. The format is the app's own rule, so the user gets an answer
 * before the request leaves the device:
 *
 *  - 3–32 characters,
 *  - letters, digits, `.`, `_` and `-`,
 *  - no spaces.
 *
 * The rule is only applied when the username is **changed** — a profile that
 * already carries a username outside the rule can still edit its bio and its
 * display name.
 */
export const USERNAME_RULE = /^[a-z0-9._-]{3,32}$/;

/** What the user typed, before it is normalised. */
export interface ProfileDraft {
  displayName?: string;
  username?: string;
  bio?: string;
  /** The URL of a fresh avatar upload — the server checks the ownership. */
  avatarUrl?: string;
}

/** A field the app refused to send, with the reason. */
export interface ProfileFieldError {
  field: 'displayName' | 'username' | 'bio';
  message: string;
}

/**
 * The profile service — the phone's side of `PUT /users/profile`.
 *
 * The server accepts four fields (`displayName`, `username`, `bio`,
 * `avatarUrl`), stores the username lowercased and refuses a username that
 * another account already has. The app adds the two checks the server does
 * not: a format rule and a length rule, so a typo is caught before the
 * request is made.
 */
export class ProfileService {
  /**
   * Check a draft against the app's rules.
   *
   * The result is a list, not a single error, so the sheet can mark every
   * offending field at once.
   */
  static validate(draft: ProfileDraft, current?: Partial<User> | null): ProfileFieldError[] {
    const errors: ProfileFieldError[] = [];

    if (draft.displayName !== undefined) {
      const displayName = draft.displayName.trim();
      if (!displayName) {
        errors.push({ field: 'displayName', message: 'Display name cannot be empty' });
      } else if (displayName.length > MAX_DISPLAY_NAME_LENGTH) {
        errors.push({
          field: 'displayName',
          message: `Display name cannot be longer than ${MAX_DISPLAY_NAME_LENGTH} characters`,
        });
      }
    }

    if (draft.username !== undefined) {
      const username = draft.username.trim().toLowerCase();
      // The rule only applies when the username actually changes, so an
      // existing profile that does not match it stays editable.
      const unchanged = current?.username?.toLowerCase() === username;
      if (!unchanged && !USERNAME_RULE.test(username)) {
        errors.push({
          field: 'username',
          message:
            'Username must be 3–32 characters and may only contain letters, digits, dots, underscores and hyphens',
        });
      }
    }

    if (draft.bio !== undefined && draft.bio.length > MAX_BIO_LENGTH) {
      errors.push({
        field: 'bio',
        message: `Bio cannot be longer than ${MAX_BIO_LENGTH} characters`,
      });
    }

    return errors;
  }

  /**
   * The request body for a draft.
   *
   * Only the fields the user actually changed are sent, so a save that
   * touches nothing does not overwrite a field the server owns (the
   * avatar's upload ownership is checked server-side).
   */
  static buildBody(draft: ProfileDraft, current?: Partial<User> | null): ProfileDraft {
    const body: ProfileDraft = {};

    if (draft.displayName !== undefined) {
      const displayName = draft.displayName.trim();
      if (current?.display_name !== displayName) body.displayName = displayName;
    }

    if (draft.username !== undefined) {
      const username = draft.username.trim().toLowerCase();
      if (current?.username?.toLowerCase() !== username) body.username = username;
    }

    if (draft.bio !== undefined) {
      const bio = draft.bio;
      if ((current?.bio ?? '') !== bio) body.bio = bio;
    }

    if (draft.avatarUrl !== undefined) {
      // The avatar is the one field the server checks for ownership, so it
      // is passed through untouched.
      if (current?.avatar_url !== draft.avatarUrl) body.avatarUrl = draft.avatarUrl;
    }

    return body;
  }

  /**
   * Save a draft.
   *
   * The server answers `{ user }`; anything else is a failure — a 2xx that
   * did not carry the updated profile is never reported as a successful
   * save.
   */
  static async save(draft: ProfileDraft, current?: Partial<User> | null): Promise<User> {
    const errors = ProfileService.validate(draft, current);
    if (errors.length > 0) {
      const first = errors[0];
      throw new ApiError(first.message, undefined, PROFILE_ERROR_CODES[first.field === 'displayName'
        ? 'invalidDisplayName'
        : first.field === 'username'
          ? 'invalidUsername'
          : 'bioTooLong']);
    }

    const body = ProfileService.buildBody(draft, current);
    if (Object.keys(body).length === 0) {
      throw new ApiError(
        'Nothing to save — the profile is already like this',
        undefined,
        PROFILE_ERROR_CODES.nothingToSave,
      );
    }

    const response = await api.call<{ user?: unknown }>('PUT', '/users/profile', body);
    const user = response?.user as User | undefined;
    if (!user || !user.id) {
      throw new ApiError(
        'The server did not return the updated profile',
        undefined,
        PROFILE_ERROR_CODES.responseInvalid,
      );
    }
    return user;
  }
}

export default ProfileService;
