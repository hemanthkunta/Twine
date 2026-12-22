import type { Browser } from '@playwright/test';

export const captureBrowsers = new WeakSet<Browser>();

// Headless WebKit has no capture hardware. Only replace the input devices:
// encoding, ICE, DTLS, remote tracks and playback stay in the browser.
export function webkitCapture(denyCamera: boolean) {
  const devices = navigator.mediaDevices;
  if (!devices?.getUserMedia || !window.RTCPeerConnection) return;
  // WebKit may discard the navigator.mediaDevices wrapper between login and capture.
  MediaDevices.prototype.getUserMedia = async ({ audio, video } = {}) => {
    if (video && denyCamera) throw new DOMException('Camera denied', 'NotAllowedError');
    const stream = new MediaStream();
    if (audio) {
      const context = new AudioContext();
      const output = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      const gain = context.createGain();
      gain.gain.value = 0.01;
      tone.connect(gain).connect(output);
      tone.start();
      void context.resume();
      stream.addTrack(output.stream.getAudioTracks()[0]);
      const timer = setInterval(() => {
        if (output.stream.active) return;
        clearInterval(timer);
        void context.close();
      }, 500);
    }
    if (video) {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const draw = canvas.getContext('2d')!;
      draw.fillRect(0, 0, canvas.width, canvas.height);
      const track = canvas.captureStream(15).getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
      stream.addTrack(track);
      let frame = 0;
      const timer = setInterval(() => {
        if (track.readyState === 'ended') return clearInterval(timer);
        draw.fillStyle = '#235';
        draw.fillRect(0, 0, canvas.width, canvas.height);
        draw.fillStyle = '#fff';
        draw.fillRect((frame++ * 5) % canvas.width, 60, 40, 90);
        track.requestFrame?.();
      }, 80);
    }
    return stream;
  };
}

// WSL without multicast DNS cannot resolve WebKit's per-peer .local names.
// Only for synthetic peers on the same machine, never on a remote test site.
export function resolveLocalPeer(address: string) {
  if (!['127.0.0.1', 'localhost'].includes(location.hostname) || !window.RTCPeerConnection) return;
  const proto = RTCPeerConnection.prototype;
  const add = proto.addIceCandidate as (this: RTCPeerConnection, value?: RTCIceCandidateInit | null) => Promise<void>;
  proto.addIceCandidate = function (this: RTCPeerConnection, candidate?: RTCIceCandidateInit | null) {
    if (candidate?.candidate) {
      const value = candidate.candidate.replace(/^(candidate:\S+ \d+ udp \d+ )[\da-f-]+\.local( \d+ typ host\b)/i,
        (_, prefix, suffix) => prefix + address + suffix);
      if (value !== candidate.candidate) {
        return add.call(this, { candidate: value, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex, usernameFragment: candidate.usernameFragment });
      }
    }
    return add.call(this, candidate);
  };
}
