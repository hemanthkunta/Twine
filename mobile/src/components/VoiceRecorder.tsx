import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  useAudioStream,
} from 'expo-audio';
import { File } from 'expo-file-system';
import {
  buildWaveform,
  formatDuration,
  VOICE_NOTE_ERROR_CODES,
  VOICE_NOTE_MIME_TYPE,
  voiceNoteFileName,
  type VoiceRecording,
} from '../services/voiceNote.service';

interface Props {
  /** Whether the recorder is on screen. */
  visible: boolean;
  /** Called with the finished recording. */
  onRecorded: (recording: VoiceRecording) => void | Promise<void>;
  /** Called when the user throws the recording away. */
  onCancel: () => void;
  /** Called with a human-readable reason when something went wrong. */
  onError?: (message: string) => void;
}

/** How many live levels the meter keeps. */
const MAX_LIVE_LEVELS = 240;

/**
 * VoiceRecorder — record a voice note on the phone.
 *
 * The recording uses `expo-audio`, the same module the Expo SDK 57
 * documents for recording, and the file it produces (an `.m4a`) is
 * uploaded to `POST /media/upload` and sent as a `VOICE` message — the
 * same contract the browser client uses, so a voice note recorded on the
 * phone plays in the browser and vice versa.
 *
 * The **waveform** is sampled from the microphone while the recording
 * runs. That part is best-effort: some devices refuse to hand the
 * microphone to a second client while it records, and then the note is
 * sent without a waveform and the clients draw a flat placeholder — the
 * browser does the same for a message that carries no waveform.
 */
export default function VoiceRecorder({ visible, onRecorded, onCancel, onError }: Props) {
  const [phase, setPhase] = useState<'idle' | 'recording' | 'processing'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [levels, setLevels] = useState<number[]>([]);

  /** The live levels — a ref, because the audio callback must not re-render. */
  const levelsRef = useRef<number[]>([]);
  /** Guards against two taps starting two recordings. */
  const busyRef = useRef(false);

  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder, 100);

  const handleBuffer = useCallback((buffer: { data: ArrayBuffer }) => {
    try {
      const samples = new Float32Array(buffer.data);
      let peak = 0;
      for (let index = 0; index < samples.length; index += 1) {
        const value = Math.abs(samples[index]);
        if (value > peak) peak = value;
      }
      levelsRef.current.push(Math.min(1, peak));
      if (levelsRef.current.length > MAX_LIVE_LEVELS) {
        levelsRef.current.splice(0, levelsRef.current.length - MAX_LIVE_LEVELS);
      }
    } catch {
      // A buffer we cannot read is a bar we do not draw — the recording
      // itself is unaffected.
    }
  }, []);

  const { stream } = useAudioStream({
    sampleRate: 8000,
    channels: 1,
    encoding: 'float32',
    onBuffer: handleBuffer,
  });

  const durationSeconds =
    recorderState.durationMillis > 0
      ? recorderState.durationMillis / 1000
      : recorder.currentTime || 0;

  const reset = useCallback(() => {
    levelsRef.current = [];
    setLevels([]);
    setError(null);
    setPhase('idle');
    busyRef.current = false;
  }, []);

  const start = useCallback(async () => {
    if (busyRef.current || phase === 'recording') return;
    busyRef.current = true;
    setError(null);

    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        throw Object.assign(new Error('The microphone permission was refused.'), {
          code: VOICE_NOTE_ERROR_CODES.microphoneDenied,
        });
      }

      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });

      await recorder.prepareToRecordAsync();
      recorder.record();

      // The waveform is best-effort: the recorder already holds the
      // microphone, and a device that refuses the second client simply
      // gets a voice note without a waveform.
      try {
        await stream.start();
      } catch {
        // No waveform this time — the note is still a note.
      }

      levelsRef.current = [];
      setLevels([]);
      // The recording is running: the lock is released so the stop button
      // is not blocked by it.
      busyRef.current = false;
      setPhase('recording');
    } catch (err: any) {
      busyRef.current = false;
      setPhase('idle');
      const message = err?.message || 'The recording could not be started.';
      setError(message);
      onError?.(message);
    }
  }, [onError, phase, recorder, stream]);

  const stop = useCallback(async () => {
    if (busyRef.current || phase !== 'recording') return;
    busyRef.current = true;
    setPhase('processing');
    setError(null);

    try {
      await recorder.stop();
      try {
        stream.stop();
      } catch {
        // The stream was never running.
      }

      const uri = recorder.uri;
      if (!uri) {
        throw Object.assign(new Error('The recording did not produce a file.'), {
          code: VOICE_NOTE_ERROR_CODES.recordingEmpty,
        });
      }

      const duration = recorder.currentTime > 0 ? recorder.currentTime : durationSeconds;
      const base64 = await new File(uri).base64();
      const waveform = buildWaveform(levelsRef.current);

      const recording: VoiceRecording = {
        base64Data: base64,
        fileName: voiceNoteFileName(Date.now()),
        mimeType: VOICE_NOTE_MIME_TYPE,
        duration,
        waveform,
      };

      await onRecorded(recording);
      reset();
    } catch (err: any) {
      const message = err?.message || 'The recording could not be finished.';
      setError(message);
      onError?.(message);
      setPhase('idle');
      busyRef.current = false;
    }
  }, [durationSeconds, onError, onRecorded, recorder, reset, stream]);

  const cancel = useCallback(() => {
    if (phase === 'recording') {
      // Stop the recorder so the microphone is released, but throw the
      // recording away.
      void recorder.stop().catch(() => undefined);
      try {
        stream.stop();
      } catch {
        // The stream was never running.
      }
    }
    reset();
    onCancel();
  }, [onCancel, phase, recorder, reset, stream]);

  useEffect(() => {
    if (phase !== 'recording') return;
    setLevels(levelsRef.current.slice(-48));
  }, [phase, durationSeconds]);

  useEffect(() => {
    if (!visible) {
      // Leaving the recorder without sending must not keep the microphone.
      if (phase === 'recording') {
        void recorder.stop().catch(() => undefined);
        try {
          stream.stop();
        } catch {
          // The stream was never running.
        }
      }
      reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={cancel}>
      <View style={styles.backdrop}>
        <View style={styles.card} testID="voice-recorder">
          <View style={styles.header}>
            <Text style={styles.title}>Voice message</Text>
            <TouchableOpacity onPress={cancel} style={styles.headerButton} testID="voice-recorder-close">
              <Text style={styles.headerButtonText}>Cancel</Text>
            </TouchableOpacity>
          </View>

          {error ? (
            <Text style={styles.error} testID="voice-recorder-error">
              {error}
            </Text>
          ) : null}

          <View style={styles.waveform} testID="voice-recorder-waveform">
            {(levels.length ? levels : [0.15, 0.25, 0.2, 0.3, 0.18]).map((value, index) => (
              <View
                key={index}
                style={[styles.waveBar, { height: Math.max(3, Math.round(value * 28)) }]}
              />
            ))}
          </View>

          <Text style={styles.timer} testID="voice-recorder-timer">
            {phase === 'processing' ? 'Finishing…' : formatDuration(durationSeconds)}
          </Text>

          <View style={styles.actions}>
            {phase === 'recording' ? (
              <TouchableOpacity
                style={[styles.roundBtn, styles.stopBtn]}
                onPress={() => void stop()}
                testID="voice-recorder-stop">
                <View style={styles.stopSquare} />
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={[styles.roundBtn, styles.recordBtn]}
                onPress={() => void start()}
                disabled={phase === 'processing'}
                testID="voice-recorder-start">
                {phase === 'processing' ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <View style={styles.recordDot} />
                )}
              </TouchableOpacity>
            )}
          </View>

          <Text style={styles.hint}>
            {phase === 'recording'
              ? 'Recording — tap the square to finish.'
              : 'Tap the circle to start recording.'}
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    width: '86%',
    backgroundColor: '#17212B',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#242F3D',
    padding: 18,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    color: '#E8ECEF',
    fontSize: 17,
    fontWeight: '700',
  },
  headerButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  headerButtonText: {
    color: '#7E93A0',
    fontSize: 14,
  },
  error: {
    color: '#EF5350',
    fontSize: 13,
    marginTop: 10,
  },
  waveform: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 40,
    marginTop: 16,
    gap: 2,
  },
  waveBar: {
    width: 3,
    borderRadius: 2,
    backgroundColor: '#4FC3F7',
  },
  timer: {
    color: '#E8ECEF',
    fontSize: 28,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 12,
  },
  actions: {
    alignItems: 'center',
    marginTop: 16,
  },
  roundBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordBtn: {
    backgroundColor: '#2B5278',
  },
  stopBtn: {
    backgroundColor: '#B3261E',
  },
  recordDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#EF5350',
  },
  stopSquare: {
    width: 22,
    height: 22,
    borderRadius: 4,
    backgroundColor: '#fff',
  },
  hint: {
    color: '#7E93A0',
    fontSize: 12,
    textAlign: 'center',
    marginTop: 14,
  },
});
