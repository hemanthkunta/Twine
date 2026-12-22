import { afterEach, expect, it, vi } from 'vitest';
import { attachTracks } from '../src/services/attachTracks';

class TestStream {
    constructor(private tracks: MediaStreamTrack[]) {}
    getTracks() { return [...this.tracks]; }
}

afterEach(() => vi.unstubAllGlobals());

it('keeps playback running on repeated track events and switches when the source changes', () => {
    vi.stubGlobal('MediaStream', TestStream);
    const play = vi.fn(async () => {});
    const video = { srcObject: null, play } as unknown as HTMLVideoElement;
    const camera = { kind: 'video' } as MediaStreamTrack;
    const screen = { kind: 'video' } as MediaStreamTrack;
    attachTracks(video, [camera]);
    const first = video.srcObject;
    attachTracks(video, [camera]);
    expect(video.srcObject).toBe(first);
    expect(play).toHaveBeenCalledTimes(1);
    attachTracks(video, [screen]);
    expect(video.srcObject).not.toBe(first);
    expect((video.srcObject as MediaStream).getTracks()).toEqual([screen]);
    expect(play).toHaveBeenCalledTimes(2);
    attachTracks(video, []);
    expect(video.srcObject).toBeNull();
    expect(play).toHaveBeenCalledTimes(2);
});
