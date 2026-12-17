/**
 * Call media acquisition.
 *
 * The microphone and the camera are INDEPENDENT devices, and they fail
 * independently: a laptop whose camera is busy (another app holds it), a
 * machine with no camera at all, a revoked camera permission, or a webcam
 * that does not report `facingMode` all fail the video half of a
 * `getUserMedia({audio, video})` request — and the browser rejects the WHOLE
 * request when any part of it cannot be satisfied.
 *
 * The old code had one `try` around one combined request, so a dead camera
 * threw away the working microphone and replaced BOTH halves with synthetic
 * placeholders: the peer saw a black rectangle and heard a test tone instead
 * of the person's voice. That is exactly the reported symptom ("the video
 * call video is not working" and "in the audio call there are issues").
 *
 * This module acquires each device on its own and degrades PER KIND:
 *
 *   real mic + real camera      → the normal case
 *   real mic + placeholder video → the camera is unavailable
 *   test tone + real camera     → the microphone is unavailable
 *   test tone + placeholder     → neither device is available
 *
 * The result says which half is synthetic, so the UI can be honest about it
 * instead of showing a black box with no explanation.
 */

export type CallMediaKind = 'audio' | 'video';

export function callUnavailableReason(): string | null {
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
        return 'Open Twine over HTTPS to use the microphone and camera.';
    }
    if (typeof RTCPeerConnection !== 'function' || typeof MediaStream !== 'function' ||
        typeof navigator.mediaDevices?.getUserMedia !== 'function') {
        return 'This browser cannot make or receive calls. Open Twine in a browser with WebRTC support. You can keep messaging here.';
    }
    return null;
}

export interface MediaStreamLike {
    getAudioTracks(): MediaStreamTrack[];
    getVideoTracks(): MediaStreamTrack[];
}

export type GetUserMediaLike = (
    constraints: MediaStreamConstraints
) => Promise<MediaStreamLike>;

export interface SyntheticTrackFactories {
    /** A test tone, so the peer hears something (and the RTP flow is real). */
    audio: () => MediaStreamTrack | null;
    /** A blank canvas, so the video m-line carries a decodable frame. */
    video: () => MediaStreamTrack | null;
}

export interface AcquiredCallMedia {
    audioTracks: MediaStreamTrack[];
    videoTracks: MediaStreamTrack[];
    /** A sentence the user can read, or null when nothing was substituted. */
    notice: string | null;
    /** True when at least one half is a placeholder rather than hardware. */
    degraded: boolean;
    synthetic: { audio: boolean; video: boolean };
    /** The error names that made each device unavailable (diagnostics). */
    failures: string[];
}

export interface AcquireCallMediaOptions {
    callType: CallMediaKind;
    getUserMedia?: GetUserMediaLike;
    synthetic?: Partial<SyntheticTrackFactories>;
}

/**
 * The microphone constraints.
 *
 * Echo cancellation and noise suppression are ON. They were OFF in the old
 * code, and that is a direct cause of the "in the audio call there are
 * issues" complaint: the browser's AEC is what removes the remote playback
 * from the microphone signal, and switching it off means the peer hears
 * themselves echoed (the classic "it sounds underwater / like a bathroom"
 * report on a laptop speaker).
 */
export const CALL_AUDIO_CONSTRAINTS: MediaStreamConstraints = {
    audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
    },
    video: false,
};

/**
 * The camera constraints.
 *
 * `facingMode` is an IDEAL, not a requirement: a desktop webcam that does
 * not report a facing direction at all would fail a hard `facingMode:
 * 'user'` constraint with `OverconstrainedError` and take the microphone down
 * with it.
 */
export const CALL_VIDEO_CONSTRAINTS: MediaStreamConstraints = {
    audio: false,
    video: {
        width: { ideal: 1280, max: 1920, min: 640 },
        height: { ideal: 720, max: 1080, min: 480 },
        frameRate: { ideal: 30, max: 30, min: 15 },
        facingMode: { ideal: 'user' },
    },
};

export const CAMERA_UNAVAILABLE_NOTICE =
    'Camera unavailable — your microphone is live and a placeholder video is being sent.';
export const MICROPHONE_UNAVAILABLE_NOTICE =
    'Microphone unavailable — your camera is live and a test tone is being sent.';
export const NO_DEVICES_NOTICE =
    'Microphone and camera unavailable — a test tone and a placeholder video are being sent.';

function errorName(err: unknown): string {
    if (err && typeof err === 'object' && 'name' in err) {
        const name = String((err as { name?: unknown }).name || '');
        if (name) return name;
    }
    return err instanceof Error ? err.name : 'Error';
}

function defaultGetUserMedia(): GetUserMediaLike {
    return async (constraints) => {
        if (!navigator.mediaDevices?.getUserMedia) {
            throw Object.assign(new Error('getUserMedia is not available'), {
                name: 'NotSupportedError',
            });
        }
        return navigator.mediaDevices.getUserMedia(constraints);
    };
}

/**
 * A test tone on the Web Audio API.
 *
 * It is quiet (0.05 gain) and it exists so the audio m-line is real: an SDP
 * offer with no audio track has no audio m-line at all, and the peer's
 * "unmute the microphone" control has nothing to act on.
 */
export function createSyntheticAudioTrack(): MediaStreamTrack | null {
    try {
        const AudioCtx =
            window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        const audioCtx = new AudioCtx();
        const osc = audioCtx.createOscillator();
        const dst = audioCtx.createMediaStreamDestination();
        const gain = audioCtx.createGain();
        gain.gain.value = 0.05;
        osc.connect(gain);
        gain.connect(dst);
        osc.start();
        const track = dst.stream.getAudioTracks()[0];
        if (track) track.enabled = true;
        return track ?? null;
    } catch {
        return null;
    }
}

/** A blank canvas track, so the video m-line carries a decodable frame. */
export function createSyntheticVideoTrack(): MediaStreamTrack | null {
    try {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 240;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.fillStyle = '#17212b';
            ctx.fillRect(0, 0, 320, 240);
        }
        const capture = (
            canvas as HTMLCanvasElement & {
                captureStream?: (fps: number) => MediaStream;
                mozCaptureStream?: (fps: number) => MediaStream;
            }
        );
        const canvasStream = capture.captureStream
            ? capture.captureStream(15)
            : capture.mozCaptureStream
              ? capture.mozCaptureStream(15)
              : null;
        return canvasStream ? (canvasStream.getVideoTracks()[0] ?? null) : null;
    } catch {
        return null;
    }
}

async function acquire(
    getUserMedia: GetUserMediaLike,
    constraints: MediaStreamConstraints
): Promise<MediaStreamLike> {
    return getUserMedia(constraints);
}

/**
 * Acquire the media for a call, degrading per device kind.
 */
export async function acquireCallMedia(
    options: AcquireCallMediaOptions
): Promise<AcquiredCallMedia> {
    const getUserMedia = options.getUserMedia ?? defaultGetUserMedia();
    const syntheticAudio = options.synthetic?.audio ?? createSyntheticAudioTrack;
    const syntheticVideo = options.synthetic?.video ?? createSyntheticVideoTrack;
    const failures: string[] = [];

    const empty = (): AcquiredCallMedia => ({
        audioTracks: [],
        videoTracks: [],
        notice: null,
        degraded: false,
        synthetic: { audio: false, video: false },
        failures,
    });

    const compose = (
        realAudio: MediaStreamTrack[],
        realVideo: MediaStreamTrack[],
        audioUnavailable: boolean,
        videoUnavailable: boolean
    ): AcquiredCallMedia => {
        const useSyntheticAudio = audioUnavailable && realAudio.length === 0;
        const useSyntheticVideo = videoUnavailable && realVideo.length === 0;

        const audioTracks = realAudio.length
            ? realAudio
            : useSyntheticAudio
              ? [syntheticAudio()].filter((t): t is MediaStreamTrack => !!t)
              : [];
        const videoTracks = realVideo.length
            ? realVideo
            : useSyntheticVideo
              ? [syntheticVideo()].filter((t): t is MediaStreamTrack => !!t)
              : [];

        const synthetic = {
            audio: audioTracks.length > 0 && realAudio.length === 0,
            video: videoTracks.length > 0 && realVideo.length === 0,
        };
        const degraded = synthetic.audio || synthetic.video;

        let notice: string | null = null;
        if (synthetic.video && synthetic.audio) {
            notice = NO_DEVICES_NOTICE;
        } else if (synthetic.video) {
            notice = CAMERA_UNAVAILABLE_NOTICE;
        } else if (synthetic.audio) {
            notice = MICROPHONE_UNAVAILABLE_NOTICE;
        }

        return {
            audioTracks,
            videoTracks,
            notice,
            degraded,
            synthetic,
            failures,
        };
    };

    // An audio call is the microphone. Nothing else can substitute for it.
    if (options.callType === 'audio') {
        try {
            const stream = await acquire(getUserMedia, CALL_AUDIO_CONSTRAINTS);
            const audio = stream.getAudioTracks();
            if (audio.length) {
                return { ...empty(), audioTracks: audio };
            }
            failures.push('NoAudioTrack');
        } catch (err) {
            failures.push(errorName(err));
        }
        return compose([], [], true, false);
    }

    // A video call wants both. Ask for both first (one permission prompt),
    // then fall back to the halves.
    try {
        const stream = await acquire(getUserMedia, {
            audio: CALL_AUDIO_CONSTRAINTS.audio,
            video: CALL_VIDEO_CONSTRAINTS.video,
        });
        const audio = stream.getAudioTracks();
        const video = stream.getVideoTracks();
        if (audio.length && video.length) {
            return { ...empty(), audioTracks: audio, videoTracks: video };
        }
        if (audio.length || video.length) {
            return compose(audio, video, !audio.length, !video.length);
        }
        failures.push('NoTracks');
    } catch (err) {
        failures.push(errorName(err));
    }

    // The combined request failed. Each device gets its own request, so a
    // dead camera can never cost the user their microphone.
    const [audioResult, videoResult] = await Promise.allSettled([
        acquire(getUserMedia, CALL_AUDIO_CONSTRAINTS),
        acquire(getUserMedia, { audio: false, video: CALL_VIDEO_CONSTRAINTS.video }),
    ]);

    let realAudio: MediaStreamTrack[] = [];
    if (audioResult.status === 'fulfilled') {
        realAudio = audioResult.value.getAudioTracks();
        if (!realAudio.length) failures.push('NoAudioTrack');
    } else {
        failures.push(errorName(audioResult.reason));
    }

    let realVideo: MediaStreamTrack[] = [];
    if (videoResult.status === 'fulfilled') {
        realVideo = videoResult.value.getVideoTracks();
        if (!realVideo.length) failures.push('NoVideoTrack');
    } else {
        failures.push(errorName(videoResult.reason));
    }

    return compose(realAudio, realVideo, realAudio.length === 0, realVideo.length === 0);
}
