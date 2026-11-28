import { ApiService } from './api';

/**
 * The identity of *this* installation.
 *
 * A Signal device is identified by the pair (user, device id): the device id
 * is part of the address that every session, every identity key and every
 * prekey is stored under. Two browser profiles of one account therefore need
 * two device ids. If they shared one, the second login would overwrite the
 * first one's signed prekey and one-time prekey pool in the directory, and
 * every peer that had already handshaked with the first installation would
 * fail to decrypt with an opaque `OperationError`.
 *
 * The *install id* is a stable, client-generated token for the installation
 * (the browser profile). It is what lets the server recognise a returning
 * installation and hand its device id back, so a reload keeps its key
 * material — and therefore the sessions its peers hold.
 */

const INSTALL_ID_KEY = 'twine.e2ee.installId';
/** Map of account id -> device id, so one profile can hold several accounts. */
const DEVICE_ID_KEY = 'twine.e2ee.deviceIds';

function randomToken(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

type ApiError = Error & { status?: number; code?: string };

export class DeviceService {
    /**
     * The device id the signed-in account uses in this installation.
     *
     * Kept in a module-level field so the realtime layer (which has no React
     * state of its own) can read it without prop drilling. It is 1 until an
     * account is signed in and the id has been resolved.
     */
    private static currentDeviceId = 1;

    /** In-flight registrations, so concurrent callers share one request. */
    private static pending = new Map<string, Promise<number>>();

    /**
     * Device ids resolved during this session.
     *
     * The server is the authority, but re-registering on every publish would
     * add a request to every sign-in for no benefit: the id only changes when
     * the account is linked on another installation (409) or the device was
     * revoked (403), and both of those surface as errors on the *next* call.
     */
    private static resolved = new Map<string, number>();

    /**
     * A stable token for this browser profile.
     *
     * It survives reloads (and is shared by the tabs of one profile), which is
     * exactly the lifetime of an installation. When storage is unavailable
     * (private mode, disabled cookies) the id changes per call — the account
     * then gets a new device id per load, which costs a re-registration but
     * never a key collision.
     */
    static getInstallId(): string {
        try {
            const existing = localStorage.getItem(INSTALL_ID_KEY);
            if (existing) return existing;
            const created = `web_${randomToken()}`;
            localStorage.setItem(INSTALL_ID_KEY, created);
            return created;
        } catch {
            return `web_${randomToken()}`;
        }
    }

    /**
     * Forget the installation identity.
     *
     * Used when the server refuses the device this installation owns: the
     * installation then registers as a *new* one, with its own key material.
     */
    static rotateInstallId(): void {
        try {
            localStorage.setItem(INSTALL_ID_KEY, `web_${randomToken()}`);
        } catch {
            // Nothing to rotate: the next call generates a fresh token anyway.
        }
    }

    static getCurrentDeviceId(): number {
        return DeviceService.currentDeviceId;
    }

    static setCurrentDeviceId(deviceId: number): void {
        if (Number.isInteger(deviceId) && deviceId > 0) {
            DeviceService.currentDeviceId = deviceId;
        }
    }

    /** The device id this installation used for `userId`, if it is known. */
    static getCachedDeviceId(userId: string): number | undefined {
        try {
            const raw = localStorage.getItem(DEVICE_ID_KEY);
            if (!raw) return undefined;
            const map = JSON.parse(raw) as Record<string, number>;
            const deviceId = map?.[userId];
            return Number.isInteger(deviceId) && deviceId > 0 ? deviceId : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * The device id this installation resolved for `userId` during this
     * session.
     *
     * The server is the authority, so this is only set once the id has been
     * confirmed by the server. It is the id every part of the client has to
     * use: the Signal address, the pre-key bundle and the envelope lookup are
     * all keyed by it, and a stale id (the default of 1, or the id of a
     * previously signed-in account) makes a message look like it was sealed
     * for somebody else.
     */
    static getResolvedDeviceId(userId: string): number | undefined {
        return DeviceService.resolved.get(userId);
    }

    static cacheDeviceId(userId: string, deviceId: number): void {
        try {
            const raw = localStorage.getItem(DEVICE_ID_KEY);
            const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
            map[userId] = deviceId;
            localStorage.setItem(DEVICE_ID_KEY, JSON.stringify(map));
        } catch {
            // A profile without storage still works: the id is simply
            // resolved from the server on the next sign-in.
        }
    }

    static clearCachedDeviceId(userId: string): void {
        try {
            const raw = localStorage.getItem(DEVICE_ID_KEY);
            if (!raw) return;
            const map = JSON.parse(raw) as Record<string, number>;
            delete map[userId];
            localStorage.setItem(DEVICE_ID_KEY, JSON.stringify(map));
        } catch {
            // Nothing to clear.
        }
    }

    /** Drop the session-wide resolution (logout / account switch). */
    static reset(): void {
        DeviceService.resolved.clear();
    }

    /**
     * Resolve — and register — the device id of this installation.
     *
     * The server owns the allocation: an installation that is already known
     * gets its device id back, and a new one is given the next free id. The
     * client never picks an id itself, because the id is part of the address
     * its key material is stored under and has to be unique for the account.
     */
    static async ensureDevice(userId: string): Promise<number> {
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
        const installId = DeviceService.getInstallId();
        const cached = DeviceService.getCachedDeviceId(userId);

        try {
            const device = await DeviceService.register(cached, installId);
            DeviceService.cacheDeviceId(userId, device);
            return device;
        } catch (err: any) {
            const apiError = err as ApiError;
            if (apiError?.status === 409) {
                // The cached id belongs to another installation now (the
                // account was linked on a different profile in the meantime).
                // Drop it and let the server allocate a fresh one.
                DeviceService.clearCachedDeviceId(userId);
                const device = await DeviceService.register(undefined, installId);
                DeviceService.cacheDeviceId(userId, device);
                return device;
            }
            if (apiError?.status === 403 && apiError?.code === 'DEVICE_REVOKED') {
                // This installation's device was revoked by the user. A
                // revoked device stays revoked, so the installation has to
                // come back as a new one — with its own id and its own key
                // material.
                DeviceService.clearCachedDeviceId(userId);
                DeviceService.rotateInstallId();
                const device = await DeviceService.register(undefined, DeviceService.getInstallId());
                DeviceService.cacheDeviceId(userId, device);
                return device;
            }
            throw err;
        }
    }

    private static async register(
        deviceId: number | undefined,
        installId: string
    ): Promise<number> {
        const response = await ApiService.registerDevice(
            deviceId,
            'Web browser',
            undefined,
            installId
        );
        return response.device.deviceId;
    }
}
