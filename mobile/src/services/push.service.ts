import api, { ApiError } from './api';

/**
 * The machine-readable codes this service raises.
 *
 *  - `PUSH_NO_PUBLIC_KEY` — the server has no VAPID key configured, so it
 *    cannot sign a Web Push message. There is nothing for the client to
 *    subscribe *to* yet.
 *  - `PUSH_INVALID_SUBSCRIPTION` — the subscription is missing its endpoint
 *    or its keys, so the request could not succeed.
 *  - `PUSH_INVALID_ENDPOINT` — there is no endpoint to unsubscribe.
 *  - `PUSH_RESPONSE_INVALID` — a 2xx answer that did not confirm the action.
 */
export const PUSH_ERROR_CODES = {
  noPublicKey: 'PUSH_NO_PUBLIC_KEY',
  invalidSubscription: 'PUSH_INVALID_SUBSCRIPTION',
  invalidEndpoint: 'PUSH_INVALID_ENDPOINT',
  responseInvalid: 'PUSH_RESPONSE_INVALID',
} as const;

/** A Web Push subscription, as the browser's `PushManager` produces it. */
export interface PushSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/**
 * What this build can actually do about push notifications.
 *
 * `available` is the only field that decides whether the app may promise
 * push; `reason` and `detail` are what the user is shown.
 */
export interface PushCapability {
  available: boolean;
  reason: string | null;
  detail: string;
}

/**
 * The push notification service — the phone's side of the backend's three
 * push routes.
 *
 * The plumbing is real: the server stores a subscription and signs its Web
 * Push messages with the VAPID key (`backend/src/services/push.service.ts`),
 * and the routes are `GET /push/config`, `POST /push/subscribe` and
 * `DELETE /push/subscribe`.
 *
 * What is **not** real is the delivery on this build, and the service says so
 * instead of pretending:
 *
 *  - `expo-notifications` is not a dependency of this app, so there is no
 *    push SDK to register with the operating system at all, and
 *  - **Expo Go does not deliver remote push notifications on Android**
 *    (SDK 53 and newer), which is the runtime this app is verified on.
 *
 * So `capability()` reports `available: false` by default. The app keeps
 * working while it is open — messages arrive over the WebSocket — but it
 * cannot promise a notification for a message that arrives later.
 */
export class PushService {
  /**
   * The server's push configuration.
   *
   * `publicKey` is `null` when the server has no VAPID key configured. That
   * is a fact about the server, not an error, so it is reported as `null`.
   */
  static async getConfig(): Promise<{ publicKey: string | null }> {
    const response = await api.call<{ publicKey?: unknown }>('GET', '/push/config');
    const key = response?.publicKey;
    return {
      publicKey: typeof key === 'string' && key.length > 0 ? key : null,
    };
  }

  /**
   * The VAPID public key the client needs to create a subscription.
   *
   * A server without a VAPID key cannot sign a push message, so there is
   * nothing to subscribe to. That is reported as a failure with its own
   * code, not as an empty key.
   */
  static async getPublicKey(): Promise<string> {
    const { publicKey } = await PushService.getConfig();
    if (!publicKey) {
      throw new ApiError(
        'The server has no push key configured, so it cannot send push notifications',
        undefined,
        PUSH_ERROR_CODES.noPublicKey,
      );
    }
    return publicKey;
  }

  /**
   * Hand a subscription to the server.
   *
   * The server answers `{ success: true }`; anything else is a failure — a
   * 2xx that did not confirm the subscription must never be reported as a
   * successful registration.
   */
  static async subscribe(subscription: PushSubscription): Promise<void> {
    const endpoint = subscription?.endpoint?.trim();
    const p256dh = subscription?.keys?.p256dh?.trim();
    const auth = subscription?.keys?.auth?.trim();

    if (!endpoint || !p256dh || !auth) {
      throw new ApiError(
        'The push subscription is incomplete',
        undefined,
        PUSH_ERROR_CODES.invalidSubscription,
      );
    }

    const response = await api.call<{ success?: unknown }>(
      'POST',
      '/push/subscribe',
      {
        subscription: {
          endpoint,
          keys: { p256dh, auth },
        },
      },
    );

    if (!response || response.success !== true) {
      throw new ApiError(
        'The server did not confirm the push subscription',
        undefined,
        PUSH_ERROR_CODES.responseInvalid,
      );
    }
  }

  /**
   * Remove a subscription from the server.
   *
   * The endpoint is the subscription's identity — the server matches on it —
   * so an empty endpoint is refused before the request leaves the device.
   */
  static async unsubscribe(endpoint: string): Promise<void> {
    const value = typeof endpoint === 'string' ? endpoint.trim() : '';
    if (!value) {
      throw new ApiError(
        'There is no push subscription to remove',
        undefined,
        PUSH_ERROR_CODES.invalidEndpoint,
      );
    }

    const response = await api.call<{ success?: unknown }>(
      'DELETE',
      '/push/subscribe',
      { endpoint: value },
    );

    if (!response || response.success !== true) {
      throw new ApiError(
        'The server did not confirm the removal of the push subscription',
        undefined,
        PUSH_ERROR_CODES.responseInvalid,
      );
    }
  }

  /**
   * What this build can deliver.
   *
   * The detection is injectable so the behaviour can be tested without a
   * device: a build that ships the push SDK passes
   * `{ nativeModuleAvailable: true }`.
   */
  static capability(
    overrides: { nativeModuleAvailable?: boolean } = {},
  ): PushCapability {
    if (overrides.nativeModuleAvailable === true) {
      return {
        available: true,
        reason: null,
        detail:
          'Push notifications are available in this build. A notification is sent for a message that arrives while the app is closed.',
      };
    }

    return {
      available: false,
      reason: 'Push notifications cannot be delivered in this build.',
      detail:
        'This build has no push notification support (expo-notifications is not part of the app), and Expo Go does not deliver remote push notifications on Android. Messages still arrive while the app is open, because they come over the WebSocket. A custom development build with expo-notifications is needed for background push.',
    };
  }
}

export default PushService;
