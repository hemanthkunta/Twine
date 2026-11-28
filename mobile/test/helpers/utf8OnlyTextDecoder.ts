import { TextDecoder as NodeTextDecoder } from 'node:util';

/**
 * A `TextDecoder` that only knows UTF-8 — the same limitation Expo's winter
 * runtime installs on a device.
 *
 * The Jest suite runs with this decoder in place (see `jest.setup.js`) and
 * then lets the app's own polyfill (`src/services/textDecoderPolyfill.ts`)
 * add UTF-16 support, so the tests exercise the same decoder stack a phone
 * has. Without that, the suite would silently cover a code path the device
 * never takes — which is exactly how the `utf-16le` crash in
 * `curve25519-ts` went unnoticed.
 */
export class Utf8OnlyTextDecoder {
  private readonly delegate: NodeTextDecoder;

  constructor(label = 'utf-8', options?: { fatal?: boolean; ignoreBOM?: boolean }) {
    const normalized = String(label).trim().toLowerCase();
    switch (normalized) {
      case 'unicode-1-1-utf-8':
      case 'unicode11utf8':
      case 'unicode20utf8':
      case 'utf-8':
      case 'utf8':
      case 'x-unicode20utf8':
        break;
      default:
        throw new RangeError(`Unknown encoding: ${label} (normalized: ${normalized})`);
    }
    this.delegate = new NodeTextDecoder('utf-8', options);
  }

  get encoding(): string {
    return this.delegate.encoding;
  }

  decode(input?: ArrayBuffer | ArrayBufferView, options?: { stream?: boolean }): string {
    return this.delegate.decode(input as any, options as any);
  }
}

export default Utf8OnlyTextDecoder;
