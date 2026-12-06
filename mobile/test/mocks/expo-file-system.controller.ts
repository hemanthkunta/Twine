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

  /**
   * Every read, in order, and **which** API served it.
   *
   * The attachment read must go through the SDK 54+ `File` class: the legacy
   * reader's scheme whitelist refuses the document picker's own provider on a
   * real Android device. Recording the calls lets a test pin that path, not
   * just its result.
   */
  reads: [] as Array<{ uri: string; encoding?: string; via: 'legacy' | 'file' }>,

  /** The content a URI holds. An unknown URI reads as empty. */
  contentFor(uri: string): string {
    return this.files.get(uri)?.content ?? '';
  },

  /** Read a URI through the legacy reader, recording the call. */
  read(uri: string, encoding?: string): string {
    this.reads.push({ uri, encoding, via: 'legacy' });
    return this.answer(uri);
  },

  /** Read a URI through the `File` class, recording the call. */
  readViaFile(uri: string): string {
    this.reads.push({ uri, via: 'file' });
    return this.answer(uri);
  },

  /** The content a URI holds. An unknown URI rejects, as the real one does. */
  answer(uri: string): string {
    if (!this.files.has(uri)) {
      throw new Error(`Unable to read the file at ${uri}`);
    }
    return this.contentFor(uri);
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

  /** Forget every file and every recorded read. */
  reset(): void {
    this.files.clear();
    this.reads.length = 0;
  },
};
