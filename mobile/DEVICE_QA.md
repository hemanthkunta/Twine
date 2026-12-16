# Android device smoke test

Use a dedicated test phone or test profile with the separate
`app.twine.messaging.deviceqa` build. The build must use
`http://127.0.0.1:14601/api` and `ws://127.0.0.1:14601/ws` and allow loopback
HTTP. Keep it unlocked and in front during the test. Never distribute this build.

Build the backend and web client and install Playwright Chromium. From the repo
root run `node backend/scripts/phone-qa.mjs --device-smoke SERIAL` with the
explicit ADB serial. The test uses disposable demo data, signs in as Bob, reads
an encrypted message and its edit, then sends an encrypted reply to the browser.
Set `TWINE_QA_NOTE=1` to include a shared note and whiteboard stroke.
Use `TWINE_QA_FORM=1` to exercise keyboard Next and password login with the
local demo account. Set `TWINE_QA_EXTRA=1` for on-device message search.

Only with the device owner's consent, set `TWINE_QA_CALLS=1` for voice and
video. The phone uses its actual microphone and camera. Chromium uses synthetic
media. The test reports selected ICE candidate types and exercises the microphone
and camera separately. It revokes both QA permissions on exit. Check Android permissions
and `adb reverse --list` after any interrupted run.

For an isolated USB relay test, run a loopback-only TCP TURN server on 14602
with username `qa`, a random temporary password supplied via
`TWINE_QA_PASSWORD`, and peers restricted to loopback. Stop it after testing.
This verifies local media transport only. Test separate networks and the
deployed TURN service before relying on calls in production.
