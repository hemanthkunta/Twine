import * as SecureStore from 'expo-secure-store';

export const pendingSendKey = 'twine.pendingSends.v1';
import { User } from '../types';

/**
 * The signed-in session, kept in the platform keystore.
 *
 * The access token is short-lived, so the session also holds the refresh
 * token — that is what lets the app renew itself after the access token
 * expires, and what lets it come back after the OS killed it.
 *
 * Without this, an app restart left the UI showing a signed-in user while
 * every request went out unauthenticated ("missing or malformed
 * Authorization header"): the React state survived, the token did not.
 */
const SESSION_KEY = 'session.v1';

export interface StoredSession {
  user: User;
  token: string;
  refreshToken?: string | null;
}

export class SessionService {
  /**
   * Remember the session so the next launch can resume it.
   *
   * Returns `false` when the keystore refused the write. The server rotates
   * the refresh token on every renewal, so a failed write of a *renewed*
   * session leaves the keystore holding a token the server has already
   * revoked — the next launch ends the session with "Invalid or revoked
   * refresh token". The caller has to know that, so the failure is reported
   * instead of only being logged.
   */
  static async save(session: StoredSession): Promise<boolean> {
    try {
      await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
      return true;
    } catch (err) {
      // A keystore that refuses the write must not break the sign-in; the
      // session simply does not survive a restart.
      console.warn('Could not persist the session:', err);
      return false;
    }
  }

  /** The remembered session, or null when there is none (or it is broken). */
  static async load(): Promise<StoredSession | null> {
    try {
      const raw = await SecureStore.getItemAsync(SESSION_KEY);
      if (!raw) return null;

      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      if (typeof parsed.user?.id !== 'string' || !parsed.user.id.trim() ||
          typeof parsed.token !== 'string' || !parsed.token.trim()) return null;

      return {
        user: parsed.user as User,
        token: parsed.token,
        refreshToken:
          typeof parsed.refreshToken === 'string' && parsed.refreshToken.trim() ? parsed.refreshToken : null,
      };
    } catch (err) {
      console.warn('Could not read the stored session:', err);
      return null;
    }
  }

  /** Forget the session (sign-out, or a session the server refused). */
  static async clear(): Promise<void> {
    try {
      SecureStore.setItem(pendingSendKey, '');
    } catch {
      // Continue removing the session even when send recovery is unavailable.
    }
    try {
      await SecureStore.deleteItemAsync(SESSION_KEY);
    } catch (err) {
      console.warn('Could not clear the stored session:', err);
    }
  }
}
