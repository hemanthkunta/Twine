import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import api, { ApiError, NETWORK_ERROR_CODE } from '../src/services/api';
import {
  buildWaveform,
  extensionForMimeType,
  formatDuration,
  MAX_VOICE_NOTE_SECONDS,
  VoiceNoteService,
  VOICE_NOTE_ERROR_CODES,
  VOICE_NOTE_MIME_TYPE,
  voiceNoteFileName,
  WAVEFORM_BUCKETS,
  type VoiceRecording,
} from '../src/services/voiceNote.service';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

/**
 * The voice-note service.
 *
 * The upload goes through `ApiService.call`, so the request building, the
 * error mapping (`ApiError` with the server's status and code) and the
 * response parsing are exercised for real against a fake server.
 *
 * The checks pin down the contract the backend actually has — the route
 * (`POST /media/upload`), the request body (`base64Data`, `fileName`,
 * `mimeType`, `waveform`) and the answer (`{ media: { url, ... } }`) — so
 * the phone cannot quietly drift away from it.
 */
describe('mobile voice note service', () => {
  let server: FakeServer;

  const recording = (overrides: Partial<VoiceRecording> = {}): VoiceRecording => ({
    base64Data: 'QUJDRA==',
    fileName: 'voice_note_1.m4a',
    mimeType: VOICE_NOTE_MIME_TYPE,
    duration: 4,
    waveform: [0.1, 0.5, 0.9],
    ...overrides,
  });

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  // ── the duration ──────────────────────────────────────────────────

  it('shows a duration the way a phone shows it', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(4)).toBe('0:04');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3599)).toBe('59:59');
  });

  it('shows no duration rather than a wrong one', () => {
    expect(formatDuration(undefined)).toBe('');
    expect(formatDuration(null)).toBe('');
    expect(formatDuration(-1)).toBe('');
    expect(formatDuration(Number.NaN)).toBe('');
  });

  // ── the file ──────────────────────────────────────────────────────

  it('gives the recording an extension the player can decode', () => {
    expect(extensionForMimeType('audio/mp4')).toBe('m4a');
    expect(extensionForMimeType('audio/mpeg')).toBe('mp3');
    expect(extensionForMimeType('audio/webm')).toBe('webm');
    expect(extensionForMimeType('audio/3gpp')).toBe('3gp');
    // An unknown type falls back to the format the recorder produces.
    expect(extensionForMimeType('application/octet-stream')).toBe('m4a');
  });

  it('names the file after the moment it was recorded', () => {
    const name = voiceNoteFileName(1700000000000);
    expect(name).toBe('voice_note_1700000000000.m4a');
    expect(name.endsWith('.m4a')).toBe(true);
  });

  // ── the waveform ──────────────────────────────────────────────────

  it('draws no waveform for a recording without samples', () => {
    expect(buildWaveform([])).toEqual([]);
    expect(buildWaveform([0.1, Number.NaN, 0.2]).length).toBeGreaterThan(0);
  });

  it('folds the samples into a fixed number of bars', () => {
    const samples = Array.from({ length: 240 }, (_, index) => (index % 10) / 10);
    const waveform = buildWaveform(samples);
    expect(waveform).toHaveLength(WAVEFORM_BUCKETS);
    waveform.forEach((bar) => {
      expect(bar).toBeGreaterThanOrEqual(0);
      expect(bar).toBeLessThanOrEqual(1);
    });
  });

  it('keeps a short loud spike instead of averaging it away', () => {
    // 100 quiet samples and one loud one: the bucket that holds the spike
    // must still show it.
    const samples = [...Array(99).fill(0.02), 0.95];
    const waveform = buildWaveform(samples, 10);
    expect(Math.max(...waveform)).toBeCloseTo(0.95, 2);
  });

  it('keeps the level of a quiet recording quiet', () => {
    const waveform = buildWaveform(Array(50).fill(0.05), 10);
    expect(Math.max(...waveform)).toBeCloseTo(0.05, 2);
  });

  it('clamps a level that runs past the scale', () => {
    const waveform = buildWaveform([2, -3], 2);
    waveform.forEach((bar) => {
      expect(bar).toBeLessThanOrEqual(1);
      expect(bar).toBeGreaterThanOrEqual(0);
    });
  });

  // ── the upload ────────────────────────────────────────────────────

  it('uploads the recording with the contract the backend expects', async () => {
    server.reply('POST', '/media/upload', 200, {
      media: {
        url: '/uploads/voice_note_1.m4a',
        fileName: 'voice_note_1.m4a',
        fileSize: 4,
        mimeType: VOICE_NOTE_MIME_TYPE,
      },
    });

    const uploaded = await VoiceNoteService.upload(recording());

    const requests = server.requestsFor('POST', '/media/upload');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({
      base64Data: 'QUJDRA==',
      fileName: 'voice_note_1.m4a',
      mimeType: VOICE_NOTE_MIME_TYPE,
      waveform: [0.1, 0.5, 0.9],
    });
    expect(requests[0].headers['Authorization']).toBe('Bearer token-1');

    expect(uploaded.url).toBe('/uploads/voice_note_1.m4a');
    // The player fetches an absolute URL, so the origin is added when the
    // server answered with a path.
    expect(uploaded.absoluteUrl.startsWith('http')).toBe(true);
    expect(uploaded.absoluteUrl.endsWith('/uploads/voice_note_1.m4a')).toBe(true);
    expect(uploaded.duration).toBe(4);
    expect(uploaded.waveform).toEqual([0.1, 0.5, 0.9]);
  });

  it('keeps an absolute media URL the server already answered with', async () => {
    server.reply('POST', '/media/upload', 200, {
      media: { url: 'https://cdn.example.com/uploads/a.m4a' },
    });

    const uploaded = await VoiceNoteService.upload(recording());
    expect(uploaded.absoluteUrl).toBe('https://cdn.example.com/uploads/a.m4a');
  });

  it('refuses an empty recording before it reaches the server', async () => {
    await expect(
      VoiceNoteService.upload(recording({ base64Data: '' })),
    ).rejects.toMatchObject({ code: VOICE_NOTE_ERROR_CODES.recordingEmpty });
    expect(server.requestsFor('POST', '/media/upload')).toHaveLength(0);
  });

  it('refuses a voice note that runs too long', async () => {
    await expect(
      VoiceNoteService.upload(recording({ duration: MAX_VOICE_NOTE_SECONDS + 1 })),
    ).rejects.toMatchObject({ code: VOICE_NOTE_ERROR_CODES.tooLong });
    expect(server.requestsFor('POST', '/media/upload')).toHaveLength(0);
  });

  it('accepts a voice note that is exactly at the limit', async () => {
    server.reply('POST', '/media/upload', 200, {
      media: { url: '/uploads/a.m4a' },
    });
    const uploaded = await VoiceNoteService.upload(
      recording({ duration: MAX_VOICE_NOTE_SECONDS }),
    );
    expect(uploaded.duration).toBe(MAX_VOICE_NOTE_SECONDS);
  });

  it('reports the server\'s own refusal', async () => {
    server.reply('POST', '/media/upload', 413, {
      error: 'The file is too large',
      code: 'MEDIA_TOO_LARGE',
    });

    await expect(VoiceNoteService.upload(recording())).rejects.toMatchObject({
      status: 413,
      code: 'MEDIA_TOO_LARGE',
    });
  });

  it('reports an unreachable server as a failure, keeping the transport code', async () => {
    server.fail('POST', '/media/upload', 'Network request failed');

    // The request never reached the server: the failure carries the
    // transport code and **no** HTTP status, so the recorder can say
    // "the server could not be reached" instead of blaming the note.
    await expect(VoiceNoteService.upload(recording())).rejects.toBeInstanceOf(ApiError);
    await expect(VoiceNoteService.upload(recording())).rejects.toMatchObject({
      code: NETWORK_ERROR_CODE,
      status: undefined,
    });
  });

  it('treats a 2xx without a media URL as a failure', async () => {
    // The upload "succeeded" but nothing was stored — that is not a
    // voice note, and sending one would produce a broken message.
    server.reply('POST', '/media/upload', 200, { media: {} });

    await expect(VoiceNoteService.upload(recording())).rejects.toMatchObject({
      code: VOICE_NOTE_ERROR_CODES.responseInvalid,
    });
  });

  // ── the message ───────────────────────────────────────────────────

  it('builds the message the browser sends', () => {
    const message = VoiceNoteService.buildMessage({
      url: '/uploads/a.m4a',
      absoluteUrl: 'http://localhost:4000/uploads/a.m4a',
      fileName: 'a.m4a',
      mimeType: VOICE_NOTE_MIME_TYPE,
      duration: 7,
      waveform: [0.2, 0.4],
    });

    expect(message).toEqual({
      type: 'VOICE',
      content: '',
      media_url: 'http://localhost:4000/uploads/a.m4a',
      media_metadata: {
        duration: 7,
        waveform: [0.2, 0.4],
        mime_type: VOICE_NOTE_MIME_TYPE,
        file_name: 'a.m4a',
      },
    });
  });

  it('sends a voice note without a text body', () => {
    // The body is empty because there is no text to seal — and the media
    // itself travels unencrypted, exactly as it does in the browser.
    const message = VoiceNoteService.buildMessage({
      url: '/uploads/a.m4a',
      absoluteUrl: 'http://localhost:4000/uploads/a.m4a',
      fileName: 'a.m4a',
      mimeType: VOICE_NOTE_MIME_TYPE,
      duration: 1,
      waveform: [],
    });
    expect(message.content).toBe('');
  });

  // ── the server's allow-list ───────────────────────────────────────

  it('records a type the server accepts', () => {
    // The phone's recorder writes `audio/mp4` (the `.m4a` container). The
    // server's allow-list knew the browser's `audio/webm` and not this one,
    // so **every** voice note the phone sent was refused with "File type
    // not allowed: audio/mp4" — a defect only a real device could find.
    // The type the recorder produces must be on the server's list.
    const serverSource = path.resolve(
      __dirname,
      '..',
      '..',
      'backend',
      'src',
      'services',
      'media.service.ts',
    );
    if (!fs.existsSync(serverSource)) return; // The phone tested on its own.

    const source = fs.readFileSync(serverSource, 'utf8');
    const listMatch = source.match(/ALLOWED_MIME_TYPES\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
    expect(listMatch).not.toBeNull();

    const serverTypes = Array.from(listMatch![1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
    expect(serverTypes).toContain(VOICE_NOTE_MIME_TYPE);
  });
});
