/**
 * A `TextDecoder` that understands `utf-16le` for React Native.
 *
 * Expo SDK 57 installs a UTF-8-only `TextDecoder` as a global (its "winter"
 * runtime polyfill), and Hermes has no built-in one. `curve25519-ts` — the
 * Curve25519 implementation behind `libsignal-protocol-typescript` — builds
 * its lookup tables from a `utf-16le` string while its *module body* runs:
 *
 *     var UTF16Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : undefined;
 *
 * On a real device that constructor throws
 * `RangeError: Unknown encoding: utf-16le`, so importing libsignal crashes the
 * app the first time the client publishes its pre-key bundle (i.e. right
 * after login). The Jest suite hid the defect by replacing the global decoder
 * with Node's; a phone has no such fallback, so the app installs its own.
 *
 * The patched decoder keeps the platform decoder for every encoding it
 * already supports and only adds the UTF-16 family, so `fetch` bodies and
 * every other consumer keep working exactly as before.
 */

/** Marks the patched constructor so it is never wrapped twice. */
const PATCH_MARKER = '__twineTextDecoderPolyfill';

/** The WHATWG UTF-16 labels, including the aliases browsers accept. */
const UTF16_LABELS = new Set(['utf-16', 'utf-16le', 'utf-16be', 'ucs-2', 'unicode']);

type DecodeOptions = { stream?: boolean };

interface Decoder {
  decode(input?: unknown, options?: DecodeOptions): string;
  readonly encoding: string;
}

interface DecoderOptions {
  fatal?: boolean;
  ignoreBOM?: boolean;
}

type DecoderConstructor = new (
  label?: string,
  options?: DecoderOptions,
) => Decoder;

function normalizeLabel(label: unknown): string {
  return String(label ?? 'utf-8').trim().toLowerCase();
}

function currentDecoder(): DecoderConstructor | null {
  const candidate = (globalThis as any).TextDecoder;
  return typeof candidate === 'function' ? (candidate as DecoderConstructor) : null;
}

/** Does the platform decoder accept this label? */
function supportsLabel(label: string): boolean {
  const Decoder = currentDecoder();
  if (!Decoder) return false;
  try {
    new Decoder(label);
    return true;
  } catch {
    return false;
  }
}

function toBytes(input: unknown): Uint8Array {
  if (input === undefined || input === null) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  const tag = (input as any)?.[Symbol.toStringTag];
  if (tag === 'ArrayBuffer' || tag === 'SharedArrayBuffer') {
    return new Uint8Array(input as ArrayBuffer);
  }
  throw new TypeError('The input must be an ArrayBuffer or ArrayBufferView');
}

function concatBytes(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first, 0);
  out.set(second, first.length);
  return out;
}

/** UTF-16 code units → a JavaScript string (surrogate pairs included). */
function decodeUtf16(bytes: Uint8Array, littleEndian: boolean): string {
  const units = new Uint16Array(bytes.length >> 1);
  for (let i = 0; i < units.length; i++) {
    const low = bytes[2 * i];
    const high = bytes[2 * i + 1];
    units[i] = littleEndian ? low | (high << 8) : (low << 8) | high;
  }
  // Hermes caps the variadic argument list; chunk the conversion.
  const CHUNK = 4096;
  let out = '';
  for (let i = 0; i < units.length; i += CHUNK) {
    out += String.fromCharCode.apply(
      null,
      Array.from(units.subarray(i, i + CHUNK)) as number[],
    );
  }
  return out;
}

/**
 * UTF-8 fallback, used only when the platform has no `TextDecoder` at all
 * (plain Hermes without Expo's polyfill).
 */
function decodeUtf8(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const byte = bytes[i++];
    let code: number;
    if (byte < 0x80) {
      code = byte;
    } else if (byte >= 0xc0 && byte < 0xe0) {
      code = ((byte & 0x1f) << 6) | (bytes[i++] & 0x3f);
    } else if (byte >= 0xe0 && byte < 0xf0) {
      code = ((byte & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    } else {
      code =
        ((byte & 0x07) << 18) |
        ((bytes[i++] & 0x3f) << 12) |
        ((bytes[i++] & 0x3f) << 6) |
        (bytes[i++] & 0x3f);
    }
    if (code > 0xffff) {
      code -= 0x10000;
      out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
    } else {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

function createPatchedDecoder(Native: DecoderConstructor | null): DecoderConstructor {
  class PatchedTextDecoder implements Decoder {
    private readonly delegate: Decoder | null;
    private readonly label: string;
    private readonly ignoreBOM: boolean;
    private littleEndian: boolean;
    private pending = new Uint8Array(0);
    private started = false;

    constructor(label?: string, options?: DecoderOptions) {
      this.label = normalizeLabel(label);
      this.ignoreBOM = options?.ignoreBOM === true;
      if (UTF16_LABELS.has(this.label)) {
        this.delegate = null;
        // "utf-16" follows the BOM when there is one and is big-endian
        // otherwise, per the WHATWG encoding standard.
        this.littleEndian = this.label !== 'utf-16be';
      } else {
        if (Native) {
          // The platform decoder keeps its own "unknown encoding" behaviour.
          this.delegate = new Native(label, options);
        } else {
          this.delegate = {
            encoding: 'utf-8',
            decode: (input?: unknown, decodeOptions?: DecodeOptions) =>
              decodeUtf8(toBytes(input)),
          };
        }
        this.littleEndian = false;
      }
    }

    get encoding(): string {
      if (this.delegate) return this.delegate.encoding;
      return this.littleEndian ? 'utf-16le' : 'utf-16be';
    }

    decode(input?: unknown, options?: DecodeOptions): string {
      if (this.delegate) return this.delegate.decode(input, options);

      const bytes = toBytes(input);
      const data = this.pending.length ? concatBytes(this.pending, bytes) : bytes;
      let end = data.length;
      if (options?.stream) {
        // A dangling odd byte belongs to the next chunk.
        end = data.length - (data.length % 2);
        this.pending = data.slice(end);
      } else {
        this.pending = new Uint8Array(0);
      }

      let view = data.subarray(0, end);
      if (!this.started && view.length >= 2) {
        const littleEndianBOM = view[0] === 0xff && view[1] === 0xfe;
        const bigEndianBOM = view[0] === 0xfe && view[1] === 0xff;
        if (this.label === 'utf-16' && bigEndianBOM) {
          this.littleEndian = false;
        }
        if (
          !this.ignoreBOM &&
          ((this.littleEndian && littleEndianBOM) || (!this.littleEndian && bigEndianBOM))
        ) {
          view = view.subarray(2);
        }
      }
      this.started = true;
      return decodeUtf16(view, this.littleEndian);
    }
  }

  (PatchedTextDecoder as any)[PATCH_MARKER] = true;
  return PatchedTextDecoder as unknown as DecoderConstructor;
}

/**
 * Make sure the global `TextDecoder` can decode `utf-16le`.
 *
 * Safe to call repeatedly: a platform decoder that already understands the
 * label is left untouched, and the patched decoder is never wrapped twice.
 */
export function ensureTextDecoderSupportsUtf16Le(): void {
  const Native = currentDecoder();
  if (Native && (Native as any)[PATCH_MARKER]) return;
  if (supportsLabel('utf-16le')) return;
  (globalThis as any).TextDecoder = createPatchedDecoder(Native);
}

export default ensureTextDecoderSupportsUtf16Le;
