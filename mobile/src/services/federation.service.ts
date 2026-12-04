import api, { ApiError } from './api';
import type { FederationStatus } from '../types';

/**
 * The federation bridge's status.
 *
 * The backend reports what is actually there: there is **no** Matrix
 * homeserver configured, no XMPP gateway is reachable and no event has ever
 * been relayed. The route answers the truth — `enabled: false`,
 * `federationConnected: false`, `null` for the homeserver, the room alias and
 * the gateway, `0` relayed events, `null` for the last sync — plus a `note`
 * that says why.
 *
 * The phone shows that answer. It does not paint a "CONNECTED" badge over an
 * unconfigured bridge, and it does not fill a `null` with a placeholder: a
 * missing homeserver reads as **"Not configured"**, not as an empty server
 * and not as a failure.
 *
 * The route needs a valid token, so the call goes through the public
 * `ApiService.call` seam like every other phone feature.
 */
export const FEDERATION_ERROR_CODES = {
  /** The server's answer was not the shape the route promises. */
  RESPONSE_INVALID: 'FEDERATION_STATUS_RESPONSE_INVALID',
} as const;

/** A boolean the server sent — a real boolean, not a truthy string. */
function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

/** A number the server sent — finite, not a string, not `NaN`. */
function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A nullable string — `null` means "the server has no value for this". */
function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

export class FederationService {
  /**
   * The bridge status, exactly as the server reports it.
   *
   * A `2xx` answer that does not carry the status is a **failure**, not an
   * unconfigured bridge: the phone must not show "NOT CONFIGURED" because the
   * server answered something else entirely.
   */
  static async getStatus(): Promise<FederationStatus> {
    const response = await api.call<Partial<FederationStatus>>(
      'GET',
      '/federation/status',
    );

    const valid =
      !!response &&
      isBoolean(response.enabled) &&
      isBoolean(response.federationConnected) &&
      isNullableString(response.homeserver) &&
      isNullableString(response.roomAlias) &&
      isNullableString(response.xmppBridge) &&
      isNumber(response.syncedEventsCount) &&
      isNullableString(response.lastSyncTime) &&
      Array.isArray(response.supportedProtocols) &&
      response.supportedProtocols.every(
        (protocol) => typeof protocol === 'string',
      ) &&
      (response.note === undefined || typeof response.note === 'string');

    if (!valid) {
      throw new ApiError(
        'The server did not return the federation status',
        undefined,
        FEDERATION_ERROR_CODES.RESPONSE_INVALID,
      );
    }

    return {
      enabled: response.enabled as boolean,
      homeserver: response.homeserver ?? null,
      roomAlias: response.roomAlias ?? null,
      xmppBridge: response.xmppBridge ?? null,
      federationConnected: response.federationConnected as boolean,
      syncedEventsCount: response.syncedEventsCount as number,
      lastSyncTime: response.lastSyncTime ?? null,
      supportedProtocols: response.supportedProtocols as string[],
      note: response.note,
    };
  }
}

export default FederationService;
