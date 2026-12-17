# Twine web checks, 17 December 2026

Local production builds, isolated databases and synthetic accounts on Windows.
The full runs preceded the fixes. Reruns below cover affected cases only.

| Engine | Full run | Follow-up |
| --- | --- | --- |
| Firefox | 84/85 | All 11 call checks including the new capability test passed. Four-account delivery also passed. |
| WebKit | 72/85 | Four-account delivery, moderation, two-tab logout and the new capability test passed on rerun. |
| Chromium | Targeted rerun | All 12 call and four-account checks passed. |

WebKit initially stalled during logout before sending the server request.
Checking push support and notification permission before querying subscriptions
allowed the unchanged two-tab test to complete. The earlier moderation network
failure did not reproduce on an isolated rerun.

Windows Playwright WebKit lacked RTCPeerConnection, MediaStream and media capture.
All ten call cases ran and failed on this engine. They remain enabled. Verify them
on a WebRTC-capable WebKit build with test media before claiming call support.
Firefox and Chromium used synthetic media. These checks do not validate hardware,
external TURN connectivity or the deployed site.

Run the production gate against a fresh build with
`node scripts/run-agent-gate-prod.mjs --project firefox --retries 0`.
Use `webkit` or `chromium` for the other engines. The gate includes login UI tests
and the agent suite. Playwright configuration excludes standalone debug probes.
