# QA_REPORT — Twine / "Aether" Messaging Platform

**Status as of 2026-12-09:** the **app-gap audit is fully remediated** — Phases 0–6 of
`docs/APP_GAP_PLAN.md` are implemented, covering the backend's fabricated analytics, the browser's
simulated features and the mobile client's feature parity and security gaps (see [App-gap audit and
remediation](#app-gap-audit-and-remediation--2026-11-29)). The gates: backend **782/782** across the
twenty suites of the default chain (806 with OTP), mobile **793/793 across 71 suites**, client vitest
**100/100** across 12 files and three typechecks/builds exit 0. The latest work of 2026-12-09 was the
**request-body wave** (see [Every request body is described once](#every-request-body-is-described-once--2026-12-09))
— every route that read a request body checked it with its own ad-hoc `if (!field)` and **none** of
them checked a type, so a number where a string was expected reached the service and could answer
with an internal error message instead of a refusal; all **41** bodies are now described **once** and
read by one helper, with every missing-value wording and machine-readable code kept exactly as it
was. Before it was the
**browser chat-list wave** (see [The browser chat list is paged](#the-browser-chat-list-is-paged--2026-12-08))
— the browser loaded **every** conversation an account had, so an account with hundreds of
conversations was slow (the Playwright stress test timed out against a long-lived development
database); the list is now **paged** with an opaque keyset cursor, the filters and the search moved
**to the server** (a paged list cannot be filtered over the rows a client holds), and a conversation
outside the loaded window can still be opened through a single-chat route. Measured, not assumed:
with **401 conversations** on the account the stress test that used to time out now **passes in
37.5 s**. Before it was the
**free-provider wave** (see [The paid providers were optional all along](#the-paid-providers-were-optional-all-along--2026-12-07))
— the platform was framed as if four things needed a paid service (an SMS gateway, a push provider,
object storage and a TURN server). Three of the four were never paid at all and the fourth has a free
path: the one-time code now travels **by email over SMTP** with the server's own client (no gateway,
no per-message bill), one `identifier` field carries a phone number **or** an address, media lives on
**local disk** by default with an **S3-compatible** backend (MinIO, Cloudflare R2 — both free tiers)
when you want one, TURN is the **bundled coturn** with the managed Metered key optional, and the
**Web Push** path was already free (VAPID) — the old *"FCM/APNs are paid and blocking us"* framing was
wrong. One real defect came out of the wave: a provider that could not even be *created*
(`SMS_PROVIDER=none`) left a **usable stored code and a resend cooldown** — a code that was never sent
could still sign someone in; the provider is now built inside the try/catch and a failure deletes the
code. Before it was the
**voice-note wave** (see [The voice note the server refused](#the-voice-note-the-server-refused--2026-12-07))
— the phone records `audio/mp4` and the **server refused it** (*"File type not allowed: audio/mp4"*);
the browser never surfaced the bug because the browser records `audio/webm`. The server now accepts
`audio/mp4` / `audio/x-m4a` and **verifies the bytes** (an ISO-box signature check, so a renamed
file is still refused), the phone's copy of the allow-list follows it, a contract test pins the
phone's recording type to the server's list, and a new 14-check backend suite drives the real upload
route. The **reported "wrong duration" was a false alarm** — the file's own `mvhd` box reads
23.638 s, so the metadata was right and no code was changed. The **schedule composer's example date
was in the past** and is now relative (`exampleWhenText(now)`). Before it was the
**silent-message-loss wave** (see [The phone never loses a message without a word](#the-phone-never-loses-a-message-without-a-word--2026-12-06))
— the phone's send path dropped a message on the floor **silently**: the socket answered a frame it
could not deliver with a `console.warn` and carried on, so the optimistic bubble sat there claiming a
delivery that never happened. The socket now **says whether a frame left the device**
(`send()` → `boolean`), a send made while the socket is closed is **refused before the body is
sealed**, a frame that fails to leave **takes its bubble back**, a send that is never acknowledged is
marked `FAILED` after ten seconds, and the refusals have **their own slot** so a background
encryption failure can no longer overwrite the user's own reason. The **server** now notices a dead
connection too (a 30-second ping/pong heartbeat that terminates the sockets which never answer).
Three defects came out of the device run and are fixed: the Metro chunk split, the raw JavaScript
exception in the banner, and the shared error slot. Before it was the
**device pass on the phone** (2026-12-05) — five defects closed and each one proved on real hardware:
the **honest failure states** (see [The phone says what happened](#the-phone-says-what-happened--2026-12-05))
— the phone answered a server it could not reach with *"No chats yet"* and *"No messages yet"*, two
false claims about the user's data; it now says **"Connection lost"** with a **Retry** and keeps what
is on screen, and a transport failure is a **typed** error (`NETWORK_UNREACHABLE`, no HTTP status)
rather than a guess; the **AI caption that says why** (see [The AI caption says why](#the-ai-caption-says-why--2026-12-05))
— the quick-reply bar claimed *"the server cannot read this conversation"* whenever there was
nothing to suggest, even when the conversation was readable and the last message was the caller's
own — the **server** now answers *why* and both clients render that reason; the **capability
notices with real entry points** (see [The capability notices have entry points](#the-capability-notices-have-entry-points--2026-12-05))
— calls and push were advertised as unavailable in a settings list nobody could reach; tapping
"Call" in a direct chat or "Push notifications" in the settings now opens an honest notice; the
**settings screen is not a dead end** (see [The settings screen is not a dead end](#the-settings-screen-is-not-a-dead-end--2026-12-05))
— the Android back gesture **left the app** from the chat screen and from the settings screen; and
the **conversation keeps its place** (see [The conversation keeps its place](#the-conversation-keeps-its-place--2026-12-05))
— loading an older page threw the reader to the **newest** message. Before it was the
**phone's file attachments** (see [The phone gets file attachments](#the-phone-gets-file-attachments--2026-12-05))
— the capability matrix called them **absent** and the phone's send path said so out loud (*"File
attachments are unavailable: expo-document-picker is not installed"*), while the attach menu did not
even offer the entry; the phone now picks a document with the **system picker**, uploads it and sends
a `FILE` message, with the server's own limits applied **before** the upload and a refused upload
leaving **no bubble** — and the picker was **driven on the device** (a real `content://` document).
Before it was the
**history transfer between devices** (see [History transfer between devices](#history-transfer-between-devices--2026-12-05))
— the flow **could not work**: the server discarded the batch envelope, the server generated the
source's ephemeral key pair (so the source held no private half), the browser signed the challenge
with ECDSA P-256 while the server verifies Ed25519, and the browser fed an Ed25519 identity private
key into an X25519 ECDH, which WebCrypto refuses; the **phone had no implementation at all** and the
export policy was a set of placeholders. All four breaks are closed, the phone has the same
cryptography and a sheet of its own, and the "1 posts" grammar was fixed in both clients. Before it
was the
**phone's federation bridge status** (see [The phone gets the federation bridge status](#the-phone-gets-the-federation-bridge-status--2026-12-04))
— the backend reports the bridge honestly and the browser showed it, while the phone had no federation
surface at all — and the **channel dashboard that rendered a ciphertext blob** (see [The dashboard showed
a ciphertext blob](#the-dashboard-showed-a-ciphertext-blob--2026-12-04)), found by driving the real app
on the phone; before them the
**phone's channel dashboard** (see [The phone gets the channel dashboard](#the-phone-gets-the-channel-dashboard--2026-12-04))
— the backend computed a channel's real numbers and the browser showed them, while the phone had no
dashboard at all — and before it the
**mobile AI surface and an AI that stops over-claiming** (see [Mobile AI surface and an AI that stops
over-claiming](#mobile-ai-surface-and-an-ai-that-stops-over-claiming--2026-12-04)) — the phone had
**no AI surface at all**, the browser's quick-reply reader never found the server's answer, the
browser's group topics were a hard-coded list of hashtags, and driving the real app on the phone
showed that Android's `Alert` had silently made **four** of the phone's attach-menu entries
unreachable. Before it was the
**mobile OTP sign-in and the route-contract guard** (see [Mobile OTP sign-in and the route-contract
guard](#mobile-otp-sign-in-and-the-route-contract-guard--2026-12-03)) — the phone had no phone-code
sign-in at all, and the guard that checks the clients' routes against the backend's could not read
most of the phone's endpoints. Before that was the
**group and channel moderation** (see [Group and channel moderation](#group-and-channel-moderation--2026-12-03))
— the backend could ban a member and let an owner remove somebody else's message, and **neither
client offered either** — and before that the **history paging and the roster/removal frames** (see
[History paging and the roster/removal frames](#history-paging-and-the-rosterremoval-frames--2026-12-03))
— a conversation's history stopped at the newest 50 messages on both clients, and a member who was
removed was never told — both now closed. The work of 2026-12-02 was the
**browser group member management** (see [Browser group member management](#browser-group-member-management--2026-12-02))
— the desktop client had the four administration routes on the server and never called them — plus a
screenshot-banner relabel and a dead-file sweep. The work of 2026-12-01 was the
**cloud-deployment audit** (see [Cloud-deployment audit](#cloud-deployment-audit--2026-12-01)), the
**browser send-path audit** (see [Browser send-path audit](#browser-send-path-audit--2026-12-01)) and
the **encrypted-message open race** (see [Encrypted-message open race](#encrypted-message-open-race--2026-12-01)).
Earlier state: all ten CORE-01…CORE-10
findings are closed in code and covered by `test:core` (28/28); two-factor authentication is
implemented and verified (31/31 checks); the Playwright suite was green **67/67 across nine suites**
on 2026-11-26 after fixing the real product defects behind its earlier failures (see [Browser agent E2E
remediation](#browser-agent-e2e-remediation--2026-11-18)); the **mobile client has runtime
verification** — a `jest-expo` suite that was 102/102 on 2026-11-28 and is 793/793 now (see [Mobile
client runtime verification](#mobile-client-runtime-verification--2026-11-28)) — the **"Mark as
Verified" safety-number flow is ported** (MOBILE-01 closed, see [Mobile safety-number
verification](#mobile-safety-number-verification--2026-11-28)) — and the app was **run on a real
Android phone**, which closed MOBILE-02 and MOBILE-03 and surfaced eleven product defects that are now
fixed — the refused-handshake backoff was proven **on the device** as well ([proof](#the-refused-handshake-was-proven-on-the-device-not-just-in-a-test)) — plus **eight more** that a review of the committed changes found (see [Mobile on-device verification](#mobile-on-device-verification--2026-11-28) and [What a code review of the committed changes found](#what-a-code-review-of-the-committed-changes-found)). What remains unverified is external delivery (real SMS and push receipt), the **release build** of the mobile app (the device runs used Expo Go), the **release build of the Docker image**, and the phone's **push and calls** (no `expo-notifications`, and `react-native-webrtc` needs a custom dev build). The **native file picker was driven on the real phone** on 2026-12-05 (a `content://` document picked, uploaded and sent), and the **history transfer was driven on a real phone as well** (the second device, V2146 — see [Driven on a real phone](#driven-on-a-real-phone--2026-12-05)). Read the 2026-11-02 section as the pre-fix baseline, not as current state.

**Latest targeted audit:** 2026-11-02 (Phases 1–2; see below). **Historical full-report verification:** 2026-09-15. Findings outside the latest audit's scope retain their earlier verification status.

> **This is a rewrite.** The previous revision was dated 2026-08-27 and had become actively
> misleading: its three P0 items were all fixed, several "broken test suite" findings no longer
> reproduced, and it cited line numbers that had moved. Findings from that revision that are
> **still open** are carried forward below with their original numbers; everything else was
> re-verified and has been either confirmed fixed (§3) or dropped.

---

## App-gap audit and remediation — 2026-11-29

A component-by-component audit of the backend, the browser client and the mobile client was run against
the code in the tree, and every gap it found was closed. The plan is `docs/APP_GAP_PLAN.md` (Phases 0–6,
itemised as `P0.3` … `P6.5`); the verified end state is `docs/CAPABILITY_MATRIX.md`.

**How the audit was done.** The backend's route table was extracted mechanically and compared with the
URL literals of both clients. `backend/src/http/routes.ts` registers **86 `router.<method>(...)` routes**
— 32 `GET`, 47 `POST`, 3 `PUT`, 4 `DELETE` — and `backend/src/server.ts` adds one more (`app.get('*')`,
the SPA fallback), so the application serves **87**. The plan was written against the 82 routes that
existed before Phase 5 and `docs/CAPABILITY_MATRIX.md` still quotes that older figure: the four
member-management routes added by `3ea0a2a` are the difference. The same extraction is now a **test** —
`backend/src/test/route_contract.test.ts` (12 checks) parses every URL literal out of
`client/src/services/api.ts` and `mobile/src/services/api.ts` and fails if the backend does not serve
it, or if it is not declared as a WebSocket frame. On top of the route table, every one of the browser's
38 components was classified as `real / simulated / dead` in `docs/CAPABILITY_MATRIX.md`, and the mobile
client was compared feature by feature with the browser against the same backend routes.

**Four corrections to what the audit itself assumed**, recorded because they changed the plan. The first
two were plainly wrong claims about the code; the third was stale documentation; the fourth was an
incomplete inventory.

| Claim | Correction |
|---|---|
| `ApiService.getPublicKey()` (`GET /keys/:userId`) was dead code | **Wrong** — it is the account-scoped identity read (the P-256 key that seals group sender keys); both clients publish it via `POST /keys/publish`. `GET /keys/bundle/:userId` is the pre-key-consuming endpoint. The method was **kept**. |
| The fabricated channel analytics came from the browser component | **Wrong** — it came from the **backend** (`backend/src/services/analytics.service.ts` hardcoded `subscriberCount: 2450`, `viewsLast24h: 1840`, `engagementRate: '8.4%'`, a sin-wave `viewsByHour` and three fallbacks on the view counters — 42, 120 and 128). The backend was rewritten; the browser then renders `—` where no number exists. |
| CORE-01 … CORE-10 were open | **Wrong** — they were all fixed on 2026-11-10. The stale text lived in the **root `AGENTS.md` § "Known Issues"**, which was a copy of the 2026-11-02 audit and contradicted `TODO.md`. That block was replaced with the verified state (`126081a`). |
| The browser's REST surface was the whole truth about which endpoints exist | **Incomplete** — two more endpoints are live but unused by the browser: `GET /chats/:id/pinned` (`getPinnedMessages`) and `POST /messages` (`sendMessage`). The browser's edits, deletes, reactions and pins are **WebSocket frames** (`chat:edit_message`, `chat:delete_message`, `chat:react`, `chat:pin_message`), and the live AI copilot is the `@ai` mention in `backend/src/ws/handlers/messageHandler.ts`, not a REST route. The nine methods removed in Phase 1 really were unused — a repo-wide search found no call site. |

**Remediation map** — one row per plan item; the Phase 5 sub-tranches are broken out one by one.

| Plan item | What it was | What changed | How it is verified |
|---|---|---|---|
| **P0.3** | The client vitest harness was red at the baseline — Node ≥22's experimental `localStorage` shadows jsdom's, so `client/src/services/api.ts` threw while the module was being imported | `client/tests/setup.ts` pins `globalThis.localStorage` to jsdom's `window.localStorage`. **No product code was touched.** | client vitest **8/8** across 3 files (`552080f`) |
| **P0.4** | No inventory of what the browser actually depends on | `docs/CAPABILITY_MATRIX.md` — every one of the browser's 38 components mapped to the backend route or WS frame it needs, classified `real / simulated / dead`; every cited route mechanically verified | the matrix, and the route extraction that backs it (`a194bf9`) |
| **P0.6** | The **root `AGENTS.md` § "Known Issues"** was a stale copy of the 2026-11-02 audit and contradicted `TODO.md` | Replaced with the verified state (CORE-01…CORE-10 closed 2026-11-10) | `126081a` |
| **P1** | Nine `client/src/services/api.ts` methods called routes the backend never served; they compiled, the UI rendered, and every call answered **404** at runtime | The six dead REST methods + `queryAICopilot` removed, `client/src/components/CallModal.tsx` deleted, and a **route-contract guard** added: `backend/src/test/route_contract.test.ts` fails when a client calls a route the backend does not serve. `ApiService.getPublicKey` was **kept** | **12 checks** (`14eefbc`); client typecheck + vitest 8/8; no Playwright assertion touched |
| **P2** | The backend invented channel numbers (a hardcoded `subscriberCount` of 2450, `viewsLast24h` of 1840 and `engagementRate` of 8.4 %, a sin-wave `viewsByHour`, and three fallbacks on the view counters — 128, 42 and 120) and the browser presented more invented data (a hardcoded AI audit log, a simulated QR pairing, a faked history scan, invented mesh peers, a fake stories bar, an invented call summary, a hardcoded federation status) | The backend analytics service computes **real** numbers — members from `chat_members`, posts and reactions from `messages` / `message_reactions`, views from the Redis `views:<id>` counters incremented when a member reads the messages; the fabricated fallback is gone. The browser renders `—` where no number exists, calls the real `POST /ai/moderate`, lists the real devices, pastes and copies a pairing payload, and sets `MESH_TRANSPORT_AVAILABLE = false`; `StoriesBar.tsx` was deleted | **17 checks** (`1a6a46e`, `12def67`) |
| **P3.1** — 2FA | The phone had no 2FA UI at all (the backend was done) | Status, enrol (secret + QR), activate, disable, backup codes and the sign-in challenge; the shell owns the session after the challenge | `twoFactorService.test.ts` (19), `twoFactorSheets.test.tsx` (10), `loginTwoFactor.test.tsx` (3) — `85a4e49` |
| **P3.2** — devices | The phone could not see or revoke its linked devices | The device list with "this device" marked; self-revoke refused; another device revocable | `devicesService.test.ts` (10), `deviceManagementSheet.test.tsx` (5) — `0aeb1c1` |
| **P3.3** — sessions | The phone could not see or revoke a signed-in session (a session is a signed-in client; a device holds key material — the phone keeps them apart) | The active sessions are listed and one is revoked remotely | `sessionsService.test.ts` (7) — `0aeb1c1` |
| **P3.4** — blocking | Blocking was security-critical and absent on the phone | Block / unblock; the conversation is hidden and the send is refused **before anything is sealed** | `blockService.test.ts` (11), `blockSheets.test.tsx` (9), `blockedContacts.test.tsx` (7) — `87ef827`, `84b74ca` |
| **P3.5** — profile | The phone could not edit its profile | The display name, username and bio are edited, validated client-side and reported from the server's answer | `profileService.test.ts` (11), `profileEditorSheet.test.tsx` (5) — `260e603` |
| **P3.6** — tests | — | One mobile check per API call and per UI action | the eleven suites above (2FA 32, devices/sessions 22, blocking 27, profile 16) — **97 mobile checks** |
| **P4.1** — E2EE gate | The phone gated the send path on the `chat.is_e2ee` **database column**, the browser on `E2EEService.isSealable()`. On the seeded direct chat (`is_e2ee = 0`) the browser encrypted the message and the phone sent it in the clear | The phone now uses the browser's own rule (`E2EEService.canSeal(chat)`). **The browser was deliberately not touched** — its 67/67 suite depends on it | `sendGate.test.tsx` (4), mutation-verified — `41b9af0` |
| **P5.1** — search | The phone could not search; the backend's `GET /messages/search` exists | Search service and screen; the UI states that **encrypted messages are not searched** (the server stores ciphertext) | `searchService.test.ts` (10), `searchScreen.test.tsx` (7) — `e93f2c6` |
| **P5.2** — forward | The phone could not forward | Forward service and picker; the source is decrypted locally and **sealed afresh per destination**; a copied ciphertext, a placeholder body and a non-sealable destination are all refused | `forwardService.test.ts` (13), `forwardPickerModal.test.tsx` (7) — `3d0b280` |
| **P5.3** — polls | The `Poll` type was declared and never rendered | Poll service, card and composer; the backend accepts and validates `correctOptionIndex` and the browser's editor index is mapped into the filtered option list | `pollService.test.ts` (9), `pollCard.test.tsx` (9); backend `test:poll` **13 checks** — `e93f2c6`, `e4d9c9c` |
| **P5.4** — threads | The phone could not open a thread | Thread service and view; a sealed reply is opened with the conversation's decryption context | `threadService.test.ts` (11), `threadView.test.tsx` (6) — `93a9ddf` |
| **P5.5** — scheduled | The phone could not schedule | Schedule service and sheets; the sheet tells the user the body is **stored in plaintext** and sent by the sweep, and scheduling into a sealed chat is refused | `scheduledService.test.ts` (22), `scheduledMessagesSheet.test.tsx` (13) — `9900678` |
| **P5.6** — disappearing timer | The phone did not honour `expires_at` | The timer is set with the backend's contract and the **UTC** stamp is read correctly; the offline cache drops a message that has disappeared | `messageExpiry.test.ts` (11) — `9c5af39`, `84b74ca` |
| **P5.7** — clear history | The phone could not clear a chat's history | The sheet asks first, says that it is for everybody, and calls the server only after the confirmation | the clear-history checks in `chatSettingsService.test.ts` (22) and `chatSettingsSheet.test.tsx` (10) — `9c5af39` |
| **P5.8** — mute | The phone could not mute a chat | Mute / unmute with the backend's contract; only the state the server confirmed is reported | the mute checks in the same two chat-settings suites — `9c5af39` |
| **P5.9** — link previews | The phone showed no previews | Link-preview service and card; a link that is not http(s) is refused before the request and a 404 is "no preview", not a failure | `linkPreviewService.test.ts` (20), `linkPreviewCard.test.tsx` (9) — `5f8e4a8` |
| **P5.10** — voice notes | The phone had no recorder | `expo-audio` recording and playback with the browser's upload contract; the duration and the waveform are derived from the recording | `voiceNoteService.test.ts` (19), `voiceNoteComponents.test.tsx` (14) — `da8c151` |
| **P5.11** — react / edit / delete / pin | The phone could only **send** a message; it never rendered reactions or pinned state | The four WS frames are sent with the right payloads, the four inbound broadcasts are applied, and an edit is refused inside a sealed chat because the frame carries plaintext | `messageActionsService.test.ts` (31), `messageActionComponents.test.tsx` (23) — `f44d905` |
| **P5.12** — push | The backend dispatch is real, but provider delivery needs production credentials | The real push routes are used; the client half reports push as available **only** when the build can deliver it | `pushService.test.ts` (10) — `da48bce` |
| **P5.13** — group / channel administration | A group could be created but not administered: there was no route to add somebody, remove somebody, re-role somebody or leave | `backend/src/services/chatAdmin.service.ts` holds the rules in one place, four routes were added (`POST /chats/:id/members`, `DELETE /chats/:id/members/:userId`, `PUT /chats/:id/members/:userId`, `POST /chats/:id/leave`), one rule set covers groups and channels, and `chat:updated` is broadcast | `groupAdminService.test.ts` (15); backend `test:chat-admin` **40 checks** — `3ea0a2a` |
| **P5.14** — calls honesty | The phone had no call UI and the plan could not ship one in Expo Go | An honest "calls need a custom dev build" notice, and a call is refused in a build that cannot place one | `capabilityNotices.test.tsx` (6) — `da48bce` |
| **P5.15** — group creation / members | The `NewChatModal` covered direct chats only | The new-chat dialog offers a **channel** next to the group (broadcast-only, created with type `CHANNEL`) and the member view reads `GET /chats/:id/members` | `newChatModal.test.ts` (11) and `groupMembersSheet.test.tsx` (10, shared with P5.13) — `46c9606` |
| **P5 shell wiring** | New modules existed but nothing called them | `ChatScreen`, `MessageBubble`, `MessageInput`, `AppContext` and `SettingsScreen` wired to every new module | every suite above — `2ef0092` |
| **P6.1** — one command | `npm --prefix backend run test` ran **78 of the 185** checks — four of the ten suites | The script now chains all ten: schema, security, comprehensive, 2FA, core, forward, analytics, poll, chat-admin, route-contract = **200 checks**; `test:otp` (24) stays outside the chain | `backend/package.json`; **200/200** |
| **P6.2** — full gates | Every gate had to be run by hand | — | backend **200/200** (224 with OTP), mobile **525/525 across 52 test files**, client vitest **8/8**, Playwright **67/67**, three typechecks exit 0, backend build exit 0 — see the totals table |
| **P6.3** — on-device re-verification | Every new mobile feature that works in Expo Go was to be re-driven on the phone | **Not done** — see [What was not done, and why](#what-was-not-done-and-why) | the 525-check suite only |
| **P6.4** — docs | The documents carried the pre-wave state | `QA_REPORT.md`, `TEST_RESULTS.md`, `AGENTS.md`, `mobile/AGENTS.md`, `README.md`, `TODO.md`, `docs/APP_GAP_PLAN.md` and `docs/CAPABILITY_MATRIX.md` updated | this section and the totals below |
| **P6.5** — commits | — | One commit per phase / sub-tranche; the commit message was written to a temp file and applied with `git commit -F <file>`; the docs last | the commit hashes in the table above |

The Phase 5 rows list the suites each tranche added. A suite that serves more than one tranche is listed
under each — the two chat-settings suites (32 checks) are listed under both P5.7 and P5.8, and
`groupMembersSheet.test.tsx` (10) is listed under P5.15 although it also covers P5.13 — so the per-row
figures add up to **318** when each shared suite is counted once (24 files). With Phase 3 (97 checks in
11 files) and Phase 4 (4 checks in 1 file) the wave added **419 mobile checks in 36 new test files**,
taking the suite from **102 checks across 16 test files** (the state at `f046868`, the last commit before
the wave) to **525 checks across 52 test files**; the four remaining checks came from
`offlineStorage.test.ts`, which grew from 17 to 21 for the disappearing-timer rule.

**The contracts are pinned by tests, not by convention** — the mobile send gate is the browser's rule;
forwarding re-seals a **fresh ciphertext per destination** and the server rejects a copied payload;
search is plaintext-only (the server stores ciphertext) and the UI says so; scheduling into a sealed
chat is refused (the backend keeps the queued body in the clear); editing in a sealed chat is refused
(the `chat:edit_message` frame carries plaintext); blocking is symmetric, hides the conversation and
refuses the send **before anything is sealed**; the disappearing timer is read as the backend's UTC
stamp and the offline cache honours it; group administration has one rule set for groups and channels
and broadcasts `chat:updated`; the poll quiz sends `correctOptionIndex`; the analytics dashboard never
invents a number.

**Verification totals (2026-11-29)**

| Gate | Result |
|---|---|
| Backend, default chain (10 suites) | **200/200** — schema 6, security 11, comprehensive 30, 2FA 31, core 28, forward 12, analytics 17, poll 13, chat-admin 40, route-contract 12 |
| Backend `test:otp` (outside the chain) | **24/24** — 224 across 11 suites |
| Backend build | `npm --prefix backend run build` exit 0 |
| Mobile `jest-expo` suite | **525/525 across 52 test files** (jest reports 52 suites; was 102/102 across 16 files) |
| Mobile typecheck | `npx tsc --noEmit -p mobile` exit 0 |
| Client typecheck + vitest | `npx tsc --noEmit -p client` exit 0, vitest **8/8** across 3 files |
| Playwright agent E2E | **67/67 — 0 failed, 0 flaky** across the nine suites (15.0 min, fresh database); see [the note below](#playwright-agent-e2e--2026-11-29) |

### Playwright agent E2E — 2026-11-29

The gate was run again for this wave, because the wave touched `client/`. The first run
(`npx playwright test tests/agents --project=chromium --reporter=list --retries=1`, 35.5 min)
finished **66 passed / 1 failed**: `parallel-runner.test.ts` → *"long-running conversation
persistence"*, a **stress** test that exchanges 30 messages in five rounds under a 120 s test timeout.
It reached round 4 of 5 and the budget ran out; the retry then found the page closed by the teardown
the timeout had triggered. No `[E2EE]` console output was captured.

**It is not a product regression — it is the state of the development database.** The investigation:

| Step | Result |
|---|---|
| Re-ran the single test in isolation, same database | fails the same way (2.1 min) → not a load flake |
| Counted the development database | **451 chats**, of which **381 belonged to Alice** — 382 `SUPERGROUP` rows accumulated by the suite's own *"simultaneous group creation"* stress test over many runs |
| Backed the database up, deleted it, let the server recreate and re-seed it | 5 users, 1 chat, 1 message |
| Re-ran the single test in isolation, fresh database | **passed in 17.4 s** (vs. a 120 s timeout) |

The mechanism: `client/src/services/api.ts` → `ApiService.getChats()` pages through **every** chat
(`limit`/`offset` until `has_more` is false) and the client renders them all. The server is not the
bottleneck — the batched `ChatService.buildChats` answers a 142-chat page in ~20 ms — but the client
re-decrypts, re-renders and re-sorts a 381-row list whenever a message arrives, and the stress test
sends 30 messages in a row. The wave changed **no browser behaviour** (the client edits were the
Phase 1 dead-code removal and the Phase 2 honesty pass: the AI moderation modal, the real device list,
the history-transfer paste, the mesh service, the deleted stories bar, the call summary and the
federation modal — none of which is on this path), and the same test was green in the 67/67 run of
2026-11-26.

**What this means for the product** — it is a real scaling limit, not only a test artefact: an
account with hundreds of conversations will get a slower client. It is recorded in
`docs/CAPABILITY_MATRIX.md` § "The honest gaps" with the blocker named (a lazily loaded chat list).
The server already pages; the client simply asks for all of it.

**What this means for the gate** — the agent suite has to run against a **fresh** database, which is
also what a fresh cloud deployment has. The old database was preserved at
`%TEMP%\opencode\messaging.db.bak-<timestamp>` before it was replaced.

**The re-run against the fresh database: 67 passed / 0 failed / 0 flaky** (15.0 min,
`npx playwright test tests/agents --project=chromium --reporter=list --retries=1`). The suite was
allowed one retry and **consumed none**. The stress test that had failed now passes in **49.4 s**
(17.4 s in isolation, against a 120 s budget). The nine suites: auth 6, direct messaging 5, group
messaging 5, E2EE messaging 10, E2EE incognito 10, presence & typing 6, WebRTC calling 6,
multi-device sync 6, parallel agents 13.

### What is still open

None of it is a code gap in the plan; the list is in `docs/CAPABILITY_MATRIX.md` § "The honest gaps".
It is split below into what exists but is limited, and what was never built.

**Product limitations — the feature is there, the boundary is real**

- **Server-side search cannot see encrypted text.** By design (CORE-04): the server stores ciphertext, so
  FTS5 matches plaintext chats only. The UI says so. Client-side search over decrypted bodies is a future
  enhancement, not a defect.
- **The `@ai` copilot is unreachable inside a sealed chat** — from either client. The trigger lives in the
  plaintext, and a sealed chat has none.
- **Every AI endpoint is keyword/rule matching, not a model.** The copilot, the moderation verdict and the
  call summary are rules over the text.
- **The federation bridge does not exist.** The server has no bridge to report: `GET /federation/status`
  answers `enabled: false`, `federationConnected: false`, `syncedEventsCount: 0` and `lastSyncTime: null`,
  with a note naming the protocols the bridge is planned for, and `relayToMatrix` returns
  `{ success: false, reason: ... }` with a warning. The browser renders that answer verbatim. Nothing is
  hardcoded any more — the feature is simply absent, and says so.
- **The mesh/LoRa demo moves no byte.** `MESH_TRANSPORT_AVAILABLE = false`; the modals are labelled
  experimental. There is no radio transport.
- **There is no story feature server-side.** The fake stories bar was deleted rather than wired to a
  backend that does not exist.
- **There is no QR device-pairing protocol.** The browser now asks for a pasted pairing payload instead of
  showing a scanner that could not scan.
- **The view counter is not timestamped**, so the 24-hour window is approximated rather than exact.
- **The group sender-key wraps are unsigned.** A malicious server can substitute a wrap under another
  member's `sender_id`. This is the one open cryptographic weakness, and it is a property of the current
  protocol design, not a regression.

**Not yet built**

- **Mobile file attachments** — **closed 2026-12-05**: the phone picks a document with the system
  picker (`expo-document-picker` ~57.0.3), reads it with `expo-file-system`, applies the server's own
  limits before the upload and sends a `FILE` message. The **native dialog was driven on real
  hardware** (a vivo I2202, a real `content://` document picked, uploaded and sent) — what remains
  unproven is that the **media itself travels unencrypted** to a local-disk store (local disk is the
  free default; an S3-compatible backend is optional — see
  [The paid providers were optional all along](#the-paid-providers-were-optional-all-along--2026-12-07)).
- **Mobile push** — `expo-notifications` is absent and Expo Go delivers no remote push on Android; the
  backend also still needs VAPID keys. The phone says so from a **real entry point** (the settings
  row opens an honest notice) rather than in a sentence nobody could reach.
- **Mobile calls** — need a custom dev build with `react-native-webrtc`. The phone shows an honest
  "not available in Expo Go" state rather than a fake call screen, from the **direct-chat header's**
  call button.
- **Mobile OTP sign-in** — **closed 2026-12-03**: the phone has its own phone-code mode
  (`mobile/src/services/otp.service.ts` + `mobile/src/screens/LoginScreen.tsx`). What is still
  unproven is the **last mile** — a real handset only receives the code with live SMS credentials,
  and the flow was not driven on the real phone.
- **The AI surface on mobile** — **closed 2026-12-04**: the phone has the quick replies, the summary,
  the moderation view, the translation, the semantic search, the group topics and the `@ai` trigger.
  What is still absent is the **call summary** (the phone has no calls) and the **transcription**
  (the server's canned transcripts, which are not a real transcription).
- **Real SMS and Web Push provider delivery** — the code paths are real and exercised against a
  webhook/test provider, but a handset is only reached with production credentials. This is operational,
  not a code gap.

### What was not done, and why

**The on-device phone run was repeated on 2026-12-05**, on the vivo I2202 (Expo Go SDK 57, driven
over adb with `agent-device`). The 2026-11-28 run on the same phone covered login, chat list,
conversation, send, receive, restart, backend outage, reconnect and token renewal — and it found and
fixed eleven product defects, plus eight more that a code review of those changes found. The features
added by the app-gap wave came **after** that run: the 2FA sheets, device and session management,
blocking, profile editing, search, polls, threads, scheduled messages, forwarding, chat settings
(disappearing timer, clear history, mute), link previews, voice notes, message actions (react / edit /
delete / pin), group and channel administration and channel creation. They are covered by the
**suite** — and several of them were later driven on the phone too (the AI surface, the channel
dashboard, the federation bridge status, the history transfer in all three directions, the file
attachments, the honest failure states, the capability notices, the back navigation and the scroll
anchoring). What the suite still cannot prove is the device's **camera**, its **microphone**, its
**notification channel** and its **background lifecycle**, and it cannot prove that the sheets lay out
correctly on a small screen.

The remaining features that have **not** been driven on the real phone are the ones the device cannot
reach in this build at all: **calls** and **background push** need a custom dev build
(`react-native-webrtc`, `expo-notifications`) and could not have been covered on Expo Go in any case.
The **OTP last mile** needs live SMS credentials. *(Re-framed 2026-12-07: it needs a live **mail
server** just as much — the email channel over SMTP is the free default — and neither has been
driven.)*

---

## Cloud-deployment audit — 2026-12-01

The production path (`Dockerfile`, `docker-compose.yml`, `docker-compose.coturn.yml`, `.dockerignore`,
`.env.example`) was audited end to end before the stack was meant to run on a public host. Docker is
**not installed on this machine**, so the stack could not be started or built locally; the facts were
verified by parsing the Compose files and by running the server against throwaway databases instead.
Four problems were found and fixed. All four would have gone unnoticed in a local run.

### The findings

| # | Finding | What it would have done in production |
|---|---|---|
| **CD-01** | **`docker-compose.override.yml` was auto-loaded.** Docker Compose applies `docker-compose.override.yml` automatically, and that file hard-coded `TURN_SHARED_SECRET=dev-turn-shared-secret-32chars-min`, `TURN_URLS=turn:coturn:3478,…`, `REALM=localhost`, `--no-tls` and `depends_on: coturn`. The override's `environment` wins over the base file's for the same key | A plain `docker compose up -d --build` would have started the app with a **publicly known TURN secret**, a `localhost` realm and plain-text TURN — while the base file's own `${TURN_SHARED_SECRET:?…}` guard looked satisfied. Every WebRTC credential the server issued would have been signed with the dev secret. The `TURN_URLS` it pinned was broken in a second way: the server hands that list to the *browser*, and `turn:coturn:3478` only resolves inside the Docker network, so calls could never have connected from a real client. |
| **CD-02** | **The demo accounts were seeded into every database.** `seedInitialData()` created Alice, Bob, Charlie and Diana with the shared password `password123`, plus the demo chat and a demo message, on every startup — production included. `POST /auth/demo-login` is blocked in production, but password login was not | A public deployment would have shipped four ready-made accounts with one known password. |
| **CD-03** | **The AI bot was password-protected.** The bot row carried the same `password123` hash, and the login route does not exclude `is_bot` rows | `aether_ai` / `password123` would have been a working login in production. |
| **CD-04** | **Local `.env` files entered the build context.** `.dockerignore` listed `.env`, which Docker matches against the **whole relative path** — so only the root `.env` was excluded. `client/.env` (which pins `VITE_WS_URL=localhost:4000`) and `backend/.env` were copied into the image by `COPY client/ ./` and `COPY backend/ ./` | The client build would bake `VITE_WS_URL=localhost:4000` into the production bundle (Vite inlines `VITE_*` variables) and every browser would try to open its WebSocket at `localhost` — real-time messaging silently dead on the cloud host. It was not happening yet only by luck: the local `client/.env` is UTF-16 and Vite cannot parse that, so it was skipped. One ordinary save in a text editor would have re-armed it. `backend/.env` would also have been baked into an image layer with whatever it contained. |

### The fixes

- **CD-01** — the file was renamed to **`docker-compose.coturn.yml`**, which Compose does *not* auto-load,
  so nothing reaches a production stack unless it is asked for by name. It no longer contains a literal
  secret: it takes `TURN_SHARED_SECRET` from the environment (the same variable the backend uses, so the
  credentials the server issues are the ones coturn accepts), `TURN_REALM` sets the realm, and
  `TURN_COTURN_EXTRA_ARGS` can switch TLS on. It deliberately does **not** override `TURN_URLS`: the
  server hands that list to the *browser*, so it has to name a publicly reachable address rather than the
  Docker-internal `coturn` hostname — the old file's `turn:coturn:3478` could never have worked for a
  real browser. The README shows the explicit
  `docker compose -f docker-compose.yml -f docker-compose.coturn.yml up -d` invocation.
- **CD-02** — the demo accounts are seeded only outside production, or when an operator sets
  `SEED_DEMO_USERS=true` explicitly. A production database that already holds them is **reported** in the
  startup log, by name, with the warning that they all share `password123` — they are not silently
  deleted, because they may be real data an operator renamed. The first real account is registered with
  `POST /api/auth/register`.
- **CD-03** — in production the bot is created with **no password at all**, so the login route rejects it
  ("Password authentication is not configured for this account"). A database seeded before this rule had
  the hash removed on the next start.
- **CD-04** — `.dockerignore` now excludes `**/.env`, `**/.env.local` and `**/.env.*.local`, so no local
  environment file reaches the build context at any depth. The browser client falls back to the origin it
  was served from, so the production bundle talks to the same host that serves it.

### How it was verified

Docker is not installed here, so the checks are file-level and runtime-level, not "the stack came up":

| Check | Result |
|---|---|
| `npm run verify:deploy` — `scripts/verify-deploy-config.mjs` parses both Compose files and the Dockerfile and asserts the invariants (no auto-loaded override, the three required variables, the optional ones forwarded, one shared TURN secret, no literal secret, `**/.env` excluded, the image runs as `node` and has a health check) | **32 checks, 0 failed** |
| `npm run verify:deploy` — `scripts/verify-production-seed.mjs` starts the real backend against four throwaway databases and inspects what each one contains | **4 scenarios, all correct** |
| The backend's own chain after the seed change | **200/200** across the ten suites; `npm --prefix backend run build` exit 0 |
| The browser gate after the seed change (development seeding is byte-for-byte the same set of rows) | **67/67** — see the totals table |
| Mutation check — putting the coturn file back under the auto-loaded name makes the verifier fail | **caught** (`FAIL docker-compose.override.yml does not exist …`) |

The four seed scenarios:

| Scenario | Expected | Observed |
|---|---|---|
| `NODE_ENV=production`, no `SEED_DEMO_USERS` | no demo accounts, no chat, bot without a password | **only `usr_ai_bot`, `password_hash = NULL`, 0 chats** |
| `NODE_ENV=production`, `SEED_DEMO_USERS=true` | the four demo accounts and the demo chat | **4 accounts + 1 chat**, bot still without a password |
| `NODE_ENV=production`, a database that already holds the demo accounts | a named warning | **`⚠️ Demo accounts are present … (alice, bob, charlie, diana)`** |
| `NODE_ENV=development` (the default) | unchanged behaviour | **4 demo accounts + the demo chat + a bot with a password** — the browser's one-click switcher and the Playwright suite depend on it |

### What is still the operator's job

- **A reverse proxy in front of port 4000.** The image serves the browser client, `/api` and `/ws` from
  one Express process, so TLS belongs on nginx/Caddy/Traefik in front of it.
- **A one-time-code channel and Web Push credentials.** `EMAIL_PROVIDER=smtp` (the free default) or
  `SMS_PROVIDER` (the free `webhook`; `twilio`/`vonage` are **paid and optional**) and the VAPID trio
  are optional in the sense that the server starts without them, but the features do not work
  without them.
- **A TURN server.** The **bundled coturn** (the free default) is included explicitly, with TLS for a
  public host; the managed provider (`METERED_API_KEY`) is optional.
- **Docker itself.** The Compose stack was never started here — the image build, the container start-up
  and the Redis wiring are unverified on this machine.

---

## Browser send-path audit — 2026-12-01

The cloud work was followed by a look at the path a message travels *before* it reaches the server,
because the full Playwright gate had turned up one flaky stress test ("message storm — all agents
send to all"). The flake turned out to be a real product defect: **a message could be lost without a
trace**. Five findings, all fixed. No assertion was weakened and no browser behaviour was changed
beyond the fixes.

### The findings

| # | Finding | What the user saw |
|---|---|---|
| **BP-01** | **The peer-key wait never settled.** `client/src/services/e2ee.ts` parked a seal for a peer that had not published its pre-key bundle in a queue that nothing ever drained, so the promise stayed pending forever. The send path therefore never learned that the seal had not happened | The message **vanished**: no bubble, no error, no report — and the composer had already given up its text. The server had received the *other* senders' messages, so the lost one was invisible to everybody |
| **BP-02** | **An aborted IndexedDB transaction fired neither `complete` nor `error`**, so the promise around it never settled. Every transaction in the local cache had this hole (`client/src/services/storage.ts`, 16 sites) | A caller that awaited such a promise — the send path — waited forever. The message was lost without a word |
| **BP-03** | **The composer emptied itself before the send had resolved.** A refused send (moderation, a failed seal) took the text with it | The user typed a message, pressed Enter, saw it vanish, and had no way to retry it |
| **BP-04** | **The session restore was chained onto the demo-directory request.** In production `GET /auth/demo-users` answers 403, so every reload skipped the signed-in path, burned the rotating refresh token and landed on the sign-in modal with a perfectly valid session. The silent token refresh had the same flaw: a network blip was treated like a rejected credential | Every reload looked like a sign-out. A backend restart signed everybody out; a transient network failure did the same |
| **BP-05** | **The seed summary contradicted the database.** The startup log said `Seeding complete: 2 accounts ready (Alice & Bob)` while four accounts were created (Alice, Bob, Charlie, Diana) | A log line that lies about what it did cannot be trusted to report anything else |

### The fixes

- **BP-01** — the wait is now **bounded**: 30 s, re-reading the peer's bundle every 2 s, and it always
  settles — with the envelope, or with an error the user can act on (*"The recipient has not published
  encryption keys yet — message not sent"*). A peer that publishes late is still reached; a peer that
  never publishes produces a refusal instead of a silent loss.
- **BP-02** — every transaction in the offline cache now settles on all three outcomes: `complete`
  (resolve), `error` (reject) and `abort` (reject). The send path also treats a local-cache failure as
  what it is — a convenience that failed — and sends the message anyway.
- **BP-03** — the send path returns whether the message was handed over (`Promise<boolean>`); the
  composer keeps the text when it was not, so a failed message can be retried. The voice-note and
  attachment paths await the same result, so a failure there can no longer surface as an unhandled
  rejection.
- **BP-04** — the demo directory is fetched independently of the session restore, and the restore
  tells a **server rejection** (an HTTP status) from a **transport failure** (no status): a rejection
  ends the session, a transport failure keeps it and shows a *"Connection lost"* screen with a **Retry**
  button. The token refresh reports one of four outcomes — `refreshed`, `rejected`, `unreachable`,
  `no-token` — so a network blip during the renewal no longer signs the user out.
- **BP-05** — the summary names the accounts it created, and the deployment gate asserts that it
  does: `scripts/verify-production-seed.mjs` fails if the log does not mention Alice, Bob, Charlie
  and Diana. The check was **mutation-checked** — putting the old message back makes the gate fail.

### How it was verified

| Check | Result |
|---|---|
| The full nine-suite Playwright agent gate, against a **fresh** database, after the fixes | **67 passed / 0 failed / 0 flaky** (10.9 min; the storm test passed first time) |
| The same gate before the fixes | 66 passed / **1 flaky** (the storm test timed out at 39.9 s on the first attempt) |
| `npx tsc --noEmit -p client` | exit 0 |
| `npm --prefix client run test:ci` (vitest) | **8/8** across 3 files |
| `npm run verify:deploy` (32 file-level checks + 4 runtime seed scenarios) | **0 failed** |
| `npm --prefix backend run build` | exit 0 |
| Mutation check — restoring the old "2 accounts ready" message | the seed gate **fails** (`the seed summary does not mention the account "charlie"`) |

The harness learned to say what it saw: the client console, the unhandled promise rejections and the
rendered bubbles are now part of a failed send's report, so a lost message is diagnosable instead of
a bare timeout. `selectChat` and `selectGroup` also wait for the conversation header to name the
expected conversation — the composer alone was not a readiness signal, because it was already on
screen for the *previous* chat and a send that fired in that window landed in the wrong
conversation. Diagnostics only — no assertion was relaxed.

---

## Encrypted-message open race — 2026-12-01

One Playwright test was still flaky after the send-path work: *"connection resilience — rapid
reconnect simulation"* failed once in three runs with an opaque `OperationError` on an Alice→Bob
message, and the message was **never opened**. The cause was a race between two messages — and the
same race sits in the phone's client, where it had simply not been hit yet.

### The findings

| # | Finding | What the user saw |
|---|---|---|
| **EO-01** | **A plain message can reach the cipher before the pre-key message that establishes the session.** A Signal session is created by a *pre-key message* (type 3); a plain message (type 1) can only be opened afterwards. The two travel as separate frames, and neither client opens them in a guaranteed order — the socket hands a frame to its handler without waiting for the handler, and the identity lookup in front of the open is asynchronous, so the two opens reach the cipher in whatever order their lookups finish. The cipher then reports an opaque error (`OperationError` in the browser, a padding error on the phone) for a message that opens perfectly well once the session exists | The message stayed *"[Unable to decrypt this message]"* for good. The sender never learned that it had failed; the recipient saw a placeholder that never became text |
| **EO-02** | **The X3DH handshake wrote the whole session record outside the queue that serialises the ratchet operations.** A handshake and a ratchet operation for the same peer link could therefore write the same record, and one of the two writes was lost | The session state on one side no longer matched the state the other side had sealed against; the next message failed with the same opaque error. This is a lost update, not a protocol bug |
| **EO-03** | **The mobile suite had a date-dependent test.** `mobile/__tests__/scheduledService.test.ts` named `2026-12-01T09:00:00`, and the service refuses a time in the past — so the test began failing on that very day | A red suite with no product defect behind it — exactly the kind of failure that hides the next real one |

### The fixes

- **EO-01** — the open is now **retried while the failure says "not yet"** (`openWithRetry`, in
  `client/src/services/openRetry.ts` and `mobile/src/services/openRetry.ts`): a bounded schedule
  (200 / 400 / 800 / 1000 / 1000 ms) with the wait **outside** the session queue, so the pre-key
  message waiting behind it is still processed. A message whose key was already spent is **never**
  retried — that body is gone for good, and retrying would only delay the placeholder.
- **EO-02** — `ensureSession` now takes its turn in the same per-peer queue as the ratchet
  operations, so the handshake and the ratchet cannot write the same record at the same time.
- **EO-03** — the timestamp in that test is relative now, so it cannot expire.

### How it was verified

| Check | Result |
|---|---|
| `mobile/__tests__/earlyPlainMessage.test.ts` — the real Signal stack through the exact failing order (a plain message that arrives before the pre-key message) | the same ciphertext **fails once and opens on the retry**; both sides can also start a session at the same moment and still read each other |
| `client/tests/openRetry.test.ts` — the retry itself | which errors are retried, which are not, that the wait happens *between* the attempts, and that the schedule is bounded |
| `npm --prefix mobile run test` | **528/528** across 53 suites |
| `npm --prefix client run test:ci` (vitest) | **16/16** across 4 files |
| `npx tsc --noEmit -p client` / `-p mobile` | exit 0 / exit 0 |
| The isolated Playwright reproduction (`parallel-runner.test.ts --repeat-each=3 --retries=0`) on a fresh database | **39 passed / 0 failed / 0 flaky** (7.2 min) — the run that previously produced *38 passed + 1 flaky* is now clean with **no retry allowed** |
| The full Playwright agent gate (`tests/agents --project=chromium --retries=1`) on a fresh database | **67 passed / 0 failed / 0 flaky** (12.8 min), **no retry consumed** |
| `npm --prefix backend run test` | **200/200** across the ten suites of the default chain (224 with OTP) |
| `npm --prefix backend run build` | exit 0 |
| `npm run verify:deploy` | **32 file-level checks + 4 production-seed scenarios, 0 failed** |

The finding was **not** taken from the flake: the failing ordering was reproduced deterministically
in a unit test first, on the phone's client, where the whole Signal stack runs in-process. The
browser and the phone share the library and the protocol; what differed was the orchestration
around it — the order the two opens reached the cipher.

---

## Browser group member management — 2026-12-02

The browser client could **read** a group's member list and nothing else. The backend had served the
four administration routes since `3ea0a2a`, and the phone had a sheet that drove them, but the
desktop client never called them: "add somebody to my group", "remove somebody" and "make somebody
an admin" were impossible in the browser. The routes were not missing and the rules were not
missing — the client was.

### The finding

- **BM-01 — the browser had no administration UI.** `client/src/services/api.ts` had exactly one
  member call, `getChatMembers`, and its only caller was `client/src/services/e2eeGroup.service.ts`
  (to provision the group sender keys). The four administration routes
  (`POST /chats/:id/members`, `DELETE /chats/:id/members/:userId`,
  `PUT /chats/:id/members/:userId`, `POST /chats/:id/leave`) had **no browser caller at all**, so
  the route-contract guard had nothing to say about them.
- **BM-02 — the browser ignored the roster in the `chat:updated` broadcast.** The backend's
  `broadcastMembersUpdated` sends the whole roster with every administration action, but the
  browser's handler returned early when `disappearing_ttl_seconds` was absent — so the member
  count in the chat list was frozen at whatever the last page load said, for everybody but the
  person who made the change.
- **BM-03 (found while fixing BM-01) — a stale count after a removal.** The first implementation of
  the modal reported the member count to the caller from the component's *state*, which is the count
  **before** the removal. The removal route answers `{ success: true }` and no list, so the count
  has to come from the reload that follows it. Fixed by making the reload return the fresh list.

### The fixes

- **BM-01** — `client/src/services/api.ts` gained the four missing calls (`addChatMembers`,
  `removeChatMember`, `setChatMemberRole`, `leaveChat`), and `getChatMembers` was retyped from
  `{ members: any[] }` to `{ members: ChatMember[] }` (the only previous caller reads
  `m.user_id`, which the typed shape keeps). The new UI is
  `client/src/components/GroupMembersModal.tsx`: it lists the roster with the roles, promotes and
  demotes, removes, hands the ownership over and leaves, and it adds people through the existing
  `GET /users/search` picker. It is reached from the header (*Members & Administration* — a
  desktop quick action and a menu entry) and it is **open to every member**: an ordinary member
  sees the roster and the *Leave chat* action, and nothing else.
  The component refuses locally exactly what the server would refuse — an admin may not touch
  another admin or the owner, only the owner hands the ownership over (and then becomes an admin
  himself), the owner cannot be removed, demoted or leave, and nobody removes themselves through
  the removal route. The server has the last word, and its reason is shown verbatim
  (`ApiService.request` carries the status and the code, so the backend's own message reaches the
  user instead of a generic failure).
- **BM-02** — `client/src/hooks/useRealtimeSubscriptions.ts` now reads the `members` payload of
  `chat:updated` and updates `member_count` in the chat list, so the header count follows a roster
  change for the *other* members, live, without a reload. The TTL frame (which carries only
  `disappearing_ttl_seconds`) is still handled, and the two payloads no longer overwrite each
  other.
- **BM-03** — the member reload returns the fresh list and the count is reported from it.

No backend behaviour changed: the routes, the rules and the 40 checks in
`backend/src/test/chat_admin.test.ts` are exactly as they were. The browser was brought *up to*
the backend, not the other way round, and the phone's behaviour is untouched.

### How it was verified

| Check | Result |
|---|---|
| `client/tests/groupMembers.test.tsx` — the modal against a mocked API (10 checks) | the roster is listed with the roles; an ordinary member gets no administration buttons but does get *Leave chat*; the owner gets them and is told why he cannot leave; an admin cannot touch another admin; promote, ownership hand-over, remove, add and leave each call the right route; the server's refusal is shown verbatim |
| `npx playwright test tests/agents --project=chromium` — two new checks in `tests/agents/group-messaging.test.ts` | the owner promotes, removes and adds a member against the live server, and a roster change reaches another member's header without a reload |
| `npm --prefix client run test:ci` (vitest) | **26/26** across 5 files |
| `npm --prefix backend run test` | **200/200** across the ten suites of the default chain |
| `npm --prefix backend run build` / `npx tsc --noEmit -p client` | exit 0 / exit 0 |
| The full Playwright agent gate (`tests/agents --project=chromium --retries=1`) on a fresh database | **69 passed / 0 failed / 0 flaky** |

### What is still open

- **A removed member's client keeps the chat until it reloads.** `broadcastMembersUpdated` reaches
  the *remaining* members; the removed user is not on that list any more, so their client is never
  told. The chat stays in their list and the header keeps the old count until the next reload.
  Nothing leaks — the server refuses the message and the history — but the list entry is stale.
  The protocol has no "you were removed" frame, and both clients would have to handle one; that is
  a protocol change, not a client fix, so it was left alone and recorded in
  `docs/CAPABILITY_MATRIX.md` § "The honest gaps".

---

## History paging and the roster/removal frames — 2026-12-03

Two gaps that the docs had recorded as "honest gaps" turned out to be closable without any external
dependency. Both are closed here.

### The findings

**1. A conversation's history stopped at the newest 50 messages — on both clients.**
`GET /chats/:id/messages?limit=50` answered with the newest 50 messages and there was no way to ask
for the page *before* them. The browser's `ApiService.getMessages` and the mobile's
`AppContext.loadMessages` took that page and stopped, so a chat with more than 50 messages simply
ended there — with no indicator, no button and no error. The server already had a `before`
parameter, but it could not page exactly:

- `messages.created_at` is `datetime('now')` — **second** resolution. A burst of messages shares
  one stamp.
- The server orders by `created_at DESC, rowid DESC`. The `rowid` is the tie-break.
- A cursor that carried only `created_at` would either repeat the burst forever or skip it
  outright, depending on which comparison was used.

**2. A removed member kept a conversation they could no longer open.**
`broadcastMembersUpdated` (`backend/src/http/routes.ts`) sends the new roster to the members who
are **still** in the chat. By the time the broadcast runs, the removed member is off that list, so
the frame never reached them: their chat list kept the group, their header kept the old member
count, and only a refetch cleared it. Nothing leaked — the server refuses a message from a
non-member and the history route refuses it too — but the list entry was stale on both clients.
The phone additionally had **no `chat:updated` handler at all**, so a roster changed by somebody
else did not update the phone's chat list until the next fetch, while the browser applied it.

### The fixes

**The server hands out an opaque cursor for the page before the one the client holds.**

- `MessageService.getChatMessagesPage()` returns `{ messages, has_more, next_cursor }` and the
  cursor carries `created_at` **and** the `rowid`; the comparison is the composite
  `created_at < ? OR (created_at = ? AND rowid < ?)`.
- The cursor is **opaque on purpose**: it encodes the ordering key the server actually sorts by,
  and a client that understood it could build a broken one. Both clients pass it back verbatim.
- A cursor that cannot be read is a **400**, not a silent fallback to the newest page — a fallback
  would leave the client re-reading the messages it already has.
- The legacy `before` parameter still works for callers that send it.
- A cursor is only handed out when there is another page. The first version handed one out on the
  last page too; the new suite caught it.

**The browser pages and anchors the viewport** (`client/src/components/MessageArea.tsx`).

- The older page is fetched when the reader reaches the top of the loaded history, and a
  `data-testid="load-older-messages"` button is offered for anyone who does not want to scroll.
- The page is **prepended**: it holds older messages, and they belong above the ones on screen.
- The viewport is **anchored across the prepend** (the scroll height and offset are recorded before
  the fetch and restored by the growth of the content). Without it the reader is thrown to the
  bottom of the *new* content — exactly the message they were reading a moment ago. The
  auto-scroll-to-bottom effect steps aside while an older page is on its way.

**The phone pages the same way** (`mobile/src/context/AppContext.tsx`,
`mobile/src/screens/ChatScreen.tsx`).

- `historyCursor`, `hasOlderMessages` and `loadingOlderMessages` live in the app state, keyed by
  chat id; `loadOlderMessages` prepends the page.
- The FlatList's "scroll to the end on every content change" would have thrown the reader to the
  newest message, so the scroll offset is recorded before the fetch and restored by the growth of
  the content there too. The list loads the older page on `onStartReached` and offers the same
  button (`testID="load-older-messages"`).
- Both clients guard the fetch with a **ref**, not with the state flag: the parent only learns
  that a page is on its way after it re-renders, and two clicks in the same tick would both slip
  through.

**The protocol has the frame the removal needed** (`chat:removed`).

- `broadcastChatRemoved(userIds, chatId, reason)` sends the frame to the account that lost the
  chat, on every device it has open. Removing a member sends it with the reason `removed`; leaving
  sends it with `left`.
- The browser (`client/src/hooks/useRealtimeSubscriptions.ts`) drops the conversation from the
  chat list and clears the open conversation if it was the one that was lost.
- The phone (`mobile/src/context/AppContext.tsx`) drops the conversation, its messages and its
  paging state, and clears the active chat.
- The phone now applies `chat:updated` as well: the member count and the disappearing timer. The
  shared mobile `Chat` type declares `disappearing_ttl_seconds` — the server sends it on every
  chat row and the browser's type already declared it, so the phone's type was the odd one out.

### How it was verified

| Check | Result |
|---|---|
| `backend/src/test/message_paging.test.ts` (19 checks, new suite, wired into the default chain) | the page shape; a walk over a chat whose messages share one second — every message reached exactly once, none repeated, none skipped; a broken cursor refused with a 400; the legacy `before` still working; a non-member still refused |
| `backend/src/test/chat_removed_frame.test.ts` (20 checks, new suite) | removing a member sends `chat:removed` to **that** member with the reason; the roster frame does **not** reach them (that is why the new frame exists); the remaining members still get their roster frame; leaving sends the same frame with the reason `left`; a refused removal sends nothing; the removed member is locked out of the history and the member list |
| `client/tests/historyPaging.test.tsx` (4 checks) | the cursor travels encoded and untouched; the affordance is there only when there is something older; two taps in the same tick fetch one page, not two |
| `client/tests/chatFrames.test.ts` (7 checks, through the production hook) | the roster frame updates the member count and the timer and leaves the other chats alone; an empty roster frame changes nothing; the removal frame drops the conversation and clears the open one |
| `mobile/__tests__/historyPaging.test.tsx` (3 checks) | the same cursor contract on the phone |
| `mobile/__tests__/rosterFrames.test.tsx` (6 checks) | the phone registers a handler for the roster frame; the member count follows the roster; the timer follows it too; an empty frame changes nothing; the conversation is dropped on `removed` and on `left` |
| `npm --prefix backend run test` | **239/239** across the twelve suites of the default chain (263 with OTP) |
| `npm --prefix backend run build` / `npx tsc --noEmit -p client` / `npx tsc --noEmit -p mobile` | exit 0 / exit 0 / exit 0 |
| `npm --prefix client run test:ci` (vitest) | **31/31** across 7 files |
| `npm --prefix mobile run test` (jest-expo) | **537/537** across 55 suites |
| The full Playwright agent gate (`tests/agents --project=chromium --retries=1`) on a **fresh** database | **69 passed / 0 failed / 0 flaky** (12.3 min, no retry consumed) |

### What is still open

- **The history is fetched page by page, not in one scroll.** There is no infinite scroll on the
  browser — the older page is fetched when the reader reaches the top, and the button is the
  explicit path to it. That is the same shape the backend's cursor implies.
- **The client's own history cache is not pruned.** The phone keeps the decrypted bodies it has
  read in AsyncStorage; a page that is never fetched is never cached, and a cached page is not
  evicted when the server drops the message.
- **The removal frame is per-account, not per-device.** A device that is signed out when the
  removal happens picks it up on the next fetch of the chat list, because the server no longer
  lists the chat for that account.

---

## Group and channel moderation — 2026-12-03

The backend could already ban a member and let an owner or an admin remove somebody else's
message. **Neither client offered either action** — the feature existed only as an API, and the
"ban" that the API exposed was not a ban at all: it was a removal that anybody could undo with
"add people" five seconds later.

### The findings

**1. A ban was a removal in disguise.** `ChatAdminService` had no ban table and no ban route.
"Remove from the chat" took the member out; "add people" put them straight back. Nothing about
the state survived the removal, so there was nothing to keep a person out.

**2. Neither client could ban anybody.** The browser's member modal (added 2026-12-02) offered
promote / demote / remove / hand over the ownership, and the phone's `GroupMembersSheet` offered
the same set. Neither had a ban, and neither had a ban list to lift one.

**3. Neither client could remove somebody else's message.** The server admitted the `OWNER` or an
`ADMIN` for another member's message over the existing `chat:delete_message` frame, but the
browser's message toolbar only offered the delete on **your own** messages
(`isOut`), and the phone's action menu likewise. The capability was reachable only by crafting a
frame by hand.

**4. The browser did not know the caller's role in a chat.** The chat-list rows carry no role, so
the client would have had to ask for the member list of every chat it wanted to render
moderation controls for — one round trip per chat, on the screen that has to stay fast.

**5. A removed message stayed readable in the chat-list preview.** This one was found by the
Playwright gate, not by reading the code: both clients drop the message from the open conversation
on the `chat:message_deleted` frame, but the **sidebar preview** is the chat's last message and
kept the deleted text. For a moderator's removal that means the content the moderator just
deleted was still readable in the list.

### The fixes

**A ban is a removal with a consequence, and the consequence is a row.**

- New `chat_bans` table (`backend/src/db/schema.ts`, mirrored in `backend/src/db/schema.sql` —
  the `schema_consistency` suite keeps the two in lockstep) with an index on
  `(chat_id, user_id)`.
- `ChatAdminService.banMember` records the ban and **removes** the member as part of it; the
  row is what keeps them out. `unbanMember` deletes the row — and **does not add the person
  back**: returning is the separate "add people" action, which works again once the ban is
  lifted.
- `addMembers` refuses a banned user with `USER_IS_BANNED` and the server's own words:
  "Bob Vance is banned from this chat — lift the ban first".
- The rules mirror the removal rules, plus: nobody may ban themselves (leaving is its own
  action), the owner cannot be banned (the ownership has to be handed over first), an admin may
  not ban another admin (only the owner may), and a person who is already banned is not banned
  twice.
- New routes: `GET /chats/:id/bans`, `POST /chats/:id/bans`, `DELETE /chats/:id/bans/:userId`.
  The ban list is readable by an owner or an admin only — a plain member asking for it gets the
  same refusal as any other administrative action.
- A banned account is **told**: the existing `chat:removed` frame is sent with the reason
  `banned`, so the person loses the conversation on their devices instead of keeping a stale
  entry they can no longer open.

**The moderator's message removal reuses the frame both clients already send.**

- `chat:delete_message` now admits the chat's `OWNER` or `ADMIN` for somebody else's message
  (`backend/src/ws/handlers/deleteHandler.ts`); a plain member is still refused with a
  `FORBIDDEN` error frame.
- The server-side delete sets `is_deleted = 1` and keeps the row; every read path filters
  `is_deleted = 0`. The content stays in the database, exactly as it did for a sender's own
  deletion.
- The browser hides the message locally and then waits for the server: an `error` frame carrying
  the same `correlation_id` puts the message back and shows the server's reason, so a refusal
  never reads as "the deletion worked".
- The phone's list is server-driven — a message disappears only on the `chat:message_deleted`
  frame — so a refusal leaves the message visible. That used to be silent; the app context now
  carries `state.wsError` and the chat screen shows a banner (`ws-error-banner`) with the
  server's reason.

**The caller's role travels with the chat row.** The server sends `viewer_role` on every
chat-list row (`cm.role` from the joined viewer's `chat_members` row), so both clients can decide
what to offer without a member-list round trip per chat.

**Both clients drive the feature, with the server's rules.**

- The browser's `GroupMembersModal` gained a ban button per member
  (`data-testid="ban-member-<userId>"`), a ban list (`show-banned-people` →
  `unban-member-<userId>`) and a moderator delete button (`moderate-delete-message`).
- The phone's `GroupMembersSheet` gained the same three: `ban-<userId>`,
  `open-banned-members` → `unban-<userId>`, and `message-action-moderate-delete`.
- Both refuse locally only what the server would refuse anyway, and both show the server's
  refusal verbatim.
- A refused "add people" **keeps the picker**: the selection and the search result stay, so the
  user can correct the mistake instead of starting over. Leaving the picker drops the selection,
  so the next visit starts from scratch.

**The preview follows the deletion.** When the deleted message *was* the chat's last message,
both clients now refetch the chat list instead of keeping the stale preview; the server's
preview query already skips deleted rows.

### How it was verified

| Check | Result |
|---|---|
| `backend/src/test/chat_moderation.test.ts` (50 checks, new suite, wired into the default chain) | the ban is recorded and the member is out of the chat; the banned account is told with `chat:removed`; the ban list is owner/admin-only; "add people" refuses a banned user with the server's reason; the owner cannot be banned; an admin cannot ban another admin; nobody can ban themselves; a person is not banned twice; lifting a ban does not add the person back; the moderator's delete goes through over the real WebSocket and a plain member's is refused with an error frame |
| `client/tests/moderation.test.tsx` (7 checks) | the ban is offered to an owner and to an admin but not to a plain member; the ban route is called with the right arguments; a refused confirmation does not ban; the server's reason is shown verbatim; the ban list and the unban work; the moderator's delete button is there for a moderator and absent otherwise |
| `mobile/__tests__/moderation.test.tsx` (9 checks) | the same rules on the phone, plus `canDeleteMessage` for the sender, a moderator, a plain member and an already-deleted message |
| `tests/agents/moderation.test.ts` (4 checks, new Playwright suite) | the owner bans a member and the banned member loses the chat without a reload; a banned member cannot be added back until the ban is lifted and can be added afterwards; the owner removes a message another member sent and it is gone for everybody; a plain member is offered no moderation button |
| `npm --prefix backend run test` | **289/289** across the thirteen suites of the default chain (313 with OTP) — *that wave's figure; the current count is 385/385 (409 with OTP), see [The dashboard showed a ciphertext blob](#the-dashboard-showed-a-ciphertext-blob--2026-12-04)* |
| `npm --prefix backend run build` / `npx tsc --noEmit -p client` / `npx tsc --noEmit -p mobile` | exit 0 / exit 0 / exit 0 |
| `npm --prefix client run test:ci` (vitest) | **38/38** across 8 files |
| `npm --prefix mobile run test` (jest-expo) | **546/546** across 56 suites — *that wave's figure; the current count is 628/628 across 61 suites, see [The phone gets the federation bridge status](#the-phone-gets-the-federation-bridge-status--2026-12-04)* |
| The full Playwright agent gate (`tests/agents --project=chromium --retries=1`) on a **fresh** database | **73 passed / 0 failed / 0 flaky** |

### What is still open

- **A ban is not a mute.** There is no "read-only" member: a banned member is out of the chat
  altogether, and a member can only be silenced by removing them.
- **The ban list is administrative.** A plain member cannot see who is banned — the route is
  refused for them, which is why the client only loads it when the viewer is an owner or an
  admin.
- **A deleted message keeps its row.** The content stays in `messages` with `is_deleted = 1`,
  exactly as it does for a sender's own deletion; there is no hard delete and no audit trail of
  who removed what.
- **The moderator's removal is immediate and final.** There is no "remove for everyone" with a
  placeholder row, and the removed message is not recoverable by the client.
- **The phone's refusal banner is transient.** `state.wsError` is cleared by the next action; it
  is a notice, not a log.

---

## Mobile OTP sign-in and the route-contract guard — 2026-12-03

Two gaps closed in one wave: the phone could not sign in with a phone code at all, and the
backend's **route-contract guard** could not see most of the phone's endpoints — so a route the
backend had dropped would have gone unnoticed.

### The phone had no phone-code sign-in

The backend has answered `POST /auth/request-otp` and `POST /auth/verify-otp` since the OTP
work, and the browser's `AuthModal` offers them. The phone had **no screen at all**: its
`LoginScreen` only knew a username and a password. The route contract was therefore half-used —
an endpoint on the server that only one of two clients could reach.

**What was added.**

- `mobile/src/services/otp.service.ts` — `OtpService.requestCode(phoneNumber)` and
  `OtpService.verifyCode(phoneNumber, code)`. Both are **unauthenticated** calls
  (`allowRefresh: false`): there is no session yet to renew, and a refresh attempt on a 419
  would only turn a "wrong code" into a confusing "session expired".
  - `normaliseCode` strips the whitespace a person types (`123 456` → `123456`) before the
    code is sent — but nothing else: a seven-digit number is **not** truncated into a six-digit
    one, because that would send a code the user never received.
  - `verifyCode` answers an **outcome**, not a session: `{ kind: 'session' }` or
    `{ kind: 'challenge' }`. The second case is an account with 2FA enabled — the backend
    returns a challenge instead of a session (`AuthService.verifyOTPAndSignInWithChallenge`),
    and the phone now shows the **same** `TwoFactorChallengeModal` the password path uses.
    Handing a challenge to the session store would sign the user in without the second factor.
  - The server's own refusal is surfaced verbatim: a wrong code answers
    `400 { error: 'Invalid or expired OTP' }`, and the service does not replace it with a
    generic message.
  - The phone number is the key and is used **exactly as typed** (trimmed). The backend does not
    normalise punctuation or country codes, so the client must not invent a normalisation of
    its own either — a number that is "the same" to a human but a different string to the
    server would simply never find its code.
- `mobile/src/screens/LoginScreen.tsx` — a **Password / Phone code** mode switch. The phone-code
  mode is a three-step flow: the phone number → **Send code** → the six-digit code → **Verify**.
  A resend link counts the 30-second cooldown down before it can be used, the answer states how
  long the code is valid, and outside production the backend's `devCode` is shown as an explicit
  **development hint** — never as if it were a delivered message.
- `mobile/__tests__/otpLogin.test.tsx` — 14 checks over the service and the screen.

**The contract was checked against the real backend, not only against the fake one.** A live
server on port 4455 (a temporary database) answered:

| Call | Answer |
|---|---|
| `POST /auth/request-otp` | `{ phoneNumber, expiresInSeconds: 300, resendAfterSeconds: 30, devCode }` |
| `POST /auth/verify-otp` (correct code) | the session: `{ user, token, accessToken, sessionId, refreshToken, twofa }` |
| `POST /auth/verify-otp` (wrong code) | `400 { error: 'Invalid or expired OTP' }` |

The resend **throttle** was not re-proved in that live run — the 30-second window had elapsed
before the second request — but it is covered by the backend's own OTP suite (24/24), which
includes "an immediate resend for the same number is throttled".

**What is still open.** The code path is real; **delivery is not proven**. A code reaches a
handset only with live Twilio/Vonage/webhook credentials — `SMS_PROVIDER=none` is rejected
outright and the test provider is refused in production. The dev hint is not a substitute for
delivery and is not shown in production. *(Re-framed on 2026-12-07: the **email channel** is now
the free default — `EMAIL_PROVIDER=smtp` sends the code over SMTP with the server's own client —
and `twilio`/`vonage` are **paid and optional**. See
[The paid providers were optional all along](#the-paid-providers-were-optional-all-along--2026-12-07).)*

### The route-contract guard could not see the phone

The guard answers one question: **does every route a client calls exist on the server?** It
compared the browser's `client/src/services/api.ts` and the phone's `mobile/src/services/api.ts`
against the backend's route table. Two holes had opened:

1. **The phone's feature services were not scanned at all.** The phone's endpoints live in
   `mobile/src/services/*.service.ts` — 42 of them — and only the API seam was read. A service
   calling a route the backend had dropped would have gone unnoticed.
2. **A path held in a variable could not be read.** The scanner only understood a path written
   as a literal at the call site. The clients build a path in a variable when it has two
   spellings — a cursor or none, a device id or none:

   ```ts
   const url = deviceId
     ? `/keys/bundle/${userId}/${deviceId}`
     : `/keys/bundle/${userId}`;
   return this.request(url);
   ```

   `url` is not a path, so the call went **unchecked**.

**What changed.**

- `backend/src/test/helpers/routeContract.ts`
  - `scanClientSource(source, file, options)` — the scanner is now callable on a snippet, so
    the resolver can be tested directly.
  - `scanClientDirectory(dir, options)` — the phone's **whole feature-services directory** is
    scanned, not just the seam.
  - The resolver reads a path held in a **local constant**, and a **top-level ternary** becomes
    one candidate per branch — so both spellings are checked.
  - The bindings are resolved **lexically**. A `const path` in one method never answers for a
    name used in another method: without this, a `let path` in `getMessagePage` was answered by
    a `const path` in `getPreKeyBundle`, and the guard was checking a route the client never
    calls.
  - A **`let`/`var` is never resolved.** It can hold something else by the time the call is
    made (`path += '&cursor=…'`), so resolving it would make the guard check a path the client
    never sends. Those calls are **counted and listed** instead, with the file and the line, so
    a path that stops being readable does not pass unnoticed.
- `backend/src/test/route_contract.test.ts` — three new checks pin the behaviour: a constant
  resolves, a mutable variable does not, and a name from another scope does not answer.
- `mobile/src/services/chatSettings.service.ts` — `setMuted` issued one runtime-built path
  (`/chats/${id}/${action}`) for **two** different routes. It is now two literal calls (`/mute`,
  `/unmute`), so both routes are checked.
- `mobile/src/services/api.ts` — `getMessagePage` built its path with `let path` and `path +=`.
  It is now a single `const` expression, so the route is checked. The request is unchanged.

**What the guard now covers.** Browser **84** endpoints (1 unresolved), the phone's API seam
**22** (2 unresolved) and the phone's feature services **64** (2 unresolved) — 42 of them in the
service modules that were not scanned at all before. The unresolved ones are the request
helpers' own pass-throughs (`this.request(method, path)`), and they are named in the report
rather than hidden.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix backend run test` | **294/294** across the thirteen suites of the default chain (318 with OTP) — *that wave's figure; the current count is 385/385 (409 with OTP), see [The dashboard showed a ciphertext blob](#the-dashboard-showed-a-ciphertext-blob--2026-12-04)* |
| `npm --prefix backend run build` / `npx tsc --noEmit -p mobile` | exit 0 / exit 0 |
| `npm --prefix client run test:ci` (vitest) | **38/38** across 8 files |
| `npm --prefix mobile run test` (jest-expo) | **560/560** across 57 suites — *that wave's figure; the current count is 628/628 across 61 suites, see [The phone gets the federation bridge status](#the-phone-gets-the-federation-bridge-status--2026-12-04)* |
| The live backend contract check (port 4455, a temporary database) | the three answers in the table above |
| The Playwright agent gate | **not re-run** — no file under `client/` changed in this wave. The last green run is the moderation wave's **73/73**. |

### What is still open

- **Real SMS delivery is unproven.** The phone's sign-in screen is real; a code reaching a
  handset needs live provider credentials.
- **The unresolved calls are still unresolved.** Two on the phone, one in the browser — they are
  the request helpers' own pass-throughs and are listed on every run.
- **The guard reads one directory level.** A client service in a subdirectory would not be
  scanned.

---

## Mobile AI surface and an AI that stops over-claiming — 2026-12-04

The phone had **no AI surface at all**: it called no AI endpoint, while the browser had eight.
And the AI the browser *did* call over-claimed in ways that were visible on the phone — a hard-coded
set of group topics, a quick-reply reader that never found the server's answer, and a moderation
classifier whose levels did not match the rules the server actually applied.

### The phone gained the browser's AI surface

The scope was deliberately the browser's **UI** surface, not every AI route: quick replies,
conversation summary, on-demand content moderation, moderation-on-send, translation, semantic
search, group topic suggestions and the `@ai` copilot trigger. Two routes were left out on purpose
— `POST /ai/transcribe-voice` (a canned transcript) and `POST /ai/call-summary` (there are no
calls on the phone to summarise).

**What was added.**

- `mobile/src/services/ai.service.ts` — six routes behind the phone's `ApiService.call` seam:
  `getSmartReplies`, `summarizeChat`, `translateMessage`, `semanticSearch`, `moderateContent` and
  `suggestGroupTopics`. The service refuses a blank translation **before** it reaches the server,
  and it checks the shape of every answer: a quick-reply answer that is not a list, or a summary
  that is missing its parts, is a failure rather than a half-empty sheet.
- `mobile/src/components/AIAssistantBar.tsx` — the quick replies and the **Summarize** button,
  above the composer.
- `mobile/src/components/AISummarySheet.tsx` — the server's own summary, key points, action items
  and tone.
- `mobile/src/components/AIModerationSheet.tsx` — the on-demand content check, with the three
  sensitivity levels the server really implements.
- `mobile/src/components/AITranslateSheet.tsx` — the language picker and the server's answer.
- `mobile/src/components/AITopicBar.tsx` — the topics the server derived from a group's readable
  messages.
- `mobile/src/screens/SearchScreen.tsx` — the search screen now has a keyword mode **and** an
  "✨ AI" mode that asks the server for a semantic search and shows **why** each row matched
  (the score and the matched concept).
- `mobile/src/context/AppContext.tsx` — **moderation-on-send**, but only in a conversation the
  server can read (`E2EEService.canSeal(chat)`, the browser's rule). A `DELETE` verdict refuses the
  send and the composer keeps the text; a classifier failure is skipped and the send goes out.
- `mobile/src/screens/ChatListScreen.tsx` + `mobile/src/navigation/AppNavigator.tsx` — a
  **Search all messages** entry point, so the account-wide semantic search is reachable.

**Two rules the phone follows that the browser does not have to.**

1. **A quick reply fills the composer; it does not send.** The browser sends the suggestion
   straight away. The phone puts the words in the composer instead — a suggestion the user never
   read is not theirs to send.
2. **The insertion has a mode.** A quick reply and an `@ai` trigger are **whole messages** and
   *replace* the composer; a topic tag is a **fragment** and is *appended* to the sentence the
   user is writing. The composer command carries the mode explicitly (`replace` / `append`).

### The backend stopped over-claiming

The AI service answered questions it could not actually answer, and both clients believed it.

- **`summarizeChat`** invented a summary, key points and action items for a conversation the
  server could not read. It now derives **everything** from the readable text: the key points
  quote real messages and name their sender, the action items come from the action cues in the
  text, and the tone comes from the cues that are actually there. A conversation it cannot read
  gets an honest "no readable messages" summary with **empty** key points and action items.
- **`generateSmartReplies`** answered with the canned `['👋 Hey there!', 'How can I help?',
  'Looking good!']` for a conversation whose last message was the user's own. It now answers with
  `[]` when there is nothing to answer, and with the canned list only for a genuinely **empty**
  conversation.
- **`suggestGroupTopics`** derived the topics from the chat's own words but fell back to a fixed
  `#WebRTC, #Security, #MeshRelay, #Architecture` set. The fallback is gone: the topics come from
  the readable text, and a conversation the server cannot read gets **no** topics.
- **`moderateContent`** was rewritten around three levels that mean what they say:
  - **LOW** — the phishing lures only. A match is a **delete**.
  - **MEDIUM** — LOW plus the toxic language. A toxic line is a **warning**.
  - **STRICT** — MEDIUM, but a toxic line becomes a **delete** and every external link is
    flagged (warn / spam).

  The clients' labels were wrong and are corrected on both: "Phishing only" / "Phishing + toxic
  language" / "Every link, strict tone".

- `backend/src/test/ai_contract.test.ts` — **96 checks** over the AI service and its routes (89 when
  it landed, 96 after the server's "why there are no suggestions" reason was added): the
  honest empty answers for an unreadable conversation, the membership rules (a non-member gets a
  403 for the three chat-scoped routes), the classifier's three levels, the phrase that used
  to be answered "ALLOW · CLEAN" — *"a won game is not a phishing lure"* — because it contains the
  word "win", and the **system-notice rules**: a greeting-only group gets no topics, no key points
  and no quick replies, and the greeting is not counted as a discussion.

### The browser's own AI reader was broken

`GET /ai/smart-replies/:chatId` answers a **bare JSON array** of strings
(`backend/src/http/routes.ts` → `res.json(replies)`). The browser's `ApiService.getSmartReplies`
declared `{ replies: string[] }`, so the caller read `replyRes.replies` from an array — got
`undefined` — and the **pills never appeared at all**. The declaration now matches the route, and
both call sites read the array.

The browser's group topics had the same disease from the other side: `suggestedTopics` started as
the hard-coded `['#WebRTC', '#Security', '#MeshRelay']` and was only **replaced** when the server
answered with a non-empty list — so a conversation the server could not read kept showing three
hashtags that claimed the group talks about them. The list now starts **empty** and the server's
answer is the only thing that fills it.

### What the gate caught: a system notice is not a conversation

The Playwright gate went **red** on this wave — three failures, all strict-mode violations in the
browser's header:

```
Locator: locator('header').locator('text=E2EE')
strict mode violation: resolved to 2 elements:
    1) <h2 …>E2EE Test Group</h2>
    2) <span …>#E2ee</span>
```

The second element is a **suggested topic**. The topics came from the group-creation greeting
(`Group "E2EE Test Group" created.`, `backend/src/services/group.service.ts`) — a `type: 'SYSTEM'`
message the server stores in the clear so every client can render it. It is *readable*, so it passed
the readability check, and the topics came out as `#Group #E2ee #Test #Created`: hashtags claiming
the group is about its own name. The same greeting broke the typing check, because the group was
named "Typing Group …" and the old selector `header >> text=typing` matched the **title**.

Three fixes, all product fixes:

- **A system notice is not a conversation.** The AI now asks a second question — "did a **person**
  write this?" — before deriving anything. Topics, key points, action items, the tone and the
  quick replies all come from the human messages only. A group whose only readable message is its
  creation greeting reports **no topics** and says "there is no conversation in this chat yet". The
  greeting is still *counted* as readable, because "the server cannot see this chat" is a statement
  about visibility, not about who typed.
- **The browser now shows a group's typing indicator.** The server broadcasts the typing state to
  every member and the client already had the names, but the header showed a typing badge for a
  **direct** chat only — a group showed nothing at all, while the phone showed "Bob Vance, Charlie
  Smith typing…". The browser now does the same, and the names replace the member count for as long
  as it lasts.
- **The selector points at the indicator, not at the title.** `header >> text=typing` matched any
  header text containing "typing"; the group-typing check was therefore green without a typing
  indicator ever appearing. It now points at `[data-testid="typing-indicator"]`. **No assertion was
  weakened** — the check is now stricter than it was.

The browser's AI bar also learned the phone's honest empty reason: in a sealed conversation it says
*"No suggestions — the server cannot read this conversation"*, and in a conversation the server can
read it says *"No suggestions for now."* Telling a user that the server cannot read a conversation
it reads perfectly well is a false explanation.

### Two phone defects found by driving the real app

**The Android attach menu silently dropped four entries.** The menu was an `Alert.alert` with one
button per entry. React Native's Android implementation keeps only three buttons
(`Alert.js`: *"At most three buttons (neutral, negative, positive). Ignore rest."*), and the
phone's menu has seven: the dialog showed "Cancel / Photo / Video" and the **poll composer, the
scheduled-message composer, the list of pending scheduled messages and the AI copilot trigger
simply did not exist**. The code looked fine; the phone was the only place it showed.
`mobile/src/components/AttachMenuSheet.tsx` is now a real `Modal` sheet on Android (iOS keeps the
native `ActionSheetIOS`), and the "File" entry is offered **only** when a picker is wired up —
without a handler there is no picker behind the entry, so an entry that could only fail is not shown.
*(The phone gained a real picker on 2026-12-05 — see [The phone gets file attachments](#the-phone-gets-file-attachments--2026-12-05).)*

**The quick-reply bar went stale.** The phone fetched the suggestions **once per conversation
open**, so the pills kept offering a reply to a message the peer had already moved past. The
browser refetches on an incoming message
(`client/src/hooks/useRealtimeSubscriptions.ts`); the phone now does the same, driven by the
**incoming message itself** (`state.lastIncomingMessageId`) — not by the length of the message
list, so the phone's own sends do not empty the bar and the history arriving after the
conversation was opened is not mistaken for a new message.

**The empty bar explained itself wrongly.** It said *"No suggestions — the server cannot read this
conversation"* in **every** conversation. In an encrypted chat that is the true reason; in a
conversation the server can read it is a **false explanation** (the newest message may simply be
the user's own). The reason now depends on the conversation.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix backend run test` | **383/383** across the fourteen suites of the default chain (407 with OTP) |
| `npm --prefix backend run build` / `npx tsc --noEmit -p mobile` / `npx tsc --noEmit -p client` | exit 0 / exit 0 / exit 0 |
| `npm --prefix client run test:ci` (vitest) | **38/38** across 8 files |
| `npm --prefix mobile run test` (jest-expo) | **596/596** across 59 suites — *that wave's figure; the current count is 628/628 across 61 suites, see [The phone gets the federation bridge status](#the-phone-gets-the-federation-bridge-status--2026-12-04)* |
| The phone (vivo I2202, Expo Go SDK 57, over adb) | the summary sheet, the moderation sheet, the translate action, the keyword and semantic search, the `@ai` trigger in a plaintext chat and its refusal in an encrypted one, the moderation-on-send refusal (the server's own reason, the text kept in the composer), the attach sheet with all seven entries, and the poll composer |
| The Playwright agent gate (`tests/agents --project=chromium --retries=1`) on a **fresh** database | **73 passed / 0 failed / 0 flaky** (16.5 min, no retry consumed). The wave's **first** run was red — three failures, the strict-mode violations quoted above — and the fix was in the **product** |

**New suites:** `backend/src/test/ai_contract.test.ts` (89 checks — now **96**, see [The AI caption
says why](#the-ai-caption-says-why--2026-12-05)),
`mobile/__tests__/aiSurface.test.tsx` (30 checks — now **31**) and `mobile/__tests__/attachMenu.test.tsx`
(6 checks).

### What is still open

- **Every AI endpoint is deterministic string manipulation, not a model.** The summary picks
  sentences, the quick replies are template strings, the translation only prefixes the text with
  an `[ES]`-style tag, and the classifier is pattern matching. The work in this wave made them
  **honest**; it did not make them smart.
- **The `@ai` trigger cannot fire in a sealed chat.** The backend looks for the prefix in the
  **plaintext**, and a sealed chat has none. The phone says so instead of pretending.
- **The phone has no voice transcription and no call summary** — deliberately: there are no phone
  calls to summarise and a canned transcript is not a transcription.
- **The server cannot see an encrypted conversation at all**, so no AI feature can work there. The
  blocker is the protocol, not the client.

---

## The phone gets the channel dashboard — 2026-12-04

The backend computed a channel's real numbers and the browser showed them. The phone had **no
dashboard at all** — the numbers existed, the route existed, and the phone could not reach them. This
is the same class of defect as the AI surface: a capability the backend had and one client used, which
the other client never called.

### What the phone got

- **`mobile/src/services/channelAnalytics.service.ts`** reads `GET /channels/:chatId/analytics` through
  the public `ApiService.call` seam — the same seam every other phone feature uses, so the
  route-contract guard scans it.
- **`mobile/src/components/ChannelAnalyticsSheet.tsx`** renders the sheet: the four headline figures,
  the hourly histogram, the top posts and a short note saying how each figure is counted.
- **The entry point** is the chat header's `open-channel-analytics` button, offered for a **channel**
  only (`chat.type === 'CHANNEL'`). The browser offers its dashboard for channels only too — a group
  has no subscribers, so the figure would be a number the server computes for the wrong thing.

### The three rules the sheet keeps

- **A number the server could not compute is a dash, not a zero.** The engagement rate of a channel
  with no posts is `null` on the wire and `—` on the screen. "No posts" is **not** "0% engagement" —
  rounding the unknown down to a zero is exactly the fabrication the backend's rewrite removed
  (`backend/src/services/analytics.service.ts`), and the phone would have re-introduced it on the
  client side.
- **A `2xx` answer that does not carry the numbers is a failure, not an empty dashboard.** The
  service raises `CHANNEL_ANALYTICS_RESPONSE_INVALID` when the answer is not the shape the route
  promises, and the sheet shows the failure. It never shows a channel with no subscribers and no posts
  because the server answered something else.
- **The server's refusal is shown verbatim.** The route needs the caller to be a member of the chat;
  a non-member gets a `403` and the phone shows the backend's own words rather than a generic
  failure.

The bars are scaled against the channel's **own busiest bucket**, so the histogram shows the real
shape of the traffic whatever its size — the same rule the browser's dashboard uses.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix mobile run test` (jest-expo) | **611/611** across 60 suites (the new suite is `mobile/__tests__/channelAnalytics.test.tsx`, 15 checks) |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix backend run test:route-contract` | **17/17** — the phone's feature services grew to **71** scanned endpoints |
| `npm --prefix backend run test` / `npm --prefix client run test:ci` / the Playwright agent gate | **not re-run** — no file under `backend/src` or `client/` changed in this wave. The last green Playwright run is the AI wave's **73/73** |

### What is still open

- **The dashboard counts what the server can count.** The view counters are Redis keys incremented
  when a member reads the messages, so a view is a *read*, not a unique reader, and a channel nobody
  opened has no views at all. The sheet says how each figure is counted rather than implying more
  precision than the data has.
- **The phone still cannot reach a sealed conversation's content.** The dashboard reads the channel's
  metadata and its posts' view and reaction counters — never a sealed body. That is the same limit the
  browser's dashboard has, and it is a property of the protocol.

### Driven on the real phone

The dashboard was subsequently **driven on the phone** (a vivo I2202, Expo Go SDK 57): a channel
named *Device Test Channel* was created **from the phone** (new chat → Channel tab → name + select a
member → *Create Channel*; the button is correctly disabled until a member is selected), and the
header then offered the 📡 **Channel analytics** button. The sheet rendered the server's own
numbers — SUBSCRIBERS 1, TOTAL VIEWS 0, VIEWS (24H) 0, ENGAGEMENT 0.0%, "No views recorded yet" —
and, once the backend fix below landed, the post preview as the decoded greeting text instead of a
ciphertext blob.

---

## The phone gets the federation bridge status — 2026-12-04

The backend reports the state of the bridge honestly: there is **no** Matrix homeserver configured, no
XMPP gateway is reachable and no event has ever been relayed. The browser showed that answer; the
phone had **no federation surface at all**, so the honest answer was only visible on the desktop.
This is the same class of defect as the channel dashboard and the AI surface: a capability the
backend had and one client used, which the other client never called.

### What the phone got

- **`mobile/src/services/federation.service.ts`** reads `GET /federation/status` through the public
  `ApiService.call` seam — the same seam every other phone feature uses, so the route-contract guard
  scans it.
- **`mobile/src/components/FederationSheet.tsx`** renders the sheet: the status badge, the homeserver,
  the room alias and the XMPP gateway, the synced-event count, the last sync, the planned protocols,
  the server's note and the warning.
- **The entry point** is the chat header's `open-federation-status` button, offered for a **group-like**
  chat (`GROUP`, `SUPERGROUP`, `CHANNEL`) only. A bridge carries a *room*; a one-to-one conversation is
  not one. The browser offers it for the same chats.

### The rules the sheet keeps

- **A `null` means "the server has no value for this".** It reads as **"Not configured"** — never as a
  zero, an empty server or a failure. A `lastSyncTime: null` reads as **"Never"**, and
  `syncedEventsCount` is shown **as it is**, because a real `0` *is* a zero and must not be dressed up
  as a missing value.
- **The badge is the server's answer, not a guess.** It reads **NOT CONFIGURED** unless the server says
  the bridge is enabled *and* connected.
- **The server's `note` is repeated verbatim.** The note is the honest part of the answer — *"No Matrix
  homeserver or XMPP gateway is configured, so nothing is bridged. The protocols above are the ones the
  bridge is planned for."* — and the phone must not paraphrase it into something more cheerful.
- **A `2xx` answer that is not the promised shape is a failure.** The service raises
  `FEDERATION_STATUS_RESPONSE_INVALID` rather than handing the sheet a half-filled bridge; the sheet
  shows the failure. It never shows an unconfigured bridge because the server answered something else.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix mobile run test` (jest-expo) | **628/628** across 61 suites (the new suite is `mobile/__tests__/federationStatus.test.tsx`, 17 checks) |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix backend run test:route-contract` | **17/17** — the phone's feature services grew to **72** scanned endpoints |
| `npm --prefix backend run test` / `npm --prefix client run test:ci` / the Playwright agent gate | **not re-run** — no file under `backend/src` or `client/` changed in this wave. The last green Playwright run is the AI wave's **73/73** |

### Driven on the real phone

The bridge button was tapped in a group on the phone and the sheet rendered the badge, the server's
note, the three "Not configured" fields, "0 events", "Never" and the three planned protocols —
exactly what the suite asserts.

### What is still open

- **The bridge itself does not exist.** The status page is honest about it: no homeserver, no gateway,
  no protocol adapter, nothing bridged. The phone did not add a bridge; it added the truth.
- **`relayToMatrix` remains a seam.** It returns `{ success: false, reason: ... }` and logs the drop —
  the phone has no control over it and does not pretend otherwise.

---

## The dashboard showed a ciphertext blob — 2026-12-04

### The finding

A group's or channel's creation greeting is stored as the legacy `[ENCRYPTED:base64]` placeholder. A
**system notice** has no peer session to be sealed to, so the server stores it through the legacy path —
and the legacy path puts the encoded text in the **plaintext** `content_text` column.

The channel dashboard rendered that blob as the post's **preview**. The "Device Test Channel" created
from the phone showed `Channel "Device Test Channel" created.` as a raw `[ENCRYPTED:…]` string. It was
found **on the phone**: the dashboard was opened in a channel created *from* the phone, and the preview
was base64.

The same rows are invisible in the browser's own message list only because the conversation view
decodes the legacy placeholder on the way in — the analytics service did not.

### The fix

- **`SignalProtocolService.decodeLegacyPlaceholder(payload)`** returns the text behind a legacy
  placeholder, or `null` when the payload is not one. It sits next to the existing
  `isLegacyPlaceholder` check, so the two can never disagree about what a placeholder is.
- **`ChannelAnalyticsService.previewOf`** decodes it, falls back to `'[Encrypted message]'` for an
  undecodable placeholder, and never shows the blob.

Both clients benefit — it is the same backend data, and the browser's dashboard gets the fix for free.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix backend run test:analytics` | **19/19** — the suite grew from 17 checks with "a greeting stored as the legacy placeholder is previewed as its text" and "the dashboard never renders a raw `[ENCRYPTED:…]` placeholder" |
| `npm --prefix backend run test` (default chain) | **385/385** across fourteen suites (**409** with the OTP suite) |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix client run test:ci` / the Playwright agent gate | **not re-run** — no file under `client/` changed. The last green Playwright run is the AI wave's **73/73** |

### Driven on the real phone

The dashboard was reopened in the same channel after the fix: the post preview reads as the decoded
greeting text, `Channel "Device Test Channel" created.`, not as base64.

---

## History transfer between devices — 2026-12-05

### The finding

The backend had eight `history-transfer` routes and the browser had a modal, but **the flow could not
work** — and `docs/CAPABILITY_MATRIX.md` said so in four independent breaks:

1. **The server discarded the batch envelope.** `POST /history-transfer/batch/:transferId` recorded
   the envelope's *length* and threw the bytes away, and no route could read a batch back. The
   destination could never get the payload the source sealed for it.
2. **The server generated the source's ephemeral key pair.** `initiateTransfer` created an X25519
   pair on the server and kept only the public half, so the source held no private half and could
   never derive the transfer key from its own ephemeral key. The browser generated a *different*
   pair client-side and mismatched it with the returned public key.
3. **The browser signed the challenge with ECDSA P-256 while the server verified Ed25519.**
   `KeyDirectoryService.verifySignedPreKey` verifies Ed25519, so every authorization was rejected
   as "Invalid signature".
4. **The browser fed an Ed25519 identity private key into an X25519 ECDH.** WebCrypto refuses the
   import outright, so the key derivation threw before a byte was sealed.

On top of that the mobile client did not implement the feature at all, and the "export" policy was
a set of placeholders — the server stored a `policy` JSON and nobody read it.

### What the protocol is now

The server is the **challenge authority and the relay**; it never holds a key that can open a batch.

```
source device                                   server                                   destination device
─────────────                                   ──────                                   ─────────────────
initiate(sourceEphemeralPubKey) ───────────▶   challenge (32 random bytes)
sign(challenge, Ed25519 identity key) ──────▶   stores the signature
                                                status ─────────────────────────────────▶  reads the source's
                                                                                                    signature + ephemeral key
                                                status ─────────────────────────────────▶  GET /keys/identity/:user/:device
authorize(Ed25519 signature, destEphemeralPubKey) ◀───────────────────────────────────────────  approves
                                                                                                    derives the key
batch(envelope) ────────────────────────────▶   stores the envelope ◀───────────────────────  reads the batch
ack(batchSeq, success) ◀────────────────────   records the acknowledgement
complete ◀──────────────────────────────────   closes the session
```

- **The key agreement is the ephemeral exchange, not the identity keys.** An Ed25519 identity key
  cannot do X25519, so the two devices exchange a fresh ephemeral X25519 pair instead:
  `shared = X25519(my_ephemeral_private, peer_ephemeral_public)` and
  `transfer = HKDF-SHA256(salt = transfer_id, IKM = shared, info = "history-transfer-v1", 64 bytes)`
  — the first 32 bytes are the AES-256-GCM key, the last 32 the authentication key. The private
  halves never leave the devices; the server only ever holds public halves.
- **The identity keys authenticate the exchange.** Both devices sign the **server's** challenge with
  their Ed25519 identity key. The source's signature is stored server-side, so the destination
  verifies it **locally** against the identity key the directory publishes for the source device
  (`GET /keys/identity/:userId/:deviceId`, the non-consuming read) instead of trusting the pasted
  blob. The server issues the challenge rather than letting the source make one up, so a
  self-generated challenge cannot be replayed.
- **The batches are sealed with AES-256-GCM**: `IV || ciphertext || tag`, with
  `transferId:batchSeq` as the additional data. `total_batches` travels **inside** the encrypted
  plaintext — mutating the envelope after the encryption would change bytes the receiver cannot
  authenticate, and the batch sequence is bound to the AAD anyway.
- **The export policy is real.** The actual chat list decides what is included (`DIRECT` is a direct
  chat, everything else is a group) and the date range filters on the message timestamp. A body that
  could not be opened is **left out and counted** — shipping a placeholder would put a message on
  the new device that reads like a real one, and the count tells the user exactly how much is
  missing.

### The backend

- **Eleven routes** now: `POST /history-transfer/initiate`, `POST /history-transfer/sign`,
  `POST /history-transfer/authorize`, `GET /history-transfer/status/:transferId`,
  `GET /history-transfer/list`, `GET /history-transfer/batches/:transferId`,
  `GET /history-transfer/batch/:transferId/:batchSeq`, `POST /history-transfer/batch/:transferId`,
  `POST /history-transfer/ack/:transferId`, `POST /history-transfer/cancel/:transferId`,
  `POST /history-transfer/complete/:transferId`.
- **The envelope is kept.** `history_transfer_batches.envelope` is a BLOB and the byte route reads
  it back; the destination-only rule is enforced (`TRANSFER_013` when the source reads a batch,
  `TRANSFER_009` when the destination sends one, `TRANSFER_010` when the source acknowledges one).
- **A BLOB read through `node:sqlite` is a `Uint8Array`**, and `Uint8Array.toString('base64')`
  returns a comma-separated byte list — so every challenge signature was verified over the wrong
  bytes and was rejected. Every BLOB → base64 conversion now goes through `Buffer.from(...)`.
- **The server's session keys are placeholders.** The real transfer key is derived client-side; the
  server's `session_enc_key`/`session_auth_key` columns exist for the shape of the record, not for
  anything it could decrypt.
- **A closed transfer refuses another batch.** The authorization stays `approved` after the
  transfer is closed (the pairing was granted and the record says so), so the **session** is what
  refuses it: a late batch used to reset that batch's status to `pending` and push the counter
  forward, leaving the source waiting for an acknowledgement that nobody was going to give.

### The browser

- **`client/src/services/historyTransferCrypto.ts` (new)** — the cryptography: libsignal's
  X25519/Ed25519 and WebCrypto's HKDF/AES-GCM. The X25519 private scalar is **clamped** per
  RFC 7748 (libsignal's curve does not clamp during ECDHE; its key generator does, so in practice
  nothing changes — but the agreement no longer depends on the caller pre-clamping).
- **`client/src/services/e2ee.ts`** — the transfer block: `initiateHistoryTransfer`,
  `authorizeHistoryTransfer` (which verifies the source's signature against
  `ApiService.getDeviceIdentity` before it approves), `exportHistoryForTransfer`,
  `sendHistoryBatch`, `receiveHistoryBatch`, `importHistoryBatch`, `acknowledgeHistoryBatch`,
  `completeHistoryTransfer`, `cancelHistoryTransfer`.
- **`client/src/components/HistoryTransferModal.tsx`** — rewritten as two flows (source and
  destination) with a paste-code UI (this build has no camera scanner) and a **fingerprint** — ten
  groups of five digits over `transferId:challenge` — so the two devices can be compared out of
  band.
- **The dead helpers were removed** from `client/src/services/signalClient.ts`: that file carried a
  second, older history-transfer implementation that no longer agreed with the server.

### The phone

- **`mobile/src/services/historyTransferCrypto.ts`** — the same cryptography, byte-compatible with
  the browser's.
- **`mobile/src/services/historyTransfer.service.ts`** — the phone's service: `initiate`,
  `signChallenge`, `authorize`, `getStatus`, `getBatches`, `getBatch`, `sendBatch`,
  `acknowledgeBatch`, `cancel`, `complete`, `list`, plus `runAsSource` / `runAsDestination` and
  `exportHistory`.
- **`mobile/src/components/HistoryTransferSheet.tsx`** — the sheet, with the source and
  destination flows, and **`mobile/src/screens/SettingsScreen.tsx`** as the entry point.
- The phone's export walks the real chat list, takes the bodies this device already opened from
  the local cache (a Signal message key is single-use, so opening the same message twice fails and
  would turn a readable body into a placeholder) and leaves the rest out with a count.
- **Two defects the phone's own half had, found and fixed while it was being written.** (1) The
  destination checked the **pasted code** against its own account but checked the **server's status**
  only for `isDest` — so a status naming a *different* destination was approved. It now fails closed
  with `HISTORY_TRANSFER_PAYLOAD_INVALID`. (2) The batch-receive loop had **no deadline** (only the
  approval and the acknowledgement waits were bounded), so a source that stopped sending left the
  destination polling forever; it now has a ten-minute deadline and a `HISTORY_TRANSFER_TIMEOUT`
  refusal.

### A live end-to-end run

A temporary probe drove the **browser's own crypto module** against the **running backend** — the
join the unit suites cannot make, because the backend suite drives the server's half and the browser
suites drive the client against stand-ins. It registered two real devices with real libsignal
Ed25519 identity keys, published their pre-key bundles, ran the whole protocol and checked every
step: **27 checks, all green** — including "the source's signature holds against the published
identity key", "the two ends agree on the transfer key", "the envelope came back unchanged" and
"the source cannot read a batch". The probe was deleted before the commit.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix backend run test:history-transfer` | **64/64** — the suite grew from 59 with "a completed transfer refuses another batch", "the late batch did not reopen the acknowledged one", "the late batch was not stored" and "the source can close the transfer too" |
| `npm --prefix backend run test` (default chain) | **449/449** across fifteen suites (**473** with the OTP suite) *(that day's figure; the chain is **782/782** now across **twenty** suites — **806** with the OTP suite)* |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix client run test:ci` | **76/76** across ten files (the typecheck, the test typecheck and vitest) *(that day's figure; it is **100/100** across 12 files now)* |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix mobile run test` (jest-expo) | **709/709** across 63 suites (the two new suites are `mobile/__tests__/historyTransfer.test.ts`, **65** checks, and `mobile/__tests__/historyTransferSheet.test.tsx`, **16** checks — 81 checks in the history-transfer suites) *(that day's figure; the suite is **793/793 across 71 suites** now — see [The paid providers were optional all along](#the-paid-providers-were-optional-all-along--2026-12-07))* |
| `npx playwright test tests/agents --project=chromium` | **73/73 — 0 failed, 0 flaky**, 11.8 min against a **fresh** `backend/messaging.db`, `--retries=1` and **no retry consumed** |
| The live interop probe | **27/27** — the browser's crypto module against the running backend |

### Driven on a real phone

The phone's half was driven on a **real Android device** — the second one, a **V2146**
(`adb -s 1378543485000NN`), with **Expo Go SDK 57** and the backend and Metro reversed over adb
(`adb reverse tcp:4000` / `tcp:8081`). It was signed in as **Alice** and registered as **Alice device
56** (`installId mobile_a134bbfb0254de88988b9c3b7da1b925`), and both device identities were published,
so the directory could serve the source's key for the local verification.

**Three runs, one in each direction, plus the same-account run:**

| Transfer | Source | Destination | What it proved |
|---|---|---|---|
| `e9242261-3624-4738-a774-bcadbdfe1786` | the **phone** (Alice → the script's Bob) | the script (Bob device 44) | The phone's own source half: it published the code, signed the server's challenge with its Ed25519 identity key, sealed **35 messages in one batch** and reported `completed — batch 1 of 1`, `35 messages transferred`, `109 messages could not be opened on this device and were left out` |
| `00527b40-bd5f-4d2e-8eb2-7491ac153752` | the script (Alice) | the **phone** (Bob device 45) | The phone's destination half against another account: it authorized the transfer, the batch was `acknowledged` (1 message, 328 bytes) and the session reported `completed` |
| `63feda76-9c26-4783-ad27-a0f0f27147f1` | the script (Alice device 55) | the **phone** (Alice device 56, same account) | The **visibility** of a recovered body — the same account on two installations is the only case where the server already has the chat rows for the destination account, so the cached body can replace the placeholder |

**The recovered body was visible on the device.** After the same-account run and an **app restart**,
the chat-list row read `Diana Prince, 8:51 AM, TRANSFERRED BODY — recovered on this device by the
history transfer (same-account run), 1, ✓✓`, and opening `dm_e7663e34fbcdf4ef7f18828f` showed the
bubble itself. The server row `msg_e371cc6ed42a4207` is **ciphertext only** (`content_text` is
empty), so the body came from the **local cache** — `E2EEService.decryptIncomingOnce` asks
`OfflineStorageService.findKnownBody` first and uses the cached body matched by the message id, so
the transferred body wins over the placeholder without anything having to be decrypted.

**Three product defects the device run found and closed:**

1. **The phone crashed with "Bundle Splitting — Metro disconnected".** `mobile/src/services/historyTransferCrypto.ts`
   reached libsignal through an **async** `import()`, which Metro splits into a second chunk; the
   chunk was fetched while the module graph was still settling. The crypto module now uses a
   **synchronous** `require('libsignal-protocol-typescript/lib/internal/index.js')` inside
   `getSignalCrypto()`, after `await loadLibsignal()` — no async chunk, and no early evaluation of
   `curve25519-ts` before the utf-16le polyfill is installed.
2. **The imported body was written and then silently dropped.** `importHistoryMessages` calls
   `OfflineStorageService.markChatRead(userId, chatId)` for every chat in the batch before
   `saveMessagesLocally` — the cache refuses a write to a chat that was read before the last
   sign-out, so the recovered bodies were thrown away without a word. The read mark is now written
   first.
3. **The imported body was invisible even when it was cached.** The chat list and an open
   conversation are **server-driven**, so the freshly imported body was not on screen.
   `HistoryTransferSummary` now carries `importedChatIds`, `HistoryTransferSheet` takes an optional
   `onImported`, and `SettingsScreen` reloads the chat list (and the open conversation when it is one
   of the imported chats) after a successful destination run.

**Two things about the device that are worth knowing and are not defects:**

- **The settings screen had no back control** — `SettingsScreen` took no `onBack` prop and the
  navigator rendered it without one, so the Android back gesture left the app. **That is now a
  defect that was fixed** (see [The settings screen is not a dead end](#the-settings-screen-is-not-a-dead-end--2026-12-05)):
  the screen has a visible back control and the gesture goes back inside the app.
- **Android `fill` of a long JSON string can fail its verification while the text still reaches the
  field.** `agent-device fill` reported `COMMAND_FAILED: Android fill verification failed` for a
  429-character pairing code on the first device, and the code was in the field anyway — the
  transfer approved three seconds later. The **destination never starts by itself**: the sheet has
  exactly one `useEffect`, and it only cancels a run when the sheet closes, so the approval can only
  have come from an explicit press of `history-transfer-start-dest` ("Receive the history"). On the
  V2146 the same `fill` succeeded ("Filled 431 chars") and the start still needed the explicit
  press. **The pairing step is manual by design** — there is no QR scanner in this build.


---

## The phone gets file attachments — 2026-12-05

### The finding

`docs/CAPABILITY_MATRIX.md` called the phone's file attachments **absent**, and the phone's send path
said so out loud: *"File attachments are unavailable: expo-document-picker is not installed"*. The
attach menu did not even offer the entry — the phone could not attach anything at all, while the
browser had sent `FILE` messages for months.

### What was built

- **The dependency** is `expo-document-picker` ~57.0.3 (the version the SDK 57 docs recommend),
  installed with `npx expo install` so the package and the lockfile agree, plus `expo-asset` ~57.0.22
  as a **direct** dependency — the picker hands back an asset, and the config plugin in
  `mobile/app.json` keeps the asset module in the native build.
- **The picker** is `getDocumentAsync({ type: '*/*', copyToCacheDirectory: false, multiple: false })`.
  The **cache copy is deliberately not requested**: the Android picker answers with a `content://` URI,
  and a cache copy of a document URI is what makes the unified `File` reader refuse it on some
  providers. The asset is read through the URI the picker returned.
- **The read** is `new File(asset.uri).base64()` — the SDK 54+ `expo-file-system` `File` class, not
  the legacy `readAsStringAsync` (the legacy reader rejects a `content://` URI outright).
- **A cancelled pick is a quiet no-op.** `pick()` answers `null`, nothing is uploaded, nothing is
  sent and nothing appears in the conversation. The user changed their mind; the app must not shout at
  them for it.
- **The server's limits are applied before the upload, in the server's own words.** The phone refuses
  a file that is too big (*"File exceeds the 50 MB upload limit"*), a type the server does not accept
  (*"File type not allowed: …"*) and an empty file (*"Uploaded file is empty"*) — so a file the server
  will not take never travels over the network. The list is a **copy** of
  `backend/src/services/media.service.ts`, and the phone's suite checks that copy against the
  backend's source, so a widened server list fails the phone's suite until the phone follows.
- **The upload happens before the optimistic message.** A refused upload therefore leaves **no
  bubble**: the user is told why (the server's own words, through the `ApiError`) and the conversation
  does not carry a message that was never sent.
- **The body is empty.** An attachment has no text body to seal: the browser sends an empty body for
  a file without a caption too, and the browser seals a body that *is* there. The phone has no
  caption, so it sends nothing — a plaintext body in a conversation that is supposed to be encrypted
  would be exactly the leak the seal exists to prevent. The file's name and size travel in
  `media_metadata`, which is where the browser puts them.

### The attach menu's rule is unchanged

An entry appears only when the app can carry it out. The "File" entry needs `onSendFile`; the
conversation screen passes one now, and without one the entry is not shown rather than shown and then
failed.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix mobile run test` (jest-expo) | **21/21** in `mobile/__tests__/fileAttachments.test.tsx` — the picker, the limits, the upload, the message, and the three conversation-level rules (a cancelled pick changes nothing, a refused upload leaves no bubble, a sent file carries the right metadata) |
| `npx tsc --noEmit -p mobile` | exit 0 |
| The route-contract guard | **17/17** — the phone's feature services grew from **83** to **84** scanned endpoints (the new `/media/upload` call) |
| **Driven on the phone** | the native picker dialog was opened and a real `content://` document was picked, uploaded and sent |

**Driven on the phone (2026-12-05, a vivo I2202, `adb -s 10BCA20PL6000EG`, Expo Go SDK 57).** The
bubble read `📄 attachment-smoke-test.txt, 187 B` and the backend row carried `type = FILE`, a
`media_url` under `/uploads/` and `media_metadata {"file_name":"attachment-smoke-test.txt",
"mime_type":"text/plain","size":187}`. The `content://` URI was read through the unified `File`
reader — the legacy reader could not have read it. **The suite grew from 18 to 21 checks** when the
picker mechanics changed.

### Still open

- **The media itself travels unencrypted** — the file is on the server's local disk, not in the
  ciphertext, in the phone and in the browser alike. There is no S3/CDN yet. *(Re-framed on
  2026-12-07: local disk is the **free default** and an S3-compatible backend is **optional** —
  `MEDIA_BACKEND=s3`, with MinIO or Cloudflare R2 as the free tiers. There is still no CDN.)*
- **No caption** on the phone's attachment — the browser's file-with-caption flow has no phone
  equivalent.

---

## The phone says what happened — 2026-12-05

### The finding

The phone answered a server it could not reach with **"No chats yet"** and **"No messages yet"** — two
false claims about the user's data, and no way to tell "you have no conversations" from "the server is
down". Found by driving the real app on the phone with the adb tunnel removed.

### The fix

- **A transport failure is typed.** `mobile/src/services/api.ts` raises an `ApiError` with
  `code = NETWORK_ERROR_CODE` (`'NETWORK_UNREACHABLE'`) and **`status === undefined`** — the request
  never reached the server, so there is no HTTP status to report. `isTransportFailure(err)` matches
  **that code only**; a `5xx` or a refused request keeps its status and is not a transport failure.
- **The body is serialized before the fetch** — a body that cannot be serialized is a bug in the
  caller, and calling it "could not reach the server" would be a false explanation.
- **A failed load never wipes what is on screen.** The chat list keeps its conversations and shows
  *"Connection lost — this list may be out of date."* with a **Retry**; the conversation keeps its
  messages and shows *"Connection lost — the history may be out of date."* with a **Retry**. The
  failures live in the app state (`chatsError`, `messageErrors` keyed by chat id) and are cleared when
  a load succeeds. Browser parity: the browser says "Connection lost" + "Retry" too.
- **`describeLoadFailure(err)`** turns the error into `{ message, offline }`, and
  `mobile/src/components/LoadFailureNotice.tsx` renders the notice.
- **The voice-note upload keeps the transport code** (`NETWORK_UNREACHABLE`) rather than remapping it
  to `VOICE_NOTE_UPLOAD_FAILED` — the recorder must say "the server could not be reached" instead of
  blaming the note; `uploadFailed` stays for a genuine unexpected throw.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix mobile run test` (jest-expo) | **13/13** in `mobile/__tests__/loadFailure.test.tsx` |
| `npx tsc --noEmit -p mobile` | exit 0 |
| **Driven on the phone** | with the tunnel removed the phone showed `chats-load-failure`, 📡, **"Connection lost"**, *"Could not reach the server — check the connection and try again."* and a **Retry** button — and **no** "No chats yet". Restoring the tunnel brought the conversations back |

**Nine mobile assertions** that had been pinned to the raw `fetch failed` text were re-pinned to the
typed contract (`code === NETWORK_ERROR_CODE`, `status === undefined`) — the typed contract is the
stronger one, so the raw text was not restored. **No assertion was weakened.**

---

## The AI caption says why — 2026-12-05

### The finding

The quick-reply bar said *"No suggestions — the server cannot read this conversation."* whenever there
was nothing to suggest — including when the conversation was readable and the last message was simply
the caller's own. The explanation was the **client's guess**, and it was false.

### The fix

- **The server says why.** `GET /ai/smart-replies/:chatId` answers `{ replies, reason }`, where
  `reason` is one of `available`, `no_messages`, `unreadable`, `no_human_message`, `own_message`.
  Both clients render the caption from the **server's** reason (a code → caption map per client),
  never from a client-side guess. A legacy bare array is tolerated (`reason = 'unknown'` → a neutral
  caption, never a false claim).
- **`AIService.generateSmartReplies(messages, currentUserId)`** stays a thin wrapper over
  `generateSmartRepliesWithReason`; the keyword logic moved into a private `repliesFor`.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix backend run test:ai` | **96/96** (the suite grew from 89) |
| `npm --prefix client run test:ci` | **80/80** across 11 files — the new `client/tests/aiSmartReplies.test.tsx` adds 4 checks |
| `npm --prefix mobile run test` | the phone's `aiSurface` suite grew to **31** checks |
| **Driven on the phone** | the AI bar read **"No suggestions — the last message is yours."** (`own_message`) |

---

## The capability notices have entry points — 2026-12-05

### The finding

The phone advertised capabilities it does not have — calls and push — and the only "honesty" was a
sentence in a settings list nobody could reach. There was no way to ask *why*.

### The fix

- **The call button is in the direct-chat header** (`open-call-notice`) and opens
  `CallUnavailableNotice`: *"Calls are not available in this build"* / *"Calls need a custom
  development build."* / the `react-native-webrtc` detail.
- **The push notice is a settings row** — "Notifications → Push notifications — Not available in this
  build — tap to see what this build can deliver" — and opens `PushUnavailableNotice`. The
  chat-settings sheet states the limitation next to the mute switch; the mute is still saved, the
  phone just does not promise to silence a notification it never had.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix mobile run test` (jest-expo) | **11/11** in `mobile/__tests__/capabilityEntryPoints.test.tsx` |
| `npx tsc --noEmit -p mobile` | exit 0 |
| **Driven on the phone** | the call notice and the push notice were both opened and closed |

**Still open:** the capabilities themselves. `expo-notifications` is absent and Expo Go delivers no
remote push on Android (the backend also still needs VAPID keys); calls need a custom dev build with
`react-native-webrtc`.

---

## The settings screen is not a dead end — 2026-12-05

### The finding

The Android back gesture **left the app** from the chat screen and from the settings screen. A screen
you cannot get out of is a dead end, and the gesture is the one control every Android user reaches for.

### The fix

- **`SettingsScreen` takes an optional `onBack`** and renders `testID="settings-back"` with the
  accessibility label *"Back to chats"*. Without an `onBack` there is no back control — the prop is
  what makes the control honest.
- **`AppNavigator` registers a `BackHandler` `hardwareBackPress` listener**: it returns to the chat
  list from any nested screen and returns `false` at the root, so the platform still closes the app
  when the user is already at the top.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix mobile run test` (jest-expo) | **6/6** in `mobile/__tests__/navigationBack.test.tsx` |
| `npx tsc --noEmit -p mobile` | exit 0 |
| **Driven on the phone** | "← Back to chats" returned to the chat list, and the Android back gesture from the conversation screen returned to the chat list instead of killing the app |

---

## The conversation keeps its place — 2026-12-05

### The finding

Loading an older page threw the reader to the **newest** message — the FlatList scrolled to the end on
every content change, so the message under the reader's eyes was replaced by the newest one. The "Load
older messages" header disappearing at the oldest page had the same effect.

### The fix

- **The policy is a pure function.** `mobile/src/services/conversationScroll.ts` holds `isFollowing`
  (with `FOLLOW_THRESHOLD_PX = 80` of slack) and `decideScroll`; the screen only carries the refs and
  applies the decision, so the behaviour is pinned down by a test **without a device**.
- **Three cases, in order.** (1) An older page was prepended → the viewport is put back where it was
  (`anchor.offset + grew`, where `grew` is the *net* content change, so the "Load older messages"
  header disappearing in the same change is accounted for). (2) The reader is following the newest
  message → `scrollToEnd`. (3) The reader is reading the history → the offset is shifted by the
  content delta, so the message they were looking at stays exactly where it was.
- **The browser was left alone.** The browser's `MessageArea` already anchors with
  `olderAnchorRef`/`prependingOlderRef` — the phone now mirrors it.

### How it was verified

| Check | Result |
|---|---|
| `npm --prefix mobile run test` (jest-expo) | **9/9** in `mobile/__tests__/conversationScroll.test.ts` |
| `npx tsc --noEmit -p mobile` | exit 0 |

**Still to be driven on the device:** the prepend itself in a long conversation — the phone dropped
off USB before that pass could be run. The policy is covered by the suite; the physical scroll is not.

---

## A cross-platform bug in the schema guard — 2026-12-05

The schema-consistency guard compared `backend/src/db/schema.sql` with the migrations **line by
line**, and a CRLF checkout produced four false failures — the guard read `\r` as part of every line.
The guard's `normalize()` now strips `\r` first. **A test that fails on Windows and passes on Linux is
a broken test, not a broken schema.**

---

## The paid providers were optional all along — 2026-12-07

The platform was framed as if four things needed a paid service: an **SMS gateway**, a **push
provider**, **object storage** and a **TURN server**. Three of the four were never paid at all, and
the fourth has a free path. The wave replaces the framing with the code — **no behaviour was
weakened** and no assertion was relaxed.

### The four "paid" dependencies — and the one contract that replaced one of them

| Dependency | What the docs claimed | The truth | What changed |
|---|---|---|---|
| **SMS** | a gateway (`twilio` / `vonage`) was needed to deliver the code | `webhook` (free) and `test` already existed; `twilio`/`vonage` are **paid and optional** | **Email is now the free default.** `EMAIL_PROVIDER=smtp` sends the code over SMTP with a **hand-written client** on `node:net` / `node:tls` — EHLO, STARTTLS, AUTH LOGIN, MAIL FROM, RCPT TO, DATA with dot-stuffing, QUIT — so there is no gateway and no per-message bill |
| **One field, two channels** | the sign-in screens asked for a phone number | one identifier can carry either channel | the clients send **`identifier`**; `backend/src/services/identifier.service.ts` classifies it (an address with an `@` → email, a number → SMS), the answer carries the **`channel`** the server used, and the legacy `phoneNumber` field still works |
| **Push** | "real FCM/APNs delivery needs production credentials and a signed provider key" | the implementation is **VAPID Web Push** — free by definition | **no code change was needed**: the framing was wrong. There is no FCM/APNs credential in the loop and never was. The *mobile* blocker is `expo-notifications` and a custom build — a build question, not a bill |
| **Media** | "media lives on local disk — no S3/CDN yet" | local disk **is** the free default | `MEDIA_BACKEND=s3` points the uploads at any S3-compatible store (**MinIO** self-hosted, **Cloudflare R2** free tier) through a hand-written **SigV4** client (`backend/src/services/media-storage.service.ts`); the authorisation rules did not change. There is still no CDN |
| **TURN** | "a managed provider (`METERED_API_KEY`) or coturn" | the **bundled coturn** is free and was already in `docker-compose.coturn.yml` | no code change was needed: the server already mints real HMAC-SHA1 credentials with the shared secret. `METERED_API_KEY` is **optional** and nothing in the stack depends on it |

### The schema change, and why it needed a rebuild

The email account needs a home: `users.phone_number` becomes **nullable** and `users.email TEXT
UNIQUE` is added. `node:sqlite` enforces foreign keys (`PRAGMA foreign_keys=1`), so a bare
`ALTER TABLE` would break the references to `users`. `ensureUserEmailSupport()` in
`backend/src/db/index.ts` therefore rebuilds the table:

- the foreign keys are turned **off**, the rebuild runs in a **transaction**, the rows are copied
  **generically** (`PRAGMA table_info` — a missing `email` becomes `NULL`), and
  `PRAGMA foreign_key_check` runs **before** the keys go back on;
- it is **idempotent** — a database that already has the column is left alone;
- `backend/src/db/schema.ts` exports the users-table DDL as `USERS_TABLE_SQL` and interpolates it
  into `SCHEMA_SQL`, so `schema.sql` and `schema.ts` cannot drift; the schema-consistency suite
  compares the evaluated statement sets **and their order**.

**Proven on the live database, not on a fixture.** A WAL-consistent `VACUUM INTO` snapshot of the
running `backend/messaging.db` was migrated in a child process: **users 20→20, chats 70→70, messages
310→310**, `phone_number` nullable, `email` present, **0 foreign-key violations**, and Alice's 233
messages intact.

### The defect the wave found: a code that was never sent could still sign someone in

`OTPService.sendOTP` built the SMS provider **outside** its try/catch. A provider that could not
even be *created* — `SMS_PROVIDER=none` — therefore threw **before** the failure path could delete
the stored code, leaving a **usable code and a resend cooldown** for a message that was never sent.
The provider is now built inside the try, and any delivery failure deletes both. The suite pins it:
the code is gone after a refused delivery, and the cooldown is gone with it.

### The refusal messages now name the free options first

The server's error text used to assume a paid gateway. It now says what is actually free:
`webhook`, `test`, and **email over SMTP** come first, and `twilio` / `vonage` are listed as paid and
optional. The clients show the server's own words — the phone raises `OTP_INVALID_IDENTIFIER` for an
identifier that is neither a number nor an address and refuses the request **before** it leaves the
device.

### How it was verified

| Suite | Checks | Covers |
|---|---|---|
| `backend/src/test/free_providers.test.ts` (new suite, wired into the default chain as `test:free-providers`) | 84 | The identifier classifier (email vs SMS, canonicalisation, the refusals); the provider selection (`console` outside production, `smtp`, the refusals, and the production refusal); the **SMTP conversation** against an in-process mail server (multi-line `250-` replies, AUTH LOGIN, dot-stuffing, a refused recipient, an unreachable server, a refused STARTTLS); the email code path through `requestOTP` / `verifyOTPAndSignIn` and the **code deletion** on a failed delivery; the free SMS providers and their refusals; local-disk media and the **S3 backend** against an in-process stub (the bytes come back, the object is found, the SigV4 `Authorization` header names the signed headers it used); and the **coturn HMAC-SHA1** credentials |
| `mobile/__tests__/otpLogin.test.tsx` (rewritten to the identifier contract) | 19 (was 14) | The phone's service and screen carry one identifier, show the channel, refuse locally what the server would refuse, and never invent a code |

### Gates

backend **560/560** across the **18** suites of the default chain (584 with the OTP suite) and
`npm --prefix backend run build` exit 0 · mobile **793/793** across 71 suites and
`npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and
`npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** ·
`npm run verify:deploy` **46 file-level checks, 0 failed** + **4 production-seed scenarios, all
correct**. The **Playwright agent gate was not re-run** for this wave: the browser changed only in
the OTP surface, and its last green run is the **73/73** of 2026-12-07. *(Re-run it before the next
release.)*

### What is still open

- **No real mailbox has received a code.** The SMTP client is real and exercised against an
  in-process mail server; a live SMTP account has never been driven.
- **No handset has received an SMS.** The free `webhook` provider is exercised against a local
  receiver; a carrier was never involved, and `twilio`/`vonage` are paid and optional.
- **No live S3 bucket has been used.** The S3 backend was driven against an in-process stub.
- **The Docker image has never been built** — Docker is not installed on this machine, so the
  compose stack is validated by `npm run verify:deploy` only.
- **Mobile push** is still blocked by `expo-notifications` and a custom dev build. That is a build
  requirement, not a fee.
- **The phone's code sign-in was not driven on the real phone** in this wave.

---

## The voice note the server refused — 2026-12-07

The last sweep of the operator checklist on the phone found **one product defect and one false
alarm**. The defect was real and it was the server's, not the phone's.

### The defect: the server refused the phone's voice notes

The phone records `audio/mp4` — the `.m4a` container Expo's recorder produces. The server's
`ALLOWED_MIME_TYPES` did not list it, so the upload was rejected with *"File type not allowed:
audio/mp4"* and the phone showed *"Voice message failed"*. **The browser never surfaced it,
because the browser records `audio/webm`, which the server did accept** — the same bug, one client
away. A green browser suite said nothing about the phone.

**The fix is on the server.** `backend/src/services/media.service.ts` now allows `audio/mp4` and
`audio/x-m4a`, maps them to the `.m4a` extension, and **checks the bytes**: `looksLikeMp4Audio`
scans the first 64 bytes in 4-byte steps for an ISO box (`ftyp` / `moov` / `mdat`). A renamed text
file is refused — the allow-list is not a free pass for any file that claims the type.

**The phone's copy of the allow-list follows.** `mobile/src/services/documentPicker.service.ts`
was widened to match (plus `m4a: 'audio/mp4'` in its extension map), and
`mobile/__tests__/fileAttachments.test.tsx` keeps the copy in lockstep with the server's source —
so a widened server list fails the phone's suite until the phone follows.

**A contract test keeps the phone and the server together.**
`mobile/__tests__/voiceNoteService.test.ts` reads `backend/src/services/media.service.ts` and
asserts that the type the phone records is a type the server accepts. The phone can no longer
drift away from the server without failing its own suite.

**A new backend suite drives the real upload route.** `backend/src/test/media_voice_note.test.ts`
(14 checks) uploads a byte-accurate `.m4a` through the real route and checks the accepted MIME
types, the `.m4a` extension, the ISO-box signature check (a text file renamed `.m4a` is refused)
and the rejection of a type that is still not allowed. It is wired into the default chain as
`npm run test:media` — the backend chain is now **17 suites**.

### The false alarm: the reported "wrong duration"

The recorder reported **23.688 s** for a recording the operator believed was about twelve seconds
long. The uploaded file's own `mvhd` box reads `timescale=10000 duration=236379 → 23.638 s`: the
metadata was right to within one 100 ms poll tick, and the recording really was ~23.6 s (the two
tool calls that recorded and fetched it were ~15 s apart). **No duration defect existed and no code
was changed.** The file was read, not assumed.

### The schedule composer's example was in the past

The "Send at" field offered a **fixed date** as its example. The day after that example was
written, the example itself was invalid — the composer was teaching the user to type a time in the
past. The example is now **relative**: the new exported helper `exampleWhenText(now)` computes
tomorrow 09:00 local, and it drives **both** the placeholder and the invalid-date reason, so the
example can never be in the past. `mobile/__tests__/scheduledMessagesSheet.test.tsx` pins it
(*"offers an example time that is still in the future"*).

### Driven on the phone — 2026-12-07, a vivo I2202 (`adb -s 10BCA20PL6000EG`), Expo Go SDK 57

Text snapshots only; no screenshot pile-up. Everything below was driven in the app and confirmed
against the database.

| What | Evidence |
|---|---|
| **History paging + scroll anchoring on hardware** | Paged 50 → 50 → 28 rows; `has_more` true → true → false; scrolled from 5:30 PM back to the first message *"Hey Alice! Twine messenger is live and running…"* at 8:38 AM **without a jump to the newest** |
| **The message action menu** | 👍❤️😂🎉😮😢, Reply, Thread, Forward, Translate, Delete, Pin, Edit |
| **Reactions** | The 👍 badge reads "👍 1" |
| **Threads** | "Mobile device thread reply" was typed and sent; it is visible in the conversation **and** in the chat-list preview |
| **Conversation search** | The sheet with "Exact keyword" / "✨ AI semantic" |
| **Polls** | Created on the device (`poll_82edcc35-e92`, "Device poll: which gate?", options "Backend"/"Mobile") **and voted** — the option became `●, LoRa Radio, 1 vote, 50%` |
| **Group administration** | OWNER/MEMBER roster, Make admin / Remove / Ban, "Add people", the "Banned" count; a **ban works** — Diana is off the roster, the sheet reads "Banned (1)", the banned list shows `ban-usr_diana_004`, and "Lift ban" returns "Nobody is banned from this chat." |
| **Blocking** | "Block contact" in the direct-chat header hides the conversation (`blocked_users` row `blk_dd2891ddafbc08dd`); the settings' "Blocked contacts" sheet unblocks it with *"The contact was unblocked. Your chat with them is back."* and the chat returns to the list |
| **Scheduled messages** | The "In 15 min" preset → `2026-12-07T01:25`; submitted → the pending row `sched_73a9e06a5f78491e9c22` in the "🗓 Scheduled" sheet with a cancel button; cancelling removes it |
| **Edit / Forward / Translate / Pin / Delete** | The edit replaced the text and the bubble reads "EDITED"; the forward sheet has a chat picker and a `forward-hide-attribution` switch ("Forward (1)") → a new row with `forwarded_from_message_id` set; the translate sheet lists the target languages and repeats the server's own note that it labels the language and does not translate it; the pin and the delete set `is_pinned=1` / `is_deleted=1` |
| **The attach sheet** | All seven entries are present (Photo, Video, File, Poll, Schedule, Scheduled, Ask Aether AI) — the Android `Alert` three-button limit is gone |
| **A photo sent from the device** | The native picker → `msg_7fee364fab1844cc`, `type = IMAGE`, 1600×900 jpeg; the bubble renders as an image and the chat-list preview reads "📷 Photo" |
| **A voice note sent from the device** | Recorded → stopped → uploaded and sent — `msg_a3919b4cdd8e4e97`, `type = VOICE`, `mime_type audio/mp4`, 386 577 bytes; the bubble renders as "0:24" with a `▶` play affordance. The old *"Voice message failed / File type not allowed: audio/mp4"* dialog is gone |
| **"Ask Aether AI"** | In a sealed conversation it answers honestly: *"The assistant cannot read this conversation"* |
| **The settings screen** | Opened and driven: the profile editor (Display name / Username / Bio / Save), 2FA ("off" + Set up), the devices list and the blocked-contacts sheet |

### Gates

backend **476/476** across the **17** suites of the default chain (500 with the OTP suite) and
`npm --prefix backend run build` exit 0 · mobile **788/788** across 71 suites and
`npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and
`npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17**. The Playwright agent gate
was **not** re-run for this wave: no file under `client/` changed. Its last green run is the
history-transfer wave's **73/73**. *(Re-run it before the next release.)*

**New checks:** `backend/src/test/media_voice_note.test.ts` (14, new suite, wired as `test:media`),
`mobile/__tests__/voiceNoteService.test.ts` (+1 — "records a type the server accepts"),
`mobile/__tests__/scheduledMessagesSheet.test.tsx` (+1 — "offers an example time that is still in
the future").

---

## The phone never loses a message without a word — 2026-12-06

The phone's send path dropped a message on the floor **silently**. The socket answered a frame it
could not deliver with a `console.warn` and carried on: the optimistic bubble was added, the frame
went nowhere, and the bubble sat there claiming a delivery that never happened. The browser had two
answers to this — a queued outbox, and a `FAILED` bubble after ten seconds without an
acknowledgement — and the phone had none.

### The defect

`mobile/src/services/ws.ts` — `send()` returned `void`. A caller could not tell a delivered frame
from a dropped one, so the send path assumed success. The send path also **sealed** the body before
the frame left the device, so an offline send spent the Signal ratchet on a message nobody would
ever receive. And nothing ever told the user: the composer emptied (or did not), the bubble sat
there, and the message was simply gone.

### The fix

- **The transport tells the truth.** `send()` returns a `boolean` — did the frame leave the device?
  — and the service exposes `connected`. A send made while the socket is closed is **refused
  before the body is sealed**: the composer keeps the text, `SET_SEND_ERROR` carries the reason
  (`OFFLINE_SEND_ERROR`), and nothing is sealed for a message that cannot go out.
- **A frame that fails to leave takes its bubble back.** The optimistic message is removed
  (`REMOVE_MESSAGE`) and the reason is shown (`DROPPED_SEND_ERROR`) — a bubble that claims to be
  sent is a lie.
- **A send that leaves but is never acknowledged is marked failed.** Ten seconds after the frame
  went out, the bubble is `isSending: false`, `status: 'FAILED'` (`ACK_TIMEOUT_MS`, browser
  parity). The server's `chat:message_ack` clears the timer.
- **The refusals have their own slot.** `state.sendError` is separate from `state.e2eeError`, so a
  **background** encryption failure can no longer overwrite the user's own refusal. The banner is
  `send-error-banner`; the encryption banner is `e2ee-error-banner`.
- **A refusal without a word is the same defect as a lost message.** A send to a conversation that
  is not loaded (the chat list has not arrived, or its load failed) now says *"Message not sent:
  this conversation is not loaded. Reopen it and try again."* instead of returning `false` in
  silence.
- **The server now notices a dead connection.** `backend/src/ws/gateway.ts` pings every socket every
  30 s (`HEARTBEAT_INTERVAL_MS`) and **terminates** the ones that do not answer: a half-open
  connection (a phone in a lift, a network that dropped the packets without closing the TCP
  stream) used to stay "open" on both sides for ever, so a send was handed to a socket that went
  nowhere and the client never got an answer. The interval is `unref`'d (it must not hold the
  process open) and cleared on close. The gateway takes an optional `heartbeatIntervalMs` so the
  regression suite can drive it in milliseconds — the production default is untouched.

### Three defects the device run found

1. **The Metro chunk split.** The phone showed *"Encryption keys could not be published: Cannot
   read property 'reload' of undefined"*. A dynamic `import()` asks Metro for a **second chunk**;
   when that chunk cannot be fetched, the Expo Go development runtime falls back to a reload —
   where `DevSettings` is undefined. `mobile/src/services/crypto.ts` already used a synchronous
   `require`, but `mobile/src/services/e2ee.ts` still had **two** dynamic imports of libsignal (the
   seal path and the decrypt path). Both now go through the same `loadLibsignal()`. The Metro log
   proved the split (*"Android Bundled 478ms node_modules\libsignal-protocol-typescript\lib\index.js
   (43 modules)"*), and `mobile/__tests__/libsignalBundle.test.ts` now fails the build if anyone
   writes a dynamic import again.
2. **The raw exception in the banner.** The publication failure showed the raw JavaScript error to
   the user. The banner now reads *"Encryption keys could not be published — this device may not be
   able to encrypt messages. Try again."*; the raw exception goes to `console.warn` only. Nobody can
   act on *"Cannot read property 'reload' of undefined"*.
3. **One error slot for two different failures.** The encryption failure and the user's own refusal
   shared `state.e2eeError`, so a background publication failure could overwrite the reason a
   message was refused — the phone said "Encryption keys could not be published" where the truth was
   "you are offline". The two now have their own slots.

### Driven on the phone (2026-12-06, a vivo I2202, `adb -s 10BCA20PL6000EG`, Expo Go SDK 57)

The backend was stopped, the phone was signed in as Alice and a message was typed into the Bob Vance
conversation (`chat_alice_bob_101`, which is sealable by the browser's rule). The send was refused:
the banner read **"Message not sent: you are offline. Check the connection and try again."**, the
composer **kept the text** and **no bubble appeared**. Nothing was sent and nothing was claimed to
have been sent — the exact defect the wave set out to close.

One thing the run showed about the harness, not the product: the phone's WebSocket reconnect logs a
warning per attempt, and React Native's LogBox toast lands **on top of the send button** and
swallows the tap. The toast has to be dismissed before the screenshot, or the press reads as a
no-op — a false negative that cost a run.

### The suites

| Suite | Checks | Covers |
|-------|--------|--------|
| `mobile/__tests__/offlineSend.test.tsx` | 9 | The **real** `WebSocketService` says whether a frame left the device; the refused send (nothing on the wire, no bubble, the text kept, the reason shown); the bubble that is taken back; the conversation that is not loaded; the background failure that must not overwrite the refusal; the ten-second acknowledgement deadline; the acknowledged message |
| `mobile/__tests__/sendErrorBanner.test.tsx` | 4 | The refusal has its own banner and its own slot; the reason is shown and it can be dismissed |
| `mobile/__tests__/libsignalBundle.test.ts` | 3 | No dynamic libsignal import anywhere in the phone's source; the loader uses a synchronous `require`; the UTF-16 decoder is installed before the library is evaluated |
| `backend/src/test/ws_heartbeat.test.ts` | 6 | The 30-second default; the ping reaches a live client and it stays connected; a client that never answers is terminated; the terminated client is closed; a closed client is not pinged again and the server shuts down cleanly |

---

## Every request body is described once — 2026-12-09

### The finding

Every route that read a request body checked it with its own ad-hoc `if (!field)` test — one per
route, each with its own wording, and **none** of them checking a type. A number where a string was
expected reached the service, and a service that called `.trim()` on it answered with an internal
error message (`params.phoneNumber.trim is not a function`) instead of a refusal. A route that
checked several fields in one `if` refused with a combined message, so the client could not tell
which field was missing; a route that checked one field at a time refused with a message that did
not say what the field should be.

The count: **41** `req.body` reads across the **94** routes of `backend/src/http/routes.ts`.

### The shape of the fix

| What | Where | What it does |
|---|---|---|
| `validateBody(schema, body)` | `backend/src/http/validation.ts` | Checks a body against a description and answers `{ok:true, body}` or `{ok:false, error, code, field}`. The **first** problem wins, and the fields are checked in the order the schema names them — which is the order the route used to check them in |
| `readBody(res, schema, raw)` | `backend/src/http/validation.ts` | What the routes use: it validates and answers the refusal itself — `400` with `{error}` plus `{code}` **only when the schema carries one**. A route that never named a code does not gain one |
| 41 schemas | `backend/src/http/bodySchemas.ts` | One description per body: the kind of a field, whether it is required, its bounds, its length limits, the values it may take |

All **41** `req.body` reads now go through `readBody`. **One** route is deliberately left reading
`req.body` directly: `POST /ai/call-summary`, which fills its own gaps (`durationSeconds || 120`,
`callerName || 'Peer'`) and never 400s on a bad body. The new suite asserts that it still answers
`200` with no body at all, so the exception is stated rather than assumed.

### The wording is a contract, so it did not change

Both clients show the server's own words, and one of them branches on the machine-readable code
(`mobile/src/services/historyTransfer.service.ts` branches on `TRANSFER_001…014`). A missing value
therefore keeps the route's **exact** wording and its **exact** code:

| Route | The refusal it still answers with |
|---|---|
| `POST /auth/register` | `phoneNumber, username, displayName, and password are required` · `VALIDATION_001` |
| `POST /auth/login` | `identifier and password are required` · `VALIDATION_002` |
| `POST /auth/request-otp` | `identifier is required (a phone number or an email address)` |
| `POST /auth/verify-otp` | `identifier and otp are required` |
| `PUT /users/profile` | `displayName must be a string` (only for a wrong **type** — the profile had no presence check) |
| `POST /chats/direct` | `targetUserId is required` |
| `POST /groups/create` | `Title is required` |
| `POST /messages/forward` | `messageId is required` · `targetChatIds must be a non-empty array` |
| `POST /chats/:id/schedule` | `content is required` · `scheduledAt must be a valid ISO timestamp` |
| `PUT /chats/:id/disappearing` | `ttlSeconds must be a non-negative integer (0 = off)` · `TTL cannot exceed one year` |
| `POST /media/upload` | `base64Data, fileName, and mimeType are required` |
| `POST /ai/moderate` | `text is required` |
| `POST /polls/create` | `chatId, question, and at least 2 options are required` |
| `POST /keys/bundle` | `Missing required pre-key bundle fields` · `KEYS_002` |
| `POST /devices` | `Invalid deviceId` · `DEVICE_001` |
| `POST /chats/:id/sender-keys` | `At least one wrapped key is required` · `KEYS_002` |
| `POST /history-transfer/initiate` | `Missing required fields: sourceDeviceId, destDeviceId, destUserId` · `TRANSFER_001` |

A value of the **wrong type** gets a precise wording of its own (`phoneNumber must be a string`).
That is a new wording, and it is deliberate: the old path called a value that *was* there "is
required", or leaked an internal error message. No client branches on these message strings (there
is no `VALIDATION_00`, `KEYS_00`, `TRANSFER_0` or `DEVICE_00` match anywhere under `client/src`).

### Three details keep the old behaviour

- **The combined checks.** A route that looked at several fields in one `if` refused with one
  message naming all of them. An `allOf` group reproduces that — the same wording, the same order,
  and checked **before** the per-field rules, because that is the order the old `if` used.
- **The legacy name.** The one-time-code routes accept `identifier` and the older `phoneNumber`. An
  `alias` resolves the legacy name before the required check and writes the value back under the
  field's own name, so the route sees one key and an older client keeps working. The field wins
  when both are sent.
- **The request's own body is never touched.** The helper works on a copy, so a route cannot
  accidentally mutate what the client sent.

### The rules that are not about the body still come first

- `POST /chats/:id/members` and `PUT /chats/:id/members/:userId` check the administration rule
  **before** the body — a member who may not administer the chat gets `403`, not a `400` about
  their body.
- `PUT /chats/:id/disappearing` and `POST /chats/:id/sender-keys` check the membership **before**
  the body — a non-member gets `403` (`KEYS_403` for the sender keys), not a body refusal.
- `POST /chats/:id/bans` checks the body **before** the ban, which is what the route did.

### Two accepted wording differences

Both are `400`s with a **more** accurate wording, and both come from the old truthiness check
refusing a legitimate `0` for the wrong reason:

| Body | Before | Now |
|---|---|---|
| `POST /keys/bundle` with `deviceId: 0` | `Missing required pre-key bundle fields` · `KEYS_002` | `Invalid deviceId` · `KEYS_001` |
| `POST /history-transfer/initiate` with `sourceDeviceId: 0` | `Missing required fields: sourceDeviceId, destDeviceId, destUserId` · `TRANSFER_001` | `Invalid deviceId` · `TRANSFER_002` |

### The suite

`backend/src/test/request_validation.test.ts` — **172 checks**, wired into the default chain as
`npm run test:validation` (the chain is now **20 suites**). It has two halves:

- **the helper** — what "required" means (`0` is sent, `''` is not, `null` is not), the first
  problem wins, the combined check comes before the single-field rules, the bounds, the enum, the
  array sizes, a nested member, the alias, the extra keys are left alone, the request's own body is
  never touched, and a schema that names no code carries none;
- **the routes** — over HTTP against the real router: the exact old wording and code for every
  route above, a good body still works, the ordering proofs (the `403` before the `400`), the alias
  proof (`/auth/request-otp` with `phoneNumber: 123` refuses with `identifier must be a string`,
  which is only possible if the alias was consulted), and the permissive call summary.

### Gates

backend **782/782** across the **20** suites of the default chain (806 with the OTP suite) and
`npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files and
`npx tsc --noEmit -p client` exit 0 · `npm --prefix client run build` exit 0 · the route-contract
guard **17/17** · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (11.0 min, `npm run
test:agents:prod`, `--retries=1`, **no retry consumed** — the backend routes changed, so the gate
was re-run). The mobile suite was **not** re-run: no file under `mobile/` changed in this wave, and
its last green run is **793/793 across 71 suites**.

---

## The browser chat list is paged — 2026-12-08

### The finding

The browser client loaded **every** conversation an account had. `ApiService.getChats` paged through
the whole list (`limit`/`offset` until `has_more` was false) and the client rendered all of it. The
server side was already fast — the batched `ChatService.buildChats` answers a 142-chat page in ~20 ms
— but the **client** did the work, and every incoming message touched that list. The symptom was
measurable: the Playwright stress test *"long-running conversation persistence"* **timed out** against
a long-lived development database that had accumulated ~380 extra groups for one user, and passed in
17 s against a fresh one. A production account with hundreds of conversations felt the same.

### Why the filters had to move to the server

A paged list cannot be filtered over the rows a client holds — the client would be filtering a
window of the account's conversations and calling it the answer. So the tabs and the search moved
to the server with the paging.

| What | Where | What it does |
|---|---|---|
| `GET /chats?limit&cursor&filter` | `backend/src/services/chat.service.ts` | A **keyset** page: the cursor is an opaque `updated_at\|id` pair (base64url). `chats.updated_at` has second resolution, so the id is the tie-break — a timestamp-only cursor would skip or repeat rows in a burst. `filter` is `all\|direct\|groups\|channels\|unread`; the unread condition mirrors the per-chat unread counter **exactly**, so the Unread tab and the account badge cannot disagree. A malformed `filter` falls back to `all`; an unreadable cursor is a `400 {"error":"Invalid cursor"}` |
| `GET /chats/search?q=` | `backend/src/services/chat.service.ts` | Server-side search over the account's conversations. An empty `q` is `{ chats: [] }`, not the whole list. Registered **before** `GET /chats/:id` — Express matches in order |
| `GET /chats/:id` | `backend/src/services/chat.service.ts` | The **single** chat, so a conversation outside the loaded window can still be opened. The backend funnels the paged list, the search and the single chat through one `buildChatsByIds` helper, so all three answer with the same row shape |
| `unread_total` on `GET /chats` | `backend/src/services/chat.service.ts` | The account badge's number, computed server-side. The browser keeps it live with a local delta on a realtime increment and on mark-read |
| `client/src/App.tsx` | the browser | Page 1 only, then **"load more"**. The active conversation is held in **detached** state — its row may not be on a loaded page, and it stays openable. `seenChatIdsRef` distinguishes a genuinely new conversation from one that is merely beyond the loaded window |
| `client/src/components/ForwardMessageModal.tsx` | the browser | The forward picker still needs the **whole** list, so it fetches it itself on mount — the history-transfer export needs the same thing (`client/src/services/e2ee.ts`) |
| `client/src/components/ChatList.tsx` | the browser | The tabs and the search box are controlled props driven by App; the load-more control carries `data-testid="load-more-chats"` |

### Two details that are easy to get wrong

- **A cursor is handed out only when there is a next page** — in both the keyset and the
  legacy-offset branches. A cursor that points at nothing is a client that asks forever.
- The **first** page keeps `limit` rows *in total* (the `SAVED` chat included) while the later pages
  exclude `SAVED`, which is delivered on page 1 only.

### The suites

| Suite | Checks | Covers |
|-------|--------|--------|
| `backend/src/test/chat_list_paging.test.ts` (new suite, wired into the default chain as `test:chat-list`) | 50 | The keyset page and its opaque cursor; the tie-break on same-second rows; the `all/direct/groups/channels/unread` filters; the unread filter agreeing with the per-chat counter; the server-side search (and the empty `q`); the single-chat route; the `unread_total` badge number; the malformed filter falling back to `all`; the unreadable cursor's `400`; the "no cursor when there is no next page" rule; the shared row shape across the three readers; the route order (search before `:id`) |
| `client/tests/chatListPaging.test.tsx` (new suite) | 20 | The browser's page-1 load and the **load more** control; the controlled tabs and the server-side search; the detached active conversation; the unread badge's live delta; and the client/contract agreement with the backend's response shape |

### Direct evidence, not an assumption

The capability matrix claimed the whole-list load was a real gap, so it was measured rather than
argued. A throwaway script seeded a temporary database with **401 conversations for Alice** (400
extra groups), booted the compiled backend in production mode, served the built client through
`scripts/serve-production-build.mjs` and ran the exact stress test that used to time out:

```
[exp] chats in db: 401; Alice's conversations: 401
[1/1] [chromium] › tests\agents\parallel-runner.test.ts:239:3 › Parallel Agent Tests - Stress › long-running conversation persistence
  1 passed (37.5s)
[exp] the stress test finished in 39.1s — exit code 0
```

The script was deleted after the run; it is not part of the repository.

### Gates

backend **610/610** across the **19** suites of the default chain (634 with the OTP suite) and
`npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files and
`npx tsc --noEmit -p client` exit 0 · `npm --prefix client run build` exit 0 · the route-contract
guard **17/17** · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (13.2 min, `npm run
test:agents:prod`, `--retries=1`, **no retry consumed**). The mobile suite was **not** re-run: no
file under `mobile/` changed in this wave, and its last green run is **793/793 across 71 suites**.

---

## Gates (2026-12-08) — the browser chat-list paging wave

| Gate | Result |
|---|---|
| `npm --prefix backend run test` (default chain, **19 suites**) | **610/610** — schema 6, security 11, comprehensive 30, 2FA 31, core 28, forward 12, analytics 19, poll 13, chat-admin 40, chat-removed 20, paging 19, **chat-list 50**, moderation 50, route-contract 17, ai 96, history-transfer 64, ws-heartbeat 6, media 14, free-providers 84 |
| `npm --prefix backend run test:otp` (not in the default chain) | **24/24** — 634 with it (last run 2026-12-07; no backend change since) |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix mobile run test` (jest-expo, 71 suites) | **793/793** — *last run 2026-12-07; no file under `mobile/` changed in this wave* |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix client run test:ci` (vitest, 12 files) | **100/100** |
| `npx tsc --noEmit -p client` | exit 0 |
| `npm --prefix client run build` | exit 0 |
| The route-contract guard | **17/17** (part of the backend chain) |
| `npm run verify:deploy` | **46 file-level checks, 0 failed** + **4 production-seed scenarios, all correct** — *last run 2026-12-07; no deployment file changed in this wave* |
| The Playwright agent gate | **73/73 — 0 failed, 0 flaky**, 2026-12-08, against a production build of the current code — `npm run test:agents:prod`, **13.2 min**, **no retry consumed** |

---

## Gates (2026-12-07)

*(Those were that wave's figures; the current gates are backend **782/782** across the **20** suites
of the default chain (806 with the OTP suite), mobile **793/793** across 71 suites, client vitest
**100/100** across 12 files and the route-contract guard **17/17** — see
[Every request body is described once](#every-request-body-is-described-once--2026-12-09).)*

| Gate | Result |
|---|---|
| `npm --prefix backend run test` (default chain, **17 suites**) | **476/476** — schema 6, security 11, comprehensive 30, 2FA 31, core 28, forward 12, analytics 19, poll 13, chat-admin 40, chat-removed 20, paging 19, moderation 50, route-contract 17, ai 96, history-transfer 64, ws-heartbeat 6, **media 14** |
| `npm --prefix backend run test:otp` (not in the default chain) | **24/24** — 500 with it |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix mobile run test` (jest-expo, 71 suites) | **788/788** |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix client run test:ci` (vitest, 11 files) | **80/80** |
| `npx tsc --noEmit -p client` | exit 0 |
| The Playwright agent gate | **not re-run** for this wave: no file under `client/` changed. Its last green run is the history-transfer wave's **73/73**. *(Re-run it before the next release.)* |

---

## Gates (2026-12-07) — the free-provider wave

| Gate | Result |
|---|---|
| `npm --prefix backend run test` (default chain, **18 suites**) | **560/560** — schema 6, security 11, comprehensive 30, 2FA 31, core 28, forward 12, analytics 19, poll 13, chat-admin 40, chat-removed 20, paging 19, moderation 50, route-contract 17, ai 96, history-transfer 64, ws-heartbeat 6, media 14, **free-providers 84** |
| `npm --prefix backend run test:otp` (not in the default chain) | **24/24** — 584 with it |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix mobile run test` (jest-expo, 71 suites) | **793/793** — the first run of the day reported the known 5-second CPU-contention timeout in `scheduledMessagesSheet.test.tsx`; it passed in isolation and the full suite passed **793/793** on the re-run. **No product code changed.** |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix client run test:ci` (vitest, 11 files) | **80/80** |
| `npx tsc --noEmit -p client` | exit 0 |
| The route-contract guard | **17/17** (part of the backend chain) |
| `npm run verify:deploy` | **46 file-level checks, 0 failed** + **4 production-seed scenarios, all correct** |
| The Playwright agent gate | **not re-run** for this wave: the browser changed only in the OTP surface. Its last green run is the **73/73** of 2026-12-07. *(Re-run it before the next release.)* |

---

## Gates (2026-12-06)

| Gate | Result |
|---|---|
| `npm --prefix backend run test` (default chain, 16 suites) | **462/462** — schema 6, security 11, comprehensive 30, 2FA 31, core 28, forward 12, analytics 19, poll 13, chat-admin 40, chat-removed 20, paging 19, moderation 50, route-contract 17, ai 96, history-transfer 64, ws-heartbeat 6 |
| `npm --prefix backend run test:otp` (not in the default chain) | **24/24** — 486 with it |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix mobile run test` (jest-expo, 71 suites) | **786/786** |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix client run test:ci` (vitest, 11 files) | **80/80** |
| `npx tsc --noEmit -p client` | exit 0 |
| The Playwright agent gate | **not re-run** for this wave: no file under `client/` changed. Its last green run is the history-transfer wave's **73/73**. *(Re-run it before the next release.)* |

---

## Gates (2026-12-05)

| Gate | Result |
|---|---|
| `npm --prefix backend run test` (default chain, 15 suites) | **456/456** — schema 6, security 11, comprehensive 30, 2FA 31, core 28, forward 12, analytics 19, poll 13, chat-admin 40, chat-removed 20, paging 19, moderation 50, route-contract 17, ai 96, history-transfer 64 |
| `npm --prefix backend run test:otp` (not in the default chain) | **24/24** — 480 with it |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix mobile run test` (jest-expo, 68 suites) | **770/770** |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix client run test:ci` (vitest, 11 files) | **80/80** |
| `npx tsc --noEmit -p client` | exit 0 |
| `npm run verify:deploy` | **36/36** (32 file-level checks + 4 production-seed scenarios) — no Docker needed |
| The Playwright agent gate | **not re-run** for this wave: the browser changed only in the AI caption contract, which the browser's own vitest covers. Its last green run is the history-transfer wave's **73/73**. *(Re-run it before the next release.)* |

---

## Remediation verification — 2026-11-03

Code fixes cover all ten workstreams; completion still depends on physical SMS/push delivery and the remaining browser acceptance checks. The historical November 2 findings below describe the pre-fix state.

- `test:core`: **28/28** checks pass using an isolated temporary database and HTTP server. Covers channel posting, destination ciphertext requirements, plaintext-only search, avatar ownership/access, forwarded-media access, real Signal signature validation/tampering, mocked Web Push acknowledgement/failure/expiry and SMS failure cleanup.
- Browser hook harness: **6/6** checks pass for inactive-chat receipt updates, monotonic receipt state, concurrent typists, one typist stopping, disconnect and expiry.
- Existing suites passed: schema **6/6**, security **11/11**, comprehensive **30/30**, OTP **24/24**, forwarding/FTS **12/12**. The comprehensive suite now rejects fake subscriptions instead of accepting simulated push success.
- Browser sessions on isolated ports 4407/4408 confirmed login, encrypted direct delivery and encrypted group delivery. Database inspection found no plaintext in the encrypted rows. Screenshots are in `output/playwright/`.
- Signal browser integration fixes include stable identity keys, device registration/discovery, correct signed-prekey verification, pre-key envelope decryption, acknowledgement caching and deduplicated message decryption. Encrypted sends skip server-side plaintext moderation.
- CORE-04 uses the audit's explicitly permitted plaintext-only scope; encrypted local search has not been implemented.
- Physical SMS delivery and offline Web Push receipt are **not verified**. Mocked provider responses are not evidence of device receipt. VAPID/SMS credentials and receiving devices are required. Legacy avatar uploads without ownership metadata need reuploading.

See the remediation checklist at the top of TODO.md for individual closure state.

## Browser agent E2E remediation — 2026-11-18

The Playwright agent suite in `tests/agents/` (67 tests, nine suites) was red. The
failures were product defects, not test flakiness; each was fixed at the root and
the suite is now green.

**Verified result:** auth 6/6, direct messaging 5/5, group messaging 5/5, E2EE
messaging 10/10, E2EE incognito 10/10, presence & typing 6/6, WebRTC calling 6/6,
multi-device sync 6/6, parallel agents 13/13.

**Defects fixed**

| Area | Defect | Fix |
|------|--------|-----|
| Realtime | `chat:created` was never broadcast, so new groups never appeared in the other members' clients | Backend broadcasts `chat:created` to all members |
| History | `getChatMessages` returned the oldest page, and the history fetch replaced the local list | Newest-page ordering; merge by id instead of replacing |
| Chat list | Preview decryption provisioned **full group keys** for every chat on every login/refresh — member list + one identity-key lookup per member + a wrap POST. With 100+ groups this was hundreds of requests per refresh, drained the API rate-limit bucket (300 tokens, 20/s) and made unrelated actions fail with `429 Too Many Requests` (e.g. `POST /api/groups/create`, `GET /api/keys/...`). `sealForChat` then threw and sends aborted | Preview decryption opts out of provisioning (`provisionGroupKeys: false`); the conversation pane still provisions. Group provisioning is single-flight per chat and member identity-key lookups are de-duplicated in-flight. A login + refresh now issues 15 API requests |
| E2EE session | The client published 100 fresh prekeys on **every send** (100 curve25519 keypairs + 100 IndexedDB writes per message) and X3DH was then unable to establish a session | `ensureSession` publishes only the peer's bundle; publishing happens once at connect |
| E2EE session | `pendingPreKey` was keyed by the wrong address and never cleared, so the next send reused a spent one-time prekey | Keyed by `remoteAddress.toString()`, cleared when the ciphertext is a prekey message |
| E2EE session | Concurrent sends to one peer raced on session/prekey state | Per-address `pendingEncrypts` queue + single-flight `pendingSessions` |
| E2EE session | The server handed out the same one-time prekey repeatedly and the client reused a base prekey | Server consumes one-time prekeys (`one_time_prekeys.consumed_at`) and the client uses `bundle.oneTimePreKeys?.[0]` |
| E2EE session | The WebSocket handshake completed before the prekey bundle was published, so a peer that sent immediately sealed to a stale key | The bundle is published **before** the handshake; readiness is exposed as `document.documentElement.dataset.wsReady` plus `ws:ready` / `ws:not-ready` events |
| Identity | A verified safety-number pin and an unverified TOFU pin were treated identically, so a legitimate key rotation hard-failed decryption | Verified pin → hard fail on rotation; unverified TOFU pin → adopt the directory key via `acceptPublishedIdentity()` and stamp `identityChangedAt`; libsignal's own `isTrustedIdentity` / `saveIdentity` stay strict and fail-closed |
| UI | The message toolbar was unmounted while hovering another element; the forward modal ignored `Escape`; `startDirectChat` matched user rows page-wide; `selectChat` waited indefinitely | Toolbar stays mounted; `Escape` closes the forward modal; `startDirectChat` scoped to the modal; `selectChat` bounded to 8s with a clear error |
| Direct chats | `getOrCreateDirectChat` did a lookup-then-insert outside a transaction, so concurrent creates produced **9 duplicate Alice↔Bob DIRECT rows**. Each member then opened a different row of what should have been one conversation, so messages were invisible to the peer | The chat id is derived deterministically (`sha256` of the sorted user ids); lookup + insert run inside one `BEGIN IMMEDIATE` transaction with `INSERT OR IGNORE`; a startup repair (`ChatService.consolidateDuplicateDirectChats`) merges existing duplicate pairs into the busiest chat, moving messages / scheduled messages / outbox / pins / drafts and deleting the emptied rows |
| Idempotency | Decrypting the same message twice threw (single-use message key) | Plaintext is cached in the `opened` map, making decryption idempotent |
| E2EE concurrency | The in-flight open map was **split** by caller (`…:preview` vs `…:provision`), so the chat-list preview and the conversation pane opened the *same* ciphertext concurrently. Signal message keys are single-use, so the second open failed with `Message key not found. The counter was repeated` and the losing copy rendered as **"[Unable to decrypt this message]"** even though the first open had succeeded. This was the last flake in the full suite (the E2EE reload test) | One shared in-flight map keyed by user + device + message id + payload covers **every** opener — chat-list preview, pane local cache, pane server history, realtime handler, forward picker. Group-key provisioning moved to its own single-flight map, `openMessage` never throws (a body that cannot be opened keeps its placeholder so it can be retried later), and successful plaintexts are cached in `opened`. The browser and mobile clients are at parity |
| Schema | `schema.sql` did not carry the `one_time_prekeys.consumed_at` column, so the schema-consistency suite failed | Reference schema updated to match `SCHEMA_SQL` |
| Composer | The message composer was a single-line `<input>`, which silently discards line breaks — a multi-line message could not be composed at all, and the `Shift+Enter` newline branch was dead code | The composer is an auto-growing `<textarea>` (`rows=1`, capped at 160px, `resize-none`); `Enter` sends and `Shift+Enter` inserts a line break. The mobile composer already used a `multiline` `TextInput`, so the browser was the outlier |
| Chat list | `GET /api/chats` called `getChatById` once per chat, and each of those ran ~10 separate queries (peer, member count, last message, unread count, pin, mute) plus the message formatter's per-row lookups — over a thousand round trips for a 117-chat account, and 234 sequential Redis `GET`s for the view counters alone | Set-based batched builder: one chat-metadata query, one peer query, one window-function query for the last message, one grouped query for the unread counts, and the last/pinned messages are formatted in a single batch with one Redis `MGET` |
| Chat list | `GET /api/chats` was unbounded — every client downloaded the entire chat list on every login and refresh | The route is now paged (`limit`/`offset`, default 50, max 200) and returns `total` / `has_more`; the browser and mobile clients page through the result. The response shape for callers is unchanged |
| Chat list | The chat-list preview could show the **older** of two messages sent in the same second: `created_at` only has second resolution, so `ORDER BY m.created_at DESC LIMIT 1` returned an arbitrary (in practice the first-scanned) row | Both the per-chat and the batched path break the tie with `m.rowid DESC`, which is the insertion order — the preview now shows the message that was actually sent last |
| E2EE identity | `ProtocolStore.getIdentityKeyPair()` generated the key pair with a check-then-act sequence: callers observed an empty slot, awaited the generation, and only then stored the result. Two concurrent callers each generated their own pair, and the second silently replaced the first — so the server's `safety_number` differed between two identical requests, and the published public key disagreed with the pair in use | The in-flight generation is shared, so the key pair is created once per user no matter how many callers race. The UI's safety number comes from the client's own identity keys, but the API field is now stable |
| E2EE group | A group message could be rendered as **"[Encrypted message — key unavailable]"** even though the sender's chain was published. The receiver's provisioning run took a snapshot of the published chains when it started; a chain published a moment later was missed. Worse, the decrypt path's "fetch and retry" called `ensureKeysForChat`, whose single-flight guard handed back that same stale run, so the retry never re-read anything | The ingest step is split out (`ingestRemoteKeys`) and exposed as `refreshPeerKeys`, which re-reads the published chains and is shared per chat. A failed group decryption now provisions once and then retries with a bounded back-off, re-reading the chains each round. The sender side also waits briefly for a member's identity key to appear before giving up on sealing to it |
| Typing | Every composer input event re-announced "typing" — **including the event that empties the composer** — and the stop was only sent when the two-second idle timer expired. So clearing the composer re-armed the peer's indicator for another two seconds, and for its full six-second expiry if the stop frame was lost. The peer's "typing" badge could therefore outlive the text, which is what made the presence-typing test flaky | An emptied composer now announces the stop **immediately** and cancels the idle timer; only a non-empty composer announces typing. The mobile composer had the same defect (it never sent a stop at all — the peer relied purely on the expiry) and now sends `is_typing: false` when the text is cleared or the message is sent |
| Database | `BaseService.queryOne(sql)` threw `params is not iterable` — the parameters argument was mandatory, unlike `BaseService.query` | Parameters are optional, matching `query` |
| Mobile | `mobile/src/services/e2eeGroup.service.ts` had the same double-provisioning race (two concurrent `ensureKeysForChat` calls could rotate and re-distribute a chain twice) | Single-flight per (chat, user), mirroring the browser client |
| Mobile | The Expo package did not typecheck (`tsc --noEmit` reported six errors in `e2eeGroup.service.ts`: `active` possibly `null` and an incompatible state literal) | `active` is now declared non-nullable and assigned in both branches; `npx tsc --noEmit` in `mobile/` is clean |
| Test suites | `backend/test/e2e_encryption.test.ts` exited only on failure, so a **passing** run hung forever | Explicit `process.exit(failCount > 0 ? 1 : 0)`, matching the other suites |

**Test-harness hardening (no assertions weakened)**

- `sendMessage` waits for the message bubble, so a send aborted by a failed seal can
  no longer pass as success; on timeout it reports the app's `alert()` text (the
  client reports send failures with `alert('❌ Message not sent: …')`).
- `sendMessage` **serialises typing per agent**. A page has exactly one composer,
  so two concurrent `fill()` + `Enter()` pairs interleaved: one call's text landed
  between another call's `fill()` and its `Enter`, and the app sent the two texts
  concatenated as a single message while the first message was never sent at all.
  The app was behaving correctly — the harness was racing it. Typing is now queued
  per agent, while the storm itself stays concurrent (the four agents still send
  at the same time).
- The bubble assertion is now **exact**: the rendered message body must equal the
  sent text after the same normalisation the renderer applies (line breaks and
  `**` markers). A substring check accepted the merged bubble above as a success
  and hid the lost message. A `data-testid="message-text"` hook separates the
  body from the bubble chrome (reply button, timestamp, status ticks).
  The normalisation is line-aware: the renderer turns every source line into
  its own block, so a line break survives as a block boundary (`innerText`
  reports it as `\n`) and HTML collapses runs of spaces and tabs into one
  space. Comparing line by line keeps the assertion exact — a bubble that
  swallowed several messages still differs from the message that was sent —
  without depending on how the browser lays out whitespace.
- `createGroup` waits for the modal to close and reports the inline API error
  (e.g. `Too Many Requests`) instead of failing later as a "peer never saw it" timeout.
- The harness captures each page's console output and attaches the `[E2EE]` lines
  to a `waitForMessage` timeout. The client logs the libsignal error behind a
  failed decrypt, so an E2EE failure now reports *why* it failed instead of a
  bare timeout. This is diagnostics only — no assertion was relaxed.
- Context teardown is **bounded** (`TestAgent.close()`, 10 s deadline). A wedged
  renderer — a page stuck in a busy loop, or a browser that stopped answering
  CDP — makes `context.close()` wait forever, and with a single worker that one
  stalled context blocks the rest of the run. Observed once as a **32-minute
  stall inside a 90-second test** (`group-messaging` → "alice creates group with
  bob and charlie"), which the 90 s test timeout turned into a failure while the
  teardown kept the worker pinned for half an hour. The close is now raced
  against a deadline: on timeout the context is abandoned to the browser
  fixture's own teardown and the harness reports that the browser stopped
  responding.
- Suites run serialized (`fullyParallel: false`, `workers: 1`) because each account
  has exactly one E2EE device slot.

**Chat-list performance**

Measured on the live development database (142 chats for Alice, three requests of
100 / 100 / 42 rows):

| | Before | After |
|---|---|---|
| `GET /api/chats` (whole list) | 160 ms, 1 request, 120 KB | **18–26 ms**, 3 requests, 148 KB |
| SQL round trips | ~1,170 (10 per chat) | 8 per page |
| Redis round trips | 234 sequential `GET`s | 1 `MGET` per page |

The account had **21 % more chats** than when the baseline was taken, so the
change is a ~6× improvement rather than a wash. The batched builder was verified
against the per-chat path: all 374 chats across the four demo accounts are
byte-identical, and paging with `limit` ∈ {1, 7, 50, 200, 1000} returns the same
chats in the same order as the unpaged list.

**Flake elimination**

The two group-E2EE flakes ("group message fan-out to all members" and "Group
E2EE: Alice creates group with Bob and sends encrypted message") were proven to
be the sender-key race described above: the receiver's bubble showed
"[Encrypted message — key unavailable]" although the server already held the
sender's wrap for that recipient. After the fix, the two suites were run
**3× in a row (45/45, zero retries used)** — the same command that used to
interleave a failure and a pass now passes every time.

The last remaining flake was **"E2EE persists after page reload"** in the
incognito suite: it failed once in the full run (64 passed / 1 flaky / 0 failed)
and passed on retry. The cause was the double-open described above — after a
reload the chat-list preview and the conversation pane both opened the newest
ciphertext at the same time, one of them lost the single-use message key, and
the bubble stayed a placeholder for the whole 30 s wait. With the shared
in-flight map the incognito suite was run **3× in a row (30/30, zero retries
used)**, including the reload test itself, before the full suite was re-run.

A later full run surfaced a different problem: `group-messaging` → "alice
creates group with bob and charlie" failed at the 90 s test timeout and the
**teardown** then pinned the single Playwright worker for **32 minutes**. The
test body is fully bounded (every wait has its own deadline, and the config
caps a test at 90 s), so the stall was in `context.close()` against a renderer
that had stopped answering CDP. The close is now bounded (see the harness notes
above). The window that precedes the failing test — `e2ee-incognito` →
`e2ee-messaging` → `group-messaging`, 25 tests — was re-run with
`--retries=0` and passed **25/25 in 4.5 minutes**, the previously stalled test
in 19.6 s.

**Still open (unchanged)**

- Physical SMS delivery and offline Web Push receipt are still unverified.

**The cross-install key-slot defect — 2026-11-26**

The reload flake above was only the *visible* symptom of a second, deeper defect:
**every browser profile of an account shared one Signal device id** (hardcoded
`1` in `App.tsx`, `useRealtimeSubscriptions.ts` and `ws.ts`). The evidence:

- 20 distinct Signal registration ids for `usr_alice_001` / device 1 in 30
  minutes — one per fresh browser context — while the directory held only the
  latest generation.
- Every console failure was Alice→Bob in `chat_alice_bob_101`; the failing
  type-3 messages carried *varying* `preKeyId`s with `signedPreKeyId = 1` in
  every case.
- A handshake probe showed the first two session messages decrypting and the
  next two failing — a ratchet/root-key divergence, not a transport fault.

The mechanism: a new installation republished device 1 with a fresh identity,
which withdrew the account's one-time prekey pool and overwrote the shared
signed prekey. A peer that had already handshaked derived its root key from
the *old* material and then received a message sealed to the *new* identity —
the WebCrypto AES-GCM tag check failed, surfacing as an opaque
`DOMException: OperationError` with an empty message.

The fix makes the Signal device id **per installation** rather than per account:

| Layer | Change |
|---|---|
| Server | The device id is allocated by the server; `devices.install_id` identifies the installation, so a reload keeps its id and two profiles never share one. `signed_prekeys` / `one_time_prekeys` are scoped to `(user, device)`; the published identity is read per device. `MAX_DEVICES_PER_USER` bounds the account with least-recently-seen eviction that never drops a live device. A device that is gone is reported with a machine-readable code so the sender can skip it |
| Client | The installation identifies itself with a stable install id (`localStorage`); the resolved id is threaded through publish, handshake (`e2ee_device_id`), session establishment, sealing and decryption. Only genuine one-time prekeys are published, with collision-free ids from a monotonic counter — the base prekey is no longer served as an OPK (the recipient deletes the prekey id it sees in the first prekey message, so every later handshake derived a different root key). Existing key material is reused instead of regenerating 100 prekeys on every publish, and a peer's identity is read from the **non-consuming** identity endpoint — the bundle endpoint spent one of the peer's one-time prekeys on every identity read and drained the pool |
| Mobile | The same design, at parity with the browser |

The previously "single-device-slot" `multi-device-sync` suite was re-scoped:
the takeover assertion was replaced by tests that two installations get
different device ids, that a peer decrypts messages from **both** of them, and
that a reload keeps the device id and the sessions it owns.

**The per-device trust defect — 2026-11-26**

Making the device id per installation exposed a second defect that the shared
slot had masked: **trust was pinned per account, not per device link.**

- Two installations of one account hold different identity keys, but both wrote
  their pin to the same trust row. The row's key then oscillated between the two
  devices — `Peer identity rotated for usr_alice_001:53: 059b… -> 0542…`,
  followed by `…:52: 0542… -> 059b…`.
- The next send failed closed: `Identity key for usr_alice_001 does not match
  the pinned key … Refusing envelopes sealed under the old key`, surfaced to the
  user as the generic **"Failed to encrypt message"**.
- libsignal makes this unavoidable from the outside: its trust callback is
  invoked as `isTrustedIdentity(remoteAddress.name, …)` — the **device id is
  dropped on the way in** (verified in
  `client/node_modules/libsignal-protocol-typescript/lib/session-builder.js`
  and `session-cipher.js`).

| Layer | Change |
|---|---|
| Store | The trust record is keyed by `(our user, our device, peer user, peer device)`. Because libsignal drops the device id, the store is handed to it as a **scoped view** (`withPeerDevice(peerDeviceId)`) at every call site that knows the remote address — session build, prekey processing, encrypt and decrypt. A pre-upgrade (user-scoped) record is still read as a *hint*, and its verification only carries over while it still describes the key at hand |
| Verification | The safety-number path no longer hardcodes peer device `1`: the peer device is resolved (connected installations first, otherwise the most recently seen one) and read fresh from the device list. The number is computed from that device's identity key, the verification decision is recorded for that same device, and the history-transfer key uses the destination device's identity |
| Send path | One untrusted or unreachable device is skipped with a loud warning instead of aborting the whole fan-out; the send still fails closed when no device remains. The mobile client is at parity |

**The local-cache and device-id defects — 2026-11-26**

With the device id per installation, three further defects remained on the path
that *opens* a message. They only surface after a reload, which is why the
reload test was the last one to go green.

- **The local cache let a placeholder overwrite a decrypted body.** The
  realtime handler and the history loader wrote whatever `content_text` a
  message carried. A second open that failed (for example because the
  envelope lookup missed) replaced a body that had already been decrypted
  with `"[No envelope for this device]"`. Signal message keys are single-use,
  so the body could not be recovered by opening the ciphertext again — after
  the reload the message stayed a placeholder forever. The IndexedDB dump of
  the repro showed exactly that: the plaintext
  `"Sent before reload 1795686184568"` was present before the reload and
  replaced by `"[No envelope for this device]"` after it.
- **The decrypt path ran with a fabricated device id.** `resolveDeviceId`
  fell back to `1` when the id could not be resolved, and the chat-open
  effect did not depend on the resolved id, so the history could be opened
  with the default id. The envelope is addressed to the installation's real
  device id, so the lookup failed — and, per the defect above, that failure
  could destroy the cached body.
- **The seal path read a stale device snapshot.** The peer's device list was
  cached for five seconds, so a snapshot could name a device that had just
  gone away while the device the recipient was actually using was missing
  from it. The message was then sealed for the wrong device and arrived with
  no envelope the recipient could open.

| Layer | Change |
|---|---|
| Cache | The IndexedDB write refuses to let a placeholder replace a real body — for the same id and for a twin id that carries the same ciphertext. A decrypted body always wins. The mobile client has no IndexedDB message cache |
| Device id | There is no fallback id any more. The id the server confirmed is authoritative (`DeviceService.getResolvedDeviceId`), the decrypt path corrects a stale id before it looks up the envelope, and the chat-open effect depends on the resolved id so it re-runs once the id is known. The mobile client got the same correction |
| Seal path | The device list is read **fresh** for a seal (it carries live presence), and the message is sealed for the connected devices **and** for the most recently seen one — the installation that is about to come online. The browser and mobile clients are at parity |

**The torn-write defect — 2026-11-26**

The last flake in the full suite was a **reload** failure: the message sent
before the reload never appeared afterwards, and the console showed
`MessageCounterError: Message key not found. The counter was repeated or the
key was not filled.`

The cause is in the order of the two durable writes that a decrypt performs:

- A Signal message key is **single-use**. The only way to read a body again is
  to still hold the key that unlocked it.
- libsignal spends that key by persisting the **advanced ratchet**:
  `session-cipher.js` calls `storage.storeSession(...)` (L235 / L297) and
  **only then** returns the plaintext to the caller; the key is deleted from
  the chain inside `doDecryptWhisperMessage` (L334).
- The client stored the body in a *separate* transaction, after the plaintext
  came back.

A page that was torn down between those two writes — a reload, a closed tab, a
crash — therefore ended up with a ratchet that had moved past a message whose
body was never stored. That body is **unrecoverable**: every later attempt
fails with `MessageCounterError`, because the key is already gone. Neither
half alone is recoverable either — an un-advanced ratchet makes all later
inbound messages fail with the same error.

| Layer | Change |
|---|---|
| Store | The session and one-time-prekey writes are **buffered** (`deferDurableWrites` / `commitDeferredWrites` / `discardDeferredWrites`) instead of being flushed one by one |
| Decrypt | The body is persisted **first**, then the ratchet is released — both inside one IndexedDB transaction (`signal_sessions` + `pre_keys` + `messages`; `sender_keys` + `messages` for groups), so either both land or neither does. A failed commit discards the buffer, so the key stays **unspent** and the message can be opened again |
| Ordering | Encrypt and decrypt are serialised **per peer device** (`queueSessionOp`), because one session record holds both the sending and the receiving chain. The previous per-address encrypt-only queue left the two directions racing on the same record |
| Parity | The mobile client got the same defer/commit/rollback ordering and the same per-peer session queue |

After this change the reload suite (`multi-device-sync`) passes **3× in a row
(18/18, zero retries used)**.

---

## Mobile client runtime verification — 2026-11-28

Until now the mobile client was **typecheck-only**: the E2EE parity fixes it
mirrors (per-installation device id, per-device-link trust, deferred ratchet
writes) had never been executed, only compiled. A `jest-expo` suite now runs
them against the shipping code.

**Verified result: 26/26 checks, three consecutive runs, zero retries**
(`npm --prefix mobile run test`, ~12 s per run). `npx tsc --noEmit -p mobile`
exits 0 and covers `mobile/__tests__/` and `mobile/test/`.

After the safety-number port (the next section) the suite grew to **40/40
checks**, after the on-device work (the section after that) to **72/72
checks**, and after the code review of those changes (the section after that)
to **102/102 checks** — and to **525/525 across 52 suites** after the
2026-11-29 app-gap wave (see [App-gap audit and
remediation](#app-gap-audit-and-remediation--2026-11-29)), and to **528/528
across 53 suites** after the 2026-12-01 open-race work, and to **537/537 across
55 suites** after the 2026-12-03 paging and roster-frame work, and to **546/546
across 56 suites** after the moderation work, and to **560/560 across 57 suites**
after the mobile OTP sign-in work, and to **596/596 across 59 suites** after the
2026-12-04 AI-surface work (the phone's AI surface, the attach menu and the
quick-reply refresh), and to **611/611 across 60 suites** after the
2026-12-04 channel-dashboard work, and to **628/628 across 61 suites** after the
2026-12-04 federation-bridge work.

| Area | What is verified |
|------|------------------|
| Key material | One identity key pair per installation; the published bundle carries only genuine one-time pre-keys (the base pre-key is never served as an OPK); key material is reused, not regenerated; pre-key ids never repeat |
| Trust | The trust pin is keyed by device link, not by account: a rotated key on one device is refused while the account's other device keeps its own pin, and the first phone's pin refuses the second phone's key. Trust on first use is **not** an explicit verification |
| Durability | `deferDurableWrites` holds the ratchet and the spent one-time pre-key back until the body has been taken; `discardDeferredWrites` leaves the key unspent, so a body that could not be persisted can still be opened afterwards; the base pre-key can never be removed as a one-time key |
| Device registry | The **server-assigned** device id is used and cached; `409 DEVICE_CONFLICT` drops the stale id and re-registers under the *same* install id (the installation keeps its key material); `403 DEVICE_REVOKED` comes back as a **new installation** with a fresh install id |
| Group crypto | The P-256 shared key agrees on both sides; a wrapped sender key opens only for the member it was wrapped for; the group message key ratchets |
| Rendering | The app renders under the Expo test preset (a text body is shown, a deleted message is marked) |

**Scope of the harness.** `jest-expo` — the preset Expo ships for SDK 57 — runs
the platform-agnostic service layer, which is where every parity fix lives. A
Detox build was not possible on this machine: the Android SDK has
`platform-tools`, `platforms/android-35` and `build-tools/35.0.0`, but **no
`emulator` binary, no system image and no AVD**. Only the two native modules
are stubbed (`expo-secure-store` → an in-memory map, `expo-crypto` → Node's
CSPRNG); the Signal protocol, the keystore semantics and the API client are
the shipping code, and the API client runs against a fake backend that
intercepts `fetch`, so request building and the `ApiError` mapping are real
code paths.

**The suite is not vacuous.** A mutation check made `discardDeferredWrites()`
commit the held-back writes — the original defect, where the ratchet advanced
before the body was durable. **Three** checks failed; the mutation was reverted
and the suite is green again.

**Open at the time of this run (all three are closed further down)**

| Finding | Evidence | Requirement |
|---------|----------|-------------|
| MOBILE-01 | `mobile/src/services/signalStore.ts:602` (`isPeerVerified`), `mobile/src/services/signalClient.ts:148` (documents `setPeerVerified`) | The mobile client has **no "Mark as Verified" flow**. There is no safety-number UI, and nothing ever writes the `verified` flag, so `isPeerVerified()` always reports `false`. The browser client's safety-number verification is **not** mirrored. Implement the safety-number computation, the verification writer and the UI |
| MOBILE-02 | `mobile/jest.config.js` | No on-device or emulator run. The native module wiring under Hermes (`expo-secure-store`, `expo-crypto`) is exercised only through its stand-ins; a simulator run needs an Android system image and an AVD |
| MOBILE-03 | `mobile/__tests__/` (service layer + one component render) | No mobile **UI flow** is covered — login → chat list → conversation → send → receive is not exercised end to end |

MOBILE-01 is closed in the next section; MOBILE-02 and MOBILE-03 are closed in
§ "Mobile on-device verification".

---

## Mobile safety-number verification — 2026-11-28

**MOBILE-01 is closed.** The phone now has the same "Mark as Verified" flow
the browser has, and the same trust semantics behind it.

### What was missing

The mobile store had a *reader* for the `verified` flag and no writer at all,
so `isPeerVerified()` answered `false` for every peer, forever. The service
doc block even named `computeSafetyNumber` / `setPeerVerified` as if they
existed. The browser client's flow — the only protection against an **active**
man-in-the-middle (a server that substitutes its own identity key cannot change
the number both ends see) — was simply missing on the phone.

### What was ported

| Layer | Change |
|---|---|
| `mobile/src/services/crypto.ts` | `computeSafetyNumber(localPub, peerPub)` — SHA-256 over the two Ed25519 identity keys concatenated in **lexicographic hex order**, rendered as twelve groups of five digits. Byte-for-byte identical to the browser's number, so a phone user and a browser user see the same fingerprint |
| `mobile/src/services/signalStore.ts` | `setPeerVerified()` writes the decision **without** touching the pinned key; `pinVerifiedIdentity()` adopts the key the user vouched for; `getLocalIdentityKey()` / `getTrustRecord()` expose what the number is built from. A placeholder record (verification before first contact) no longer poisons the pin — it is treated as trust-on-first-use and the verification carries over |
| `mobile/src/services/signalClient.ts` | `resolvePeerDeviceForLink()` (live devices first, else the most recently seen — the list is read fresh, a cached snapshot can name a device that has already gone away), `computeSafetyNumber()`, `isPeerVerified()`, `setPeerVerified()`. Verifying reads the peer's current key through the **non-consuming** identity endpoint and pins it — the pre-key bundle endpoint spends a one-time pre-key and may answer for a different device |
| `mobile/src/components/SafetyNumberModal.tsx` | The sheet: twelve groups of five digits, "Copy Numbers" (`expo-clipboard`, SDK 57), "Mark as Verified" / "Verified ✓", and an explicit error when the peer has not published an identity key |
| `mobile/src/screens/ChatScreen.tsx` | A shield button in the header of a **direct** chat opens the sheet. Groups use sender keys and have no per-peer safety number, so the button is not offered there |

### The trust semantics were not loosened

The mobile client was *stricter* than the browser before the port: it refused
**every** key change, while the browser refreshes an unverified pin. That
behaviour is kept. A pin never moves on its own — a peer that rotates its key
(reinstall, profile reset) is refused, which is exactly what a server
substituting a key looks like. The way back is the safety number: the user
compares it out of band and taps "Mark as Verified", which adopts the
directory's current key as the new pin. After that the **old** key is refused
too — the pin moved, it did not widen.

Re-pinning a device also drops its Double Ratchet session: a session is bound
to the identity key it was negotiated with, so keeping it would leave a record
that can never decrypt the peer's new traffic.

**Verified result: 40/40 mobile checks**, `npx tsc --noEmit -p mobile` exits 0.
The new checks cover the algorithm against an **independent** implementation
(Node's SHA-256, not the app's `@noble/hashes`), the per-device-link recording,
the refusal of a rotated key and the recovery through re-verification, the
non-consuming identity read, the peer-device resolution, and the sheet itself
(number on screen, tap recorded, error when the peer has no key).

**Still open on mobile**

| Finding | Evidence | Requirement |
|---------|----------|-------------|
| MOBILE-02 | `mobile/jest.config.js` | No on-device or emulator run. The native module wiring under Hermes (`expo-secure-store`, `expo-crypto`) is exercised only through its stand-ins; a simulator run needs an Android system image and an AVD |
| MOBILE-03 | `mobile/__tests__/` (service layer + one component render) | No mobile **UI flow** is covered — login → chat list → conversation → send → receive is not exercised end to end |

---

## Mobile on-device verification — 2026-11-28

**MOBILE-02 and MOBILE-03 are closed.** The app was run on a **real Android
phone** (vivo I2202, `10BCA20PL6000EG`) over adb, and the full flow —
login → chat list → conversation → send → receive — was exercised on the
device, not simulated.

### How it was run

| Piece | Choice |
|---|---|
| Device | vivo I2202 (Android), connected over USB; `adb reverse tcp:4000` and `tcp:8081` let the phone reach the laptop's backend and Metro through `localhost` |
| Runtime | Expo Go, **SDK 57.0.9** (the versioned SDK 57 docs apply), Metro dev server on 8081, backend on 4000 |
| Driver | `agent-device` (accessibility tree + input) — the same UI was driven as a user would |
| Peer | Bob's **browser** client (Playwright), so both ends of a sealed conversation ran on different platforms and different key stores |

### The flow that was exercised

1. **Login** — demo quick-login as Alice; the chat list rendered (Saved
   Messages, Bob Vance, Test Group, …).
2. **Conversation** — opened Bob Vance; the history rendered oldest → newest.
3. **Send** — typed "Hello from the real device"; the bubble appeared with a
   `✓` receipt and the backend logged the message.
4. **Receive** — Bob's browser sent "Fresh reply for the real device"; the
   phone received the frame and showed the body **as plain text**.
5. **Restart** — the app was force-stopped and reloaded: the session was
   resumed without a sign-in, and the received body was **still readable**
   (before the fix it was gone — see defect 6).
6. **Outage** — the phone's route to the backend was cut (`adb reverse
   --remove tcp:4000`) and the app was force-stopped and reloaded: it
   **stayed signed in** (no sign-in screen), the socket kept retrying, and
   when the route came back the chat list was fetched again and every
   preview was readable — "Bob Vance, 12:33 PM, Fresh reply for the real
   device" (before the fix it signed the user out, threw the stored session
   away, and left the list empty — see defects 4, 8 and 9).
7. **Token renewal** — the access token lives 15 minutes, so the phone
   renewed it (the server rotates the refresh token while it does) and the
   app was reloaded again. The session **survived** the rotation (before the
   fix the relaunch came back with "Invalid or revoked refresh token" and
   asked for a password — see defect 10).

### The defects this found

The first run of the app on real hardware **crashed into a broken key
publication**, and every later defect was masked by the one before it. They
are listed in the order they were found and fixed.

| # | Defect | Evidence | Fix |
|---|--------|----------|-----|
| 1 | **The app could not publish its keys at all.** `curve25519-ts/lib/built/curveasm.js` evaluates `new TextDecoder('utf-16le')` at *module scope*, and Expo Go's winter runtime `TextDecoder` only knows `utf-8` → `RangeError: Unknown encoding: utf-16le` → `WARN E2EE key publication failed: [TypeError: undefined is not a function]` | Metro log on the device; the server never saw a `pre_key_bundles` row for the phone | `mobile/src/services/textDecoderPolyfill.ts` — a **production-side** polyfill that adds `utf-16le` / `utf-16be` / `utf-16` and delegates every other label to the platform decoder. It is installed **before** libsignal is loaded (the guarded dynamic imports in `mobile/src/services/crypto.ts` are the choke point) |
| 2 | **The access token was never renewed.** It lives 15 minutes; the mobile client kept using it until the server refused every call with `419`. The peer identity lookup failed with it, so an incoming message rendered as "[Untrusted identity — no public key]", and sends failed too | Backend log: `Missing or malformed Authorization header`; the phone showed the untrusted-identity placeholder | `mobile/src/services/api.ts`: a `419` triggers **one** refresh and one retry (single-flight, so a burst of parallel failures cannot rotate the refresh token twice), and `ensureFreshToken()` reads the JWT `exp` claim to renew *before* the server refuses. `mobile/src/services/ws.ts`: the socket asks for a valid token before every reconnect, otherwise the server closes the handshake with `4001` over and over again |
| 3 | **Every launch started at the sign-in screen** — the session lived in memory only | The phone was asked to sign in again after every restart | `mobile/src/services/session.ts` — `SessionService` keeps `{user, token, refreshToken}` in `expo-secure-store` under `session.v1`; it is written on sign-in, cleared on sign-out and on session loss, and resumed on launch (token renewed first, then the socket and the chat list) |
| 4 | **A network failure signed the user out.** The renewal treated *every* error as "the session is gone" — including "no network". A phone that is out of coverage for a moment was logged out **and its stored refresh token deleted** | Observed live: the phone lost the route to the backend during the run and came back to the sign-in screen | `mobile/src/services/api.ts`: only a server *rejection* of the credentials ends a session (`isSessionGoneError` — a `401`/`419`); a network failure or a `5xx` keeps the session and the error. `mobile/src/services/ws.ts`: the reconnect loop keeps retrying through a temporary failure instead of reporting "session expired" |
| 5 | **The WebSocket reconnect backoff was in milliseconds.** The delay was computed as `1000 * 1.5^attempts` and returned raw, so a reconnect was attempted every 1–30 *milliseconds* while the server was unreachable — and every automatic reconnect reset the counter, so the shortest delay was used again | Metro log: a burst of `WARN WebSocket error` lines | The delay is in **seconds** now (browser parity: `1000 * 1.5^attempts`, capped at 30 s) and the counter survives an automatic reconnect |
| 6 | **Every decrypted message was lost on restart.** A Signal message key is single-use and the server only ever holds the ciphertext, so after a restart *every* sealed message read "[Unable to decrypt this message]" — the body could never be read again | The phone after a force-stop + reload: the body of the freshly received message was gone | `mobile/src/services/offlineStorage.ts` — a durable cache of the decrypted bodies in `@react-native-async-storage/async-storage` (SDK 57, `inExpoGo: true`), namespaced per account (`offline.messages.v1:<userId>:<chatId>`). It is written in the `persistPlaintext` callback — **before** the ratchet that spends the message key is committed — a placeholder never overwrites a body that is already known, and a body is matched across a temporary-id → server-id change by ciphertext + sender. The browser client has the same cache in IndexedDB (`client/src/services/storage.ts`) |
| 7 | **The chat list showed an empty preview for every sealed chat.** `loadChats` never opened `last_message`, and a sealed message has an empty `content_text` | The phone's chat list: "Bob Vance, 12:33 PM" with no text | The preview is decrypted in `AppContext.loadChats` with `provisionGroupKeys: false` — group keys are the conversation pane's job, and provisioning them here would fire a member request per chat on every refresh and drain the API rate limit (the browser had exactly that bug). A preview that cannot be opened says "Encrypted message" instead of showing an empty line |
| 8 | **A launch that could not reach the backend signed the user out.** The resume effect had a single `catch`: *any* error — "no network" included — cleared the stored session and dispatched `LOGOUT`. A phone that started while the backend was down came back to the sign-in screen, and the stored refresh token was thrown away with it | Observed live: the route to the backend was cut, the app was force-stopped and reloaded, and it asked for a password instead of resuming | The resume path in `mobile/src/context/AppContext.tsx` splits the token renewal from the device resolution and ends the session **only** when `isSessionGoneError(error)` is true (the server refused the credentials). A temporary failure keeps the stored token, keeps the user signed in, and lets the socket reconnect on its own |
| 9 | **The app came back from an outage with an empty chat list.** The socket reconnected, but nothing refetched what the failed fetch had not delivered: the list stayed "No chats yet" until the app was restarted. The Signal device id — which the **server** allocates — could not be resolved at launch while the backend was unreachable either, so the previews stayed sealed and the send path stayed disabled even after the network came back | Observed live: the route was restored and the socket reconnected, but the chat list stayed empty and the preview of Bob Vance was gone | The socket's connect handler refetches the chat list and the open conversation when it is a **reconnect** (the messages that arrived during the outage were never delivered) or when the list was **never loaded** (the launch happened during the outage), and it resolves the Signal device id the launch could not. The chat list is loaded once at a time, so the screen mount, the socket and a pull-to-refresh cannot decrypt every preview three times |
| 10 | **The rotated refresh token was never stored.** The server **rotates** the refresh token on every renewal: the one that was used is revoked and a new one is handed out (`AuthService.refreshAccessToken`). The client kept the rotated token in memory but never rewrote the keystore, so the stored session held a token the server had already invalidated — the **next launch** came back with "Invalid or revoked refresh token" and signed the user out, even though the session was perfectly healthy | Observed live: after the phone had renewed its token once, the relaunch logged `WARN Session ended: Invalid or revoked refresh token` and `WARN Could not resume the stored session: Invalid or revoked refresh token` — the session existed, only the client's copy of the refresh token was stale | `mobile/src/services/api.ts` reports the rotated pair through a new `onSessionRenewed` callback, and `mobile/src/context/AppContext.tsx` rewrites the stored session with it (`SessionService.save`). The stored session therefore always holds the token the server currently accepts |
| 11 | **A refused WebSocket handshake was retried about once a second, forever.** The reconnect backoff was reset in `onopen` — as soon as the TCP connection was *accepted* — so a server that **refused** the handshake restarted the delay at its shortest value on every attempt. The browser client resets the counter only on `auth:ack`; the mobile client did not | The backend log during the device run: a burst of `[WebSocket] CLOSED user=unauthenticated code=4001` — the server refusing the handshake over and over, about once a second | The backoff is now reset **only** when the server acknowledges the handshake (`auth:ack`), so a refusal backs off like any other failure (1.5 s → 2.25 s → 3.4 s → …, capped at 30 s — the browser's exact schedule). The close code and the reason are logged (`[WS] closed: code=4001 reason=Unauthorized`), so a refusal is diagnosable on the device instead of showing up as a bare "WebSocket error". The socket URL is derived from the API base URL as well, so the REST calls and the socket cannot end up on different hosts — on a phone `localhost` is the phone itself |

**Verified result: 102/102 mobile checks** (`npm --prefix mobile run test`) —
*that day's figure; the suite is 628/628 across 61 suites after the 2026-11-29
app-gap wave, the 2026-12-01 open-race work, the 2026-12-03 paging and
roster-frame work, the moderation work, the mobile OTP sign-in work, the
2026-12-04 AI-surface work, the 2026-12-04 channel-dashboard work and the
2026-12-04 federation-bridge work* —
`npx tsc --noEmit -p mobile` exits 0. The new checks cover the polyfill
(including that it does not touch the other encodings), the session renewal
(renew + retry, one shared renewal, a refused refresh ends the session, a
network failure and a broken server do **not**, and the **rotated** token is
reported so the stored session can be rewritten), the **resume** path (a stored
session survives an unreachable backend, a refused refresh token ends it, and
the rotated refresh token is stored so the *next* launch can resume too), the
session store (keep, clear, unreadable), the offline cache (a body
survives a restart, a placeholder never overwrites it, the accounts stay
apart, a page is written in one go) and the full sealed-history round trip: a
browser-shaped `multi_device` envelope is opened by the phone, and the body is
still there after the app was restarted — while the same ciphertext **without**
the cache is unreadable, which is the defect that was fixed.

The code review that followed added **30 more checks**: the session lifecycle
(a renewal that finishes after a sign-out does not restore the session, a
stale renewal does not overwrite a new account's credentials, a refusal that
belongs to an old session does not tear down the new one, only `401`/`419` end
a session, a sign-out ends the session on the server and does not renew on the
way out), the WebSocket backoff (the delay grows after a refused handshake and
after a TCP failure, it is reset only on `auth:ack`, the close code is logged,
and a sign-out during the token await cancels the reconnect), the endpoint
resolution and the two offline-cache races (concurrent readers share one read
and one array; a sign-out during a decrypt refuses the write-back).

### The refused handshake was proven on the device, not just in a test

Defect 11 cannot be seen while the backend is healthy — the real backend
*accepts* the handshake, so the counter is reset on `auth:ack` and the
backoff never grows. The proof therefore needs a server that **refuses**:
a stand-in (`backend/_wsrefuse.cjs`, deleted afterwards) that reproduces what
`authHandler.ts` does when the token is rejected — an `error` frame, then
`close(4001, "Unauthorized")` — and logs the gap between every attempt.

The phone was pointed at it (`EXPO_PUBLIC_WS_URL=ws://localhost:4001/ws`,
`adb reverse tcp:4001`) and the gaps were read off the mock's log:

| | Gap between two refused handshakes |
|---|---|
| **Before the fix** (the counter reset in `onopen`) | flat at **~1 s**, forever — the defect |
| **After the fix** | 1.5 s → 2.2 s → 3.2 s → 4.2 s → 5.9 s → 8.7 s → 11.3 s → 18.7 s → 27 s |

The phone's own console shows the close code and the reason for every
attempt (`[WS] closed: code=4001 reason=Unauthorized`), so a refusal is
diagnosable on the device instead of showing up as a bare "WebSocket error".

The sequence is the browser's (`1000 * 1.5^attempts`, capped at 30 s). The
mobile client had its own ladder (`1 s, 2 s, 4 s, 8 s`, capped at 12 s)
while its comment and its documentation claimed browser parity — the claim
was false, so the ladder was changed to the browser's schedule and the test
was updated with it. A mutation check (the delay pinned to a flat 1 s)
fails **four** checks, so the schedule is pinned down.

### What the placeholders mean

The phone shows placeholders for messages that were **sealed to another
installation**, not for messages that failed to open:

| Placeholder | Meaning |
|-------------|---------|
| `[Encrypted message — local history unavailable]` | The message was sealed to a *different* installation of the account (another browser profile, another phone). This device has no envelope for it — it was never addressed to it |
| `[Encrypted message — key unavailable]` | A **group** message whose sender key chain is not published to this device yet. The conversation pane fetches it; the chat-list preview deliberately does not |
| `[Unable to decrypt this message]` | The message was addressed to this device but could not be opened — a spent message key, a rejected identity, or a peer that is out of reach |

One real message on the phone is in the third category: it was the **first**
sealed message the browser sent to the phone, and it failed because of
defect 2 (the expired token made the identity lookup fail, so the decrypt
failed *after* libsignal had already spent the one-time pre-key). That message
is a one-time casualty of the token defect — the live direction works, and the
message that arrived afterwards decrypted normally.

### Mobile and browser differ in one place (deliberately)

The mobile send path gates on `chat.is_e2ee` (the server's authoritative
flag); the browser gates on `E2EEService.isSealable()`. In the seeded demo
data only `chat_alice_bob_101` is *not* an E2EE chat, so the mobile sends
that conversation in the clear while the browser encrypts it. **The browser
was left alone**: its 67/67 agent E2E suite depends on that behaviour, and
changing it is a separate decision about the seeded fixture, not a mobile
defect.

### What a code review of the committed changes found

The device run proves the *happy paths* of the mobile client. A review of
the code that was committed for them (`817a766`) looked for the paths the
device run cannot reach — a sign-out in the middle of a renewal, a restart
while a decrypt is running, a permission error that is not an
authentication error. It found **eight** more defects. Each of them needs a
sign-out, a re-login or a restart to land, so none of them shows up in a
normal session; each of them loses something the user cannot get back.

| # | Severity | Defect | Fix |
|---|----------|--------|-----|
| R1 | HIGH | **A renewal that finished after a sign-out restored the session.** The renewal captured the refresh token, waited for the round trip and wrote the answer back unconditionally. A sign-out (or a sign-in as somebody else) during that window was overwritten by the answer to an older question: the app went on using the *previous* account's credentials while the UI showed the new one, and the keystore stored the new identity with the old credentials — so the next launch showed Bob and authenticated as Alice | `mobile/src/services/api.ts` carries a **session epoch**: `setSession()` and `clearSession()` bump it, a renewal captures it and drops its answer (and does not report the session as expired) when it changed |
| R2 | HIGH | **The WebSocket reconnect could not be cancelled.** `disconnect()` cleared the timer and closed the socket, but a `reconnect()` already awaiting a fresh access token resumed afterwards and opened a **new, live, authenticated socket** — after the user had signed out. Nobody owned that socket, so nothing could close it; and if the token request failed in the meantime, the app showed "Your session ended" immediately after a deliberate sign-out | `mobile/src/services/ws.ts` carries a **generation counter**: `disconnect()` bumps it, and a reconnect that comes back with a stale generation is dropped instead of opening a socket — and instead of reporting an expired session |
| R3 | MEDIUM | **The offline cache could lose a decrypted body for good.** `load()` was not de-duplicated: a cold read per caller meant that N concurrent readers of one chat each parsed their own copy and each replaced the cache entry, so the last one to arrive dropped the body another one had just merged in. A Signal message key is single-use and the server only holds the ciphertext — a body that is lost cannot be read again | `mobile/src/services/offlineStorage.ts` keeps **one in-flight load per key**, so every caller shares one read and one array. The check is that a body merged through one caller is visible to the other and survives the flush |
| R4 | MEDIUM | **The WebSocket ended the session without cleaning up.** Its "session expired" path only dispatched the logout: the dead session stayed in the keystore, so the next launch restored a signed-in UI whose every request failed — an app that looked signed in and could do nothing | Every path that ends a session now goes through one `endSession()` in `mobile/src/context/AppContext.tsx`, which tears down the socket, the in-memory session and the keystore together |
| R5 | MEDIUM | **A failed keystore write was swallowed.** The server rotates the refresh token, so a write that fails leaves the keystore holding a token the server has already revoked — and the next launch ends the session with "Invalid or revoked refresh token". The app carried on silently in the meantime | `SessionService.save()` now reports whether the write succeeded, and the renewal path says so out loud instead of only logging it |
| R6 | LOW | **Every 4xx ended the session.** `isSessionGoneError` treated any status below 500 (except 408 and 429) as "the credentials were refused", so a 403 ("not a member of this chat", "device has been revoked") or a 404 signed the user out **and deleted the stored refresh token**. The backend uses 419 for *every* authentication failure and 401 for an invalid refresh token — 403 is used pervasively for *authorization* failures | `isSessionGoneError` now counts only the two statuses the backend uses for a credential rejection: **401** and **419** |
| R7 | LOW | **A sign-out never ended the session on the server.** The refresh token stayed valid server-side until it expired, so the sign-out only ever ended the session on that one device | `api.logout()` is now called on the way out — deliberately **without** a renewal, because a sign-out must not rotate the refresh token and report a renewed session while the user is leaving |
| R8 | LOW | **A sign-out raced an in-flight decrypt.** `clearAll()` cleared the cache and removed the keys, but a decrypt that was still running could write the body back afterwards — the comment claimed the cached bodies "do not survive the sign-out" | `OfflineStorageService` carries an **epoch**: `clearAll()` bumps it, and a decrypt that is still running refuses to write when it changed |

The browser client was checked against the same list and is **not**
affected: it resets the WebSocket backoff on `auth:ack` already
(`client/src/services/ws.ts:173`), and it keeps its own identity key per
installation. The browser is still frozen — its 67/67 agent E2E suite
depends on it.

### Still open on mobile

| Finding | Evidence | Requirement |
|---------|----------|-------------|
| — | — | The **on-device run used Expo Go**, not a release build. A production bundle (`expo export` / EAS) was not built or installed, so the JavaScript bundle is unbundled and the dev overlay is active. The native module *wiring* was exercised on real hardware (Hermes, `expo-secure-store`, `expo-crypto`, `expo-clipboard`, AsyncStorage) — but not in a release build |
| — | — | **Media, calls and group key provisioning were not exercised on the device.** The upload path, WebRTC, the group sender-key exchange and the safety-number sheet were not driven on the phone; they remain covered by the service-layer suite only |

---

## Historical Phase 1–2 audit — 2026-11-02

**Verdict: Phases 1–2 are incomplete.** This targeted audit supersedes conflicting completion claims in the older report below and in TODO.md. The September verification date and sections 1 onward describe a historical audit; they are not a claim that the entire report was re-verified today. No implementation fixes were made during this audit.

### Executed checks

| Check | Result |
|---|---|
| Root `npm run build` (backend TypeScript + client TypeScript/Vite) | Passed |
| `test:schema` | 6/6 |
| `test:security` | 11/11 |
| `test:comprehensive` | 30/30 |
| `test:otp` | 24/24 |
| `test:forward` | 12/12 |
| `test:phase1` against isolated HTTP/WebSocket server | 30/30 |

**113 checks passed.** *(That was the 2026-11-02 total for the six suites listed above; the default chain is now **294 checks across thirteen suites** — **318** with the OTP suite — see [Mobile OTP sign-in and the route-contract guard](#mobile-otp-sign-in-and-the-route-contract-guard--2026-12-03).)* Service tests used a separate temporary SQLite database; live checks used another temporary database on port 4407 with `NODE_ENV=test` and `SMS_PROVIDER=test`. The temporary server was stopped after the audit. No application source changes were made.

Limits: browser E2E, real SMS/push delivery, multi-server behavior, and encrypted browser interoperability were not executed. Redis fell back to memory; test dashboard event delivery logged TLS errors without failing the suites. Vite emitted browser compatibility warnings for `path`/`fs` imports and bundle-size warnings. Passing builds do not establish browser runtime correctness. `forward_fts_check.ts` explicitly disables E2EE; the comprehensive push test accepts the stub's success response. These suites therefore do not prove feature completeness.

### Open findings and evidence

IDs below match the actionable checklist at the top of [TODO.md](TODO.md). Line references describe the audited working tree and may shift with later edits.

| ID | Evidence | Finding / completion requirement |
|---|---|---|
| CORE-01 | VERIFIED: `backend/src/services/push.service.ts:109`; `client/src/App.tsx:1219`; `client/src/components/SettingsModal.tsx:97`; `client/src/main.tsx:32` | Push subscriptions are persisted, but clients submit fake subscription data, service workers are unregistered, and `sendPush` only logs and returns success. No production caller dispatches offline pushes. Implement subscription, provider, and offline-message integration; verify delivery on an offline device and provider failures. |
| CORE-02 (P1) | EXECUTED; `backend/src/services/message.service.ts:458`; normal WS permission check in `backend/src/ws/handlers/messageHandler.ts:62` | Forwarding checks membership but not channel posting rights. An Alice-owned channel with Bob as MEMBER accepted Bob's `POST /messages/forward` with HTTP 200 and persisted a message attributed to Bob. Enforce channel posting policy consistently and add subscriber-denial/owner-success tests. |
| CORE-03 | VERIFIED: `backend/src/services/message.service.ts:468`; `client/src/components/ForwardMessageModal.tsx:53` | Forwarding copies source ciphertext unchanged into a new sender/destination context. Implement authorized client decryption and destination encryption; verify that intended destination recipients can read the result without server plaintext exposure. Browser decryption failure was not separately reproduced. |
| CORE-04 | VERIFIED: `backend/src/services/message.service.ts:99`; `backend/src/db/schema.ts:405`; `client/src/components/GlobalSearchModal.tsx:39` | Client-encrypted messages have blank `content_text`, while server FTS indexes that field and the UI uses server search. Add appropriate local encrypted-chat search or clearly scope search to plaintext; test real encrypted messages. |
| CORE-05 | EXECUTED: `client/src/components/SettingsModal.tsx:188`; `backend/src/http/routes.ts:724` | Avatar upload and profile save return 200, but authenticated retrieval returns 404, `Media record not found`. Serving requires a referencing message, which an avatar lacks. Add avatar-aware authorization and upload/save/fetch regression coverage. |
| CORE-06 | VERIFIED: `backend/src/services/message.service.ts:469`; `backend/src/http/routes.ts:729` | Forwarded media reuses the original URL, but serving selects only one referencing message using `LIMIT 1`. A destination-only recipient can be denied access. Authorize through any eligible reference and test destination-only recipients plus unrelated outsiders. Not live-reproduced in this audit. |
| CORE-07 | VERIFIED: `client/src/hooks/useRealtimeSubscriptions.ts:262` | Receipt handling returns early for non-active chats, leaving sidebar delivery/read state stale. Update chat-list state independently of the selected message view; test switching chats before a receipt arrives. |
| CORE-08 | VERIFIED: `client/src/hooks/useRealtimeSubscriptions.ts:246`; `client/src/components/MessageInput.tsx:91` | One typing entry per chat lets one user's stop event erase another user's indicator. There is no receiver expiry for disconnects. Track users separately, expire stale entries, and test overlap/disconnect. Existing multiple-user typing test runs users sequentially. |
| CORE-09 | VERIFIED: `backend/src/services/otp.service.ts:17`; `backend/src/test/otp_flow.test.ts:13` | Twilio, Vonage and webhook SMS adapters now exist; the old “console stub only” description is obsolete. Tests force the test provider, so real delivery/failure handling remains unverified. Voice delivery is not verified. |
| CORE-10 | NOT EXECUTED | Run browser acceptance flows after fixes, including encrypted forwarding/search, channel restrictions, avatars/forwarded attachments, inactive-chat receipts and concurrent typists. Keep relevant encryption enabled. |

### Live reproduction observations

- **Channel posting:** created channel `chat_channel_bb7a8e81f5a44b9d` in the temporary database, confirmed Bob's role was MEMBER, then forwarded `msg_alice_bob_001` as Bob. HTTP 200 created `msg_cd0f977a447049f5` with Bob as sender. This is a permission defect, despite the passing security suite.
- **Profile photo:** demo login 200 → PNG upload 200 → save `avatarUrl` 200 → authenticated GET of the saved URL 404 with `{"error":"Media record not found"}`.
- **Regular chat media:** the separate live Phase 1 suite passed byte-identical authenticated download, anonymous rejection, non-member rejection, and the legacy media URL check. The avatar/forwarding findings do not mean all media serving is broken.

## Historical report legend

- `[EXECUTED]` — I ran it and observed the result directly.
- `[VERIFIED]` — confirmed by reading the current source.
- `[NOT RE-VERIFIED]` — carried over from the earlier report; believed fixed but not re-tested this pass.

---

## 1. Method

```bash
cd backend && npx tsc --noEmit          # → PASS
cd client  && npx tsc --noEmit          # → PASS
cd backend && npm run build             # → PASS
DB_PATH=… npm test                      # schema 6/6, security 11/11, comprehensive 29/30
node test-twine.spec.js                 # real Chrome, two sessions, 12 checks
```

Environment notes that affect what could be checked:

- **Redis is not running** in this environment, so the server logs `Redis connection error, falling
  back to in-memory storage` and exercises its in-memory fallback path. Cross-node fan-out (§5 #20e)
  is therefore untested here.
- **Playwright's bundled browsers are not installed.** The E2E spec drives the **system Chrome**
  via `PW_CHANNEL=chrome`.
- The **security workstream is deliberately deferred** at the user's request. §4 is a holding pen,
  not a backlog I worked through.

---

## 2. Verification results

| Check | Result |
|---|---|
| Backend `tsc --noEmit` | ✅ clean |
| Client `tsc --noEmit` | ✅ clean |
| Backend clean build (`rm -rf dist && npm run build`) | ✅ one output per module, no collisions |
| `test:schema` (new) | ✅ **6/6** |
| `test:security` | ✅ **11/11 SECURE** |
| `test:comprehensive` | ⚠️ **29/30** — 1 failure is a *test* bug (§5 #22) |
| `test-twine.spec.js` (real Chrome, 2 sessions) | ✅ passes; ~1-in-8 runs show a transient socket reset (§5 #23b) |

---

## 3. ✅ Verified fixed this pass

These were listed as open by the previous report. All were re-checked on 2026-09-15.

**P0 — all three closed**

- **#1 — "HEAD is broken for media" — FIXED.** `ApiService.getMediaUrl` exists
  (`client/src/services/api.ts:71`) and `server.ts` mounts `/uploads`. The working-tree fix was
  committed; a fresh clone is not broken.
- **#2 — `demo-login` open account takeover — FIXED.** Both `/auth/demo-login`
  (`routes.ts:193`) and `/auth/demo-users` (`routes.ts:216`) now return `403` when
  `config.isProduction`, and both are behind `authRateLimiter`. `[EXECUTED]`
- **#3 — committed JWT secret + inert prod guard — FIXED.** `docker-compose.yml:11` now uses
  `${JWT_SECRET:?JWT_SECRET must be configured}` (fails the compose up if unset). `config/index.ts`
  throws in production unless the secret is ≥32 chars, and in development it **generates a random
  ephemeral secret** rather than falling back to a committed dev string. `[VERIFIED]`

**P1 — authorization, rate limiting, blocking**

- **#5 — rate limiters defined but never attached — FIXED.** `router.use(apiRateLimiter)`
  (`routes.ts:47`), `uploadRateLimiter` on `/media/upload` (`routes.ts:556`), `authRateLimiter` on
  register/login/refresh/demo (`:109,145,171,193,216`). `[VERIFIED]`
- **#9 — `chat:pin_message` had no membership check — FIXED.**
  `pinHandler.ts:44` rejects non-members before pinning. `[VERIFIED]`
- **#10 — blocked users could still message — FIXED.** The send path now consults
  `BlockService.isBlocked(sender, peer)` (`ws/handlers/messageHandler.ts:63`). `[VERIFIED]`

**P1/P2 — client correctness**

- **#11 — API client had no 401 handling / unconditional JSON parse / no timeout — FIXED**
  (`api.ts`: `AbortController` timeout, conditional JSON parsing, 401 → forced logout). `[VERIFIED]`
- **#12 — unbounded `pendingQueue` surviving disconnect — FIXED** (capped at 50, cleared on
  `disconnect()`). `[NOT RE-VERIFIED]`
- **#13 — reconnect had no backoff and ignored auth rejection — FIXED** (exponential backoff +
  jitter, 30 s cap, halts on terminal code 4001). `[NOT RE-VERIFIED]`
- **#14 — no message dedup — FIXED** (dedup by `id`/`temp_id`). `[NOT RE-VERIFIED]`
- **#15 — no ack timeout — FIXED** (10 s → `FAILED` with retry). `[NOT RE-VERIFIED]`
- **#16 — `setMessages` overwrote the QUEUED outbox — FIXED.** `[NOT RE-VERIFIED]`
- **#17 — no message-length limit — FIXED** (10 000-char cap in `MessageService.createMessage`).
  Note the security suite still asserts a 50 000-char body is *rejected*, and passes. `[EXECUTED]`
- **#18 — null `content_text` crashed handlers — FIXED.** `[NOT RE-VERIFIED]`

**P4 — hygiene**

- **#20c — `document.title` 1 s interval leak — FIXED** (removed from `main.tsx`). Disappearing-message
  timers are now cleared on unmount/chat switch. `[NOT RE-VERIFIED]`
- **#24 — `[MEDIA DEBUG]` upload dumps — FIXED.** No `[MEDIA DEBUG]` logging remains; the only
  `[VOICE]` output left is inside `catch` blocks plus one informational "Recording started" log
  (`VoiceRecorder.tsx:406`). `[VERIFIED]`
- **#25 — inconsistent uploads path — FIXED.** No hardcoded `path.resolve('backend','uploads')`
  remains. `[VERIFIED]`
- **#27 — blob-URL cleanup revoked in-use URLs — FIXED** (unmount-only cleanup). `[NOT RE-VERIFIED]`
- **#29 — Docker hygiene — mostly fixed.** Non-root `USER node`, `.dockerignore`, `HEALTHCHECK`, and
  `.env.example` all present. Still absent: CI, ESLint/Prettier. `[NOT RE-VERIFIED]`

**P3 — test infrastructure**

- **#21 — `security_audit_suite.ts` crashed mid-run — FIXED.** It now runs to completion:
  **11/11 SECURE**. `[EXECUTED]`
- **#22 — `comprehensive_suite.ts` failed 9/5 with `no such table: users` — mostly FIXED.** It calls
  `initDatabase()` and reports **29/30**. One failure remains and it is a *test* bug, not a product
  bug — see §5.
- **#23 — no test runner / orphaned suites — PARTIALLY FIXED.** `test`, `test:security`,
  `test:comprehensive`, `test:sync`, `test:e2e` and `test:schema` all exist in
  `backend/package.json`. Still no framework runner, and the suites are not wired into CI.
  
**#43 — schema of record — FIXED this pass.** See §6.

**A real auth bug, found by writing a test.** `[EXECUTED]` The API client only reacted to
**`401`**, but `authMiddleware` signals every authentication failure with **`419`** — missing or
malformed header, empty token, invalid/expired token, and revoked session all return 419, never 401.
So the "silent refresh, then forced logout" path added earlier **never ran**: an expired or revoked
session left the client stuck rather than signing the user out. (This is why it looked fixed — the
code was there, it was just keyed on a status the server never sends.) `isAuthFailure` now matches
both. This is the second bug this session that the existing suites could not catch.

**Two bug fixes landed during this pass** (found by running the app, not by reading it):

- **Chart/chat typo.** Two `/ai/*` routes read `chartId` while the client sent `chatId`. The result
  was a `400` on **every chat open** (an unhandled promise rejection, since the client had no
  `.catch()`), and chat-scoped semantic search silently searching *all* chats. `[EXECUTED]`
- **`initDatabase()` destroyed data on every restart.** `seedInitialData()` ran
  `INSERT OR REPLACE INTO users`, and `node:sqlite` enables `PRAGMA foreign_keys = 1` by default —
  so REPLACE *deleted* the conflicting user row, cascading into `messages`, `chat_members`,
  `message_receipts`, `message_reactions` and `user_sessions`. Every backend restart silently wiped
  demo-user data. Replaced with `INSERT ... ON CONFLICT(id) DO UPDATE`. `[EXECUTED]`

---

## 4. 🔒 Open — security (deferred by request)

**#4 is the one that matters most, and it is still open.**

- [ ] **#4 — Media is served with no authorization.** `[VERIFIED]` `server.ts:51-59` mounts
  `express.static` on `/uploads` with no auth middleware. Anyone who knows a filename reads any
  chat's media — the membership check on the authenticated `GET /media/:filename` route is fully
  bypassable. **Action:** stream media through an authenticated, membership-checked handler, or serve
  signed URLs.
- [ ] **#19 — `GET /api/metrics` is unauthenticated.** `[VERIFIED]` `routes.ts:941` takes `_req` and
  serves `MetricsService.getMetricsText()` to anyone, exposing heap usage, event-loop lag and route
  counts. The in-memory keying also makes route-name cardinality unbounded.
- [ ] **SSRF in link previews.** `[VERIFIED]` `LinkPreviewService.isValidUrl` accepts
  private/link-local/loopback targets and does not pin the resolved IP, so a crafted URL can make the
  server fetch internal addresses. (The fetch itself was rewritten this pass to remove the
  `DOMParser` dependency — see §6 — but the URL validation was deliberately left untouched.)
- [ ] **No `/auth/logout` route.** `[VERIFIED]` The client clears its token locally; server-side
  session revocation exists (`isSessionValid`) but there is no route that revokes the current
  session on logout.

---

## 5. Open — correctness & robustness

- [ ] **#22 (residual) — one real test bug.** `[EXECUTED]` `comprehensive_suite.ts` reports
  `[B2:ChatService] Self-direct chat rejection - Error: Allowed direct chat with self`. The check
  asserts the *rejection* but never `await`s the promise, so the assertion can't fail — the suite
  records a spurious failure. Fixing the harness (a real runner with per-assertion tests) is still
  the right move; it is the workstream that was explicitly skipped.
- [ ] **#23b — transient socket reset under the E2E spec.** `[EXECUTED]` Roughly 1 run in 8, a
  message send coincides with a `net::ERR_CONNECTION_CLOSED` on a client request; the send is not
  attributed and the message never arrives (no backend error is logged, and the same flow passes on
  the next run). The spec now reports this distinctly instead of as a generic timeout. **Not
  diagnosed to root cause.**
- [ ] **#20e — multi-node fan-out is non-functional.** `[VERIFIED]` `clusterBroker` is imported but
  never used, so presence and broadcasts are in-process only and the rate limiter is per-instance. A
  multi-replica deploy would silently drop cross-pod delivery.
- [ ] **#20d — CORS `origin: '*'` with `credentials: true`.** `[NOT RE-VERIFIED]` Impact is limited
  (Bearer tokens, not cookies) but it should honour `config.corsOrigin`.
- [ ] **`clean_production_db.ts` uses the same `INSERT OR REPLACE INTO users` pattern** that caused
  the startup data-loss bug. It is a deliberate wipe script so this may be intentional, but it needs
  a look.
- [ ] **#39 — no refresh-token rotation on the client.** The backend implements
  `refreshAccessToken`; the client never calls it.
- [ ] **#41 — polls are an in-memory `Map`**, so they are lost on restart.
- [x] **#42 — no request-body schema validation** (ad-hoc `if (!field)` checks) — **DONE (2026-12-09)**:
  every one of the **41** bodies the server accepts is described **once** and read by one helper
  (`backend/src/http/bodySchemas.ts` + `backend/src/http/validation.ts`); the missing-value wording
  and the machine-readable code of every route are unchanged, and a wrong type now gets a precise
  refusal instead of an internal error. See
  [Every request body is described once](#every-request-body-is-described-once--2026-12-09).

---

## 6. ✅ Improved this pass — build, types, schema

- **Schema of record is now single-source.** `src/db/schema.sql` was **dead code** — nothing read
  it — and it was wrong in two ways: it was labelled *"PostgreSQL Production Schema"* while being
  neither PostgreSQL nor accurate, and it was missing 6 of the 12 real tables. The authoritative
  definition now lives in `src/db/schema.ts` (`SCHEMA_SQL`, what `initDatabase()` executes), with
  `schema.sql` as a readable snapshot. A new `test:schema` suite fails if the two diverge — verified
  by injecting a bogus column and confirming the test both fails and exits non-zero. It also lives in
  TypeScript rather than being read from disk at runtime, because `tsc` does not copy `.sql` files and
  a missing file at boot would be a hard failure.
- **Stale duplicate modules deleted.** `ws/connectionHandler.js` and `ws/rateLimiter.js` were
  obsolete copies of their `.ts` siblings that still compiled into `dist/` and collided on emit.
  `connectionHandler.js` referenced `WebSocket.OPEN` without importing it, so it would have crashed
  the server on connect had it won the race. `rateLimiter.js` was CommonJS in an ESM package.
- **The two most security-critical WS handlers are now typed.** `authHandler` and
  `messageHandler` were plain `.js` with **zero** type checking. Porting the send handler surfaced a
  real latent bug: it dereferenced `clientSession.userId` with no null check, so an unauthenticated
  `chat:send_message` fell through to `INTERNAL_ERROR` instead of `UNAUTHENTICATED` like every sibling
  handler.
- **`backend/tsconfig.json` no longer includes the DOM lib.** Adding `"lib": ["ES2022"]` +
  `"types": ["node"]` is what exposed the link-preview bug: with no explicit `lib`, TypeScript
  defaulted to including DOM, so browser-only APIs compiled happily in server code. DOM-dependent
  WebRTC types are now declared structurally in `types/protocol.ts`.
- **Link previews actually work now.** `LinkPreviewService` called `new DOMParser()`, which is
  `undefined` on Node (`[EXECUTED]`), so every preview request threw and silently resolved to `null`
  — the endpoint always returned `404 Unable to fetch preview`. Replaced with a Node-safe
  `<meta>`/`<title>`/`<link>` extractor preserving OG → Twitter → plain-HTML precedence. Covered by
  8 checks against synthetic HTML.
- **`chat:message_pinned` carried `{}`.** `[EXECUTED]` `pinHandler` did not `await`
  `getMessageById`; it is now `async` and broadcasts the real message.

---

## 7. 🚀 Open — advertised features that are simulated

This is the largest **user-trust** liability in the project, and the largest remaining workstream.
The UI presents these as working facts.

| # | Feature | Current state |
|---|---|---|
| #30 | End-to-end encryption | **Foundations landed** (see below) — real key management and derivation are in place and verified; the send/receive path is not yet wired to them |
| #31 | Safety-number verification | Fingerprints are now computed from real public keys on both sides; the "Mark as Verified" action is still a bare `localStorage.setItem` and still needs to bind to those keys |
| #32 | Mesh / BLE / LoRa transport | `relayPacket` is a `console.log`; inbound `receivePacket` is never called; peers are constructor fixtures |
| #33 | AI copilot | Keyword `includes()` → canned strings; no model or API key |
| #34 | Multi-device linking & push | A 1500 ms `setTimeout` (the button says "Simulate…"); Web Push delivery unverified. Note the key directory holds **one key per user**, so a second device overwrites the first — real multi-device E2EE needs its own design |
| #35 | `e2eeGroup.service.ts` | Imported but never called; `decryptGroupMessage` never advances the chain key |
| #36 | APK download | Emits 4 ZIP magic bytes + JSON as a ~300-byte "APK" that cannot install |
| #37 | Screenshot detection | Catches only a `PrintScreen` keydown; never notifies the peer or server |
| #38 | TURN server for WebRTC | Only Google STUN configured, so calls fail behind symmetric NAT |

---

### E2EE stage 1 — landed and verified this pass

What the old code did: it generated a real ECDH keypair, then **threw the private half away**
(only the public key was persisted), so no shared secret could ever be derived after a reload — and
`encrypt`/`decrypt` fell back to a key **hardcoded in the JS bundle**. `getPublicKey()` returned a
fake literal string, and there was **no key-exchange mechanism at all**: no table, no endpoint, no
attempt to distribute public keys.

Landed:

- **Key directory** — a new `identity_keys` table plus `POST /keys/publish` and `GET /keys/:userId`.
  Public keys only; the server cannot derive a conversation key. Publish validates key shape,
  is idempotent, and the read endpoint requires authentication.
- **Real key management** — the private key is now persisted as a JWK, so the keypair survives a
  reload. A stored record with no private key (written by the old code) is detected and replaced.
- **Real derivation** — `deriveSharedKey` does ECDH P-256 → HKDF-SHA256 (fixed salt/info for domain
  separation) → AES-256-GCM, cached per peer key.
- **`getPublicKey()` no longer lies** — it returns `''` rather than a fabricated trust anchor.
- **Safety numbers** are computed from two real public keys, so both sides agree and a substituted
  key changes the value.

Verified in a real browser against the real API — **17/17 checks**, including the properties that
actually matter: Alice and Bob **independently derive the same key** and can decrypt each other,
a third party with a different keypair **cannot**, and the public key is **stable across a reload**.

**Not yet done (stage 2):** the send/receive path still does not seal message bodies. To finish:
publish on login, look up the peer key for direct chats, encrypt into `ciphertext_payload`, and
decrypt on receive with a plaintext fallback so existing history keeps rendering. Group chats need
sender keys — and `e2eeGroup.service.ts` is still broken (#35).

---

## 8. Suggested triage order

1. **#4 — authenticate `/uploads`.** It is a live, unauthenticated read of every chat's media and is
   the last P0-class item outstanding.
2. **E2EE stage 2 — wire the send/receive path** to the key management verified in §7. Until that
   lands the UI still should not claim end-to-end encryption.
3. **#33/#31/#36 — decide implement vs. relabel.** Either wire real implementations or stop
   claiming them. Cheapest honest option: relabel the demo surfaces today, implement incrementally.
4. **#22 harness + #23b socket reset** — restore a trustworthy suite so regressions are caught. Three
   bugs this session (`chartId`, startup data loss, and the 419 auth handling) survived the existing
   suites entirely; that is the strongest argument for fixing the harness first.
5. **#20e cluster fan-out / #19 metrics auth / SSRF** — production readiness and the remaining
   security items.
6. **#39/#41/#42** — product capability gaps. *(#42 was closed on 2026-12-09 — see
   [Every request body is described once](#every-request-body-is-described-once--2026-12-09).)*

*See `TODO.md` for the consolidated, deduplicated backlog. `TODO-NEW.md`, `TODO-CODING.md` and
`TODO-SECURITY.md` were collapsed into it and removed.*

**Current Project Completion Status (Summary):**
- Core Messaging MVP (Phase 1-2): ~65% complete
- Production-Ready Security & Trust (Phase 3): ~25% complete  
- Extensibility & Advanced Features (Phase 4): ~8% complete
- Mobile Platform Support: 0% (web-only)
- Enterprise/Advanced Features (Phase 5): ~3% complete

See [TODO.md](./TODO.md) for detailed completion checklist and triage priorities.
