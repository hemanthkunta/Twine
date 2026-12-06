/**
 * Jest configuration for the mobile client.
 *
 * `jest-expo` is the preset Expo ships for SDK 57 — see the "Unit testing with
 * Jest" guide in the versioned Expo docs
 * (https://docs.expo.dev/versions/v57.0.0/). The suite exercises the
 * platform-agnostic service layer, so the base preset is enough: no simulator,
 * no device, no Detox build.
 *
 * The native modules are replaced by in-memory stand-ins that keep the real
 * contracts (see `test/mocks/`), so the Signal store behaves on the test
 * machine exactly as it does on a phone.
 */
const { resolveBabelOptions } = require('jest-expo/src/resolveBabelOptions');

const preset = require('jest-expo/jest-preset');

// Keep the preset's transform (including its asset transformer) and only
// change how the sources are compiled: the app imports libsignal lazily, and
// Jest's CommonJS runtime cannot evaluate a native `import()`.
const babelOptions = resolveBabelOptions(process.cwd());
babelOptions.plugins = [
  ...(babelOptions.plugins ?? []),
  require.resolve('./test/babel/dynamicImportToRequire.js'),
];

const transform = { ...preset.transform };
const babelKey = Object.keys(transform).find((key) =>
  JSON.stringify(transform[key]).includes('babel-jest'),
);
transform[babelKey] = ['babel-jest', babelOptions];

module.exports = {
  preset: 'jest-expo',
  transform,
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  moduleNameMapper: {
    '^expo-secure-store$': '<rootDir>/test/mocks/expo-secure-store.ts',
    '^expo-crypto$': '<rootDir>/test/mocks/expo-crypto.ts',
    '^@react-native-async-storage/async-storage$':
      '<rootDir>/test/mocks/async-storage.ts',
    // The microphone and the file system cannot exist on a test machine.
    // The stand-ins keep the real contracts (see `test/mocks/`), so the
    // recorder and the player behave as they do on a phone.
    '^expo-audio$': '<rootDir>/test/mocks/expo-audio.ts',
    '^expo-file-system$': '<rootDir>/test/mocks/expo-file-system.ts',
    // The legacy entry point is a different module path. The attachment read
    // goes through it (the `File` class refuses a picked cache file on a real
    // device), so it needs the stand-in too.
    '^expo-file-system/legacy$': '<rootDir>/test/mocks/expo-file-system.ts',
    // The system document picker cannot open on a test machine. The
    // stand-in answers what the test says the picker would have returned.
    '^expo-document-picker$': '<rootDir>/test/mocks/expo-document-picker.ts',
  },
  // The pattern is location-independent on purpose.
  //
  // A `<rootDir>`-anchored glob breaks wherever the checkout's path contains a
  // dot-directory (`C:\Users\<name>\.local\...`): Jest expands `<rootDir>`
  // into the absolute path and its glob escaping keeps the sequence `\.`
  // intact, so the pattern asks for a **literal backslash** before the dot —
  // and the real path has none. The suites then silently do not run ("No
  // tests found"), which is the worst possible outcome for a gate.
  //
  // `**/__tests__/**` matches the same suites from any checkout location. The
  // `node_modules` directory stays excluded by Jest's default ignore pattern.
  testMatch: ['**/__tests__/**/*.test.ts?(x)'],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/*.d.ts'],
  // Two workers, not Jest's default (`cpus - 1`). The component-render suites
  // (`historyPaging`, `deviceManagementSheet`, `scheduledMessagesSheet`,
  // `moderation`, …) each render a full React tree; with one worker per core
  // they compete for the CPU, blow Jest's 5-second per-test timeout and fail
  // on *different* suites on *different* runs — a flake that hides real
  // regressions. Two workers keep the gate deterministic. This changes no
  // assertion and no timeout.
  maxWorkers: 2,
};
