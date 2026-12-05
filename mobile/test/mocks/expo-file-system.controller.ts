/**
 * The content the `expo-file-system` stand-in hands out.
 *
 * A test files the content of a URI here and the mock's `File` answers it,
 * so the upload path can be exercised without a real file on a real device.
 *
 * A file can also declare its **size** (in bytes) and its **mime type** —
 * the two things the real `File` reports and the app needs. Without them
 * the size falls back to the length of the content, which is what the
 * voice-note test needs.
 */
interface MockFile {
  content: string;
  size?: number;
  type?: string;
}

export const __fileSystemController = {
  /** The known files: URI -> file. */
  files: new Map<string, MockFile>(),

  /** The content a URI holds. An unknown URI reads as empty. */
  contentFor(uri: string): string {
    return this.files.get(uri)?.content ?? '';
  },

  /** The size a URI holds, in bytes. */
  sizeFor(uri: string): number {
    const file = this.files.get(uri);
    if (!file) return 0;
    if (typeof file.size === 'number') return file.size;
    return file.content.length;
  },

  /** The mime type a URI holds. An unknown URI has none. */
  typeFor(uri: string): string {
    return this.files.get(uri)?.type ?? '';
  },

  /** File a piece of content under a URI. */
  set(uri: string, content: string, options?: { size?: number; type?: string }): void {
    this.files.set(uri, { content, ...(options ?? {}) });
  },

  /** Forget every file. */
  reset(): void {
    this.files.clear();
  },
};
