import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import api, { ApiError } from './api';
import {documentLimit,inlineLimit,uploadLargeDocument,type TransferControls} from './largeDocument';

/**
 * The file-attachment rules.
 *
 * A **file** on the phone is a document the user picks from the device
 * (`expo-document-picker`), not a photo or a video (`expo-image-picker`).
 * The phone reads small files as base64 and streams larger documents in parts, uploads them
 * to the backend and sends a `FILE` message that carries the media URL and
 * the metadata — the same shape the browser client sends and renders
 * (`client/src/components/MessageInput.tsx` →
 * `client/src/components/MessageArea.tsx`).
 *
 * ## Why the pick returns a `content://` URI, and how it is read
 *
 * Two device facts, both found on a real Android phone in Expo Go:
 *
 * 1. **The picker must not copy the file into its cache directory.** With
 *    `copyToCacheDirectory: true` the asset URI is a `file://` path under
 *    Expo Go's *host* cache (`/data/user/0/host.exp.exponent/cache/…`).
 *    Every file-system permission check resolves a `file://` path through
 *    `FilePermissionService`, whose internal paths are the *host* app's
 *    `filesDir`/`cacheDir` — and Expo Go sandboxes each experience, so the
 *    picked file is outside them and the read is refused. A `content://` URI
 *    short-circuits that check entirely, so the pick asks for the raw picker
 *    URI instead.
 * 2. **The read is the SDK 54+ `File` class, not the legacy reader.** The
 *    legacy `readAsStringAsync` funnels a pick through `getInputStream`,
 *    whose scheme whitelist only knows `file`, `asset`, a bare path and the
 *    *external-storage* SAF host — the picker's own provider
 *    (`com.android.providers.downloads.documents`) is not on it, so the read
 *    throws *"Unsupported scheme for location …"*. `File.base64()` opens a
 *    `content://` URI through the `ContentResolver`, which is what the
 *    provider granted `READ` to. That is the whole reason for the import
 *    below: it is not a preference, it is the one that works on device.
 *
 * Everything that can be decided without the device lives here, so the flow
 * can be tested without a picker: the name, the mime type, the size, the
 * server's own limits, and the upload.
 *
 * ## The limits are the server's
 *
 * The backend refuses a file that is too big or whose type it does not
 * accept (`backend/src/services/media.service.ts`). The phone checks the
 * same two rules **before** the upload, with the server's own words, so the
 * user does not wait for an unsupported upload. Above 50 MiB the gateway
 * requires its large-document route and a seekable source.
 *
 * The two lists are a copy, so they can drift. The copy is checked against
 * the server's source by `mobile/__tests__/fileAttachments.test.tsx` — if the
 * backend widens the list, that test fails until the phone's list follows.
 */

/** The machine-readable codes the file-attachment service raises. */
export const FILE_ATTACHMENT_ERROR_CODES = {
  pickFailed: 'FILE_PICK_FAILED',
  readFailed: 'FILE_READ_FAILED',
  empty: 'FILE_EMPTY',
  tooLarge: 'FILE_TOO_LARGE',
  typeNotAllowed: 'FILE_TYPE_NOT_ALLOWED',
  uploadFailed: 'FILE_UPLOAD_FAILED',
  responseInvalid: 'FILE_UPLOAD_RESPONSE_INVALID',
} as const;

/** The server's upload limit in megabytes — `backend/src/services/media.service.ts`. */
export const MAX_ATTACHMENT_SIZE_MB = documentLimit / (1024 * 1024);

/** The server's upload limit in bytes. */
export const MAX_ATTACHMENT_SIZE_BYTES = MAX_ATTACHMENT_SIZE_MB * 1024 * 1024;

/**
 * The file types the server accepts — `backend/src/services/media.service.ts`.
 *
 * The server lowercases and trims the type before it looks it up, and it
 * does **not** strip a `; charset=…` parameter. The phone therefore sends a
 * bare type: `text/plain; charset=utf-8` would be refused by the server,
 * while `text/plain` is accepted.
 */
export const ALLOWED_ATTACHMENT_MIME_TYPES: readonly string[] = [
  // Images
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  // Video
  'video/mp4',
  'video/quicktime',
  'video/webm',
  // Audio
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  // MPEG-4 audio (`.m4a`) — what the phone's recorder produces.
  'audio/mp4',
  'audio/x-m4a',
  // Documents
  'application/pdf',
  // Text/common files
  'application/json',
  'text/plain',
];

/**
 * The type a file extension implies.
 *
 * The picker does not always report a mime type (some Android providers do
 * not). The extension is the next best thing, and it is only a **fallback**:
 * a type the picker or the file system reports is always preferred, because
 * the extension can lie (`report.pdf.txt` is a text file).
 */
const EXTENSION_MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  pdf: 'application/pdf',
  json: 'application/json',
  txt: 'text/plain',
  text: 'text/plain',
  log: 'text/plain',
};

/**
 * The bare mime type the server is told.
 *
 * A parameter (`text/plain; charset=utf-8`) is dropped, and the type is
 * lowercased and trimmed — the same normalisation the server does before it
 * looks the type up.
 */
export function normaliseMimeType(mimeType?: string | null): string {
  return (mimeType || '').split(';')[0].trim().toLowerCase();
}

/** The mime type a file name implies, or an empty string. */
export function mimeTypeFromName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0 || dot === fileName.length - 1) return '';
  return EXTENSION_MIME_TYPES[fileName.slice(dot + 1).toLowerCase()] ?? '';
}

/**
 * How many bytes a base64 string carries.
 *
 * The picker does not always report a size — some Android providers answer
 * `undefined` — and the server needs the real one, so the length of the
 * content is the fallback. Base64 spends four characters on three bytes, and
 * the trailing `=` padding is not data.
 */
export function base64ByteLength(base64Data: string): number {
  if (!base64Data) return 0;
  const padding = base64Data.endsWith('==') ? 2 : base64Data.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64Data.length * 3) / 4) - padding);
}

/** A file the user picked, read and checked — not uploaded yet. */
export interface PickedFile {
  /** Where the file lives on the device. */
  uri: string;
  /** The name the user sees. */
  fileName: string;
  /** The bare mime type the server will be told. */
  mimeType: string;
  /** The size in bytes. */
  size: number;
  /** The file's content, base64-encoded. */
  base64Data: string;
}

/** A file the server accepted. */
export interface UploadedFile {
  /** The path the server returned. */
  url: string;
  /** The absolute URL the clients fetch. */
  absoluteUrl: string;
  /** The name the file has on the server. */
  fileName: string;
  /** The mime type the server stored it under. */
  mimeType: string;
  /** The size in bytes. */
  size: number;
}

/** The message a file becomes. */
export interface FileAttachmentMessage {
  type: 'FILE';
  content: '';
  media_url: string;
  media_metadata: {
    file_name: string;
    mime_type: string;
    size: number;
  };
}

/**
 * The file-attachment service.
 *
 * The upload goes through the public `call<T>()` seam, so the request
 * building, the error mapping (`ApiError` with the server's status, message
 * and code) and the response parsing are the real ones.
 */
export class FileAttachmentService {
  /**
   * Open the system picker and read what the user chose.
   *
   * A **cancelled** pick is a quiet no-op: the method answers `null`, and
   * the caller sends nothing. It is not an error — the user changed their
   * mind, and the app must not shout at them for it.
   *
   * The two refusals the server would make are made here first, with the
   * server's own words, so a file the server will not take never travels
   * over the network.
   */
  static async pick(): Promise<PickedFile | null> {
    let result: DocumentPicker.DocumentPickerResult;
    try {
      result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        // Deliberately **false**: the cache copy would be a `file://` path
        // under Expo Go's host app, which the file-system permission check
        // refuses. The raw picker URI is a `content://` URI, and both
        // file-system modules grant `READ` for a content scheme without a
        // path check (see the banner at the top of this file).
        copyToCacheDirectory: false,
        multiple: false,
      });
    } catch {
      throw new ApiError(
        'The file picker could not be opened',
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.pickFailed,
      );
    }

    if (result?.canceled) return null;

    const asset = result?.assets?.[0];
    // A pick that produced no asset is a pick that produced nothing —
    // nothing to attach, and nothing to complain about.
    if (!asset) return null;

    const fileName = asset.name || 'file';
    const mimeType =
      normaliseMimeType(asset.mimeType) ||
      mimeTypeFromName(fileName) ||
      // Nothing said what the file is. The server refuses this type with
      // the very same words, so the user is told the truth either way.
      'application/octet-stream';

    // The server's refusals, in the server's order: the type first, then
    // the empty file, then the size.
    if (!ALLOWED_ATTACHMENT_MIME_TYPES.includes(mimeType)) {
      throw new ApiError(
        `File type not allowed: ${mimeType}`,
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.typeNotAllowed,
      );
    }

    // A size the picker reported is checked **before** the read, so a file
    // the server would refuse never travels across the JS bridge.
    const reportedSize = typeof asset.size === 'number' ? asset.size : null;
    const sourceSize = reportedSize ?? new File(asset.uri).size;

    if (reportedSize === 0) {
      throw new ApiError(
        'Uploaded file is empty',
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.empty,
      );
    }

    if (!Number.isSafeInteger(sourceSize) || sourceSize < 0 || sourceSize > MAX_ATTACHMENT_SIZE_BYTES) {
      throw new ApiError(
        `File exceeds the ${MAX_ATTACHMENT_SIZE_MB} MB upload limit`,
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.tooLarge,
      );
    }

    if (sourceSize > inlineLimit) {
      if (mimeType === 'application/json') throw new ApiError('JSON files must be 50 MiB or smaller');
      return {uri:asset.uri,fileName,mimeType,size:sourceSize,base64Data:''};
    }
    let base64Data: string;
    try {
      // The SDK 54+ `File` class opens a `content://` URI through the
      // `ContentResolver`, which is where the picker's read grant lives (see
      // the banner at the top of this file).
      base64Data = await new File(asset.uri).base64();
    } catch {
      throw new ApiError(
        'The picked file could not be read',
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.readFailed,
      );
    }

    if (!base64Data) {
      throw new ApiError(
        'Uploaded file is empty',
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.empty,
      );
    }

    // The picker's own size is preferred; the content is the fallback when it
    // did not report one. The size check is repeated for that case, because
    // the read had to happen before the size was known.
    const size = reportedSize ?? base64ByteLength(base64Data);

    if (size > MAX_ATTACHMENT_SIZE_BYTES) {
      throw new ApiError(
        `File exceeds the ${MAX_ATTACHMENT_SIZE_MB} MB upload limit`,
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.tooLarge,
      );
    }

    return { uri: asset.uri, fileName, mimeType, size, base64Data };
  }

  /**
   * Upload a picked file and answer what the server stored.
   *
   * A 2xx answer without a media URL is a failure: a file that was not
   * stored is not an attachment.
   *
   * A refusal is re-thrown **as it came**: the server's own words (the
   * message and the status) are what the user is shown.
   */
  static async upload(picked: PickedFile, controls?:TransferControls): Promise<UploadedFile> {
    let response: {
      media?: { url?: string; fileName?: string; fileSize?: number; mimeType?: string };
    };
    try {
      response = picked.size > inlineLimit ? await uploadLargeDocument(picked,controls)
        : await api.uploadMedia(picked.base64Data, picked.fileName, picked.mimeType);
    } catch (err) {
      // The server's refusal — "File content does not match declared MIME
      // type: …" and friends — is the answer the user needs. It is passed
      // on untouched.
      if (err instanceof ApiError) throw err;
      if (picked.size>inlineLimit && err instanceof Error) throw err;
      throw new ApiError(
        'The file could not be uploaded',
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.uploadFailed,
      );
    }

    const url = response?.media?.url;
    if (!url) {
      throw new ApiError(
        'The server did not return the file',
        undefined,
        FILE_ATTACHMENT_ERROR_CODES.responseInvalid,
      );
    }

    const absoluteUrl = url.startsWith('http') ? url : api.getApiOrigin() + url;

    return {
      url,
      absoluteUrl,
      fileName: response?.media?.fileName || picked.fileName,
      mimeType: response?.media?.mimeType || picked.mimeType,
      size:
        typeof response?.media?.fileSize === 'number'
          ? response.media.fileSize
          : picked.size,
    };
  }

  /**
   * The message a file becomes.
   *
   * The shape is the browser's: `type: 'FILE'`, the media URL and the
   * metadata (`file_name`, `mime_type`, `size`).
   *
   * The **body is empty**, and that is deliberate. The browser invents a
   * caption for a file it sends (`📎 Shared file: name (KB) KB`,
   * `client/src/components/MessageInput.tsx`) and seals it; the phone has no
   * caption to seal, and its `FILE` bubble already renders the name and the
   * size from the metadata (`MessageBubble.tsx`), so a generated caption
   * would only repeat them. Sending nothing is the honest choice: the name
   * and size travel in the metadata, and no plaintext body is put on a
   * conversation that is supposed to be encrypted — a plaintext body there
   * would be exactly the leak the seal exists to prevent.
   *
   * The media itself travels unencrypted, in the phone and in the browser
   * alike — the file is on the server's disk, not in the ciphertext.
   */
  static buildMessage(uploaded: UploadedFile): FileAttachmentMessage {
    return {
      type: 'FILE',
      content: '',
      media_url: uploaded.absoluteUrl,
      media_metadata: {
        file_name: uploaded.fileName,
        mime_type: uploaded.mimeType,
        size: uploaded.size,
      },
    };
  }
}

export default FileAttachmentService;
