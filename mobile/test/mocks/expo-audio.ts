/**
 * Stand-in for `expo-audio` that keeps the real contracts.
 *
 * The phone records a voice note with `expo-audio`; the microphone itself
 * cannot exist on a test machine, so this module replaces the **native**
 * side and keeps everything else — the hook shapes, the permission flow,
 * the recorder's lifecycle, the player's status — exactly as the app uses
 * it.
 *
 * A test drives the module through `__audioController`, so the behaviour
 * that matters (a refused permission, a recorder that fails to start, a
 * file that was never written) can be reproduced on purpose.
 */
import { useEffect, useState } from 'react';

/** Everything a test can steer. */
export const __audioController = {
  /** What `requestRecordingPermissionsAsync()` answers. */
  permissionGranted: true,
  /** The file the recorder "wrote". `null` means it wrote nothing. */
  recorderUri: 'file:///tmp/voice-note.m4a' as string | null,
  /** How long the recording is, in seconds. */
  recorderCurrentTime: 2.5,
  /** The same length in milliseconds, as the recorder state reports it. */
  durationMillis: 2500,
  /** Whether the recorder is running. */
  isRecording: false,
  /** Whether the player is playing. */
  playing: false,
  /** The player's progress, in seconds. */
  playerCurrentTime: 0,
  /** The length of the played file, in seconds. `0` until a file is loaded. */
  playerDuration: 0,
  /** The source the player was given, if any. */
  playerSource: null as string | {uri:string;headers?:Record<string,string>} | null,
  /** Whether the microphone stream was started. */
  streamStarted: false,
  /** Whether the microphone stream was stopped. */
  streamStopped: false,
  /** Make `prepareToRecordAsync()` fail. */
  prepareRejects: false,
  /** Make `stop()` fail. */
  stopRejects: false,
  /** The callback the live microphone stream handed over. */
  bufferListener: null as ((buffer: { data: ArrayBuffer }) => void) | null,

  /**
   * Hand a microphone buffer to the app, the way the device would.
   *
   * The samples are float32 in the range -1..1, so the app's peak
   * detection sees exactly what it sees on a phone.
   */
  emitBuffer(samples: number[]): void {
    const data = new Float32Array(samples).buffer;
    this.bufferListener?.({ data });
  },

  /** Put every field back to its default. */
  reset() {
    this.permissionGranted = true;
    this.recorderUri = 'file:///tmp/voice-note.m4a';
    this.recorderCurrentTime = 2.5;
    this.durationMillis = 2500;
    this.isRecording = false;
    this.playing = false;
    this.playerCurrentTime = 0;
    this.playerDuration = 0;
    this.playerSource = null;
    this.streamStarted = false;
    this.streamStopped = false;
    this.prepareRejects = false;
    this.stopRejects = false;
    this.bufferListener = null;
  },
};

/** The listeners that watch the player's status. */
const statusListeners = new Set<() => void>();

function notifyStatus() {
  statusListeners.forEach((listener) => listener());
}

function playerStatus() {
  return {
    playing: __audioController.playing,
    duration: __audioController.playerDuration,
    currentTime: __audioController.playerCurrentTime,
    didJustFinish: false,
    isLoaded: __audioController.playerSource !== null,
  };
}

/** The recording presets the app uses. */
export const RecordingPresets = {
  HIGH_QUALITY: {
    android: {
      extension: '.m4a',
      outputFormat: 3,
      audioEncoder: 0,
      sampleRate: 44100,
      numberOfChannels: 1,
      bitRate: 128000,
    },
    ios: {
      extension: '.m4a',
      audioQuality: 96,
      linearPCMBitDepth: 16,
      sampleRate: 44100,
      numberOfChannels: 1,
      bitRate: 128000,
    },
  },
  LOW_QUALITY: {
    android: {
      extension: '.m4a',
      outputFormat: 3,
      audioEncoder: 0,
      sampleRate: 22050,
      numberOfChannels: 1,
      bitRate: 64000,
    },
    ios: {
      extension: '.m4a',
      audioQuality: 32,
      linearPCMBitDepth: 16,
      sampleRate: 22050,
      numberOfChannels: 1,
      bitRate: 64000,
    },
  },
};

/** The microphone permission. */
export async function requestRecordingPermissionsAsync() {
  return {
    granted: __audioController.permissionGranted,
    status: __audioController.permissionGranted ? 'granted' : 'denied',
    canAskAgain: true,
    expires: 'never',
  };
}

/** The same permission, without asking. */
export async function getRecordingPermissionsAsync() {
  return requestRecordingPermissionsAsync();
}

/** The notification permission (unused by the app today). */
export async function requestNotificationPermissionsAsync() {
  return {
    granted: true,
    status: 'granted',
    canAskAgain: true,
    expires: 'never',
  };
}

/** The audio session mode. */
export async function setAudioModeAsync(_options?: Record<string, unknown>) {
  return undefined;
}

/** The recorder instance. */
export function useAudioRecorder(_presets?: unknown) {
  return {
    get uri() {
      return __audioController.recorderUri;
    },
    get currentTime() {
      return __audioController.recorderCurrentTime;
    },
    get isRecording() {
      return __audioController.isRecording;
    },
    prepareToRecordAsync: async () => {
      if (__audioController.prepareRejects) {
        throw new Error('The microphone is busy.');
      }
    },
    record: () => {
      __audioController.isRecording = true;
    },
    stop: async () => {
      __audioController.isRecording = false;
      if (__audioController.stopRejects) {
        throw new Error('The recording could not be stopped.');
      }
    },
    pause: () => {
      __audioController.isRecording = false;
    },
    resume: () => {
      __audioController.isRecording = true;
    },
    setOnRecordingStatusUpdate: () => undefined,
  };
}

/** The recorder's state. */
export function useAudioRecorderState(_recorder: unknown, _interval?: number) {
  const [state, setState] = useState(() => ({
    durationMillis: __audioController.durationMillis,
    isRecording: __audioController.isRecording,
  }));

  useEffect(() => {
    const listener = () =>
      setState({
        durationMillis: __audioController.durationMillis,
        isRecording: __audioController.isRecording,
      });
    statusListeners.add(listener);
    return () => {
      statusListeners.delete(listener);
    };
  }, []);

  return state;
}

/** The player instance. */
export function useAudioPlayer(_source?: unknown, _options?: unknown) {
  return {
    replace: (source: string | {uri:string;headers?:Record<string,string>}) => {
      __audioController.playerSource = source;
      notifyStatus();
    },
    play: () => {
      __audioController.playing = true;
      notifyStatus();
    },
    pause: () => {
      __audioController.playing = false;
      notifyStatus();
    },
    remove: () => {
      __audioController.playing = false;
      __audioController.playerSource = null;
      notifyStatus();
    },
    seekTo: () => undefined,
    setPlaybackRate: () => undefined,
    volume: 1,
  };
}

/** The player's status. */
export function useAudioPlayerStatus(_player: unknown) {
  const [status, setStatus] = useState(playerStatus);

  useEffect(() => {
    const listener = () => setStatus(playerStatus());
    statusListeners.add(listener);
    return () => {
      statusListeners.delete(listener);
    };
  }, []);

  return status;
}

/**
 * The live microphone stream.
 *
 * The app uses it only to draw the waveform while the recording runs, so
 * the stand-in hands over the buffers the test feeds it.
 */
export function useAudioStream(options?: { onBuffer?: (buffer: { data: ArrayBuffer }) => void }) {
  useEffect(() => {
    __audioController.bufferListener = options?.onBuffer ?? null;
    return () => {
      __audioController.bufferListener = null;
    };
  }, [options?.onBuffer]);

  return {
    stream: {
      start: async () => {
        __audioController.streamStarted = true;
      },
      stop: () => {
        __audioController.streamStopped = true;
      },
      requestPermission: async () => __audioController.permissionGranted,
    },
  };
}
