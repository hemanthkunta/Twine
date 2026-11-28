# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.

## Tests

```bash
npm test          # jest-expo suite (26 checks) — no simulator, no device
npx tsc --noEmit # typecheck (includes __tests__/ and test/)
```

The suite uses the `jest-expo` preset that ships with SDK 57 (see the
"Unit testing with Jest" guide in the versioned Expo docs). `expo-secure-store`
and `expo-crypto` are replaced by in-memory stand-ins under `mobile/test/mocks/`;
everything else — the Signal protocol, the keystore semantics, the API client —
is the real code.
