// Keep the video renderer independent of audio playback. Reattaching an
// unchanged stream resets playback in WebKit during renegotiation.
export function attachTracks(element: HTMLMediaElement, tracks: MediaStreamTrack[]) {
    const current = element.srcObject instanceof MediaStream ? element.srcObject.getTracks() : [];
    if (current.length === tracks.length && current.every((track, i) => track === tracks[i])) return;
    element.srcObject = tracks.length ? new MediaStream(tracks) : null;
    if (tracks.length) void element.play().catch(() => {});
}
