/**
 * Stand-in for `expo-file-system` that keeps the real contract.
 *
 * The app reads a picked or recorded file as base64 (`new File(uri).base64()`)
 * before it uploads it. The file itself cannot exist on a test machine, so
 * the mock answers with the content the test filed under the URI.
 */
import { __fileSystemController } from './expo-file-system.controller';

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
    return __fileSystemController.contentFor(this.uri);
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
