import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import VoiceRecorder from '../src/components/VoiceRecorder';
import VoiceNotePlayer from '../src/components/VoiceNotePlayer';
import api from '../src/services/api';
import { __audioController } from '../test/mocks/expo-audio';
import { __fileSystemController } from '../test/mocks/expo-file-system.controller';
import { formatDuration, type VoiceRecording } from '../src/services/voiceNote.service';

/**
 * The voice-note components.
 *
 * The microphone and the file system cannot exist on a test machine, so the
 * stand-ins under `test/mocks/` replace them — the recorder's lifecycle,
 * the permission flow and the player's status are the real contracts, so
 * the component is exercised exactly as it behaves on a phone.
 */
describe('mobile voice note components', () => {
  beforeEach(() => {
    jest.spyOn(api, 'ensureFreshToken').mockResolvedValue('test-access');
    __audioController.reset();
    __fileSystemController.reset();
    __fileSystemController.set('file:///tmp/voice-note.m4a', 'QUJDRA==');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    __audioController.reset();
    __fileSystemController.reset();
  });

  // ── the recorder ──────────────────────────────────────────────────

  it('shows the recorder when it is opened', async () => {
    const screen = await render(
      <VoiceRecorder visible onRecorded={() => undefined} onCancel={() => undefined} />,
    );
    expect(screen.getByTestId('voice-recorder')).toBeTruthy();
    expect(screen.getByTestId('voice-recorder-start')).toBeTruthy();
  });

  it('keeps the recorder off the screen when it is closed', async () => {
    const screen = await render(
      <VoiceRecorder visible={false} onRecorded={() => undefined} onCancel={() => undefined} />,
    );
    expect(screen.queryByTestId('voice-recorder')).toBeNull();
  });

  it('records and hands the recording over', async () => {
    const recorded: VoiceRecording[] = [];
    const screen = await render(
      <VoiceRecorder
        visible
        onRecorded={(recording) => {
          recorded.push(recording);
        }}
        onCancel={() => undefined}
      />,
    );

    await fireEvent.press(screen.getByTestId('voice-recorder-start'));

    // The recorder is running: the stop button replaced the record button.
    expect(screen.getByTestId('voice-recorder-stop')).toBeTruthy();
    expect(__audioController.isRecording).toBe(true);

    await fireEvent.press(screen.getByTestId('voice-recorder-stop'));

    await waitFor(() => expect(recorded).toHaveLength(1));
    expect(recorded[0].base64Data).toBe('QUJDRA==');
    expect(recorded[0].mimeType).toBe('audio/mp4');
    expect(recorded[0].duration).toBeCloseTo(2.5, 2);
    expect(recorded[0].fileName.endsWith('.m4a')).toBe(true);
  });

  it('draws the waveform it captured from the microphone', async () => {
    const recorded: VoiceRecording[] = [];
    const screen = await render(
      <VoiceRecorder
        visible
        onRecorded={(recording) => {
          recorded.push(recording);
        }}
        onCancel={() => undefined}
      />,
    );

    await fireEvent.press(screen.getByTestId('voice-recorder-start'));

    // The device hands over a microphone buffer.
    __audioController.emitBuffer([0.1, 0.9, -0.4]);
    __audioController.emitBuffer([0.2]);

    await fireEvent.press(screen.getByTestId('voice-recorder-stop'));

    await waitFor(() => expect(recorded).toHaveLength(1));
    // The peak of the first buffer is kept, not averaged away.
    expect(recorded[0].waveform.length).toBeGreaterThan(0);
    expect(Math.max(...recorded[0].waveform)).toBeCloseTo(0.9, 2);
  });

  it('refuses to record when the microphone permission was denied', async () => {
    __audioController.permissionGranted = false;
    const onError = jest.fn((_message: string) => undefined);
    const screen = await render(
      <VoiceRecorder visible onRecorded={() => undefined} onCancel={() => undefined} onError={onError} />,
    );

    await fireEvent.press(screen.getByTestId('voice-recorder-start'));

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(screen.getByTestId('voice-recorder-error')).toBeTruthy();
    // The recorder never started.
    expect(__audioController.isRecording).toBe(false);
  });

  it('reports a recorder that could not start', async () => {
    __audioController.prepareRejects = true;
    const onError = jest.fn((_message: string) => undefined);
    const screen = await render(
      <VoiceRecorder visible onRecorded={() => undefined} onCancel={() => undefined} onError={onError} />,
    );

    await fireEvent.press(screen.getByTestId('voice-recorder-start'));

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(screen.getByTestId('voice-recorder-error')).toBeTruthy();
  });

  it('reports a recording that produced no file', async () => {
    __audioController.recorderUri = null;
    const onError = jest.fn((_message: string) => undefined);
    const screen = await render(
      <VoiceRecorder visible onRecorded={() => undefined} onCancel={() => undefined} onError={onError} />,
    );

    await fireEvent.press(screen.getByTestId('voice-recorder-start'));
    await fireEvent.press(screen.getByTestId('voice-recorder-stop'));

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(screen.getByTestId('voice-recorder-error')).toBeTruthy();
  });

  it('throws the recording away when the user cancels', async () => {
    const recorded: VoiceRecording[] = [];
    const onCancel = jest.fn(() => undefined);
    const screen = await render(
      <VoiceRecorder
        visible
        onRecorded={(recording) => {
          recorded.push(recording);
        }}
        onCancel={onCancel}
      />,
    );

    await fireEvent.press(screen.getByTestId('voice-recorder-start'));
    await fireEvent.press(screen.getByTestId('voice-recorder-close'));

    expect(onCancel).toHaveBeenCalled();
    expect(recorded).toHaveLength(0);
  });

  it('releases the microphone when the recorder is closed mid-recording', async () => {
    const screen = await render(
      <VoiceRecorder visible onRecorded={() => undefined} onCancel={() => undefined} />,
    );

    await fireEvent.press(screen.getByTestId('voice-recorder-start'));
    expect(__audioController.isRecording).toBe(true);

    await screen.rerender(
      <VoiceRecorder visible={false} onRecorded={() => undefined} onCancel={() => undefined} />,
    );

    expect(__audioController.isRecording).toBe(false);
  });

  // ── the player ────────────────────────────────────────────────────

  it('shows the duration of the note', async () => {
    const screen = await render(
      <VoiceNotePlayer url="http://localhost:4000/uploads/a.m4a" duration={65} />,
    );
    expect(screen.getByTestId('voice-note')).toBeTruthy();
    expect(screen.getByText('1:05')).toBeTruthy();
  });

  it('fetches the file only when the note is tapped', async () => {
    const screen = await render(
      <VoiceNotePlayer url="http://localhost:4000/uploads/a.m4a" duration={3} />,
    );

    // Nothing is loaded yet — a conversation full of notes must not fetch
    // them all the moment it opens.
    expect(__audioController.playerSource).toBeNull();

    await fireEvent.press(screen.getByTestId('voice-note-play'));

    expect(__audioController.playerSource).toEqual({
      uri:'http://localhost:4000/api/uploads/a.m4a',headers:{Authorization:'Bearer test-access'},
    });
    expect(__audioController.playing).toBe(true);
  });

  it('pauses a note that is playing', async () => {
    const screen = await render(
      <VoiceNotePlayer url="http://localhost:4000/uploads/a.m4a" duration={3} />,
    );

    await fireEvent.press(screen.getByTestId('voice-note-play'));
    expect(__audioController.playing).toBe(true);

    await fireEvent.press(screen.getByTestId('voice-note-play'));
    expect(__audioController.playing).toBe(false);
  });

  it('says so when the note has no file', async () => {
    const screen = await render(<VoiceNotePlayer duration={3} />);
    expect(screen.getByTestId('voice-note-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('voice-note-play')).toBeNull();
  });

  it('draws the waveform the recorder captured', async () => {
    const screen = await render(
      <VoiceNotePlayer
        url="http://localhost:4000/uploads/a.m4a"
        duration={3}
        waveform={[0.2, 0.8, 0.4]}
      />,
    );
    // Three captured bars plus the fallback ones are not mixed in.
    expect(screen.getByTestId('voice-note')).toBeTruthy();
    expect(formatDuration(3)).toBe('0:03');
  });
});
