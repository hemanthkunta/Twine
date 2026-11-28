# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.

## Tests

```bash
npm test          # jest-expo suite (40 checks) — no simulator, no device
npx tsc --noEmit # typecheck (includes __tests__/ and test/)
```

The suite uses the `jest-expo` preset that ships with SDK 57 (see the
"Unit testing with Jest" guide in the versioned Expo docs). `expo-secure-store`
and `expo-crypto` are replaced by in-memory stand-ins under `mobile/test/mocks/`;
everything else — the Signal protocol, the keystore semantics, the API client —
is the real code.

## Trust model

- The trust pin is keyed by **device link** (`userId:deviceId:peerUserId:peerDeviceId`),
  not by account: two installations of one account hold different identity keys.
- A pin **never moves on its own**. A changed key is refused — that is what a
  server substituting its own key looks like. The way back is the safety
  number: the user compares it out of band and taps "Mark as Verified", which
  adopts the directory's current key as the new pin
  (`SignalStore.pinVerifiedIdentity`). After that the old key is refused too.
- A peer identity must be read through the **non-consuming** identity endpoint
  (`api.getDeviceIdentity`) or the device list — the pre-key bundle endpoint
  spends a one-time pre-key and may answer for a different device.
- A safety number identifies a link between two *devices*: resolve the peer
  device first (`SignalClientService.resolvePeerDeviceForLink`), never hardcode
  device id `1`.
- `computeSafetyNumber()` in `src/services/crypto.ts` must stay byte-identical
  to the browser's number: sort the two identity keys by their **hex**
  representation, concatenate, SHA-256, then 12 groups of 5 digits.
