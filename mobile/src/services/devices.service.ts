import api, { ApiError } from './api';
import { DeviceService } from './device';

/**
 * The machine-readable codes this service raises.
 *
 * They exist so the UI can tell the refusals apart:
 *
 *  - `DEVICE_SELF_REVOKE` — the user asked to revoke the device the phone is
 *    running on. The server has no guard for this, so the client refuses it
 *    before the request leaves the device.
 *  - `DEVICE_RESPONSE_INVALID` — a 2xx answer that carried no device list (or
 *    no `success` where one was required).
 *  - `DEVICE_INVALID_ID` — a device id that is not a positive whole number.
 */
export const DEVICE_ERROR_CODES = {
  selfRevoke: 'DEVICE_SELF_REVOKE',
  responseInvalid: 'DEVICE_RESPONSE_INVALID',
  invalidId: 'DEVICE_INVALID_ID',
} as const;

/** The label of a device whose name the server did not send. */
export const DEVICE_LABEL_UNKNOWN = 'unknown';

/**
 * A linked device, as the sheet needs it.
 *
 * The server's `DeviceInfo` carries the public key and the install id as
 * well. Neither belongs in a settings list — the key is a secret-adjacent
 * value and the install id is an internal token — so the summary keeps only
 * what a person can act on.
 */
export interface DeviceSummary {
  /** The numeric Signal device id the server allocated. */
  deviceId: number;
  /** The name the device registered under (`Mobile`, a browser's name, …). */
  deviceName: string | null;
  /** When the device was linked. */
  createdAt: string;
  /** When the device was last seen, or `null` when it never was. */
  lastSeenAt: string | null;
  /** Whether the device has been revoked. */
  isRevoked: boolean;
  /** Whether this is the installation the phone is running on. */
  isCurrent: boolean;
}

/** The device row as the server sends it (`toDeviceInfo` in the backend). */
interface DeviceInfoWire {
  deviceId?: unknown;
  deviceName?: unknown;
  createdAt?: unknown;
  lastSeenAt?: unknown;
  isRevoked?: unknown;
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * A date the server sent as a human label.
 *
 * The server stores its timestamps as `YYYY-MM-DD HH:MM:SS` in UTC (or as an
 * ISO string for some rows), so the *date part* is read straight out of the
 * text. Parsing the whole value with `new Date(...)` would interpret a
 * space-separated UTC timestamp as local time on some engines and shift the
 * day by one — and a settings screen that says the wrong day is worse than
 * one that says nothing.
 */
export function formatDeviceDate(value: string | null | undefined): string {
  if (typeof value !== 'string') return DEVICE_LABEL_UNKNOWN;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return DEVICE_LABEL_UNKNOWN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return DEVICE_LABEL_UNKNOWN;
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/**
 * The label a device row is shown under.
 *
 * The current device says so outright; every other device is named after
 * what it registered under and the day it was linked. A field the server did
 * not send is called "unknown" — it is never guessed at.
 */
export function describeDevice(device: DeviceSummary): string {
  if (device.isCurrent) return 'This device';
  const name =
    typeof device.deviceName === 'string' && device.deviceName.trim()
      ? device.deviceName.trim()
      : DEVICE_LABEL_UNKNOWN;
  return `${name} · ${formatDeviceDate(device.createdAt)}`;
}

/**
 * The linked devices of the signed-in account.
 *
 * The service goes through `ApiService.call`, so every request carries the
 * access token, is renewed once when the server answers `419`, and every
 * failure arrives as an `ApiError` carrying the server's status, its message
 * and its machine-readable code.
 *
 * Two things it deliberately does *not* do:
 *
 *  - It does not pretend the server forbids revoking the current device. The
 *    backend has no such guard (`DELETE /devices/:deviceId` revokes whatever
 *    id it is given), so the *client* refuses it: a revoked device cannot
 *    decrypt anything any more, and the phone would be locked out of its own
 *    conversation. The user signs out on that device instead.
 *  - It does not fabricate the current device. When the installation's own
 *    device id cannot be resolved, no device is labelled "This device"
 *    rather than one of them being labelled wrongly.
 */
export class DevicesService {
  /**
   * The linked devices.
   *
   * The current installation is marked by comparing the server's device id
   * with the Signal device id this phone resolved for the signed-in account.
   */
  static async list(): Promise<DeviceSummary[]> {
    const response = await api.call<{ devices?: DeviceInfoWire[] }>('GET', '/devices');

    const rows = Array.isArray(response?.devices) ? response.devices : null;
    if (!rows) {
      // A 2xx without a device list is not a device list.
      throw new ApiError(
        'The server did not return the linked devices',
        undefined,
        DEVICE_ERROR_CODES.responseInvalid,
      );
    }

    const ownDeviceId = await DevicesService.resolveOwnDeviceId();

    const devices: DeviceSummary[] = [];
    for (const row of rows) {
      const deviceId = typeof row?.deviceId === 'number' ? row.deviceId : Number.NaN;
      if (!Number.isInteger(deviceId) || deviceId <= 0) continue; // not a device id
      devices.push({
        deviceId,
        deviceName: typeof row.deviceName === 'string' ? row.deviceName : null,
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
        lastSeenAt: typeof row.lastSeenAt === 'string' ? row.lastSeenAt : null,
        isRevoked: row.isRevoked === true,
        isCurrent: ownDeviceId !== null && deviceId === ownDeviceId,
      });
    }
    return devices;
  }

  /**
   * Revoke a linked device.
   *
   * Revoking a device destroys its pre-key bundle: the device can no longer
   * decrypt new messages, and its holder has to sign in again and publish
   * fresh key material.
   */
  static async revoke(deviceId: number): Promise<void> {
    if (typeof deviceId !== 'number' || !Number.isInteger(deviceId) || deviceId <= 0) {
      throw new ApiError(
        'That is not a device id',
        undefined,
        DEVICE_ERROR_CODES.invalidId,
      );
    }

    const ownDeviceId = await DevicesService.resolveOwnDeviceId();
    if (ownDeviceId !== null && deviceId === ownDeviceId) {
      // The backend would happily revoke this device — and the phone would
      // lose the ability to decrypt anything, including its own history.
      throw new ApiError(
        'You cannot revoke this device — sign out on it instead',
        undefined,
        DEVICE_ERROR_CODES.selfRevoke,
      );
    }

    const response = await api.call<{ success?: boolean }>(
      'DELETE',
      `/devices/${encodeURIComponent(String(deviceId))}`,
    );

    if (!response?.success) {
      throw new ApiError(
        'The server did not revoke the device',
        undefined,
        DEVICE_ERROR_CODES.responseInvalid,
      );
    }
  }

  /**
   * The Signal device id of this installation, or `null` when it is unknown.
   *
   * The id the server confirmed for the account is the one that counts; a
   * cached id that belongs to another installation would mark the wrong
   * device as "this one". When nothing is known, the device registry is
   * asked once — and a failure there is *not* fatal: the list is still worth
   * showing, it just cannot say which entry is the current one.
   */
  private static async resolveOwnDeviceId(): Promise<number | null> {
    let userId: string | undefined;
    try {
      const me = await api.getMe();
      userId = me?.user?.id;
    } catch {
      userId = undefined;
    }
    if (!userId) return null;

    const resolved = DeviceService.getResolvedDeviceId(userId);
    if (resolved && resolved > 0) return resolved;

    try {
      const confirmed = await DeviceService.ensureE2eeDeviceId(userId);
      return Number.isInteger(confirmed) && confirmed > 0 ? confirmed : null;
    } catch {
      return null;
    }
  }
}

export default DevicesService;
