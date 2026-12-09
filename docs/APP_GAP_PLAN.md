# App gap plan — everything that is still missing

**Status:** **implemented** — Phases 0–6 are complete (2026-11-29); Phases 7–18 are the later waves
(the mobile AI surface, the channel dashboard, the federation status, the dashboard's ciphertext blob,
history transfer between devices, file attachments, the 2026-12-05 device pass on the phone, the
2026-12-06 send-path wave, the 2026-12-07 voice-note and free-provider waves, the 2026-12-08
browser chat-list paging wave and the 2026-12-09 request-body validation wave).
**Written:** 2026-11-29.
**Scope approved:** everything (Phases 0–6).
**Basis:** the backend's 82-route table vs the browser's REST surface vs the mobile's 27 endpoints, plus a
component-by-component capability audit of both clients. (The backend serves **86 routes** now — the four
member-management routes of Phase 5 were added after this plan was written. The **browser** only called them
from 2026-12-02; before that it had no member administration at all.)

This file is the plan and its record. Every item has an ID (`P0.3`, `P2.4`, `P5.7` …) so progress can be ticked off
and referenced from commits, `TODO.md`, `QA_REPORT.md` and `TEST_RESULTS.md`. The **progress log at the
bottom** is the authoritative list of what was done and in which commit; the sections above are the plan as
it was written, kept unchanged so the reasoning behind each item is still readable.

---

## 0. Baseline as measured on 2026-11-29 (nothing changed in the tree)

| Gate | Result |
|---|---|
| Backend `npm --prefix backend run test` | ✅ **78 checks** (schema 6 + security 11 + comprehensive 30 + 2FA 31) — but this runs only **4 of the 10** suites |
| Backend, all ten suites | ✅ **185 checks** — default 78 + otp 24 + forward 12 + e2ee 8 + phase1 30 + sync 5 + **core 28** |
| Mobile `npm --prefix mobile run test` | ✅ **102/102**, 16 suites |
| Client `npm --prefix client run test:ci` | ❌ **red at baseline** — 2 of 3 vitest files fail at import |
| Playwright agents | 67/67 as of 2026-11-26; re-run for this wave on 2026-11-29 — 67/67 against a **fresh** database (the wave's first run failed one stress test against the accumulated development database; see P6.2) |

**The client failure is environmental and pre-existing**, not a product defect: Node ≥22 ships an experimental
`localStorage` global (`ExperimentalWarning: localStorage is not available because --localstorage-file was not
provided`) that shadows jsdom's, so `client/src/services/api.ts:74` (`localStorage.getItem` in a static
initialiser) throws while the module is being imported. Fix = **P0.3**.

---

## 1. Corrections to the first audit (verified against the code, not assumed)

| First audit claimed | Verified truth |
|---|---|
| `ApiService.getPublicKey()` → `GET /keys/:userId` is a "consuming prekey endpoint" trap | **Wrong — do not change it.** It is the *account-scoped P-256 identity* read that seals group sender keys (`GroupE2EEService.identityKeyOf` / `IdentityService.identityKeyOf`); both clients publish that key via `POST /keys/publish` (`E2EEService.ensureIdentityPublished`). The endpoint that spends a one-time prekey is `GET /keys/bundle/:userId`, not `/keys/:userId`. |
| The six REST methods + `queryAICopilot` are dead | **Confirmed dead.** A repo-wide ripgrep finds zero call sites. The browser drives edits/deletes/reactions/pins over WS (`client/src/App.tsx` L778-817 → `chat:edit_message` / `chat:delete_message` / `chat:react` / `chat:pin_message`). |
| `client/src/components/CallModal.tsx` is a dead fake | **Confirmed.** The live call UI is `WebRTCManager.tsx` (same `data-testid="call-modal"`, which the Playwright webrtc suite uses). |
| The fabricated channel stats are a client-side problem | **Half wrong — the backend invents them too.** `backend/src/services/analytics.service.ts` hardcodes `subscriberCount: 2450`, `viewsLast24h: 1840`, `engagementRate: '8.4%'`, a sin-wave `viewsByHour`, and `views_count \|\| 42 / \|\| 120` fallbacks. The client's `'2,450' / '14.2k' / '8.4%'` are only the visible symptom. |
| The mobile app fabricates data | **Wrong.** The mobile has no fabricated UI; every mock under `mobile/` is test scaffolding. The honesty work is browser + backend only. |
| CORE-01…CORE-10 are open (as `AGENTS.md` "Known Issues" says) | **Wrong — they are fixed (2026-11-10).** Verified in code: `ChatService.isAllowedToSend` guards `createMessage` (L105), `forwardMessage` (L498), `createPoll` (L727) and the WS send handler (L62); `forwardMessage` demands *fresh per-destination* ciphertext (L503/L505/L517); `searchMessages` excludes ciphertext rows (L567); `serveMediaFile` authorises via upload ownership + shared-chat membership; push uses the real `web-push`/VAPID path (`push.service.ts` L142-173). `AGENTS.md`'s "Known Issues" is a **stale copy of the 2026-11-02 audit** and must be corrected (**P0.6**). |

**What was genuinely still open** was therefore not the CORE list but: the real provider delivery of push/SMS
(production credentials — operational, not code), the mobile feature parity, the browser's simulated features,
and the fabricated analytics. **All four are now closed** except the provider delivery, which is operational —
see the progress log at the bottom.

---

## Phase 0 — Foundations

| ID | Item | Detail | Gate |
|---|---|---|---|
| P0.1 | Restart the three dev servers | backend `4000`, client `3000`, Metro `8081`; re-create `adb reverse tcp:4000` / `tcp:8081` if the phone is used | — |
| P0.2 | Re-run the Playwright agent suite | prove the browser baseline (67/67) *before* touching `client/` | 67/67 |
| P0.3 | **Repair the client vitest harness** | `client/tests/setup.ts`: pin `globalThis.localStorage` to jsdom's `window.localStorage` (Node ≥22's experimental global shadows it). No product code touched | client `test:ci` → 3/3 files green |
| P0.4 | **Capability matrix** (one-off) | every one of the browser's 38 components → the backend route / WS frame it depends on → `real / simulated / dead`. Not yet audited: `StoriesBar`, `FederationBridgeModal`, `LoRaBridgeModal`, `AIAssistantBar`, `CallSummaryModal`, `LiveWallpaper`, `SettingsModal`, `TwoFactorModal` | matrix written into this file |
| P0.5 | **Dead-endpoint guard** | a test that extracts every URL literal from `client/src/services/api.ts` + `mobile/src/services/api.ts` and asserts it exists in the backend's route table (or is explicitly declared a WS frame) | test is red against today's dead code, green after P1 |
| P0.6 | **Correct `AGENTS.md`'s stale Known Issues** | the section reproduces the 2026-11-02 audit and contradicts `TODO.md` (which marks CORE-01…CORE-10 fixed with evidence). Replace it with the verified state | docs |

**Commit:** `chore(test): repair the client vitest harness and add a dead-endpoint guard`

---

## Phase 1 — Delete the dead code *(client only, zero behaviour change)*

| ID | Item | Detail |
|---|---|---|
| P1.1 | Remove six dead REST methods | `client/src/services/api.ts` L805-845 → `editMessage`, `deleteMessage`, `pinMessage`, `unpinMessage`, `addReaction`, `removeReaction`. Live path = WS frames (`client/src/App.tsx` L778-817) |
| P1.2 | Remove the dead copilot method | `client/src/services/api.ts` L916-921 → `queryAICopilot` posts to `/ai/copilot`, which does not exist. The live copilot is the `@ai` mention → `backend/src/ws/handlers/messageHandler.ts` L144-185 |
| P1.3 | Delete the dead call modal | `client/src/components/CallModal.tsx` (simulated connection after 1.5 s). The live UI is `WebRTCManager.tsx` |
| P1.4 | **Keep** `ApiService.getPublicKey` | it is the account-scoped P-256 identity read that seals group sender keys (see §1) |

**Gate:** client typecheck + vitest 3/3 + **Playwright 67/67**. No test assertion is touched.
**Commit:** `chore(client): remove the dead REST/AI methods and the unused call modal`

---

## Phase 2 — Truthfulness *(the app must stop showing invented data)*

| ID | Item | Detail |
|---|---|---|
| P2.1 | **Backend** analytics are real | `backend/src/services/analytics.service.ts`: `subscriberCount` from `chat_members`; views from real `views_count` (drop `\|\| 42`, `\|\| 120`); `viewsByHour` from real timestamps (drop the sin-wave); `engagementRate` from real reactions/views; `viewsLast24h` from real rows; unknown → `null` |
| P2.2 | No invented fallbacks in the UI | `client/src/components/ChannelAdminDashboardModal.tsx` L64-94 → drop `'2,450' / '14.2k' / '8.4%'`, render `—` for `null` |
| P2.3 | No fake device linking | `client/src/components/MultiDeviceLinkModal.tsx` L17-23 + L114 → remove "Simulate Secondary Device Scan"; show the real flow (the second device signs in and gets its own `install_id`) + the real pairing payload |
| P2.4 | No fake QR scanner | `client/src/components/HistoryTransferModal.tsx` L269-271 → replace the `prompt()` "QR scan" with an explicit *paste-the-pairing-payload* field (the encoder is already covered by `client/tests/historyTransferQr.test.tsx`); no camera dependency, no fake scanner |
| P2.5 | No fake moderation log | `client/src/components/AIModerationModal.tsx` L15 → `mockAuditLogs` replaced by real `/ai/moderate` data or an empty state |
| P2.6 | The mesh/LoRa demo is labelled or removed | `client/src/services/mesh.ts`: stop injecting a fake nearby peer (`scanBluetoothLE` L120), stop faking LoRa pairing (`connectLoRaSerial` L155), stop implying a working relay (`relayPacket` L235 is a `console.log`); `MeshRadarModal` must say "experimental demo — no radio transport" or sit behind a dev flag |
| P2.7 | The installer is named honestly | `client/src/components/AuthModal.tsx` L454 + `androidInstaller.service.ts` → "v3.0 APK" → "Install app" (it is a PWA install prompt); same for the "Offline Bluetooth mesh & push calls" CTA |
| P2.8 | Everything the P0.4 matrix marks `simulated` | made real, labelled experimental, or removed. Includes `FederationBridgeModal` (`GET /federation/status` must tell the truth), `LoRaBridgeModal`, `StoriesBar` (**no story route exists in the backend at all**), `CallSummaryModal` (`/ai/call-summary`) |
| P2.9 | Push is honest | the backend dispatch is real but provider delivery needs production credentials; no UI may claim "push enabled" beyond what the backend can do |

**Gate:** Phase 1 gate + backend 185/185.
**Commit:** `fix(app): stop presenting simulated and invented data as real`

---

## Phase 3 — Mobile security *(mobile + backend; browser untouched)*

| ID | Item | Detail |
|---|---|---|
| P3.1 | **2FA** | mobile API client: `GET /auth/2fa/status`, `POST /auth/2fa/enable`, `POST /auth/2fa/verify`, `POST /auth/2fa/disable`, `POST /auth/2fa/backup-codes`; Settings UI: status badge → enrol (TOTP secret + QR + backup codes, shown once) → disable. The backend is done (31/31); this is UI, not crypto |
| P3.2 | **Devices** | `GET /devices` + `DELETE /devices/:deviceId`; Settings lists "this device" + the others; revoke others; self-revoke blocked with a clear message (and the own-device 403 path handled) |
| P3.3 | **Sessions** | `GET /users/sessions` + `POST /users/sessions/:id/revoke`; show active sessions, revoke remotely |
| P3.4 | **Block / unblock** (security, not "feature") | `POST /users/:id/block|unblock`, `GET /users/blocked`; hide the chat and refuse sends |
| P3.5 | **Profile** | `GET /auth/me` + `PUT /users/profile` + avatar upload |
| P3.6 | Tests | one mobile check per API call and per UI action |

**Gate:** mobile suite grows, `tsc --noEmit`, backend 185/185.
**Commit:** `feat(mobile): 2FA, device and session management, and blocking`

---

## Phase 4 — Mobile E2EE gating parity

| ID | Item | Detail |
|---|---|---|
| P4.1 | Same sealability rule as the browser | the mobile gates the send path on `chat.is_e2ee`; the browser on `E2EEService.isSealable()`. Port `isSealable()` to the mobile and use it in the send path. Affects only the seeded non-E2EE chat `chat_alice_bob_101`. Browser is read-only |

**Gate:** mobile suite (new predicate check) + typecheck.
**Commit:** `fix(mobile): gate the send path on the same sealability rule as the browser`

---

## Phase 5 — Mobile feature parity *(one commit per sub-tranche, in this order)*

The backend capabilities all exist. What the mobile must do is **use** them — and honour the contracts the
already-fixed CORE items impose (forwarding re-seals per destination; search is plaintext-only).

| ID | Feature | Backend | Contract / caveat |
|---|---|---|---|
| P5.1 | **Search** | `GET /messages/search` | plaintext-only by design (`searchMessages` excludes ciphertext rows) → the UI must state the limit |
| P5.2 | **Forward** | `POST /messages/forward` | the **client** decrypts locally and seals separately per destination; the server rejects a missing or reused payload (`message.service.ts` L503/L505/L517). `forwardedFrom` is already in the mobile types |
| P5.3 | **Polls** | `POST /polls/create`, `POST /polls/vote` | the `Poll` type is already declared and never rendered |
| P5.4 | **Threads** | `GET /threads/:parentMessageId` | reply UI + count badge |
| P5.5 | **Scheduled messages** | `POST /chats/:id/schedule`, `GET /chats/:id/scheduled`, `DELETE /scheduled-messages/:id` | the server sweep already dispatches them |
| P5.6 | **Disappearing timer** | `PUT /chats/:id/disappearing` | also honour `expires_at` in the mobile list |
| P5.7 | **Clear history** | `POST /chats/:id/clear` | |
| P5.8 | **Mute** | `POST /chats/:id/mute|unmute` | |
| P5.9 | **Link previews** | `POST /links/preview` | the browser has `LinkPreview.tsx` |
| P5.10 | **Voice notes** | `POST /media/upload` (+ `POST /ai/transcribe-voice` only if a provider is configured) | recorder + playback; the browser has `VoiceRecorder.tsx` |
| P5.11 | **Reactions / edit / delete / pin** | WS `chat:react` / `chat:edit_message` / `chat:delete_message` / `chat:pin_message` | the mobile can only *send* today; it must also **render** reactions and pinned state (`Reaction`, `pinned_message` are already in the mobile types) |
| P5.12 | **Push** | `GET /push/config`, `POST /push/subscribe`, `DELETE /push/subscribe` | the backend dispatch is real (VAPID Web Push) but provider delivery needs production credentials; the client half is what the mobile can ship |
| P5.13 | **Group / channel admin** | group routes | known-incomplete; its own tranche |
| P5.14 | **Calls** | WS call frames + `/turn-credentials` | **blocked in Expo Go** — `react-native-webrtc` needs a custom dev build. Deliver an honest "not available in Expo Go" state now; real calls require the dev-build track |
| P5.15 | **Group creation / members** | `POST /groups/create`, `GET /chats/:id/members` | the mobile `NewChatModal` covers direct chats only |

Each sub-tranche = mobile API client + `AppContext` action + UI + a service-level test (FakeServer) + a UI test
where it earns one.

---

## Phase 6 — Verification, bookkeeping, docs

| ID | Item | Detail | Status |
|---|---|---|---|
| P6.1 | One command runs everything | `npm --prefix backend run test` used to run **78 of the 185** checks. It now chains all ten suites — schema, security, comprehensive, 2FA, core, forward, analytics, poll, chat-admin, route-contract = **200 checks**. `test:otp` (24) stays outside the chain. | **done** |
| P6.2 | Full gates | backend **200/200** in the default chain (224 with OTP), mobile **525/525 across 52 suites**, client typecheck + vitest **8/8**, **Playwright 67/67**, `tsc --noEmit` for mobile + client, backend build exit 0. The Playwright gate was re-run for this wave: the first run failed the stress test *"long-running conversation persistence"* because the **long-lived development database** had accumulated 451 chats (381 for one user) and the browser client loads the whole chat list; against a **fresh** database the same test passes in 17 s and the full nine-suite run is **67/67 — 0 failed, 0 flaky**. The client-side scaling limit is recorded in `docs/CAPABILITY_MATRIX.md` § "The honest gaps"; the investigation is in `QA_REPORT.md` § "Playwright agent E2E — 2026-11-29" | **done** |
| P6.3 | On-device re-verification | vivo I2202, Expo Go SDK 57: every new mobile feature that works in Expo Go (2FA, devices, sessions, search, forward, polls, threads, scheduled, disappearing, clear, mute, block, link preview, voice note, reactions render). Calls and background push are excluded (no native module) and documented as such | **not done** — the new features are covered by the 525-check suite but were **not** re-driven on the phone; the 2026-11-28 device run stands |
| P6.4 | Docs | `QA_REPORT.md` (audit→fix mapping, the corrections, the new totals), `TEST_RESULTS.md`, `AGENTS.md` (incl. P0.6), `mobile/AGENTS.md`, `README.md`, `TODO.md` (CORE status + this plan's progress) | **done** |
| P6.5 | Commits | one per phase / sub-tranche; the message is written to a temp file and applied with `git commit -F <file>`; docs last | **done** |

---

## Phase 7 — Mobile AI surface *(and an AI that stops over-claiming)* — 2026-12-04

The phone had **no AI surface at all**: it called no AI endpoint — no quick replies, no summary, no
moderation, no translation, no semantic search, no group topics and no `@ai` trigger. The routes all
existed and the browser used them, so the blocker was missing UI, not a missing route.

| ID | Item | Detail | Status |
|---|---|---|---|
| P7.1 | Mobile AI service | `mobile/src/services/ai.service.ts` — six routes: summarize, smart-replies, suggest-topics, translate, semantic-search, moderate. `transcribeVoice` (canned transcripts) and `getCallSummary` (no phone calls exist) are **excluded**: an entry point that can only lie is not shipped | **done** |
| P7.2 | Mobile AI UI | `AIAssistantBar.tsx` (quick-reply pills), `AISummarySheet.tsx`, `AIModerationSheet.tsx`, `AITranslateSheet.tsx`, `AITopicBar.tsx`, wired into `ChatScreen.tsx`, `MessageInput.tsx`, `MessageActionMenu.tsx` / `MessageBubble.tsx` and `SearchScreen.tsx` | **done** |
| P7.3 | A quick reply **fills** the composer | the browser sends the suggestion straight away; the phone puts the words in the composer — a suggestion the user never read is not theirs to send. The insertion carries a **mode**: a quick reply and an `@ai` trigger *replace*, a topic tag *appends* | **done** |
| P7.4 | Moderation-on-send | `AppContext.sendMessageAction` moderates a plaintext chat (`E2EEService.canSeal(chat)` — the browser's rule); a classifier failure is **skipped** so the send continues, and a `DELETE` verdict refuses the send via an `Alert` and returns `false`, so the composer's text is **kept** | **done** |
| P7.5 | **The AI stops over-claiming** | `summarizeChat` derived a summary, key points and action items for a conversation the server could not read; `generateSmartReplies` answered a chat whose last message was the user's own with a canned list; `suggestGroupTopics` fell back to a fixed `#WebRTC / #Security / #MeshRelay / #Architecture` set. All three now derive **only** from the readable text and return an honest empty answer when there is none | **done** |
| P7.6 | **A system notice is not a conversation** | a group starts with a greeting the server stores in the clear (`Group "X" created.`, `type: 'SYSTEM'`). It is *readable*, so it passed the readability check — and the topics came out as `#Group #E2ee #Test #Created`: hashtags claiming the group is about its own name. The AI now asks a second question ("did a **person** write this?") before deriving anything. The greeting is still *counted* as readable, because "the server cannot see this chat" is about visibility, not about who typed | **done** |
| P7.7 | The browser's AI reader was broken | `GET /ai/smart-replies/:chatId` answers a **bare JSON array** (`res.json(replies)`); the browser's `ApiService.getSmartReplies` declared `{ replies: string[] }`, so the caller read `undefined` and **the pills never appeared at all**. The browser's `suggestedTopics` also started as a hard-coded hashtag list — now it starts **empty** and the server's answer is the only thing that fills it | **done** |
| P7.8 | The browser shows a group's typing indicator | the server broadcasts the typing state to every member and the phone already showed the names; the browser header now does the same (`ChatHeader` takes `typingText`). The agent selector `header >> text=typing` matched **any** header text containing "typing" — including the group's own name — so the group-typing check was green without an indicator ever appearing. It now points at `[data-testid="typing-indicator"]`: the check is **stricter** than it was, not weaker | **done** |
| P7.9 | The empty AI bar explained itself wrongly | it said *"No suggestions — the server cannot read this conversation"* in **every** conversation. In a sealed chat that is the true reason; in a conversation the server can read it is a **false explanation**. Both clients now depend on the reason on the conversation | **done** |
| P7.10 | The Android attach menu | React Native's `Alert.alert` keeps only three buttons on Android (*"At most three buttons … Ignore rest."*) and the phone's menu has seven — the poll composer, the scheduled-message composer, the pending-scheduled list and the `@ai` trigger simply did not exist. `mobile/src/components/AttachMenuSheet.tsx` is now a real `Modal` sheet on Android (iOS keeps `ActionSheetIOS`), and the "File" entry appears **only** when a picker is wired up | **done** |

**Gate:** backend **383/383** across the fourteen suites of the default chain (407 with OTP), mobile
**596/596 across 59 suites**, client vitest **38/38 across 8 files**, the route-contract guard
**17/17**, all three typechecks and the backend build exit 0, and the Playwright agent gate
**73/73 — 0 failed, 0 flaky** against a fresh database (16.5 min, no retry consumed). The gate's
**first** run of this wave was **red** (3 failures) — the topics derived from the group-creation
greeting made `header >> text=E2EE` match two elements — and the fix was in the **product**, not in
the test.

**New suites:** `backend/src/test/ai_contract.test.ts` (89 checks — now **96**, see Phase 13),
`mobile/__tests__/aiSurface.test.tsx` (30 checks — now **31**), `mobile/__tests__/attachMenu.test.tsx` (6 checks).

**Still open:** every AI endpoint is deterministic string manipulation, not a model (the translation
only prefixes `[ES]`); the `@ai` trigger lives in the plaintext, so it cannot fire inside a sealed
chat — the phone says so on the screen.

---

## Phase 8 — The phone gets the channel dashboard — 2026-12-04

The backend computed a channel's real numbers (subscribers from `chat_members`, posts and reactions
from `messages` / `message_reactions`, views from the Redis `views:<id>` counters) and the browser
showed them in `ChannelAdminDashboardModal`. The phone called **no** analytics route: the numbers
existed, the route existed, and the phone could not reach them. The same class of defect as Phase 7
— a capability the backend had and one client used, which the other client never called.

| ID | Item | Detail | Status |
|---|---|---|---|
| P8.1 | Mobile analytics service | `mobile/src/services/channelAnalytics.service.ts` reads `GET /channels/:chatId/analytics` through the public `ApiService.call` seam, so the route-contract guard scans it. A `2xx` answer that does not carry the numbers raises `CHANNEL_ANALYTICS_RESPONSE_INVALID` | **done** |
| P8.2 | Mobile dashboard UI | `mobile/src/components/ChannelAnalyticsSheet.tsx` — the four headline figures, the hourly histogram scaled against the channel's **own busiest bucket**, the top posts, and a note saying how each figure is counted | **done** |
| P8.3 | The entry point | the chat header's `open-channel-analytics` button, offered for a **channel** only (`chat.type === 'CHANNEL'`) — the browser offers its dashboard for channels only too, and "subscribers" makes no sense for a group | **done** |
| P8.4 | **A dash, not a zero** | the engagement rate of a channel with no posts is `null` on the wire and `—` on the screen. "No posts" is **not** "0% engagement" — rounding the unknown down to a zero is the fabrication the backend's rewrite removed, and the phone would have re-introduced it on the client side | **done** |
| P8.5 | **A bad answer is a failure** | the sheet shows the failure instead of an empty dashboard. It never shows a channel with no subscribers and no posts because the server answered something else | **done** |
| P8.6 | The server's refusal is shown verbatim | the route needs the caller to be a member; a non-member gets a `403` and the phone shows the backend's own words | **done** |
| P8.7 | Suite | `mobile/__tests__/channelAnalytics.test.tsx` (15 checks) — the service's contract, the sheet's rendering and the header's wiring | **done** |
| P8.8 | Gates | mobile **611/611 across 60 suites**, `npx tsc --noEmit -p mobile` exit 0, the route-contract guard **17/17** (the phone's feature services grew to **71** scanned endpoints). The backend, the client and the Playwright agent gate were **not** re-run: no file under `backend/src` or `client/` changed in this wave, and the agent gate's last green run is Phase 7's **73/73** | **done** |

**Still open:** a view is a *read*, not a unique reader, and a channel nobody opened has no views at
all — the sheet says how each figure is counted rather than implying more precision than the data
has; the dashboard reads the channel's metadata and its posts' counters, never a sealed body.

**Driven on the real phone:** a channel (*Device Test Channel*) was created **from** the phone and the
dashboard was opened in it — the four figures, the empty histogram and the top posts rendered with the
server's own numbers.

---

## Phase 9 — The phone gets the federation bridge status — 2026-12-04

The backend reports the state of the bridge honestly (`enabled: false`, `federationConnected: false`,
`syncedEventsCount: 0`, `lastSyncTime: null` and a note saying no homeserver or gateway is
configured), and the browser's `FederationBridgeModal` renders that answer. The phone called **no**
federation route: the honest answer was only visible on the desktop. The same class of defect as
Phase 8 — a capability the backend had and one client used, which the other client never called.

| ID | Item | Detail | Status |
|---|---|---|---|
| P9.1 | Mobile federation service | `mobile/src/services/federation.service.ts` reads `GET /federation/status` through the public `ApiService.call` seam, so the route-contract guard scans it. A `2xx` answer that is not the promised shape raises `FEDERATION_STATUS_RESPONSE_INVALID` | **done** |
| P9.2 | Mobile sheet | `mobile/src/components/FederationSheet.tsx` — the status badge, the homeserver / room alias / XMPP gateway, the synced-event count, the last sync, the planned protocols, the server's note and the warning | **done** |
| P9.3 | The entry point | the chat header's `open-federation-status` button, offered for **group-like** chats only (`GROUP` / `SUPERGROUP` / `CHANNEL`) — a bridge carries a *room*, and a one-to-one conversation is not one. The browser offers it for the same chats | **done** |
| P9.4 | **A `null` is "Not configured", never a zero** | a missing homeserver, room alias or gateway reads as "Not configured"; a `lastSyncTime: null` reads as "Never"; `syncedEventsCount` is shown **as it is**, because a real `0` *is* a zero | **done** |
| P9.5 | **The badge is the server's answer** | `NOT CONFIGURED` unless the server says the bridge is enabled *and* connected | **done** |
| P9.6 | The server's note is repeated **verbatim** | the note is the honest part of the answer and the phone must not paraphrase it into something more cheerful | **done** |
| P9.7 | **A bad answer is a failure** | the sheet shows the failure instead of an unconfigured bridge. It never shows "nothing is bridged" because the server answered something else | **done** |
| P9.8 | Suite | `mobile/__tests__/federationStatus.test.tsx` (17 checks) — the service's contract, the sheet's rendering and the header's wiring | **done** |
| P9.9 | Gates | mobile **628/628 across 61 suites**, `npx tsc --noEmit -p mobile` exit 0, the route-contract guard **17/17** (the phone's feature services grew to **72** scanned endpoints). The backend, the client and the Playwright agent gate were **not** re-run: no file under `backend/src` or `client/` changed in this wave, and the agent gate's last green run is Phase 7's **73/73** | **done** |

**Driven on the real phone:** the bridge button was tapped in a group and the sheet rendered the badge,
the server's note, the three "Not configured" fields, "0 events", "Never" and the planned protocols.

**Still open:** the bridge itself — no Matrix homeserver, no XMPP gateway and no protocol adapter exist,
so nothing is bridged, and the phone says so. `relayToMatrix` remains a seam that returns
`{ success: false, reason: ... }`.

---

## Phase 10 — The dashboard showed a ciphertext blob — 2026-12-04

Found **on the phone**: the channel dashboard showed a group's or channel's creation greeting as a raw
`[ENCRYPTED:base64]` string. A **system notice** has no peer session to be sealed to, so the server
stores it through the legacy path — and the legacy path puts the encoded text in the **plaintext**
`content_text` column. The analytics service read that column verbatim.

| ID | Item | Detail | Status |
|---|---|---|---|
| P10.1 | The decoder | `SignalProtocolService.decodeLegacyPlaceholder(payload)` returns the text behind a legacy placeholder (or `null`), sitting next to the existing `isLegacyPlaceholder` check so the two can never disagree | **done** |
| P10.2 | The dashboard | `ChannelAnalyticsService.previewOf` decodes it, falls back to `'[Encrypted message]'` for an undecodable placeholder, and never shows the blob. Both clients benefit — it is the same backend data | **done** |
| P10.3 | Checks | `backend/src/test/analytics_truth.test.ts` grew from 17 to **19** — "a greeting stored as the legacy placeholder is previewed as its text" and "the dashboard never renders a raw `[ENCRYPTED:…]` placeholder" | **done** |
| P10.4 | Gates | backend **385/385** across fourteen suites (**409** with the OTP suite) and `npm --prefix backend run build` exit 0. The browser and the Playwright agent gate were **not** re-run: no file under `client/` changed, and the agent gate's last green run is Phase 7's **73/73** | **done** |

**Verified on the phone:** the dashboard was reopened in the same channel after the fix and the greeting
reads as its text.

---

## Phase 11 — History transfer between devices — 2026-12-05

The capability matrix listed the history transfer as **partial in the browser and absent on the phone**,
and named four independent breaks that made the flow impossible. This phase closes all four, on both
clients and on the server. The server stays a **relay and a challenge authority** — it never holds a key
that can open a batch.

| ID | Item | Detail | Status |
|---|---|---|---|
| P11.1 | The server keeps the envelope | `history_transfer_batches.envelope` is a **BLOB** and the byte route reads it back. A BLOB read through `node:sqlite` is a `Uint8Array`, and `Uint8Array.toString('base64')` returns a comma-separated byte list — every challenge signature was verified over the wrong bytes, so every BLOB → base64 conversion now goes through `Buffer.from(...)` | **done** |
| P11.2 | The source owns its ephemeral key | `POST /history-transfer/initiate` takes the **client's** `sourceEphemeralPubKey`; the server never generates a key pair it keeps a half of. `POST /history-transfer/sign` carries the source's Ed25519 signature over the **server's** challenge, and the destination verifies it **locally** against the identity key the directory publishes for that device (`GET /keys/identity/:userId/:deviceId`, the non-consuming read) — the pasted blob is only a hint | **done** |
| P11.3 | One key agreement, two authentications | `shared = X25519(my_ephemeral_private, peer_ephemeral_public)`, `transfer = HKDF-SHA256(salt = transfer_id, IKM = shared, info = "history-transfer-v1", 64 bytes)` — the first 32 bytes are the AES-256-GCM key, the last 32 the authentication key. The **identity keys are not part of the agreement** (an Ed25519 key cannot do X25519); they authenticate it. The X25519 scalar is **clamped** per RFC 7748 in both clients — libsignal's curve does not clamp during ECDHE | **done** |
| P11.4 | The batches are sealed | AES-256-GCM, `IV ‖ ciphertext ‖ tag`, AAD `transferId:batchSeq`, 100 messages per batch. `total_batches` travels **inside** the encrypted plaintext | **done** |
| P11.5 | The export policy is real | the actual chat list decides what is included (`DIRECT` is a direct chat, everything else is a group) and the date range filters on the message timestamp. A body that could not be opened is **left out and counted** | **done** |
| P11.6 | A closed transfer refuses another batch | the authorization stays `approved` after the transfer closes (the pairing was granted and the record says so), so the **session** is what refuses the late batch (`TRANSFER_006`) — it used to reset the batch's status to `pending` and leave the source waiting for an acknowledgement nobody was going to give. The completion is idempotent for both participants | **done** |
| P11.7 | The browser | `client/src/services/historyTransferCrypto.ts` (new), the transfer block in `client/src/services/e2ee.ts`, the rewritten `client/src/components/HistoryTransferModal.tsx`, the REST wrappers in `client/src/services/api.ts` — and the **dead** second implementation in `client/src/services/signalClient.ts` removed | **done** |
| P11.8 | The phone | `mobile/src/services/historyTransferCrypto.ts` (byte-compatible with the browser's), `mobile/src/services/historyTransfer.service.ts`, `mobile/src/components/HistoryTransferSheet.tsx`, the settings-screen entry point (`open-history-transfer`), the local transfer record in `mobile/src/services/offlineStorage.ts` | **done** |
| P11.9 | Honest UI | both clients **paste a code** instead of pretending to scan a device (there is no QR scanner in this build) and both show a **fingerprint** — ten groups of five digits over `transferId:challenge` — so the two devices can be compared out of band. The server's refusal is shown verbatim | **done** |
| P11.10 | Suites | `backend/src/test/history_transfer.test.ts` (64 checks, wired into the default chain as `test:history-transfer`), `client/tests/historyTransferCrypto.test.ts` (21), `client/tests/historyTransferFlow.test.ts` (17), `mobile/__tests__/historyTransfer.test.ts` (65), `mobile/__tests__/historyTransferSheet.test.tsx` (16) | **done** |
| P11.11 | Gates | backend **449/449 across fifteen suites** (473 with OTP), mobile **709/709 across 63 suites**, client vitest **76/76 across 10 files**, the route-contract guard **17/17** (the browser grew to **87** scanned endpoints, the phone's feature services to **83**), all three typechecks and the backend build exit 0, and the Playwright agent gate **73/73 — 0 failed, 0 flaky** against a fresh database (the browser changed, so the gate was re-run) *(those were that wave's figures; the current gates are backend **782/782 across 20 suites** (806 with OTP), mobile **793/793 across 71 suites**, client vitest **100/100 across 12 files** and the route-contract guard **17/17** — see Phase 18)* | **done** |
| P11.12 | A live end-to-end run | a temporary probe drove the **browser's own crypto module** against the **running backend** — the join the unit suites cannot make, because the backend suite drives the server's half and the browser suites drive the client against a stand-in. Two real devices with real libsignal Ed25519 identity keys: **27 checks, all green**. The probe was deleted before the commit | **done** |
| P11.13 | The "1 posts" grammar | the channel dashboard said "1 posts". Fixed in **both** clients (`client/src/components/ChannelAdminDashboardModal.tsx`, `mobile/src/components/ChannelAnalyticsSheet.tsx`) — the browser edit is why the agent gate was re-run for this wave | **done** |
| P11.14 | Driven on a real phone | the second device, a **V2146** (`adb -s 1378543485000NN`, Expo Go SDK 57), signed in as Alice (device 56), with the backend and Metro reversed over adb. **Three runs:** the phone as the **source** (`e9242261-…` → 35 messages in one batch, `completed`, `109 messages could not be opened … and were left out`), the phone as the **destination** against another account (`00527b40-…` → batch `acknowledged`, session `completed`) and the **same-account** run (`63feda76-…`) that proved the **visibility** of a recovered body — after an app restart the chat-list row and the message bubble both read `TRANSFERRED BODY — recovered on this device by the history transfer (same-account run)`, and the server row is ciphertext only, so the body came from the **local cache** | **done** |
| P11.15 | Three defects the device run found | (1) the phone crashed with "Bundle Splitting — Metro disconnected" — the transfer crypto reached libsignal through an **async** `import()`, and now uses a **synchronous** `require` inside `getSignalCrypto()`, after `await loadLibsignal()`; (2) the imported body was written and then **silently dropped** — the cache refuses a write to a chat read before the last sign-out, so `importHistoryMessages` calls `markChatRead` for every imported chat first; (3) the imported body was **invisible** even when it was cached — the chat list and an open conversation are server-driven, so `HistoryTransferSummary` carries `importedChatIds`, the sheet takes an optional `onImported`, and the settings screen reloads the list and the open conversation | **done** |

**Still open:** the **pairing step is manual by design** — there is no QR scanner in this build, and the
phone's clipboard buttons cannot be exercised over adb (`expo-clipboard` is unsupported on that device),
so the code is moved into the field with `fill`. The phone's **settings screen had no back control**, so
the Android back gesture left the app — **that is fixed in Phase 13**.

---

## Phase 12 — The phone gets file attachments — 2026-12-05

`docs/CAPABILITY_MATRIX.md` called the phone's file attachments **absent**, and the phone's send path
said so out loud: *"File attachments are unavailable: expo-document-picker is not installed"*. The
attach menu did not even offer the entry — the phone could not attach anything at all, while the
browser had sent `FILE` messages for months.

| ID | Item | Detail | Status |
|---|---|---|---|
| P12.1 | The dependency | `expo-document-picker` ~57.0.3 (the version the SDK 57 docs recommend), installed with `npx expo install` so the package and the lockfile agree, plus `expo-asset` ~57.0.22 as a **direct** dependency — the picker hands back an asset, and the config plugin in `mobile/app.json` keeps the asset module in the native build | **done** |
| P12.2 | The picker | `getDocumentAsync({ type: '*/*', copyToCacheDirectory: false, multiple: false })`. The **cache copy is deliberately not requested**: the Android picker answers with a `content://` URI, and a cache copy of a document URI is what makes the unified `File` reader refuse it on some providers. The asset is read through the URI the picker returned | **done** |
| P12.3 | The read | `new File(asset.uri).base64()` — the SDK 54+ `expo-file-system` `File` class, not the legacy `readAsStringAsync` (the legacy reader rejects a `content://` URI outright) | **done** |
| P12.4 | A cancelled pick is a quiet no-op | `pick()` answers `null`, nothing is uploaded, nothing is sent and nothing appears in the conversation. The user changed their mind; the app must not shout at them for it | **done** |
| P12.5 | The server's limits, before the upload | too big / a type the server does not accept / empty are refused **in the server's own words**, so a file the server will not take never travels over the network. The list is a **copy** of `backend/src/services/media.service.ts`, and the phone's suite checks that copy against the backend's source | **done** |
| P12.6 | The upload happens before the optimistic message | a refused upload leaves **no bubble** — the user is told why and the conversation does not carry a message that was never sent | **done** |
| P12.7 | The body is empty | an attachment has no text body to seal. The phone has no caption, so it sends nothing — a plaintext body in a conversation that is supposed to be encrypted would be exactly the leak the seal exists to prevent. The file's name and size travel in `media_metadata`, which is where the browser puts them | **done** |
| P12.8 | The attach menu's rule is unchanged | an entry appears only when the app can carry it out. The "File" entry needs `onSendFile`; the conversation screen passes one now, and without one the entry is not shown rather than shown and then failed | **done** |
| P12.9 | Suite | `mobile/__tests__/fileAttachments.test.tsx` (**21** checks — 18 when it landed, 21 after the picker mechanics changed): the picker, the limits, the upload, the message, and the three conversation-level rules | **done** |
| P12.10 | Jest's discovery was fixed on the way | the suite's `testMatch` was anchored at `<rootDir>`, and Jest expands it with the checkout's own path — under a dot-directory (`~/.local/share/…`) the expansion asks for a literal backslash before the dot and matches **nothing** ("No tests found"). `mobile/jest.config.js` now matches `**/__tests__/**/*.test.ts?(x)`, which is location-independent | **done** |
| P12.11 | Gates | mobile **727/727 across 64 suites** (was 709/63), `npx tsc --noEmit -p mobile` exit 0, the route-contract guard **17/17** (the phone's feature services grew from **83** to **84** scanned endpoints — the new `/media/upload` call). The backend and the browser were **not** re-run: no file under `backend/src` or `client/` changed | **done** |
| P12.12 | Driven on a real phone | a vivo I2202 (`adb -s 10BCA20PL6000EG`, Expo Go SDK 57): the native picker dialog was opened and a real `content://` document was picked, uploaded and sent. The bubble read `📄 attachment-smoke-test.txt, 187 B` and the backend row carried `type = FILE`, a `media_url` under `/uploads/` and `media_metadata {"file_name":"attachment-smoke-test.txt","mime_type":"text/plain","size":187}` | **done** |

**Still open:** the **media itself travels unencrypted** — the file is on the server's local disk, not
in the ciphertext, in the phone and in the browser alike (no S3/CDN yet). The phone has **no caption**
on an attachment, so it cannot do the browser's file-with-caption flow.

---

## Phase 13 — The device pass on the phone — 2026-12-05

Driving the real app on the phone found **five** defects the suites could not see. Each one was closed
in the **product** and each one was driven on the hardware.

| ID | Item | Detail | Status |
|---|---|---|---|
| P13.1 | **A failed load is not an empty list** | the phone answered a server it could not reach with *"No chats yet"* and *"No messages yet"* — two false claims about the user's data. `mobile/src/services/api.ts` raises a **typed** transport failure (`code = NETWORK_ERROR_CODE` = `'NETWORK_UNREACHABLE'`, `status === undefined`); `isTransportFailure` matches **that code only**. The body is serialized **before** the fetch, so a body that cannot be serialized is not reported as "could not reach the server". The chat list keeps its conversations and shows *"Connection lost — this list may be out of date."* with a **Retry**; the conversation keeps its messages and says the history may be out of date. `describeLoadFailure(err)` → `{ message, offline }`; `mobile/src/components/LoadFailureNotice.tsx` renders the notice | **done** |
| P13.2 | **The server says why it has no suggestions** | the quick-reply bar said *"No suggestions — the server cannot read this conversation"* whenever there was nothing to suggest — including when the conversation was readable and the last message was simply the caller's own. `GET /ai/smart-replies/:chatId` now answers `{ replies, reason }` with `reason ∈ 'available' \| 'no_messages' \| 'unreadable' \| 'no_human_message' \| 'own_message'`, and **both clients render the caption from the server's reason**. A legacy bare array is tolerated (`reason = 'unknown'` → a neutral caption, never a false claim) | **done** |
| P13.3 | **The capability notices have entry points** | calls and push were advertised as unavailable in a settings list nobody could reach. The call button is now in the **direct-chat header** (`open-call-notice`) and the push notice is a **settings row**; the chat-settings sheet states the push limitation next to the mute switch (the mute is still saved — the phone just does not promise to silence a notification it never had) | **done** |
| P13.4 | **The settings screen is not a dead end** | the Android back gesture **left the app** from the chat screen and from the settings screen. `SettingsScreen` takes an optional `onBack` and renders `testID="settings-back"` ("Back to chats") — without an `onBack` there is no back control, and the prop is what makes the control honest. `AppNavigator` registers a `BackHandler` `hardwareBackPress` listener: it returns to the chat list from any nested screen and returns `false` at the root, so the platform still closes the app at the top | **done** |
| P13.5 | **The conversation keeps its place** | loading an older page threw the reader to the **newest** message — the FlatList scrolled to the end on every content change, and the "Load older messages" header disappearing at the oldest page had the same effect. The policy is a **pure function** in `mobile/src/services/conversationScroll.ts` (`isFollowing`, `decideScroll`, `FOLLOW_THRESHOLD_PX = 80`): an older page prepended → the viewport is put back where it was (`anchor.offset + grew`, the *net* content change, so the disappearing header is accounted for); the reader is following → `scrollToEnd`; the reader is reading the history → the offset is shifted by the content delta. The browser was left alone — its `MessageArea` already anchors | **done** |
| P13.6 | **A cross-platform bug in the schema guard** | the schema-consistency guard compared `backend/src/db/schema.sql` with the migrations **line by line**, and a CRLF checkout produced four false failures — the guard read `\r` as part of every line. `normalize()` now strips `\r` first. **A test that fails on Windows and passes on Linux is a broken test, not a broken schema** | **done** |
| P13.7 | Suites | `mobile/__tests__/loadFailure.test.tsx` (13 checks), `mobile/__tests__/capabilityEntryPoints.test.tsx` (11), `mobile/__tests__/navigationBack.test.tsx` (6), `mobile/__tests__/conversationScroll.test.ts` (9) and `client/tests/aiSmartReplies.test.tsx` (4). The backend's `ai_contract.test.ts` grew from 89 to **96** checks, the phone's `aiSurface.test.tsx` from 30 to **31**, and the phone's `fileAttachments.test.tsx` from 18 to **21** | **done** |
| P13.8 | Gates | backend **456/456** across the fifteen suites of the default chain (480 with OTP) and `npm --prefix backend run build` exit 0 · mobile **770/770 across 68 suites** and `npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80 across 11 files** and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** | **done** |
| P13.9 | Driven on a real phone | a vivo I2202 (`adb -s 10BCA20PL6000EG`, Expo Go SDK 57): with the adb tunnel removed the phone showed `chats-load-failure`, 📡, **"Connection lost"**, *"Could not reach the server — check the connection and try again."* and a **Retry** — and **no** "No chats yet"; restoring the tunnel brought the conversations back. The AI bar read **"No suggestions — the last message is yours."** The call notice and the push notice were both opened and closed. "← Back to chats" returned to the chat list, and the Android back gesture from the conversation screen returned to the chat list instead of killing the app | **done** |

**Still open:** the **scroll prepend itself was not driven on the device** — the phone dropped off USB
before that pass could be run. The policy is covered by the suite; the physical scroll is not. The
**browser's Playwright gate was not re-run** for this wave (the browser changed only in the AI caption
contract, which the browser's own vitest covers); its last green run is the history-transfer wave's
**73/73**. *(Re-run it before the next release.)*

---

## Phase 14 — The phone never loses a message without a word — 2026-12-06

The phone's send path dropped a message on the floor **silently**. The socket answered a frame it
could not deliver with a `console.warn` and carried on: the optimistic bubble was added, the frame
went nowhere, and the bubble sat there claiming a delivery that never happened. The browser had two
answers to this — a queued outbox, and a `FAILED` bubble after ten seconds without an
acknowledgement — and the phone had none.

| ID | Item | Detail | Status |
|---|---|---|---|
| P14.1 | **The transport tells the truth** | `mobile/src/services/ws.ts` — `send()` returns a `boolean` (did the frame leave the device?) and the service exposes `connected`. A send made while the socket is closed is **refused before the body is sealed**: the composer keeps the text, `SET_SEND_ERROR` carries the reason (`OFFLINE_SEND_ERROR`), and nothing is sealed for a message that cannot go out | **done** |
| P14.2 | **A bubble that claims to be sent is a lie** | a frame that fails to leave **takes its bubble back** (`REMOVE_MESSAGE`) and the reason is shown (`DROPPED_SEND_ERROR`); a send that leaves but is never acknowledged is marked `isSending: false, status: 'FAILED'` after **ten seconds** (`ACK_TIMEOUT_MS`, browser parity). The server's `chat:message_ack` clears the timer | **done** |
| P14.3 | **The refusals have their own slot** | `state.sendError` is separate from `state.e2eeError`, so a **background** encryption failure can no longer overwrite the user's own refusal. The banner is `send-error-banner`; the encryption banner is `e2ee-error-banner`. A send to a conversation that is **not loaded** is refused with a reason instead of in silence | **done** |
| P14.4 | **The server notices a dead connection** | `backend/src/ws/gateway.ts` pings every socket every 30 s (`HEARTBEAT_INTERVAL_MS`) and **terminates** the ones that do not answer: a half-open connection (a lift, a dropped network) used to stay "open" on both sides for ever, so a send was handed to a socket that went nowhere. The interval is `unref`'d and cleared on close; `setupWebSocketGateway(server, { heartbeatIntervalMs })` takes an options argument so the regression suite can drive it in milliseconds — the production default is untouched | **done** |
| P14.5 | **The Signal library is never a second bundle chunk** | `mobile/src/services/crypto.ts` loads libsignal with a **synchronous** `require`; the two remaining dynamic `import()`s in `mobile/src/services/e2ee.ts` now go through the same `loadLibsignal()`. A dynamic `import()` asks Metro for a second chunk, and a chunk the phone cannot fetch makes the Expo Go development runtime try to reload — where `DevSettings` is undefined, and the phone dies with *"Cannot read property 'reload' of undefined"*. `mobile/__tests__/libsignalBundle.test.ts` now fails the build if anyone writes one again | **done** |
| P14.6 | **A human sentence in the banner** | the key-publication failure showed the raw JavaScript error to the user. It now reads *"Encryption keys could not be published — this device may not be able to encrypt messages. Try again."*; the raw exception goes to `console.warn` only | **done** |
| P14.7 | Suites | `mobile/__tests__/offlineSend.test.tsx` (9 checks — the transport contract of the real `WebSocketService`, the refused send, the removed bubble, the unreadable conversation, the background failure that must not overwrite the refusal, the ten-second acknowledgement deadline and the acknowledged message), `mobile/__tests__/sendErrorBanner.test.tsx` (4), `mobile/__tests__/libsignalBundle.test.ts` (3) and the backend's `backend/src/test/ws_heartbeat.test.ts` (6, wired into the default chain as `test:ws-heartbeat`) | **done** |
| P14.8 | Gates | backend **462/462** across the sixteen suites of the default chain (486 with OTP) and `npm --prefix backend run build` exit 0 · mobile **786/786** across 71 suites and `npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** | **done** |
| P14.9 | Driven on a real phone | a vivo I2202 (`adb -s 10BCA20PL6000EG`, Expo Go SDK 57): with the backend stopped, the send is refused — the banner reads *"Message not sent: you are offline. Check the connection and try again."*, the composer keeps the text and **no bubble appears**. Three defects came out of the run and are fixed: the Metro chunk split, the raw exception in the banner and the shared error slot | **done** |

**Still open:** the **scroll prepend itself is still not driven on the device** — the policy is
covered by the suite, the physical scroll is not. *(Closed by Phase 15 on 2026-12-07: the physical
scroll was driven on the hardware — 50 → 50 → 28 rows, `has_more` true → true → false, and the
reader stayed on the message under their eyes.)* The **browser's Playwright gate was not re-run**
for this wave (no file under `client/` changed); its last green run is the history-transfer wave's
**73/73**. *(Re-run it before the next release.)*

---

## Phase 15 — the voice note the server refused (2026-12-07)

The final sweep of the operator checklist on the phone found **one product defect and one false
alarm**. The defect was the **server's**: the phone records `audio/mp4` (the `.m4a` container Expo's
recorder produces) and the server's `ALLOWED_MIME_TYPES` did not list it, so every voice note was
refused with *"File type not allowed: audio/mp4"*. **The browser never surfaced it, because the
browser records `audio/webm`**, which the server did accept — the same bug, one client away, and a
green browser suite said nothing about it.

| ID | Item | Detail | Status |
|---|---|---|---|
| P15.1 | **The server accepts the phone's voice notes** | `backend/src/services/media.service.ts` now allows `audio/mp4` and `audio/x-m4a` and maps them to the `.m4a` extension | **done** |
| P15.2 | **The allow-list is not a free pass** | `looksLikeMp4Audio` scans the first 64 bytes in 4-byte steps for an ISO box (`ftyp` / `moov` / `mdat`); a renamed text file is refused | **done** |
| P15.3 | **The phone's copy follows the server** | `mobile/src/services/documentPicker.service.ts` was widened to match (plus `m4a: 'audio/mp4'` in its extension map) and `mobile/__tests__/fileAttachments.test.tsx` keeps the copy in lockstep with the backend's source | **done** |
| P15.4 | **A contract test keeps the two together** | `mobile/__tests__/voiceNoteService.test.ts` reads `backend/src/services/media.service.ts` and asserts that the type the phone **records** is a type the server **accepts** — the phone can no longer drift away without failing its own suite | **done** |
| P15.5 | **The "wrong duration" was a false alarm** | the recorder reported 23.688 s for a recording the operator believed was ~12 s long; the uploaded file's own `mvhd` box reads `timescale=10000 duration=236379 → 23.638 s`. The metadata was right to within one 100 ms poll tick. **No code was changed** — the file was read, not assumed | **done** |
| P15.6 | **The schedule composer's example was in the past** | the "Send at" field offered a fixed date, so the day after it was written the example itself was invalid. The example is now **relative**: the new exported helper `exampleWhenText(now)` computes tomorrow 09:00 local and drives **both** the placeholder and the invalid-date reason | **done** |
| P15.7 | Suites | the backend's `backend/src/test/media_voice_note.test.ts` (14 checks) drives the **real upload route** — wired into the default chain as `npm run test:media`, so the chain is **17 suites**; the phone gained the voice-note MIME contract (+1) and the schedule composer's relative example (+1) | **done** |
| P15.8 | Gates | backend **476/476** across the **17** suites of the default chain (500 with OTP) and `npm --prefix backend run build` exit 0 · mobile **788/788** across 71 suites and `npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** | **done** |
| P15.9 | Driven on a real phone | a vivo I2202 (`adb -s 10BCA20PL6000EG`, Expo Go SDK 57): the voice note was recorded, stopped, uploaded and sent (`msg_a3919b4cdd8e4e97`, `type = VOICE`, `mime_type audio/mp4`, 386 577 bytes) and the bubble renders as "0:24" with a `▶` play affordance. The same sweep drove the rest of the checklist on hardware: **history paging and the scroll anchor** (50 → 50 → 28 rows, `has_more` true → true → false, scrolled from 5:30 PM back to the first message at 8:38 AM **without a jump to the newest**), the action menu, reactions, threads, conversation search, a poll created **and** voted, group administration with a **ban**, blocking and unblocking, the schedule composer (preset → pending row → cancel), edit/forward/translate/pin/delete, a photo sent through the native picker and the "Ask Aether AI" trigger | **done** |

**Still open:** the **browser's Playwright gate was not re-run** for this wave (no file under
`client/` changed); its last green run is the history-transfer wave's **73/73**. *(Re-run it before
the next release.)*

---

## Phase 16 — the paid providers were optional all along (2026-12-07)

The platform was documented as if four things needed a paid service: an **SMS gateway**, a **push
provider**, **object storage** and a **TURN server**. Three of the four were never paid at all and
the fourth has a free path. The wave replaces the framing with the code — no behaviour was weakened
and no assertion was relaxed.

| ID | Item | Detail | Status |
|---|---|---|---|
| P16.1 | **The code can go by email — the free default** | `EMAIL_PROVIDER=smtp` sends it with a **hand-written SMTP client** on `node:net` / `node:tls` (EHLO, STARTTLS, AUTH LOGIN, MAIL FROM, RCPT TO, DATA with dot-stuffing, QUIT) — no gateway, no per-message bill. `backend/src/services/email.service.ts`; `console` outside production | **done** |
| P16.2 | **One field, two channels** | the clients send an **`identifier`** — an address with an `@` goes by email, a number by SMS. `backend/src/services/identifier.service.ts` classifies it, the answer carries the **`channel`**, and the legacy `phoneNumber` field still works | **done** |
| P16.3 | **The email account lives in the schema** | `users.phone_number` is nullable and `users.email TEXT UNIQUE` exists. `node:sqlite` enforces foreign keys, so `ensureUserEmailSupport()` rebuilds the table in a transaction with the keys off, copies the rows **generically** (`PRAGMA table_info`) and runs `PRAGMA foreign_key_check` before the keys go back on. Proven on a `VACUUM INTO` snapshot of the live database: **users 20→20, chats 70→70, messages 310→310, 0 FK violations** | **done** |
| P16.4 | **A code that was never sent could sign someone in** | `OTPService.sendOTP` built the SMS provider **outside** its try/catch, so `SMS_PROVIDER=none` left a **usable stored code and a resend cooldown**. The provider is now built inside the try and a failure deletes both | **done** |
| P16.5 | **Push was never paid** | the implementation is **VAPID Web Push** — free by definition. There is no FCM/APNs credential in the loop; the *mobile* blocker is a custom build, not a fee | **done** (the framing was wrong) |
| P16.6 | **Media on local disk is the free default** | `MEDIA_BACKEND=s3` points the uploads at any S3-compatible store (**MinIO**, **Cloudflare R2** free tier) through a hand-written **SigV4** client (`backend/src/services/media-storage.service.ts`); the authorisation rules did not change. There is still no CDN | **done** |
| P16.7 | **TURN was free too** | the **bundled coturn** is the default and the server already mints real HMAC-SHA1 credentials with the shared secret. `METERED_API_KEY` is **optional** | **done** (the framing was wrong) |
| P16.8 | **Suites** | the backend's `backend/src/test/free_providers.test.ts` (84 checks) — wired into the default chain as `npm run test:free-providers`, so the chain is **18 suites**; the phone's `mobile/__tests__/otpLogin.test.tsx` grew 14 → 19 checks | **done** |
| P16.9 | Gates | backend **560/560** across the **18** suites of the default chain (584 with OTP) and `npm --prefix backend run build` exit 0 · mobile **793/793** across 71 suites and `npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** · `npm run verify:deploy` **46 file-level checks + 4 production-seed scenarios, 0 failed** | **done** |

**Still open, and reported as open:** no real mailbox has received a code (the SMTP client was
exercised against an in-process mail server), no handset has received an SMS, no live S3 bucket has
been used (the S3 backend was exercised against an in-process stub), the **Docker image has never
been built** (Docker is not installed here), the **browser's Playwright gate was not re-run** for
this wave (the browser changed only in the OTP surface) — its last green run is the **73/73** of
2026-12-07 *(re-run it before the next release)* — and the phone's code sign-in was **not driven on
the real phone**.

---

## Phase 17 — the browser chat list is paged (2026-12-08)

The browser client loaded **every** conversation an account had — `ApiService.getChats` paged through
the whole list and the client rendered all of it. The symptom was measurable: the Playwright stress
test *"long-running conversation persistence"* **timed out** against a long-lived development
database with ~380 extra groups for one user, and passed in 17 s against a fresh one. A production
account with hundreds of conversations felt the same.

| ID | Item | Detail | Status |
|---|---|---|---|
| P17.1 | **The list is paged** | `GET /chats?limit&cursor&filter` — the cursor is an opaque `updated_at\|id` pair (base64url). `chats.updated_at` has second resolution, so the id is the tie-break; a timestamp-only cursor would skip or repeat rows in a burst. A cursor is handed out **only when there is a next page** (both the keyset and the legacy-offset branches) | **done** |
| P17.2 | **The filters moved to the server** | a paged list cannot be filtered over the rows a client holds. `filter` is `all\|direct\|groups\|channels\|unread`; the unread condition mirrors the per-chat unread counter **exactly**, so the Unread tab and the account badge cannot disagree. A malformed `filter` falls back to `all` | **done** |
| P17.3 | **The search moved to the server** | `GET /chats/search?q=` — registered **before** `GET /chats/:id` (Express matches in order). An empty `q` is `{ chats: [] }`, not the whole list. An unreadable cursor is a `400 {"error":"Invalid cursor"}` | **done** |
| P17.4 | **One row shape for three readers** | the paged list, the search and the single chat all go through one `buildChatsByIds` helper in `backend/src/services/chat.service.ts` | **done** |
| P17.5 | **A conversation outside the loaded window can still be opened** | `GET /chats/:id` returns the single chat; the browser keeps the active conversation in **detached** state so it stays openable when its row is not on a loaded page. `seenChatIdsRef` distinguishes a genuinely new conversation from one merely beyond the loaded window | **done** |
| P17.6 | **The badge number is the server's** | `unread_total` on `GET /chats`; the browser keeps it live with a local delta on a realtime increment and on mark-read | **done** |
| P17.7 | **The whole-list readers still get a whole list** | the forward picker fetches it itself on mount (`client/src/components/ForwardMessageModal.tsx`) and the history-transfer export needs the same thing (`client/src/services/e2ee.ts`) — the new paged API is **additive** | **done** |
| P17.8 | **Suites** | `backend/src/test/chat_list_paging.test.ts` (50 checks) — wired into the default chain as `npm run test:chat-list`, so the chain is **19 suites** — and `client/tests/chatListPaging.test.tsx` (20 checks) | **done** |
| P17.9 | **Measured, not assumed** | a throwaway script seeded a temporary database with **401 conversations** for Alice, booted the compiled backend in production mode, served the built client through `scripts/serve-production-build.mjs` and ran the exact stress test that used to time out: **passed in 37.5 s**. The script was deleted after the run | **done** |
| P17.10 | Gates | backend **610/610** across the **19** suites of the default chain (634 with OTP) and `npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files, `npx tsc --noEmit -p client` exit 0 and `npm --prefix client run build` exit 0 · the route-contract guard **17/17** · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (13.2 min, `npm run test:agents:prod`, `--retries=1`, **no retry consumed**). The mobile suite was **not** re-run: no file under `mobile/` changed in this wave, and its last green run is **793/793 across 71 suites** | **done** |

**Still open, and reported as open:** the phone's chat list is **not** paged — it uses the legacy
`offset` path, which the backend left unchanged.

---

## Phase 18 — every request body is described once (2026-12-09)

Every route that read a request body checked it with its own ad-hoc `if (!field)` — one per route,
each with its own wording, and **none** of them checking a type. A number where a string was
expected reached the service, and a service that called `.trim()` on it answered with an internal
error message (`params.phoneNumber.trim is not a function`) instead of a refusal.

| ID | Item | Detail | Status |
|---|---|---|---|
| P18.1 | **One description per body** | `backend/src/http/bodySchemas.ts` holds a schema for each of the **41** bodies the server accepts — the kind of a field, whether it is required, its bounds and its length limits | **done** |
| P18.2 | **One reader** | `backend/src/http/validation.ts` — `validateBody(schema, body)` answers `{ok:true, body}` or `{ok:false, error, code, field}`; `readBody(res, schema, raw)` is what the routes use and it answers the refusal itself — `400` with `{error}`, plus `{code}` **only when the schema carries one**. All **41** `req.body` reads in `backend/src/http/routes.ts` go through `readBody` | **done** |
| P18.3 | **The wording is a contract** | a missing value keeps the route's **exact** wording and its **exact** code (`VALIDATION_00x`, `TRANSFER_00x`, `KEYS_00x`, `DEVICE_00x`, `CHAT_ADMIN_ERROR_CODES`, and the plain-worded messages like `'targetUserId is required'`). A **wrong type** gets a precise wording of its own (`phoneNumber must be a string`) — the old path called a value that was there "is required", or leaked an internal error message. No client branches on those message strings | **done** |
| P18.4 | **Three details keep the old behaviour** | an `allOf` group reproduces a check that looked at several fields at once, with the combined wording it used; an `alias` lets a field arrive under a legacy name (`phoneNumber` for `identifier`) without the route knowing about it; the helper works on a copy, so the request's own body is never touched | **done** |
| P18.5 | **The rules that are not about the body still come first** | a member who may not administer a chat is told that, not told about their body (403 before 400), and the same for a non-member on the disappearing timer and on the sender keys. The route-contract guard (**17/17**) is green | **done** |
| P18.6 | **One route is deliberately permissive** | `POST /ai/call-summary` fills its own gaps (`durationSeconds \|\| 120`, `callerName \|\| 'Peer'`) and never 400s on a bad body. The new suite asserts that it still answers `200` with no body at all, so the exception is stated rather than assumed | **done** |
| P18.7 | **Suites** | `backend/src/test/request_validation.test.ts` (172 checks) — wired into the default chain as `npm run test:validation`, so the chain is **20 suites** | **done** |
| P18.8 | Gates | backend **782/782** across the **20** suites of the default chain (806 with OTP) and `npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files, `npx tsc --noEmit -p client` exit 0 and `npm --prefix client run build` exit 0 · the route-contract guard **17/17** · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (11.0 min, `npm run test:agents:prod`, `--retries=1`, **no retry consumed** — the backend routes changed, so the gate was re-run). The mobile suite was **not** re-run: no file under `mobile/` changed in this wave, and its last green run is **793/793 across 71 suites** | **done** |

**Two accepted wording differences,** both 400s with a more accurate wording, and both from the old
truthiness check refusing a legitimate `0` for the wrong reason: `POST /keys/bundle` with
`deviceId: 0` answers `'Invalid deviceId'` (`KEYS_001`) instead of the combined `'Missing required
pre-key bundle fields'` (`KEYS_002`), and `POST /history-transfer/initiate` with `sourceDeviceId: 0`
answers `'Invalid deviceId'` (`TRANSFER_002`) instead of `TRANSFER_001`.

---

## Risk register

- **Browser freeze** — Phases 1, 2 and the shared backend paths touch code the 67/67 Playwright suite depends on.
  The suite is the gate; no assertion is ever weakened, and browser *behaviour* stays identical (only dead code,
  labels, fallbacks and backend analytics change).
- **P5.2 (forwarding)** is the riskiest mobile change: the per-destination re-seal is a client-side E2EE
  obligation. It ships with its own check and a Playwright re-run.
- **P5.14 (calls)** cannot be finished in Expo Go — it will be delivered as an honest capability gap plus a
  dev-build task, never a fake screen.
- **P5.1/P5.3…P5.11** each add mobile UI surface; the 102-check mobile suite must stay green and grow, never shrink.
- **Ordering is strict:** P0.3 → P1 → P2 → P5.1 → P5.2 → the rest of P5 → P3 → P4 → P6.
  Phases 3 and 4 are independent of Phase 5 and can be swapped in earlier if the security value is wanted first.

---

## Progress log

| Date | Item | Result | Commit |
|---|---|---|---|
| 2026-11-29 | Plan written; baseline measured; audit corrected | backend 185/185 across 10 suites, mobile 102/102, client harness red (P0.3), Playwright pending (P0.2) | — |
| 2026-11-29 | **P0** — foundations | client vitest harness fixed (8/8); `docs/CAPABILITY_MATRIX.md` written and every cited route mechanically verified; the stale "Known Issues" block in `AGENTS.md` corrected (CORE-01…CORE-10 were fixed on 2026-11-10) | `552080f`, `a194bf9`, `126081a` |
| 2026-11-29 | **P1** — dead code | nine unused `client/src/services/api.ts` methods removed, `client/src/components/CallModal.tsx` deleted, and a route-contract guard added (12 checks) that fails if a client calls a route the backend does not serve | `14eefbc` |
| 2026-11-29 | **P2** — truthfulness | backend analytics rewritten to compute real numbers (the `\|\| 128` fabrication is gone, the browser shows `—`); the browser's fake AI audit log, simulated device pairing, faked history scan, invented mesh peers and fake stories bar removed | `1a6a46e`, `12def67` |
| 2026-11-29 | **P5.3 + P5.1** — polls and search | mobile poll service, card and composer; mobile search service and screen | `e93f2c6` |
| 2026-11-29 | **P4** — E2EE gating parity | the phone now gates the send path on `E2EEService.canSeal(chat)` — the browser's rule — not the `chat.is_e2ee` column; the two clients had disagreed on the seeded direct chat | `41b9af0` |
| 2026-11-29 | **P5.5** — scheduled messages | mobile schedule service and sheets; refused inside a sealed chat (the backend queues the body in the clear) | `9900678` |
| 2026-11-29 | **P5.4** — threads | mobile thread service and view | `93a9ddf` |
| 2026-11-29 | poll quiz | `POST /polls/create` accepts and validates `correctOptionIndex`; the browser's editor index is mapped into the filtered option list (13 checks) | `e4d9c9c` |
| 2026-11-29 | **P5.2** — forwarding | mobile forward service and picker; a **fresh ciphertext per destination**, a placeholder body and a non-sealable destination are all refused | `3d0b280` |
| 2026-11-29 | **P5.6–P5.8** — chat settings | disappearing timer, clear history and mute on the phone; the server-confirmed TTL comes back from the route | `9c5af39` |
| 2026-11-29 | **P3.1** — 2FA | enrol, verify, disable, backup codes, status and the sign-in challenge, with the shell owning the session | `85a4e49` |
| 2026-11-29 | **P3.2 + P3.3** — devices and sessions | the phone lists and revokes devices and sessions; it refuses to revoke its own device | `0aeb1c1` |
| 2026-11-29 | **P5.9** — link previews | mobile link-preview service and card | `5f8e4a8` |
| 2026-11-29 | **P3.4** — blocking | mobile block and blocked-contacts sheets; the state lives in the app context | `87ef827` |
| 2026-11-29 | **P5.12 + P5.14** — push and calls honesty | real push routes and an honest "no push in this build" state; an honest "calls need a custom dev build" state | `da48bce` |
| 2026-11-29 | **P3.5** — profile editing | mobile profile service and editor sheet | `260e603` |
| 2026-11-29 | **P5.13** — group/channel administration | `ChatAdminService` plus four new routes (add / remove / re-role / leave), one rule set for groups and channels, `chat:updated` broadcast, 40 backend checks | `3ea0a2a` |
| 2026-11-29 | **P5.10** — voice notes | `expo-audio` recording and playback with the browser's upload contract | `da8c151` |
| 2026-11-29 | **P5.11** — message actions | react / edit / delete / pin with the four inbound broadcasts; an edit is refused inside a sealed chat because the frame carries plaintext | `f44d905` |
| 2026-11-29 | **P5.15** — channel creation and members | the new-chat dialog offers a channel tab; the member view reads `GET /chats/:id/members` | `46c9606` |
| 2026-11-29 | **P5 shell wiring** | `ChatScreen`, `MessageBubble`, `MessageInput`, `AppContext` and `SettingsScreen` wired to every new module | `2ef0092` |
| 2026-11-29 | blocking and the disappearing timer | a blocked conversation leaves the list and cannot be written to; the expiry is read as the backend's UTC stamp and honoured by the offline cache | `84b74ca` |
| 2026-11-29 | **P6** — verification and docs | backend **200/200** in the default chain (224 with OTP), mobile **525/525 across 52 suites**, client vitest **8/8**, Playwright **67/67** (re-run for the wave; the first run's single stress-test failure was traced to the accumulated development database and passes on a fresh one), all three typechecks exit 0; `QA_REPORT.md`, `TEST_RESULTS.md`, `AGENTS.md`, `mobile/AGENTS.md`, `README.md`, `TODO.md` and `docs/CAPABILITY_MATRIX.md` updated | — |
| 2026-12-01 | **Cloud deployment hardening** | `docker-compose.override.yml` → `docker-compose.coturn.yml` (Compose auto-loads the override name, and the old file pinned a *development* TURN secret); the demo accounts are seeded only outside production or on an explicit `SEED_DEMO_USERS=true`; the AI bot gets no password in production; `.dockerignore` excludes every `.env` at every depth; a new gate, `npm run verify:deploy` (32 file-level checks + 4 production-seed scenarios, mutation-checked) | — |
| 2026-12-01 | **Browser send path** | the peer-key wait is bounded and always settles; an aborted IndexedDB transaction rejects; the send path returns `Promise<boolean>` and the composer keeps the text on a refusal; the session restore tells a server rejection from a transport failure | — |
| 2026-12-01 | **The encrypted-message open race** | a plain message that reaches the cipher before its pre-key message is retried on a bounded schedule (200/400/800/1000/1000 ms), with the wait outside the session queue; `ensureSession` now takes its turn in that same queue. Regression tests: `mobile/__tests__/earlyPlainMessage.test.ts` and `client/tests/openRetry.test.ts` | — |
| 2026-12-01 | **Final gates** | backend **200/200** (224 with OTP), mobile **528/528 across 53 suites**, client vitest **16/16 across 4 files**, Playwright **67/67 — 0 failed, 0 flaky** and the isolated reproduction of the previously flaky test **39/39 with `--retries=0`**, all three typechecks and the backend build exit 0, `npm run verify:deploy` **32 + 4, 0 failed** | — |
| 2026-12-02 | **Browser group member administration** | the browser gets the member management the backend already had (add / promote / demote / remove / leave) — `client/src/components/GroupMembersModal.tsx`, the five API methods in `client/src/services/api.ts`, the header's *Members & Administration* button, and `chat:updated` applied to the chat list's `member_count`. The rules are the server's; the server's refusal message is shown verbatim | — |
| 2026-12-02 | **The screenshot banner stops overclaiming** | it said a screenshot had been *detected*; the browser only sees the `PrintScreen` keypress — it cannot know whether the OS took a screenshot or a recording is running, and it never tells the peer or the server. It is now a **local reminder** and says so | — |
| 2026-12-02 | **Dead-file cleanup** | `backend/src/services/channel.service.ts`, seven `*.backup` / `*.backup2` source copies, `backend/src/http/uploads_route.txt`, `dashboard/index.html.backup`, `test-image.png`, `.kilo-agent-writetest.txt` and `webhook-server.js` deleted (each one's deadness verified first); `graphify-out/`, `output/` and `gui-test-screenshots/` untracked with `git rm --cached` and left on disk | — |
| 2026-12-02 | **Final gates** | backend **200/200** (224 with OTP), mobile **528/528 across 53 suites**, client vitest **26/26 across 5 files**, Playwright **69/69 — 0 failed, 0 flaky** against a fresh database, the route-contract guard **12/12**, `npx tsc --noEmit -p client` exits 0 | — |
| 2026-12-03 | **Message history paging** | the server hands out an **opaque** cursor for the page before the one the client holds (`created_at` **and** the `rowid` tie-break — `messages.created_at` is `datetime('now')`, so it only has second resolution) and answers `{ messages, has_more, next_cursor }`; the browser and the phone fetch the older page, **prepend** it and **anchor the viewport** across the prepend. A cursor that cannot be read is a 400, not a silent fallback | `41f37ad` |
| 2026-12-03 | **The roster/removal frames** | the protocol gains `chat:removed` (`broadcastChatRemoved`), sent to the account that lost the chat, on every device it has open — the roster broadcast only reaches the members who are **still** in the chat, so the removed member was never told. Both clients drop the conversation, its messages and its paging state. The phone now applies `chat:updated` as well (member count + disappearing timer) | — |
| 2026-12-03 | **Final gates** | backend **239/239** across the twelve suites of the default chain (263 with OTP), mobile **537/537 across 55 suites**, client vitest **31/31 across 7 files**, Playwright **69/69 — 0 failed, 0 flaky** against a fresh database, the route-contract guard **12/12**, all three typechecks and the backend build exit 0. New suites: `backend/src/test/message_paging.test.ts` (19 checks), `backend/src/test/chat_removed_frame.test.ts` (20), `client/tests/historyPaging.test.tsx` (4), `client/tests/chatFrames.test.ts` (7), `mobile/__tests__/historyPaging.test.tsx` (3), `mobile/__tests__/rosterFrames.test.tsx` (6) | — |
| 2026-12-03 | **Group and channel moderation** | a **ban** is a removal with a consequence: the row in the new `chat_bans` table keeps the person out when "add people" is tried again, and lifting the ban does **not** add them back. The rules live in one place — `backend/src/services/chatAdmin.service.ts` — and the clients refuse locally only what the server would refuse anyway, showing the server's own words. The **moderator's message removal** reuses the existing `chat:delete_message` frame (both clients already sent it for their own messages); a plain member is still refused with a `FORBIDDEN` error frame, the browser rolls a refusal back and the phone shows it in a banner. The server sends `viewer_role` on every chat-list row so neither client needs a member-list round trip per chat, and a banned account is told with `chat:removed` (`reason: 'banned'`) | — |
| 2026-12-03 | **Final gates (moderation)** | backend **289/289** across the thirteen suites of the default chain (313 with OTP), mobile **546/546 across 56 suites**, client vitest **38/38 across 8 files**, Playwright **73/73 — 0 failed, 0 flaky** against a fresh database (12.1 min, `--retries=1`, no retry consumed), the route-contract guard **12/12**, all three typechecks and the backend build exit 0. New suites: `backend/src/test/chat_moderation.test.ts` (50 checks), `client/tests/moderation.test.tsx` (7), `mobile/__tests__/moderation.test.tsx` (9), `tests/agents/moderation.test.ts` (4). The mobile Jest gate was also pinned to **two workers** (`mobile/jest.config.js` → `maxWorkers: 2`): the component-render suites failed on *different* suites on *different* runs under Jest's default worker count, so the gate is now deterministic (no assertion and no timeout changed) | — |
| 2026-12-03 | **Mobile OTP sign-in** | the phone had **no phone-code screen at all**, although the backend and the browser already had `POST /auth/request-otp` / `POST /auth/verify-otp`. `mobile/src/services/otp.service.ts` + `mobile/src/screens/LoginScreen.tsx` add the Password/Phone-code modes: ask for a number, send the code, hand it in. The backend may answer with a **2FA challenge** instead of a session — the phone reuses the browser's `TwoFactorChallengeModal` and only hands a **real session** to the session store (`OtpVerificationOutcome` is `{kind:'session'|'challenge'}`; a 2xx answer with neither is a failure). The server's own refusal is shown verbatim; the development code the backend echoes outside production is an explicit hint. The contract was checked against the **real** backend (a live server on port 4455), not only against the test double | — |
| 2026-12-03 | **The route-contract guard reads the phone** | the guard scanned the browser's API service and the phone's request seam but **not** the phone's feature services — 42 phone endpoints were unchecked. It now scans `mobile/src/services` as well, and the scanner resolves a path held in a **local `const`** (a **top-level ternary** yields one candidate per branch; bindings resolve **lexically**; a **`let`/`var` is never resolved**). Unresolved calls are counted **and listed** with file:line + expression rather than ignored. Two phone call sites were rewritten so their paths are readable (`chatSettings.service.ts` `setMuted` → two literal calls; `api.ts` `getMessagePage` → a single `const` ternary) — the requests themselves are unchanged | — |
| 2026-12-03 | **Final gates (OTP + route-contract)** | backend **294/294** across the thirteen suites of the default chain (318 with OTP), mobile **560/560 across 57 suites**, client vitest **38/38 across 8 files**, the route-contract guard **17/17** (browser **84** endpoints scanned, the phone's seam **22**, the phone's feature services **64**), all three typechecks and the backend build exit 0. New suites: `mobile/__tests__/otpLogin.test.tsx` (14 checks) and three new checks in `backend/src/test/route_contract.test.ts`. The Playwright agent gate was **not** re-run — no file under `client/` changed; the last green run is the moderation wave's **73/73**, and the guard now checks **four more** browser endpoints than before | — |
| 2026-12-04 | **Phase 7 — the mobile AI surface** | the phone had **no AI surface at all**: it called no AI endpoint — no quick replies, no summary, no moderation, no translation, no semantic search, no group topics and no `@ai` trigger, although every route existed and the browser used them. `mobile/src/services/ai.service.ts` (six routes) plus `AIAssistantBar.tsx`, `AISummarySheet.tsx`, `AIModerationSheet.tsx`, `AITranslateSheet.tsx` and `AITopicBar.tsx`. The scope mirrors the browser's **UI** surface deliberately — `transcribeVoice` (canned transcripts) and `getCallSummary` (no phone calls exist) are **excluded**. A quick reply **fills** the composer instead of sending; the insertion carries a mode (`replace` for a quick reply and the `@ai` trigger, `append` for a topic tag). Moderation-on-send applies to plaintext chats only, a classifier failure is skipped so the send continues, and a `DELETE` verdict refuses the send and **keeps the text** | — |
| 2026-12-04 | **The AI stops over-claiming** | `summarizeChat` derived a summary, key points and action items for a conversation the server could not read; `generateSmartReplies` answered a chat whose last message was the user's own with a canned list; `suggestGroupTopics` fell back to a fixed `#WebRTC / #Security / #MeshRelay / #Architecture` set. All three now derive **only** from the readable text and return an honest empty answer when there is none. A **system notice is not a conversation**: a group starts with a greeting the server stores in the clear (`type: 'SYSTEM'`), it is readable, and the topics came out as `#Group #E2ee #Test #Created` — hashtags claiming the group is about its own name. The AI now asks a second question ("did a **person** write this?") before deriving anything | — |
| 2026-12-04 | **The browser's AI reader was broken; the group typing indicator was missing** | `GET /ai/smart-replies/:chatId` answers a **bare JSON array** (`res.json(replies)`) and the browser declared `{ replies: string[] }`, so the quick-reply pills **never appeared at all** — fixed, and the browser's `suggestedTopics` now starts empty instead of a hard-coded list. The browser header showed a typing indicator for a direct chat only, although the server broadcasts the typing state to every member; `ChatHeader` takes a `typingText` prop now. The agent selector `header >> text=typing` matched **any** header text containing "typing" — including the group's own name — so the group-typing check was green without an indicator ever appearing; it now points at `[data-testid="typing-indicator"]`, which is **stricter**, not weaker | — |
| 2026-12-04 | **The Android attach menu silently dropped four entries** | React Native's `Alert.alert` keeps only three buttons on Android (*"At most three buttons … Ignore rest."*) and the phone's menu has seven — the poll composer, the scheduled-message composer, the pending-scheduled list and the `@ai` trigger simply did not exist. `mobile/src/components/AttachMenuSheet.tsx` is now a real `Modal` sheet on Android (iOS keeps `ActionSheetIOS`), and the "File" entry appears **only** when a picker is wired up | — |
| 2026-12-04 | **Final gates (AI wave)** | backend **383/383** across the fourteen suites of the default chain (407 with OTP), mobile **596/596 across 59 suites**, client vitest **38/38 across 8 files**, the route-contract guard **17/17**, all three typechecks and the backend build exit 0, and the Playwright agent gate **73/73 — 0 failed, 0 flaky** against a fresh database (16.5 min, `--retries=1`, no retry consumed). The gate's **first** run of this wave was **red** (3 failures) — the topics derived from the group-creation greeting made `header >> text=E2EE` match two elements — and the fix was in the **product**, not in the test. New suites: `backend/src/test/ai_contract.test.ts` (89 checks — now **96**, see Phase 13), `mobile/__tests__/aiSurface.test.tsx` (30 checks — now **31**), `mobile/__tests__/attachMenu.test.tsx` (6 checks) | — |
| 2026-12-04 | **Phase 8 — the phone gets the channel dashboard** | the backend computed a channel's real numbers (subscribers from `chat_members`, posts and reactions from `messages` / `message_reactions`, views from the Redis `views:<id>` counters) and the browser showed them; the phone called **no** analytics route. `mobile/src/services/channelAnalytics.service.ts` + `mobile/src/components/ChannelAnalyticsSheet.tsx`, with the chat header's `open-channel-analytics` entry point offered for a **channel** only. A number the server could not compute is a **dash, not a zero**; a `2xx` answer that does not carry the numbers is a **failure** (`CHANNEL_ANALYTICS_RESPONSE_INVALID`), not an empty dashboard; the server's refusal is shown verbatim | — |
| 2026-12-04 | **Final gates (channel-dashboard wave)** | mobile **611/611 across 60 suites**, `npx tsc --noEmit -p mobile` exit 0, the route-contract guard **17/17** (the phone's feature services grew to **71** scanned endpoints). The backend, the client and the Playwright agent gate were **not** re-run — no file under `backend/src` or `client/` changed; the last green Playwright run is the AI wave's **73/73**. New suite: `mobile/__tests__/channelAnalytics.test.tsx` (15 checks) | — |
| 2026-12-04 | **The channel dashboard, driven on the phone** | a channel (*Device Test Channel*) was created **from** the phone and the dashboard was opened in it — the four figures, the empty histogram and the top posts rendered with the server's own numbers | — |
| 2026-12-04 | **Phase 9 — the phone gets the federation bridge status** | the backend reports the bridge honestly (`enabled: false`, `federationConnected: false`, `syncedEventsCount: 0`, `lastSyncTime: null` and a note saying no homeserver or gateway is configured) and the browser's `FederationBridgeModal` renders that answer; the phone called **no** federation route. `mobile/src/services/federation.service.ts` + `mobile/src/components/FederationSheet.tsx`, with the chat header's `open-federation-status` entry point offered for **group-like** chats only. A `null` reads as **"Not configured"** (never a zero), `lastSyncTime: null` reads as **"Never"**, the badge is the server's answer, the server's note is repeated **verbatim**, and a `2xx` answer that is not the promised shape is a **failure** (`FEDERATION_STATUS_RESPONSE_INVALID`), not an unconfigured bridge | — |
| 2026-12-04 | **The dashboard showed a ciphertext blob** | found **on the phone**: a group's or channel's creation greeting is stored as the legacy `[ENCRYPTED:base64]` placeholder (a system notice has no peer session to be sealed to), and the dashboard rendered that blob as the post's preview. `SignalProtocolService.decodeLegacyPlaceholder` decodes it and `ChannelAnalyticsService.previewOf` uses it, falling back to `'[Encrypted message]'` for an undecodable placeholder. Both clients benefit — it is the same backend data | — |
| 2026-12-04 | **Final gates (federation + analytics waves)** | backend **385/385** across the fourteen suites of the default chain (409 with OTP), mobile **628/628 across 61 suites**, the route-contract guard **17/17** (the phone's feature services grew to **72** scanned endpoints), `npx tsc --noEmit -p mobile` exit 0 and `npm --prefix backend run build` exit 0. The browser and the Playwright agent gate were **not** re-run — no file under `client/` changed; the last green Playwright run is the AI wave's **73/73**. New suites: `mobile/__tests__/federationStatus.test.tsx` (17 checks); `backend/src/test/analytics_truth.test.ts` grew from 17 to **19** checks | — |
| 2026-12-05 | **Phase 11 — history transfer between devices** | the flow **could not work**: the server discarded the batch envelope, the server generated the source's ephemeral key pair (so the source held no private half), the browser signed the challenge with ECDSA P-256 while the server verifies Ed25519, and the browser fed an Ed25519 identity private key into an X25519 ECDH, which WebCrypto refuses. The phone did not implement the feature at all and the export policy was a set of placeholders. Now: the server is the **challenge authority and the relay** and never holds a key that can open a batch; the two devices exchange a fresh **ephemeral X25519** pair (`HKDF-SHA256(salt = transfer_id, IKM = X25519(...), info = "history-transfer-v1", 64 bytes)`) and their **Ed25519 identity keys authenticate** the exchange (both sign the server's challenge; the destination checks the source's signature against the identity key the directory publishes for that device). The batches are **AES-256-GCM** (`IV ‖ ciphertext ‖ tag`, AAD `transferId:batchSeq`) with `total_batches` inside the encrypted plaintext; 100 messages per batch. The phone got the same cryptography, the same flow and a sheet of its own (`mobile/src/components/HistoryTransferSheet.tsx`, entered from the settings screen), and both clients **paste a code** instead of pretending to scan a device. The "1 posts" grammar was fixed in both clients | — |
| 2026-12-05 | **A live end-to-end run, not only the suites** | a temporary probe drove the **browser's own crypto module** against the **running backend** — the join the unit suites cannot make, because the backend suite drives the server's half and the browser suites drive the client against a stand-in. Two real devices with real libsignal Ed25519 identity keys, the whole protocol: **27 checks, all green**, including "the source's signature holds against the published identity key", "the two ends agree on the transfer key", "the envelope came back unchanged" and "the source cannot read a batch". The probe was deleted before the commit | — |
| 2026-12-05 | **Driven on a real phone (the second device, a V2146)** | `adb -s 1378543485000NN`, Expo Go SDK 57, signed in as Alice (device 56), with the backend and Metro reversed over adb. The phone as the **source** (`e9242261-…` → 35 messages in one batch, `completed`, `109 messages could not be opened … and were left out`), the phone as the **destination** against another account (`00527b40-…` → batch `acknowledged`, session `completed`) and the **same-account** run (`63feda76-…`) that proved the **visibility** of a recovered body — after an app restart the chat-list row and the message bubble both read `TRANSFERRED BODY — recovered on this device by the history transfer (same-account run)`, and the server row is ciphertext only, so the body came from the **local cache**. Three defects came out of it: the "Bundle Splitting — Metro disconnected" crash (an async `import()` for libsignal), the imported body being **silently dropped** by the cache (the read mark now comes first) and the imported body being **invisible** (the chat list and an open conversation are server-driven, so the import now reports the chats it wrote and the screen reloads them) | — |
| 2026-12-05 | **Final gates (history-transfer wave)** | backend **449/449** across the fifteen suites of the default chain (473 with OTP), mobile **709/709 across 63 suites**, client vitest **76/76 across 10 files**, the route-contract guard **17/17** (the browser grew to **87** scanned endpoints, the phone's feature services to **83**), all three typechecks and the backend build exit 0, and the Playwright agent gate **73/73 — 0 failed, 0 flaky** against a fresh database (11.8 min, `--retries=1`, no retry consumed). New suites: `backend/src/test/history_transfer.test.ts` (64 checks), `client/tests/historyTransferCrypto.test.ts` (21), `client/tests/historyTransferFlow.test.ts` (17), `mobile/__tests__/historyTransfer.test.ts` (65), `mobile/__tests__/historyTransferSheet.test.tsx` (16) | — |
| 2026-12-05 | **Phase 12 — the phone gets file attachments** | the capability matrix called the phone's file attachments **absent** and the phone's send path said so out loud: *"File attachments are unavailable: expo-document-picker is not installed"*. `expo-document-picker` ~57.0.3 (installed with `npx expo install`, so the package and the lockfile agree) plus `expo-asset` ~57.0.22 as a **direct** dependency; the pick asks for **no cache copy** (`copyToCacheDirectory: false` — a cache copy of a document URI is what makes the unified `File` reader refuse it on some providers) and reads through the SDK 54+ `new File(asset.uri).base64()`. A cancelled pick is a quiet no-op, a refused upload leaves **no bubble**, the server's 50 MB / type limits are applied **before** the upload in the server's own words, and the body is **empty** (an attachment has no text body to seal). Jest's discovery was fixed on the way (`testMatch` anchored at `<rootDir>` matched **nothing** under a dot-directory) | — |
| 2026-12-05 | **Driven on the phone (the I2202)** | a vivo I2202 (`adb -s 10BCA20PL6000EG`, Expo Go SDK 57): the native picker dialog was opened and a real `content://` document was picked, uploaded and sent. The bubble read `📄 attachment-smoke-test.txt, 187 B` and the backend row carried `type = FILE`, a `media_url` under `/uploads/` and `media_metadata {"file_name":"attachment-smoke-test.txt","mime_type":"text/plain","size":187}`. **The suite grew from 18 to 21 checks** when the picker mechanics changed | — |
| 2026-12-05 | **Phase 13 — the device pass on the phone** | driving the real app found **five** defects the suites could not see. (1) The phone answered a server it could not reach with *"No chats yet"* and *"No messages yet"* — two false claims; the API layer now raises a **typed** transport failure (`code = NETWORK_ERROR_CODE`, `status === undefined`), the body is serialized **before** the fetch, and a failed load never wipes the list: the phone keeps what it has and says *"Connection lost — this list may be out of date."* with a **Retry**. (2) The empty AI bar explained itself wrongly (*"the server cannot read this conversation"* when the last message was simply the caller's own) — the route now answers `{ replies, reason }` and **both clients render the caption from the server's reason**. (3) The capability notices had **no entry points** — the call button is now in the direct-chat header and the push notice is a settings row. (4) The settings screen was a **dead end** — the Android back gesture left the app; there is now a visible "Back to chats" control and a `BackHandler` listener that stays inside the app. (5) Loading an older page threw the reader to the **newest** message — the anchoring is now a pure function (`mobile/src/services/conversationScroll.ts`). Plus a cross-platform bug in the schema guard (a CRLF checkout produced four false failures) | — |
| 2026-12-05 | **Final gates (device-pass wave)** | backend **456/456** across the fifteen suites of the default chain (480 with OTP) and `npm --prefix backend run build` exit 0 · mobile **770/770 across 68 suites** and `npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80 across 11 files** and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17**. New suites: `mobile/__tests__/loadFailure.test.tsx` (13 checks), `mobile/__tests__/capabilityEntryPoints.test.tsx` (11), `mobile/__tests__/navigationBack.test.tsx` (6), `mobile/__tests__/conversationScroll.test.ts` (9) and `client/tests/aiSmartReplies.test.tsx` (4); the backend's `ai_contract.test.ts` grew from 89 to **96** checks, the phone's `aiSurface.test.tsx` from 30 to **31** and the phone's `fileAttachments.test.tsx` from 18 to **21**. The **Playwright agent gate was not re-run** for this wave — the browser changed only in the AI caption contract, which the browser's own vitest covers; its last green run is the history-transfer wave's **73/73**. *(Re-run it before the next release.)* | — |
| 2026-12-06 | **Phase 14 — the phone never loses a message without a word** | the phone's send path dropped a message on the floor **silently** — `send()` returned `void`, so the optimistic bubble sat there claiming a delivery that never happened. The socket now **says whether a frame left the device** (`send()` → `boolean`), a send made while the socket is closed is **refused before the body is sealed**, a frame that fails to leave **takes its bubble back**, a send that is never acknowledged is marked `FAILED` after ten seconds, and the refusals have **their own slot** so a background encryption failure can no longer overwrite the user's own reason. The **server** now notices a dead connection (a 30-second ping/pong heartbeat that terminates the sockets which never answer). Three defects came out of the device run and are fixed: the Metro chunk split, the raw JavaScript exception in the banner and the shared error slot | — |
| 2026-12-06 | **Final gates (silent-message-loss wave)** | backend **462/462** across the sixteen suites of the default chain (486 with OTP) and `npm --prefix backend run build` exit 0 · mobile **786/786** across 71 suites and `npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17**. New suites: `mobile/__tests__/offlineSend.test.tsx` (9 checks), `mobile/__tests__/sendErrorBanner.test.tsx` (4), `mobile/__tests__/libsignalBundle.test.ts` (3) and the backend's `backend/src/test/ws_heartbeat.test.ts` (6, wired into the default chain as `test:ws-heartbeat`). The **Playwright agent gate was not re-run** for this wave — no file under `client/` changed; its last green run is the history-transfer wave's **73/73**. *(Re-run it before the next release.)* | — |
| 2026-12-07 | **Phase 15 — the voice note the server refused** | the phone records `audio/mp4` (the `.m4a` container Expo's recorder produces) and the **server refused it** (*"File type not allowed: audio/mp4"*) — the browser never surfaced the bug because the browser records `audio/webm`. The server now accepts `audio/mp4` / `audio/x-m4a` and **verifies the bytes** (an ISO-box signature check, so a renamed file is still refused), the phone's copy of the allow-list follows it, and a contract test pins the phone's recording type to the server's list. The **reported "wrong duration" was a false alarm** — the file's own `mvhd` box reads 23.638 s, so the metadata was right and no code was changed. The **schedule composer's example date was in the past** and is now relative (`exampleWhenText(now)`) | — |
| 2026-12-07 | **Final gates (voice-note wave)** | backend **476/476** across the **17** suites of the default chain (500 with the OTP suite) and `npm --prefix backend run build` exit 0 · mobile **788/788** across 71 suites and `npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17**. New suite: the backend's `backend/src/test/media_voice_note.test.ts` (14 checks, wired into the default chain as `test:media`); the phone's `voiceNoteService.test.ts` (+1 — "records a type the server accepts") and `scheduledMessagesSheet.test.tsx` (+1 — "offers an example time that is still in the future"). The **Playwright agent gate was not re-run** for this wave — no file under `client/` changed; its last green run is the history-transfer wave's **73/73**. *(Re-run it before the next release.)* | — |
| 2026-12-07 | **Phase 16 — the paid providers were optional all along** | the platform was framed as if four things needed a paid service (an SMS gateway, a push provider, object storage, a TURN server). Three were never paid and the fourth has a free path. The **one-time code now travels by email over SMTP** with the server's own client (no gateway, no per-message bill), one **`identifier`** field carries a phone number **or** an address (the server classifies it and answers with the `channel`), the email account lives in the new nullable `users.email` column (migrated with a foreign-key-safe table rebuild — **users 20→20, chats 70→70, messages 310→310, 0 FK violations** on a `VACUUM INTO` snapshot of the live database), media lives on **local disk** by default with an **S3-compatible** backend (MinIO, Cloudflare R2 — both free tiers) when you want one, TURN is the **bundled coturn** with the managed Metered key optional, and the **Web Push** path was already free (VAPID) — the old "FCM/APNs are paid and blocking us" framing was wrong. One real defect came out of the wave: a provider that could not even be *created* (`SMS_PROVIDER=none`) left a **usable stored code and a resend cooldown** — the provider is now built inside the try/catch and a failure deletes both | — |
| 2026-12-07 | **Final gates (free-provider wave)** | backend **560/560** across the **18** suites of the default chain (584 with the OTP suite) and `npm --prefix backend run build` exit 0 · mobile **793/793** across 71 suites and `npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** · `npm run verify:deploy` **46 file-level checks + 4 production-seed scenarios, 0 failed**. New suite: the backend's `backend/src/test/free_providers.test.ts` (84 checks, wired into the default chain as `test:free-providers`); the phone's `otpLogin.test.tsx` grew 14 → 19 checks. The **Playwright agent gate was not re-run** for this wave — the browser changed only in the OTP surface; its last green run is the **73/73** of 2026-12-07. *(Re-run it before the next release.)* | — |
| 2026-12-08 | **Phase 17 — the browser chat list is paged** | the browser downloaded **every** conversation of the account and rendered them all. The symptom was measurable — the Playwright stress test *"long-running conversation persistence"* timed out against a long-lived development database with ~380 extra groups for one user, and passed in 17 s against a fresh one. The list is now loaded **one page at a time** with an **opaque keyset cursor** (`updated_at|id` — the stamp has second resolution, so the id is the tie-break; a cursor that cannot be read is a `400`, never a silent restart), the **filter and the search moved to the server** (a paged list cannot be filtered over the rows a client holds — the unread filter's SQL repeats the per-chat counter's conditions exactly, so the tab and the badge cannot disagree), a conversation outside the loaded window is **still openable** (`GET /chats/:id`, the same row shape), and the badge's number is the server's (`unread_total`). The two readers that genuinely need every chat — the history transfer and the forward picker — still get every chat. **Measured, not assumed:** with **401 conversations** on the account the stress test that used to time out now **passes in 37.5 s** | — |
| 2026-12-08 | **Final gates (browser chat-list wave)** | backend **610/610** across the **19** suites of the default chain (634 with the OTP suite) and `npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files, `npx tsc --noEmit -p client` exit 0 and `npm --prefix client run build` exit 0 · the route-contract guard **17/17**. New suites: the backend's `backend/src/test/chat_list_paging.test.ts` (50 checks, wired into the default chain as `test:chat-list`, so the chain is **19 suites**) and the browser's `client/tests/chatListPaging.test.tsx` (20 checks). The **Playwright agent gate was re-run** for this wave — the browser changed, so it was: **73/73 — 0 failed, 0 flaky**, 13.2 min, `npm run test:agents:prod`, `--retries=1` and **no retry consumed**. The mobile suite was **not** re-run: no file under `mobile/` changed in this wave, and its last green run is **793/793 across 71 suites** | — |
| 2026-12-09 | **Phase 18 — every request body is described once** | all **41** bodies the server accepts used to be checked one by one with an ad-hoc `if (!field)` — each with its own wording and **none** of them checking a type, so a number where a string was expected could reach a service and answer with an internal error message (`params.phoneNumber.trim is not a function`) instead of a refusal. Each body now has a **schema** (its kind, whether it is required, its bounds, its length limits) and **one helper** reads it. The wording is a contract, so a missing value keeps the route's **exact** wording and its **exact** code; a wrong type gets a precise refusal of its own. Three details keep the old behaviour: an `allOf` group reproduces a combined check, an `alias` accepts the legacy field name, and the request's own body is never touched. The rules that are not about the body still come first (a non-admin gets `403`, not a `400`), and `POST /ai/call-summary` is deliberately left permissive | — |
| 2026-12-09 | **Final gates (request-body validation wave)** | backend **782/782** across the **20** suites of the default chain (806 with the OTP suite) and `npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files, `npx tsc --noEmit -p client` exit 0 and `npm --prefix client run build` exit 0 · the route-contract guard **17/17**. New suite: the backend's `backend/src/test/request_validation.test.ts` (172 checks, wired into the default chain as `test:validation`, so the chain is **20 suites**). The **Playwright agent gate was re-run** for this wave — the backend routes changed, so it was: **73/73 — 0 failed, 0 flaky**, 11.0 min, `npm run test:agents:prod`, `--retries=1` and **no retry consumed**. The mobile suite was **not** re-run: no file under `mobile/` changed in this wave, and its last green run is **793/793 across 71 suites** | — |
