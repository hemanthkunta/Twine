/**
 * Stand-in for `expo-crypto` that draws from Node's CSPRNG.
 *
 * The mobile polyfill only uses `getRandomValues` (the native call that always
 * reaches the platform keystore), so that is all this mock provides. The
 * randomness is real: the Signal protocol is exercised with actual keys.
 */
import { webcrypto } from 'node:crypto';

export function getRandomValues<T extends ArrayBufferView | null>(array: T): T {
  // The Node types pin the buffer to `ArrayBuffer`, while a generic
  // `ArrayBufferView` may also be backed by a `SharedArrayBuffer`. The bytes
  // are copied into the caller's view either way.
  webcrypto.getRandomValues(array as unknown as Uint8Array<ArrayBuffer>);
  return array;
}

export function getRandomBytes(length: number): Uint8Array {
  return new Uint8Array(webcrypto.getRandomValues(new Uint8Array(length)));
}

export async function getRandomBytesAsync(length: number): Promise<Uint8Array> {
  return getRandomBytes(length);
}

export function randomUUID(): string {
  return webcrypto.randomUUID();
}
