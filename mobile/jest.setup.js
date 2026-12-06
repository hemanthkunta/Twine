/**
 * Test bootstrap for the mobile client.
 *
 * Five things have to be true before the app's modules are imported:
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
 *  4. The decoder stack matches the device's. Expo installs a UTF-8-only
 *     decoder as a global; the app's own polyfill then adds UTF-16 support.
 *     The suite therefore starts from the same limitation a phone has and
 *     proves the app fixes it — instead of hiding the gap behind Node's
 *     all-encodings decoder.
 *  5. React's `act()` environment is on. A state update that happens outside
 *     `act()` is dropped by the test renderer, so a component that updates
 *     itself from an async effect (the session resume, for one) would never
 *     re-render and the assertion would read the stale state.
 */
const { webcrypto } = require('node:crypto');
const { TextEncoder } = require('node:util');

/**
 * `jest-expo`'s own setup registers a mock for `expo-file-system/legacy` whose
 * `readAsStringAsync()` is a bare `jest.fn()` answering `undefined` — which the
 * attachment flow can only read as a failed read. The module is already mapped
 * to the stand-in under `test/mocks/` (`jest.config.js`), and the preset's
 * `jest.mock()` resolves *through that mapping*, so its factory is registered
 * under the stand-in's own path and shadows the real stand-in. Removing that
 * registration here — after the preset's setup has run — lets the mapping
 * supply the stand-in, whose reader answers the content a test filed.
 */
jest.unmock('expo-file-system/legacy');

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://localhost:4000/api';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') {
  globalThis.crypto = webcrypto;
}

globalThis.TextEncoder = TextEncoder;

globalThis.TextDecoder = require('./test/helpers/utf8OnlyTextDecoder').Utf8OnlyTextDecoder;
require('./src/services/textDecoderPolyfill').ensureTextDecoderSupportsUtf16Le();
