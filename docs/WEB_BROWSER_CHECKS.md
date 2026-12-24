# Twine web checks, 17 December 2026

## PostgreSQL production bundle

Run `npm --prefix tools/postgres-rehearsal run test:web` on Linux with Playwright browsers,
PostgreSQL binaries and OpenSSL available. It builds both packages and runs the
three engines serially with retries disabled. The command stops on failure.
To run a single project against existing builds, use
`node tools/postgres-rehearsal/native.mjs --web-chromium`, `--web-firefox`
or `--web-webkit` from the repository root. Use the Linux media setup below for WebKit calls.

Each run creates a disposable loopback cluster with synthetic accounts, imports
the private schema and starts the compiled backend using a restricted TLS role.
The browser projects use ports 3101–3103 and API ports 4277–4279 respectively.
Set `TWINE_WEB_DIST` to test another build directory relative to the repository root.
Set `TWINE_WEB_GREP` only for focused reruns. Unset it before a full run.

### PostgreSQL results across revisions

| Browser | Full run with retries off | Follow-up |
| --- | --- | --- |
| Chromium on Windows, PostgreSQL 17.12 | 80 passed, 4 failed, 4 did not run | The affected presence, moderation and call cases passed in a focused run. Encrypted forwarding passed separately after explicitly opening the source conversation and waiting for the sockets. |
| Firefox on Windows, PostgreSQL 17.12 | 86 passed, 2 failed | Both camera toggle and mute timed out before connection. Both passed together on rerun. |
| WebKit on Linux, PostgreSQL 18.6 | 87 passed, 1 failed | Login timed out before the offline presence assertion. That test passed on its own. All ten call cases passed in the full run. |

Chromium started before the final forwarding and moderation changes. Firefox
ran with those fixes, and WebKit also had the updated forwarding test.
Run serially on constrained hosts. Simultaneous runs on this laptop caused
database timeouts. For WSL, staging the compiled backend and dependencies
in the Linux filesystem allowed startup within the existing health deadline.
No run here proves external TURN connectivity, mobile hardware or a production cutover.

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

## Running the ten call cases locally on Linux

The Windows limitation above is specific to that build. Linux Playwright
WebKit 26.6 exposes RTCPeerConnection, Web Audio and canvas capture.
Use a supported Linux environment with Node 24 and the project's locked
dependencies, Playwright WebKit and its Linux libraries. Build the backend
and browser bundle first. Run from the repository root.

```sh
node scripts/run-agent-gate-prod.mjs --project webkit --retries 0 \
  --grep 'WebRTC Calling Tests|WebRTC call media'
```

When all test browsers run on one WSL host without multicast DNS, set
`PW_WEBKIT_LOCAL_IPV4` to that host's local IPv4 address before running the
command. Check the interface with `ip -4 addr`. The test fixture verifies
the address belongs to the host and only translates WebKit's UDP host
candidates ending in .local on localhost or 127.0.0.1. Leave the variable
unset on machines with working mDNS.

The fixture supplies an animated canvas and a low-volume tone as input.
The camera denial case rejects video capture while preserving audio.
Signaling, ICE connectivity checks, transport, encoding, decoding, playback
and room membership use the application and browser implementations.
This tests local calls. It does not prove physical device permissions,
Safari on iOS, cross-network routing or TURN relay connectivity.

### Linux WebKit follow-up, 22 December 2026

The local production bundle passed eight of ten call scenarios in the full
run. The remaining two passed together in a focused run with retries disabled
(2.2 minutes). This is combined coverage across runs. The focused run used
1024 by 720 CSS pixels, 1x scale and reduced motion on the WebKit test peers.
The test now requires both microphone toggles after connection and verifies
that ending the call closes the dialog. The group case requires three decoded
video sizes on each of the three pages before one participant leaves.
