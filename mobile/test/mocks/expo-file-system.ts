/**
 * Stand-in for `expo-file-system` that keeps the real contract.
 *
 * The app reads a file as base64 before it uploads it, through **two** entry
 * points:
 *
 *   * `expo-file-system` → `new File(uri).base64()` — the file-attachment
 *     flow and the photo path. On a real Android device this opens a
 *     `content://` URI through the `ContentResolver`, which is what the
 *     document picker's provider grants `READ` to.
 *   * `expo-file-system/legacy` → `readAsStringAsync(uri, { encoding })` —
 *     kept for the paths that still use it. Its scheme whitelist refuses the
 *     picker's own provider, so the attachment flow must not take it.
 *
 * The file itself cannot exist on a test machine, so the mock answers with the
 * content the test filed under the URI.
 */
import { __fileSystemController } from './expo-file-system.controller';

/** The encodings the legacy reader understands. */
export enum EncodingType {
  UTF8 = 'utf8',
  Base64 = 'base64',
}

/**
 * The legacy reader — the one that works on a picked file.
 *
 * The real module answers the file's content in the requested encoding and
 * rejects an unreadable URI. A UTF-8 read of a file the test filed as base64
 * has no meaning here, so it is answered with the same content: the app only
 * ever asks for base64. Every call is recorded, so a test can pin **which**
 * read path the app took (the `File` class refuses a picked cache file on a
 * real device; this one does not).
 */
export async function readAsStringAsync(
  uri: string,
  options?: { encoding?: EncodingType | 'utf8' | 'base64' },
): Promise<string> {
  return __fileSystemController.read(uri, options?.encoding);
}

/** A file on the device. */
export class File {
  readonly uri: string;
  readonly name: string;
  readonly size: number;
  /** The mime type the file system reports for the file. */
  readonly type: string;

  constructor(uri: string) {
    this.uri = uri;
    this.name = uri.split('/').pop() || 'file';
    this.size = __fileSystemController.sizeFor(uri);
    this.type = __fileSystemController.typeFor(uri);
  }

  /** The file's content, base64-encoded. */
  async base64(): Promise<string> {
    return __fileSystemController.readViaFile(this.uri);
  }

  /** The file's content as text. */
  async text(): Promise<string> {
    return __fileSystemController.contentFor(this.uri);
  }

  /** Whether the file exists. */
  exists(): boolean {
    return __fileSystemController.contentFor(this.uri) !== '';
  }

  /** The file's size in bytes. */
  get sizeInBytes(): number {
    return this.size;
  }
}

/** A directory on the device. */
export class Directory {
  readonly uri: string;

  constructor(uri: string) {
    this.uri = uri;
  }

  exists(): boolean {
    return false;
  }
}

/** The legacy API the app does not use, kept so the import does not break. */
export const Paths = {
  document: { uri: 'file:///documents' },
  cache: { uri: 'file:///cache' },
};

/** The legacy API the app does not use, kept so the import does not break. */
export function documentDirectory(): string {
  return 'file:///documents';
}

/** The legacy API the app does not use, kept so the import does not break. */
export function cacheDirectory(): string {
  return 'file:///cache';
}
