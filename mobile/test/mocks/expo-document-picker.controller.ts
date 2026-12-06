/**
 * What the `expo-document-picker` stand-in answers.
 *
 * The system picker cannot open on a test machine, so the test says what
 * the picker would have returned: a document, a cancellation, or a failure.
 */
export interface MockPickerAsset {
  /**
   * Where the file lives.
   *
   * With `copyToCacheDirectory: false` this is the raw picker URI — a
   * `content://` URI on Android, not a `file://` cache path.
   */
  uri: string;
  /** The name the user sees. */
  name?: string;
  /** The type the provider reported. */
  mimeType?: string;
  /** The size in bytes. */
  size?: number;
}

export interface MockPickerResult {
  canceled: boolean;
  assets: MockPickerAsset[] | null;
}

export const __documentPickerController = {
  /** What the next pick answers. `null` means "the user cancelled". */
  result: null as MockPickerResult | null,

  /** The failure the next pick raises, if any. */
  error: null as Error | null,

  /** Every call the picker received — the options the app asked for. */
  calls: [] as Array<Record<string, unknown>>,

  /** The picker answers with a document. */
  succeed(asset: MockPickerAsset): void {
    this.result = { canceled: false, assets: [asset] };
    this.error = null;
  },

  /** The user closed the picker without choosing anything. */
  cancel(): void {
    this.result = { canceled: true, assets: null };
    this.error = null;
  },

  /** The picker itself failed. */
  fail(message = 'the picker failed'): void {
    this.result = null;
    this.error = new Error(message);
  },

  /** Forget every answer. */
  reset(): void {
    this.result = null;
    this.error = null;
    this.calls = [];
  },
};
