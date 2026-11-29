import { ApiError } from './api';

/**
 * The machine-readable codes this service raises.
 *
 *  - `CALLS_UNSUPPORTED` — this build cannot place a call, and the reason
 *    says why.
 */
export const CALLS_ERROR_CODES = {
  unsupported: 'CALLS_UNSUPPORTED',
} as const;

/**
 * The WebSocket frames a call is made of.
 *
 * The browser client (`client/src/components/WebRTCManager.tsx`) sends and
 * receives exactly these; the mobile client will have to use the same names
 * when it can make calls at all.
 */
export const CALL_FRAME_TYPES = {
  /** The caller invites the peer. */
  callUser: 'webrtc:call_user',
  /** The callee accepts. */
  answer: 'webrtc:answer',
  /** The callee accepted — the caller sees this. */
  callAccepted: 'webrtc:call_accepted',
  /** Either side hangs up, or the call is refused. */
  callEnded: 'webrtc:call_ended',
  /** A trickled ICE candidate. */
  iceCandidate: 'webrtc:ice_candidate',
  /** The media connection has to be renegotiated. */
  renegotiate: 'webrtc:renegotiate',
  /** The caller gives up before the callee answers. */
  hangup: 'webrtc:hangup',
} as const;

/**
 * What this build can do about calls.
 *
 * `supported` decides whether a call may be offered at all; `reason` and
 * `detail` are what the user is shown.
 */
export interface CallCapability {
  supported: boolean;
  reason: string | null;
  detail: string;
}

/**
 * The call capability — the phone's honest answer to "can this app make a
 * call?".
 *
 * The answer is **no**, and the reason is a platform fact rather than a
 * missing feature:
 *
 *  - WebRTC on the phone needs `react-native-webrtc`, a **native module**,
 *    and it is not a dependency of this app.
 *  - **Expo Go cannot load a native module** that is not part of its own
 *    bundle, so even an installed copy would not run there. The phone this
 *    app is verified on runs Expo Go SDK 57.
 *
 * A custom development build (`npx expo run:android`, or `npx expo prebuild`
 * followed by a native build) with `react-native-webrtc` added is what makes
 * calls possible. Until then the app says so — it does not show a call
 * screen that could never connect.
 */
export class CallsService {
  /**
   * What this build can do.
   *
   * The detection is injectable so the behaviour can be tested without a
   * device: a build that ships the native module passes
   * `{ nativeModuleAvailable: true }`.
   */
  static capability(
    overrides: { nativeModuleAvailable?: boolean } = {},
  ): CallCapability {
    if (overrides.nativeModuleAvailable === true) {
      return {
        supported: true,
        reason: null,
        detail:
          'Calls are available in this build. A call uses a WebRTC peer connection over the same account.',
      };
    }

    return {
      supported: false,
      reason: 'Calls need a custom development build.',
      detail:
        'Calls use react-native-webrtc, which is a native module. Expo Go cannot load it, so calls do not work in this app as it is built. A custom development build (npx expo run:android, or npx expo prebuild followed by a native build) with react-native-webrtc added is needed. Messages work as usual.',
    };
  }

  /**
   * The exact instruction a user needs to make calls work.
   */
  static requiredBuild(): string {
    return 'Build a custom development build (npx expo run:android, or npx expo prebuild followed by a native build) with react-native-webrtc added — Expo Go cannot load a native module, so calls cannot work in Expo Go.';
  }

  /**
   * Refuse a call when this build cannot place one.
   *
   * The refusal carries the reason, so the caller can show it instead of a
   * made-up failure.
   */
  static assertAvailable(
    overrides: { nativeModuleAvailable?: boolean } = {},
  ): void {
    const capability = CallsService.capability(overrides);
    if (capability.supported) return;
    throw new ApiError(
      capability.reason ?? 'Calls are not available in this build',
      undefined,
      CALLS_ERROR_CODES.unsupported,
    );
  }
}

export default CallsService;
