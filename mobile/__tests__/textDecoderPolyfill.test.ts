import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from 'node:util';
import {
  ensureTextDecoderSupportsUtf16Le,
} from '../src/services/textDecoderPolyfill';
import { Utf8OnlyTextDecoder } from '../test/helpers/utf8OnlyTextDecoder';

/**
 * The `utf-16le` decoder the device needs.
 *
 * `curve25519-ts` — the Curve25519 implementation behind
 * `libsignal-protocol-typescript` — builds its lookup tables from a
 * `utf-16le` string while its module body runs:
 *
 *     var UTF16Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : undefined;
 *
 * Expo's runtime installs a UTF-8-only decoder as a global, so on a real
 * device that constructor throws `RangeError: Unknown encoding: utf-16le` and
 * the app dies the moment libsignal is imported — i.e. right after login,
 * when the client publishes its pre-key bundle.
 */
function utf16leBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[2 * i] = code & 0xff;
    out[2 * i + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function utf8Bytes(text: string): Uint8Array {
  return new Uint8Array(new NodeTextEncoder().encode(text));
}

describe('TextDecoder utf-16le polyfill', () => {
  const original = (globalThis as any).TextDecoder;

  afterEach(() => {
    (globalThis as any).TextDecoder = original;
  });

  it('gives the app a decoder that understands utf-16le', () => {
    // The suite starts from Expo's limitation, so this is the state a phone
    // is in before the app installs its own decoder.
    expect(() => new Utf8OnlyTextDecoder('utf-16le')).toThrow(RangeError);

    const Decoder = (globalThis as any).TextDecoder;
    expect(() => new Decoder('utf-16le')).not.toThrow();
  });

  it('decodes utf-16le exactly like the reference implementation', () => {
    const reference = new NodeTextDecoder('utf-16le');
    const Decoder = (globalThis as any).TextDecoder;

    const samples = [
      'hello',
      'a longer string that is definitely over thirty-two bytes long',
      'héllo wörld',
      '日本語のテキスト',
      'emoji 😀 and a surrogate pair 🧪',
      '',
    ];

    for (const sample of samples) {
      const bytes = utf16leBytes(sample);
      expect(new Decoder('utf-16le').decode(bytes)).toBe(reference.decode(bytes));
    }
  });

  it('keeps decoding utf-8 through the platform decoder', () => {
    const Decoder = (globalThis as any).TextDecoder;
    const text = 'plain utf-8: héllo 😀';
    expect(new Decoder().decode(utf8Bytes(text))).toBe(
      new NodeTextDecoder('utf-8').decode(utf8Bytes(text)),
    );
  });

  it('rejects encodings the platform decoder does not know', () => {
    const Decoder = (globalThis as any).TextDecoder;
    expect(() => new Decoder('shift_jis')).toThrow(RangeError);
  });

  it('never wraps the patched decoder twice', () => {
    (globalThis as any).TextDecoder = Utf8OnlyTextDecoder;
    ensureTextDecoderSupportsUtf16Le();
    const patched = (globalThis as any).TextDecoder;

    ensureTextDecoderSupportsUtf16Le();
    expect((globalThis as any).TextDecoder).toBe(patched);
  });

  it('leaves a platform decoder that already supports utf-16le alone', () => {
    const Decoder = NodeTextDecoder as unknown as new (label?: string) => unknown;
    (globalThis as any).TextDecoder = Decoder;
    ensureTextDecoderSupportsUtf16Le();
    expect((globalThis as any).TextDecoder).toBe(Decoder);
  });

  it('lets libsignal load with only a utf-8 decoder available', () => {
    // Reproduces the device: Expo's UTF-8-only decoder, then the app's fix.
    (globalThis as any).TextDecoder = Utf8OnlyTextDecoder;
    ensureTextDecoderSupportsUtf16Le();

    expect(() => {
      jest.isolateModules(() => {
        jest.requireActual('libsignal-protocol-typescript');
      });
    }).not.toThrow();
  });
});
