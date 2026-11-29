import api, { ApiError } from './api';

/**
 * The voice-note rules.
 *
 * A voice note is a **real** recording: the phone records the microphone
 * (`expo-audio`), uploads the file to the backend and sends a `VOICE`
 * message that carries the media URL, the duration and the waveform —
 * exactly the shape the browser client sends and renders
 * (`client/src/components/VoiceRecorder.tsx` →
 * `client/src/components/MessageArea.tsx`).
 *
 * Everything that can be decided without the device lives here, so it can
 * be tested without a microphone: the waveform's shape, the duration's
 * format, the file name, and the upload.
 */

/** The machine-readable codes the voice-note service raises. */
export const VOICE_NOTE_ERROR_CODES = {
  microphoneDenied: 'MICROPHONE_DENIED',
  recorderUnavailable: 'RECORDER_UNAVAILABLE',
  recordingFailed: 'RECORDING_FAILED',
  recordingEmpty: 'RECORDING_EMPTY',
  tooLong: 'VOICE_NOTE_TOO_LONG',
  uploadFailed: 'VOICE_NOTE_UPLOAD_FAILED',
  responseInvalid: 'VOICE_NOTE_RESPONSE_INVALID',
} as const;

/** A voice note longer than this is refused — the browser's cap is the same. */
export const MAX_VOICE_NOTE_SECONDS = 300;

/** How many bars the waveform carries. The browser keeps 48 live bars. */
export const WAVEFORM_BUCKETS = 48;

/** The mime type the phone records with (`HIGH_QUALITY` → an `.m4a`). */
export const VOICE_NOTE_MIME_TYPE = 'audio/mp4';

/** A recording that has been captured but not yet uploaded. */
export interface VoiceRecording {
  /** The file's content, base64-encoded (no data-URI prefix). */
  base64Data: string;
  /** The name the file gets on the server. */
  fileName: string;
  /** The file's mime type. */
  mimeType: string;
  /** How long the recording is, in seconds. */
  duration: number;
  /** The amplitude bars, each between 0 and 1. */
  waveform: number[];
}

/** A voice note that the server accepted. */
export interface UploadedVoiceNote {
  /** The path the server returned. */
  url: string;
  /** The absolute URL the clients fetch. */
  absoluteUrl: string;
  fileName: string;
  mimeType: string;
  duration: number;
  waveform: number[];
}

/** The message a voice note becomes. */
export interface VoiceNoteMessage {
  type: 'VOICE';
  content: '';
  media_url: string;
  media_metadata: {
    duration: number;
    waveform: number[];
    mime_type: string;
    file_name: string;
  };
}

/**
 * `m:ss`, the way a phone shows a duration.
 *
 * An unknown duration is an empty string — never a zero, which would read
 * as "a voice note of no length".
 */
export function formatDuration(seconds?: number | null): string {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '';
  }
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * The file extension a mime type implies.
 *
 * The extension is what the browser's `<audio>` element uses to pick a
 * decoder, so it has to match the file the recorder really produced.
 */
export function extensionForMimeType(mimeType: string): string {
  const clean = (mimeType || '').split(';')[0].trim().toLowerCase();
  switch (clean) {
    case 'audio/mp4':
    case 'audio/x-m4a':
      return 'm4a';
    case 'audio/aac':
      return 'aac';
    case 'audio/mpeg':
    case 'audio/mp3':
      return 'mp3';
    case 'audio/ogg':
      return 'ogg';
    case 'audio/webm':
      return 'webm';
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav';
    case 'audio/3gpp':
      return '3gp';
    default:
      return 'm4a';
  }
}

/**
 * The file name a recording gets.
 *
 * The name carries the moment it was recorded, so two voice notes in the
 * same conversation do not overwrite each other on the server.
 */
export function voiceNoteFileName(timestamp: number, mimeType = VOICE_NOTE_MIME_TYPE): string {
  return `voice_note_${timestamp}.${extensionForMimeType(mimeType)}`;
}

/**
 * The amplitude bars of a recording.
 *
 * The phone samples the microphone while it records and gets one level per
 * buffer; the browser does the same with a Web Audio analyser. This folds
 * those levels into a fixed number of bars — the **peak** of each bucket,
 * so a short loud spike is not averaged away — and keeps the absolute
 * level, because a quiet recording should look quiet.
 *
 * A recording with no samples at all yields no bars: the caller decides
 * what to show then, and the clients fall back to a flat placeholder (the
 * browser does the same for a message without a waveform).
 */
export function buildWaveform(
  samples: number[],
  buckets: number = WAVEFORM_BUCKETS,
): number[] {
  if (!Array.isArray(samples) || samples.length === 0) return [];
  if (!Number.isFinite(buckets) || buckets <= 0) return [];

  const levels = samples
    .filter((value) => Number.isFinite(value))
    .map((value) => Math.min(1, Math.max(0, Math.abs(value))));

  if (levels.length === 0) return [];

  const result: number[] = [];
  const bucketSize = levels.length / buckets;

  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const start = Math.floor(bucket * bucketSize);
    const end = Math.max(start + 1, Math.floor((bucket + 1) * bucketSize));
    let peak = 0;
    for (let index = start; index < end && index < levels.length; index += 1) {
      if (levels[index] > peak) peak = levels[index];
    }
    result.push(Number(peak.toFixed(3)));
  }

  return result;
}

/**
 * The voice-note service.
 *
 * The upload goes through the public `call<T>()` seam, so the request
 * building, the error mapping (`ApiError` with the server's status, message
 * and code) and the response parsing are the real ones.
 */
export class VoiceNoteService {
  /**
   * Upload a recording and answer what the server stored.
   *
   * A 2xx answer without a media URL is a failure: a voice note that was
   * not stored is not a voice note.
   */
  static async upload(recording: VoiceRecording): Promise<UploadedVoiceNote> {
    if (!recording.base64Data) {
      throw new ApiError(
        'The recording was empty',
        undefined,
        VOICE_NOTE_ERROR_CODES.recordingEmpty,
      );
    }

    if (recording.duration > MAX_VOICE_NOTE_SECONDS) {
      throw new ApiError(
        `A voice note can be at most ${Math.round(MAX_VOICE_NOTE_SECONDS / 60)} minutes long`,
        undefined,
        VOICE_NOTE_ERROR_CODES.tooLong,
      );
    }

    let response: { media?: { url?: string; fileName?: string; mimeType?: string } };
    try {
      response = await api.call<{ media?: { url?: string; fileName?: string; mimeType?: string } }>(
        'POST',
        '/media/upload',
        {
          base64Data: recording.base64Data,
          fileName: recording.fileName,
          mimeType: recording.mimeType,
          waveform: recording.waveform,
        },
      );
    } catch (err: any) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(
        'The voice note could not be uploaded',
        undefined,
        VOICE_NOTE_ERROR_CODES.uploadFailed,
      );
    }

    const url = response?.media?.url;
    if (!url) {
      throw new ApiError(
        'The server did not return the voice note',
        undefined,
        VOICE_NOTE_ERROR_CODES.responseInvalid,
      );
    }

    const absoluteUrl = url.startsWith('http') ? url : api.getApiOrigin() + url;

    return {
      url,
      absoluteUrl,
      fileName: response?.media?.fileName || recording.fileName,
      mimeType: response?.media?.mimeType || recording.mimeType,
      duration: recording.duration,
      waveform: recording.waveform,
    };
  }

  /**
   * The message a voice note becomes.
   *
   * The shape is the browser's: `type: 'VOICE'`, an empty body, the media
   * URL and the metadata. The body is empty because **there is no text to
   * seal** — exactly as for every other attachment, the media itself is
   * not encrypted, in the phone and in the browser alike.
   */
  static buildMessage(uploaded: UploadedVoiceNote): VoiceNoteMessage {
    return {
      type: 'VOICE',
      content: '',
      media_url: uploaded.absoluteUrl,
      media_metadata: {
        duration: uploaded.duration,
        waveform: uploaded.waveform,
        mime_type: uploaded.mimeType,
        file_name: uploaded.fileName,
      },
    };
  }
}

export default VoiceNoteService;
