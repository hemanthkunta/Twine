import { describe, expect, it } from 'vitest';
import {
    acquireCallMedia,
    CALL_AUDIO_CONSTRAINTS,
    CALL_VIDEO_CONSTRAINTS,
    CAMERA_UNAVAILABLE_NOTICE,
    MICROPHONE_UNAVAILABLE_NOTICE,
    NO_DEVICES_NOTICE,
    type GetUserMediaLike,
} from '../src/services/callMedia';
import { hasTurnRelay } from '../src/config/webrtc';

const fakeTrack = (kind: 'audio' | 'video', id: string) =>
    ({ kind, id, enabled: true, readyState: 'live' }) as unknown as MediaStreamTrack;

const fakeAudio = fakeTrack('audio', 'mic');
const fakeVideo = fakeTrack('video', 'cam');
const fakeTone = fakeTrack('audio', 'tone');
const fakeCanvas = fakeTrack('video', 'canvas');

const synthetic = {
    audio: () => fakeTone,
    video: () => fakeCanvas,
};

/** A getUserMedia that answers per constraint kind and records the requests. */
function fakeGum(
    behaviour: (constraints: MediaStreamConstraints) => MediaStream | Error
): { gum: GetUserMediaLike; requests: MediaStreamConstraints[] } {
    const requests: MediaStreamConstraints[] = [];
    const gum: GetUserMediaLike = async (constraints) => {
        requests.push(constraints);
        const answer = behaviour(constraints);
        if (answer instanceof Error) throw answer;
        return answer;
    };
    return { gum, requests };
}

/** A DOMException-shaped failure (the browser names the device error). */
const deviceError = (name: string) => Object.assign(new Error(name), { name });

const streamOf = (audio: MediaStreamTrack[], video: MediaStreamTrack[] = []) =>
    ({
        getAudioTracks: () => audio,
        getVideoTracks: () => video,
    }) as any;

describe('call media acquisition', () => {
    it('asks for the microphone only in an audio call', async () => {
        const { gum, requests } = fakeGum(() => streamOf([fakeAudio]));
        const media = await acquireCallMedia({ callType: 'audio', getUserMedia: gum, synthetic });

        expect(media.audioTracks).toEqual([fakeAudio]);
        expect(media.videoTracks).toHaveLength(0);
        expect(media.degraded).toBe(false);
        expect(media.notice).toBeNull();
        expect(requests).toHaveLength(1);
        expect(requests[0].video).toBe(false);
    });

    it('keeps the echo canceller ON (it was off, and that is what made the audio call echo)', () => {
        expect(CALL_AUDIO_CONSTRAINTS.audio).toMatchObject({
            echoCancellation: true,
            noiseSuppression: true,
        });
    });

    it('treats facingMode as an ideal, so a webcam that reports no direction still works', () => {
        expect(CALL_VIDEO_CONSTRAINTS.video).toMatchObject({
            facingMode: { ideal: 'user' },
        });
        expect((CALL_VIDEO_CONSTRAINTS.video as any).facingMode).not.toBe('user');
    });

    it('uses both real devices when both are available', async () => {
        const { gum } = fakeGum(() => streamOf([fakeAudio], [fakeVideo]));
        const media = await acquireCallMedia({ callType: 'video', getUserMedia: gum, synthetic });

        expect(media.audioTracks).toEqual([fakeAudio]);
        expect(media.videoTracks).toEqual([fakeVideo]);
        expect(media.degraded).toBe(false);
        expect(media.synthetic).toEqual({ audio: false, video: false });
        expect(media.notice).toBeNull();
    });

    it('keeps the real microphone when the camera is the device that failed', async () => {
        // The combined request fails (a busy camera rejects the WHOLE
        // request), then the two halves are asked for separately.
        const { gum, requests } = fakeGum((constraints) => {
            if (constraints.video) return deviceError('NotReadableError');
            return streamOf([fakeAudio]);
        });
        const media = await acquireCallMedia({ callType: 'video', getUserMedia: gum, synthetic });

        expect(media.audioTracks).toEqual([fakeAudio]);
        expect(media.synthetic.audio).toBe(false);
        expect(media.synthetic.video).toBe(true);
        expect(media.videoTracks).toEqual([fakeCanvas]);
        expect(media.degraded).toBe(true);
        expect(media.notice).toBe(CAMERA_UNAVAILABLE_NOTICE);
        expect(media.failures.join(',')).toContain('NotReadableError');
        // The fallback asks for the camera on its own.
        expect(requests.length).toBeGreaterThanOrEqual(3);
    });

    it('keeps the real camera when the microphone is the device that failed', async () => {
        const { gum } = fakeGum((constraints) => {
            if (constraints.audio) return deviceError('NotAllowedError');
            return streamOf([], [fakeVideo]);
        });
        const media = await acquireCallMedia({ callType: 'video', getUserMedia: gum, synthetic });

        expect(media.videoTracks).toEqual([fakeVideo]);
        expect(media.synthetic.video).toBe(false);
        expect(media.synthetic.audio).toBe(true);
        expect(media.audioTracks).toEqual([fakeTone]);
        expect(media.notice).toBe(MICROPHONE_UNAVAILABLE_NOTICE);
    });

    it('falls back for both halves when neither device works', async () => {
        const { gum } = fakeGum(() => deviceError('NotFoundError'));
        const media = await acquireCallMedia({ callType: 'video', getUserMedia: gum, synthetic });

        expect(media.audioTracks).toEqual([fakeTone]);
        expect(media.videoTracks).toEqual([fakeCanvas]);
        expect(media.degraded).toBe(true);
        expect(media.notice).toBe(NO_DEVICES_NOTICE);
    });

    it('does not invent a placeholder when the real device simply returned no track', async () => {
        const { gum } = fakeGum(() => streamOf([], []));
        const media = await acquireCallMedia({ callType: 'audio', getUserMedia: gum, synthetic });

        expect(media.audioTracks).toEqual([fakeTone]);
        expect(media.synthetic.audio).toBe(true);
        expect(media.notice).toBe(MICROPHONE_UNAVAILABLE_NOTICE);
    });
});

describe('relay detection', () => {
    it('recognises a relay', () => {
        expect(hasTurnRelay([{ urls: 'turn:turn.example.test:3478' }])).toBe(true);
        expect(hasTurnRelay([{ urls: 'turns:turn.example.test:5349' }])).toBe(true);
        expect(hasTurnRelay([{ urls: ['stun:stun.example.test:3478', 'turn:turn.example.test:3478'] }])).toBe(
            true
        );
    });

    it('knows that STUN is not a relay', () => {
        expect(hasTurnRelay([{ urls: 'stun:stun.example.test:3478' }])).toBe(false);
        expect(hasTurnRelay([{ urls: ['stun:a.test:3478', 'stun:b.test:3478'] }])).toBe(false);
        expect(hasTurnRelay([])).toBe(false);
        expect(hasTurnRelay(null)).toBe(false);
        expect(hasTurnRelay(undefined)).toBe(false);
    });
});
