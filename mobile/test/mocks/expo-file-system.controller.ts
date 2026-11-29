/**
 * The content the `expo-file-system` stand-in hands out.
 *
 * A test files the content of a URI here and the mock's `File` answers it,
 * so the upload path can be exercised without a real file on a real device.
 */
export const __fileSystemController = {
  /** The known files: URI -> content. */
  files: new Map<string, string>(),

  /** The content a URI holds. An unknown URI reads as empty. */
  contentFor(uri: string): string {
    return this.files.get(uri) ?? '';
  },

  /** File a piece of content under a URI. */
  set(uri: string, content: string): void {
    this.files.set(uri, content);
  },

  /** Forget every file. */
  reset(): void {
    this.files.clear();
  },
};
