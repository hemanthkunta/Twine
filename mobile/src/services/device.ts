import api, { ApiError } from './api';
import { bytesToHex } from './crypto';
import { randomBytes } from './cryptoPolyfill';
import { DeviceRecord, SignalStore } from './signalStore';

const DEVICE_NAME = 'Mobile';

/**
 * This installation's identity.
 *
 * Two identifiers are involved:
 *  - `wsDeviceId` — a stable, persisted string sent in the WebSocket
 *    handshake so the server can tell this installation apart from the
 *    browser client and from other phones.
 *  - `e2eeDeviceId` — the numeric Signal device id the pre-key bundle is
 *    published under. The server owns allocation; the client only remembers
 *    the result so a returning installation gets the same id and therefore
 *    keeps the key material its peers already trust.
 *
 * The install id is the stable token that identifies this installation to the
 * server. It is persisted in SecureStore and is independent of the signed-in
 * account, so one phone can hold several accounts without sharing a Signal
 * address.
 */
export class DeviceService {
  /** Device ids resolved during this app session. */
  private static resolved = new Map<string, number>();

  /** In-flight registrations, so concurrent callers share one request. */
  private static pending = new Map<string, Promise<number>>();

  /** Used only when SecureStore is temporarily unavailable. */
  private static installIdFallback: string | null = null;

  /**
   * The install id this session must use, even if SecureStore still holds the
   * previous one.
   *
   * A revoked device cannot be re-enabled, so the installation has to come
   * back as a new one. The override makes sure every later call agrees with
   * the id the server has just accepted, even when the write to SecureStore
   * did not land.
   */
  private static installIdOverride: string | null = null;

  /** The persisted device record, created on first use. */
  static async getDeviceRecord(userId: string): Promise<DeviceRecord> {
    const existing = await SignalStore.getDeviceRecord(userId);
    if (existing?.wsDeviceId) {
      return existing;
    }
    const record: DeviceRecord = {
      wsDeviceId: `mobile_${bytesToHex(randomBytes(8))}`,
      e2eeDeviceId: 0,
    };
    await SignalStore.putDeviceRecord(userId, record);
    return record;
  }

  /** A stable token for this physical app installation. */
  static async getInstallId(): Promise<string> {
    if (DeviceService.installIdOverride) return DeviceService.installIdOverride;
    const existing = await SignalStore.getInstallId();
    if (existing) return existing;
    if (DeviceService.installIdFallback) return DeviceService.installIdFallback;

    const created = `mobile_${bytesToHex(randomBytes(16))}`;
    await SignalStore.putInstallId(created);
    DeviceService.installIdFallback = created;
    return created;
  }

  /**
   * Forget the installation identity.
   *
   * A revoked device cannot be re-enabled. The installation therefore comes
   * back as a new one, with a fresh id and its own key material.
   */
  static async rotateInstallId(): Promise<string> {
    const created = `mobile_${bytesToHex(randomBytes(16))}`;
    await SignalStore.putInstallId(created);
    DeviceService.installIdFallback = created;
    DeviceService.installIdOverride = created;
    return created;
  }

  /** Drop the session-wide resolution (logout / account switch). */
  static reset(): void {
    DeviceService.resolved.clear();
  }

  /**
   * The device id this installation resolved for `userId`, if it is known.
   *
   * The server is the authority, so this is only set once the id has been
   * confirmed by the server. It is the id every part of the client has to
   * use: the Signal address, the pre-key bundle and the envelope lookup are
   * all keyed by it, and a stale id (the default of 0, or the id of a
   * previously signed-in account) makes a message look like it was sealed
   * for somebody else.
   */
  static getResolvedDeviceId(userId: string): number | undefined {
    return DeviceService.resolved.get(userId);
  }

  /**
   * Resolve and register the Signal device id of this installation.
   *
   * The server owns allocation. The cached id is sent as a hint so the server
   * can return the same id to a returning installation; a conflict means that
   * hint now belongs to another installation and is discarded.
   */
  static async ensureE2eeDeviceId(userId: string): Promise<number> {
    const known = DeviceService.resolved.get(userId);
    if (known) return known;

    const pending = DeviceService.pending.get(userId);
    if (pending) return pending;

    const run = DeviceService.registerDevice(userId)
      .then((deviceId) => {
        DeviceService.resolved.set(userId, deviceId);
        return deviceId;
      })
      .finally(() => {
        DeviceService.pending.delete(userId);
      });
    DeviceService.pending.set(userId, run);
    return run;
  }

  private static async registerDevice(userId: string): Promise<number> {
    const record = await DeviceService.getDeviceRecord(userId);
    const installId = await DeviceService.getInstallId();
    const cachedId = record.e2eeDeviceId > 0 ? record.e2eeDeviceId : undefined;

    try {
      const deviceId = await DeviceService.register(cachedId, installId);
      await SignalStore.putDeviceRecord(userId, { ...record, e2eeDeviceId: deviceId });
      return deviceId;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;

      if (err.status === 409) {
        // The cached id belongs to another installation now. Drop it and let
        // the server allocate a fresh id for this install token.
        await SignalStore.putDeviceRecord(userId, { ...record, e2eeDeviceId: 0 });
        const deviceId = await DeviceService.register(undefined, installId);
        await SignalStore.putDeviceRecord(userId, { ...record, e2eeDeviceId: deviceId });
        return deviceId;
      }

      if (err.status === 403 && err.code === 'DEVICE_REVOKED') {
        // A revoked device stays revoked. Come back as a new installation so
        // it receives a fresh id and fresh Signal key material.
        await SignalStore.putDeviceRecord(userId, { ...record, e2eeDeviceId: 0 });
        const newInstallId = await DeviceService.rotateInstallId();
        const deviceId = await DeviceService.register(undefined, newInstallId);
        await SignalStore.putDeviceRecord(userId, { ...record, e2eeDeviceId: deviceId });
        return deviceId;
      }

      throw err;
    }
  }

  private static async register(
    deviceId: number | undefined,
    installId: string,
  ): Promise<number> {
    const response = await api.registerDevice(deviceId, DEVICE_NAME, undefined, installId);
    const assignedId = response?.device?.deviceId;
    if (!Number.isInteger(assignedId) || assignedId <= 0) {
      throw new Error('Server did not return a valid Signal device id');
    }
    return assignedId;
  }
}

export default DeviceService;
