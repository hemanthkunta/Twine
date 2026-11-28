/**
 * Test bootstrap for the mobile client.
 *
 * Three things have to be true before the app's modules are imported:
 *
 *  1. The API base URL is fixed, so the service tests can route requests to a
 *     fake server instead of the real backend.
 *  2. `globalThis.crypto` exists. Hermes has no WebCrypto, and
 *     `libsignal-protocol-typescript` decides which crypto backend to use
 *     while its own module body runs — so the polyfill has to find a random
 *     source. Node's implementation is a faithful stand-in for the device's.
 *  3. `TextDecoder` understands every label Node understands. The Expo
 *     runtime's decoder only knows `utf-8`, but `curve25519-ts` decodes a
 *     `utf-16le` table while its module body runs.
 */
const { webcrypto } = require('node:crypto');
const { TextDecoder, TextEncoder } = require('node:util');

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://localhost:4000/api';

if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') {
  globalThis.crypto = webcrypto;
}

globalThis.TextDecoder = TextDecoder;
globalThis.TextEncoder = TextEncoder;
