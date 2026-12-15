# Twine mobile release checks

From the repository root, run `npm --prefix mobile run export:release` after installing the mobile dependencies. The command builds Android and iOS bundles under `mobile/dist/release` and verifies the HTTPS API and secure WebSocket addresses in each bundle. It leaves local QA settings and existing APKs alone.

This check excludes local dotenv files and public environment overrides, including the optional Expo project ID. It does not exercise remote push, sign an application or publish an update.

For a separate native production build, set these variables in the build environment before bundling.

```text
EXPO_NO_DOTENV=1
EXPO_PUBLIC_API_BASE_URL=https://twine-app.azurewebsites.net/api
EXPO_PUBLIC_WS_URL=wss://twine-app.azurewebsites.net/ws
```

Keep QA builds separate from the production application ID. Before distribution, verify the signed app on real devices with USB disconnected, including session recovery, encrypted sends and edits, background alerts, and calls across different networks.

## Protected media

Rebuild the Android and iOS native binaries with `expo-video` before distributing the new player. A JavaScript update alone cannot add this native module. With two QA accounts, send a photo, a voice note, an audio attachment and a short MP4. Verify each after both clients reload. Seek the video, close it while it plays, check that sound stops, and retry after the session renews. Check that a removed participant cannot reopen the attachment. Use synthetic files only.

New mobile sends store canonical `/uploads/…` references. This release does not rewrite earlier records containing absolute media URLs. Check those records separately before rollout.
