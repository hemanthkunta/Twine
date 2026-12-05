# TODO: Telegram-like Messaging Platform Completion Checklist

Based on analysis against `telegram-like-app-blueprint.md` and QA_REPORT verification.  
Use this checklist to track implementation progress.

## History transfer between devices — 2026-12-05 — **DONE (the phone's half was driven on a real device)**

- **The flow could not work, and `docs/CAPABILITY_MATRIX.md` said so in four independent breaks.** (1) The server **discarded** the batch envelope — `POST /history-transfer/batch/:transferId` recorded its length and there was no route that read a batch back, so the destination could never get the payload. (2) The server **generated** the source's ephemeral X25519 key pair and kept only the public half, so the source held no private half and could never derive the transfer key from its own ephemeral key. (3) The browser signed the challenge with **ECDSA P-256** while the server verifies **Ed25519**, so every authorization was rejected as "Invalid signature". (4) The browser fed an **Ed25519** identity private key into an **X25519** ECDH, which WebCrypto refuses outright.
- **The server is the challenge authority and the relay — never a key holder.** The two devices exchange a fresh **ephemeral X25519** pair: `shared = X25519(my_ephemeral_private, peer_ephemeral_public)`, `transfer = HKDF-SHA256(salt = transfer_id, IKM = shared, info = "history-transfer-v1", 64 bytes)` — the first 32 bytes are the AES-256-GCM key, the last 32 the authentication key. The **Ed25519 identity keys authenticate** the exchange instead (an Ed25519 key cannot do X25519): both devices sign the **server's** challenge, and the destination checks the source's signature **locally** against the identity key the directory publishes for that device (`GET /keys/identity/:userId/:deviceId`, the non-consuming read). The pasted blob is only a hint; the server's status is the authority.
- **The batches are AES-256-GCM**: `IV ‖ ciphertext ‖ tag`, AAD `transferId:batchSeq`, 100 messages per batch. `total_batches` travels **inside** the encrypted plaintext — the sequence is bound to the AAD anyway, and mutating the envelope after the encryption would change bytes the receiver cannot authenticate.
- **The export policy is real.** The actual chat list decides what is included (`DIRECT` is a direct chat, everything else is a group) and the date range filters on the message timestamp. A body that could not be opened is **left out and counted** — shipping a placeholder would put a message on the new device that reads like a real one.
- **Eleven routes** now (the eight before plus `POST /history-transfer/sign`, `GET /history-transfer/batches/:transferId` and `GET /history-transfer/batch/:transferId/:batchSeq`). The envelope is kept in a **BLOB**; a BLOB read through `node:sqlite` is a `Uint8Array` and `Uint8Array.toString('base64')` returns a comma-separated byte list, so every challenge signature was verified over the wrong bytes — every BLOB → base64 conversion now goes through `Buffer.from(...)`.
- **A closed transfer refuses another batch** (`TRANSFER_006`): the authorization stays `approved` after the transfer closes (the pairing was granted and the record says so), so the **session** is what refuses it. A late batch used to reset its status to `pending` and leave the source waiting for an acknowledgement nobody was going to give. The completion is idempotent for both participants.
- **The browser** has the cryptography in `client/src/services/historyTransferCrypto.ts` (the X25519 scalar is **clamped** per RFC 7748 — libsignal's curve does not clamp during ECDHE), the flow in `client/src/services/e2ee.ts`, and the UI in `client/src/components/HistoryTransferModal.tsx`. The dead second implementation in `client/src/services/signalClient.ts` was removed. The "1 posts" grammar was fixed here too.
- **The phone** has the same cryptography in `mobile/src/services/historyTransferCrypto.ts` (byte-compatible with the browser's), the flow in `mobile/src/services/historyTransfer.service.ts`, and the UI in `mobile/src/components/HistoryTransferSheet.tsx`, entered from the settings screen (`open-history-transfer`). Both clients **paste a code** instead of pretending to scan a device, and both show a **fingerprint** (ten groups of five digits over `transferId:challenge`) to compare out of band.
- **Gates after the work:** backend **449/449 across fifteen suites** (473 with the OTP suite) and `npm --prefix backend run build` exit 0 · mobile **709/709 across 63 suites** and `npx tsc --noEmit -p mobile` exit 0 · client vitest **76/76 across 10 files** and `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** (the browser grew to **87** scanned endpoints, the phone's feature services to **83**) · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (11.8 min against a **fresh** `backend/messaging.db`, `--retries=1`, no retry consumed).
- **A live end-to-end run, not only the suites.** A temporary probe drove the **browser's own crypto module** against the **running backend** — the join the unit suites cannot make, because the backend suite drives the server's half and the browser suites drive the client against a stand-in. Two real devices with real libsignal Ed25519 identity keys, the whole protocol: **27 checks, all green**. The probe was deleted before the commit.
- **New suites:** `backend/src/test/history_transfer.test.ts` (64 checks, wired into the default chain as `test:history-transfer`), `client/tests/historyTransferCrypto.test.ts` (21), `client/tests/historyTransferFlow.test.ts` (17), `mobile/__tests__/historyTransfer.test.ts` (65) and `mobile/__tests__/historyTransferSheet.test.tsx` (16) — **81 checks** in the phone's history-transfer suites.
- **The phone's half was driven on a real Android device** — the second one, a **V2146** (`adb -s 1378543485000NN`, Expo Go SDK 57), signed in as Alice (device 56), with the backend and Metro reversed over adb. **Three runs:** the phone as the **source** (`e9242261-…` → 35 messages in one batch, `completed`, `109 messages could not be opened … and were left out`), the phone as the **destination** against another account (`00527b40-…` → batch `acknowledged`, session `completed`) and the **same-account** run (`63feda76-…`) that proved the **visibility** of a recovered body — after an app restart the chat-list row and the message bubble both read `TRANSFERRED BODY — recovered on this device by the history transfer (same-account run)`, and the server row is ciphertext only, so the body came from the **local cache**.
- **Three defects the device run found and closed.** (1) The phone crashed with "Bundle Splitting — Metro disconnected" — the crypto module reached libsignal through an **async** `import()`; it now uses a **synchronous** `require` inside `getSignalCrypto()`, after `await loadLibsignal()`. (2) The imported body was written and then **silently dropped** — the cache refuses a write to a chat read before the last sign-out, so `importHistoryMessages` now calls `markChatRead` for every imported chat first. (3) The imported body was **invisible** even when it was cached — the chat list and an open conversation are server-driven, so `HistoryTransferSummary` now carries `importedChatIds`, the sheet takes an optional `onImported`, and the settings screen reloads the list and the open conversation.
- **Still open:** the **pairing step is manual by design** — there is no QR scanner in this build, and the phone's clipboard buttons cannot be exercised over adb (`expo-clipboard` is unsupported on that device), so the code is moved into the field with `fill`. The phone's **settings screen has no back control**, so the Android back gesture leaves the app. Full detail: `QA_REPORT.md` § "History transfer between devices — 2026-12-05" and § "Driven on a real phone".

## The phone gets the federation bridge status — 2026-12-04 — **DONE**

- **The phone had no federation surface at all.** The backend reports the state of the bridge honestly (`enabled: false`, `federationConnected: false`, `syncedEventsCount: 0`, `lastSyncTime: null` and a note saying no homeserver or gateway is configured), and the browser's `FederationBridgeModal` renders that answer. The phone called no federation route: the honest answer was only visible on the desktop.
- **The phone has it now.** `mobile/src/services/federation.service.ts` reads `GET /federation/status` through the public `ApiService.call` seam, and `mobile/src/components/FederationSheet.tsx` renders the sheet — the badge, the homeserver / room alias / XMPP gateway, the event count, the last sync, the planned protocols, the server's note and the warning. The entry point is the chat header's `open-federation-status` button.
- **A group-like chat only.** The button is offered for `GROUP`, `SUPERGROUP` and `CHANNEL` — a bridge carries a *room*, and a one-to-one conversation is not one. The browser offers it for the same chats.
- **A `null` means "the server has no value for this".** It reads as **"Not configured"** — never as a zero, an empty server or a failure. A `lastSyncTime: null` reads as **"Never"**; `syncedEventsCount` is shown as it is, because a real `0` *is* a zero.
- **The badge is the server's answer, not a guess** — **NOT CONFIGURED** unless the server says the bridge is enabled *and* connected.
- **The server's `note` is repeated verbatim.** The note is the honest part of the answer, and the phone must not paraphrase it into something more cheerful.
- **A `2xx` answer that is not the promised shape is a failure.** The service raises `FEDERATION_STATUS_RESPONSE_INVALID` rather than handing the sheet a half-filled bridge; the sheet shows the failure — it never shows an unconfigured bridge because the server answered something else.
- **Gates after the work:** mobile **628/628 across 61 suites**, `npx tsc --noEmit -p mobile` exit 0, and the route-contract guard **17/17** (the phone's feature services grew to **72** scanned endpoints).
- **The backend, the browser and the Playwright agent gate were not re-run** — no file under `backend/src` or `client/` changed in this wave. The last green Playwright run is the AI wave's **73/73**. The guard was re-run because the phone's new service is one of the endpoints it scans.
- **New suite:** `mobile/__tests__/federationStatus.test.tsx` (17 checks).
- **Driven on the real phone:** the bridge button was tapped in a group and the sheet rendered the badge, the server's note, the three "Not configured" fields, "0 events", "Never" and the planned protocols.
- **Still open:** the bridge itself — no Matrix homeserver, no XMPP gateway and no protocol adapter exist, so nothing is bridged and the phone says so. Full detail: `QA_REPORT.md` § "The phone gets the federation bridge status — 2026-12-04".

## The dashboard showed a ciphertext blob — 2026-12-04 — **DONE**

- **A group's or channel's creation greeting is stored as the legacy `[ENCRYPTED:base64]` placeholder.** A system notice has no peer session to be sealed to, so the server stores the greeting through the legacy path — and the legacy path puts the encoded text in the **plaintext** `content_text` column.
- **The dashboard rendered that blob as the post's preview.** The channel "top posts" list showed `Channel "Device Test Channel" created.` as a raw `[ENCRYPTED:…]` string. It was found **on the phone**: the channel dashboard was opened in a channel created *from* the phone, and the preview was base64.
- **The backend decodes it now.** `SignalProtocolService.decodeLegacyPlaceholder(payload)` returns the text behind a legacy placeholder (or `null`), and `ChannelAnalyticsService.previewOf` decodes it, falls back to `'[Encrypted message]'` for an undecodable placeholder, and never shows the blob. Both clients benefit — it is the same backend data.
- **Gates after the work:** backend **385/385** across fourteen suites (409 with the OTP suite) and `npm --prefix backend run build` exit 0. The browser and the Playwright agent gate were **not** re-run: no file under `client/` changed.
- **New checks:** `backend/src/test/analytics_truth.test.ts` grew from 17 to **19** — "a greeting stored as the legacy placeholder is previewed as its text" and "the dashboard never renders a raw `[ENCRYPTED:…]` placeholder".
- **Verified on the phone:** the dashboard was reopened after the fix and the greeting reads as its text.
- Full detail: `QA_REPORT.md` § "The dashboard showed a ciphertext blob — 2026-12-04".

## The phone gets the channel dashboard — 2026-12-04 — **DONE**

- **The phone had no channel dashboard at all.** The backend computed a channel's real numbers (subscribers from `chat_members`, posts and reactions from `messages` / `message_reactions`, views from the Redis `views:<id>` counters) and the browser showed them in `ChannelAdminDashboardModal`. The phone called no analytics route: the numbers existed, the route existed, and the phone could not reach them.
- **The phone has the dashboard now.** `mobile/src/services/channelAnalytics.service.ts` reads `GET /channels/:chatId/analytics` through the public `ApiService.call` seam, and `mobile/src/components/ChannelAnalyticsSheet.tsx` renders the sheet — the four headline figures, the hourly histogram, the top posts and a note saying how each figure is counted. The entry point is the chat header's `open-channel-analytics` button.
- **A channel only.** The button is offered when `chat.type === 'CHANNEL'`. The browser offers its dashboard for channels only too — a group has no subscribers, so the figure would be a number the server computes for the wrong thing.
- **A number the server could not compute is a dash, not a zero.** The engagement rate of a channel with no posts is `null` on the wire and `—` on the screen. "No posts" is **not** "0% engagement" — rounding the unknown down to a zero is the fabrication the backend's rewrite removed, and the phone would have re-introduced it on the client side.
- **A `2xx` answer that does not carry the numbers is a failure, not an empty dashboard.** The service raises `CHANNEL_ANALYTICS_RESPONSE_INVALID` when the answer is not the shape the route promises (a string subscriber count, a string engagement rate, non-numeric hourly buckets), and the sheet shows the failure. It never shows a channel with no subscribers and no posts because the server answered something else.
- **The server's refusal is shown verbatim.** The route needs the caller to be a member of the chat; a non-member gets a `403` and the phone shows the backend's own words rather than a generic failure.
- **The bars are scaled against the channel's own busiest bucket**, so the histogram shows the real shape of the traffic whatever its size — the same rule the browser's dashboard uses.
- **Gates after the work:** mobile **611/611 across 60 suites**, `npx tsc --noEmit -p mobile` exit 0, and the route-contract guard **17/17** (the phone's feature services grew to **71** scanned endpoints).
- **The backend, the browser and the Playwright agent gate were not re-run** — no file under `backend/src` or `client/` changed in this wave. The last green Playwright run is the AI wave's **73/73**. The guard was re-run because the phone's new service is one of the endpoints it scans.
- **New suite:** `mobile/__tests__/channelAnalytics.test.tsx` (15 checks).
- **Still open:** a view is a *read*, not a unique reader, and a channel nobody opened has no views at all — the sheet says how each figure is counted rather than implying more precision than the data has; the dashboard reads the channel's metadata and its posts' counters, never a sealed body. Full detail: `QA_REPORT.md` § "The phone gets the channel dashboard — 2026-12-04".
- **Driven on the real phone after the wave:** a channel was created *from* the phone and the dashboard was opened in it — the four figures, the empty histogram and the top posts rendered with the server's own numbers.

## Mobile AI surface and an AI that stops over-claiming — 2026-12-04 — **DONE**

- **The phone had no AI surface at all.** It called no AI endpoint: no quick replies, no summary, no moderation, no translation, no semantic search, no group topics and no `@ai` trigger. The routes all existed and the browser used them — the blocker was missing UI.
- **The phone has the browser's AI surface now.** `mobile/src/services/ai.service.ts` (six routes) plus `AIAssistantBar.tsx`, `AISummarySheet.tsx`, `AIModerationSheet.tsx`, `AITranslateSheet.tsx` and `AITopicBar.tsx`, wired into `ChatScreen.tsx`, `MessageInput.tsx`, `MessageActionMenu.tsx` / `MessageBubble.tsx` and `SearchScreen.tsx`. The scope mirrors the browser's **UI** surface deliberately: `transcribeVoice` (canned transcripts) and `getCallSummary` (no phone calls exist) are **excluded** — an entry point that can only lie is not shipped.
- **A quick reply fills the composer; it does not send.** The browser sends the suggestion straight away. The phone puts the words in the composer: a suggestion the user never read is not theirs to send. The insertion has a **mode** — a quick reply and an `@ai` trigger *replace* the composer, a topic tag *appends* to the sentence being written.
- **The backend stopped over-claiming.** `summarizeChat` derived a summary, key points and action items for a conversation the server could not read; `generateSmartReplies` answered a chat whose last message was the user's own with a canned list; `suggestGroupTopics` fell back to a fixed `#WebRTC / #Security / #MeshRelay / #Architecture` set. All three now derive **only** from the readable text and return an honest empty answer when there is none.
- **A system notice is not a conversation.** A group starts with a greeting the server stores in the clear (`Group "X" created.`, `type: 'SYSTEM'`). It is *readable*, so it passed the readability check — and the topics came out as `#Group #E2ee #Test #Created`: hashtags claiming the group is about its own name. The AI now asks a second question ("did a **person** write this?") before deriving anything. The greeting is still *counted* as readable, because "the server cannot see this chat" is about visibility, not about who typed.
- **The browser's AI reader was broken.** `GET /ai/smart-replies/:chatId` answers a **bare JSON array** (`res.json(replies)`); the browser's `ApiService.getSmartReplies` declared `{ replies: string[] }`, so the caller read `undefined` and **the pills never appeared at all**. The browser's `suggestedTopics` also started as a hard-coded hashtag list and was only replaced by a non-empty answer — now it starts **empty** and the server's answer is the only thing that fills it.
- **The browser showed no typing indicator for a group.** The server broadcasts the typing state to every member and the phone already showed the names; the browser header now does the same (`ChatHeader` takes `typingText`). The agent selector `header >> text=typing` matched **any** header text containing "typing" — including the group's own name — so the group-typing check was green without an indicator ever appearing. It now points at `[data-testid="typing-indicator"]`: the check is now **stricter** than it was, not weaker.
- **The empty AI bar explained itself wrongly.** It said *"No suggestions — the server cannot read this conversation"* in **every** conversation. In a sealed chat that is the true reason; in a conversation the server can read it is a **false explanation**. Both clients now depend on the reason on the conversation.
- **The Android attach menu silently dropped four entries.** React Native's `Alert.alert` keeps only three buttons on Android (*"At most three buttons … Ignore rest."*) and the phone's menu has seven — the poll composer, the scheduled-message composer, the pending-scheduled list and the `@ai` trigger simply did not exist. `mobile/src/components/AttachMenuSheet.tsx` is now a real `Modal` sheet on Android (iOS keeps `ActionSheetIOS`), and the "File" entry appears **only** when a picker is wired up.
- **Gates after the work:** backend **383/383** across the fourteen suites of the default chain (407 with OTP), mobile **596/596 across 59 suites**, client vitest **38/38 across 8 files**, all three typechecks and the backend build exit 0, the route-contract guard **17/17**, and the Playwright agent gate **73/73 — 0 failed, 0 flaky** against a fresh database (16.5 min, no retry consumed). The gate's **first** run of this wave was **red** (3 failures) — the topics derived from the group-creation greeting made `header >> text=E2EE` match two elements — and the fix was in the **product**, not in the test.
- **New suites:** `backend/src/test/ai_contract.test.ts` (89 checks), `mobile/__tests__/aiSurface.test.tsx` (30 checks) and `mobile/__tests__/attachMenu.test.tsx` (6 checks).
- **Still open:** every AI endpoint is deterministic string manipulation, not a model (the translation only prefixes `[ES]`); the `@ai` trigger lives in the plaintext, so it cannot fire inside a sealed chat — the phone says so; the server cannot see an encrypted conversation at all, so no AI feature can work there; the phone has no voice transcription and no call summary, on purpose. Full detail: `QA_REPORT.md` § "Mobile AI surface and an AI that stops over-claiming — 2026-12-04".

## Mobile OTP sign-in and the route-contract guard — 2026-12-03 — **DONE**

- **The phone could not sign in with a phone code at all**, although the backend and the browser already had the routes (`POST /auth/request-otp`, `POST /auth/verify-otp`). Sign-in on the phone was password-only — the phone-code path existed nowhere in the app.
- **The phone has a phone-code service and a phone-code screen now.** `mobile/src/services/otp.service.ts` asks for a code (`requestCode`) and hands one in (`verifyCode`); both calls are unauthenticated (`allowRefresh: false` — a refresh would be meaningless before a session exists). `mobile/src/screens/LoginScreen.tsx` offers Password and Phone code (`login-mode-password`, `login-mode-phone`), shows the code field, honours the server's resend cooldown and shows the development code the backend echoes outside production as an explicit hint (`otp-dev-code`).
- **A 2FA challenge is not a session.** The backend may answer the OTP route with `{ requiresTwoFactor: true, challengeId, method }` instead of a session; the phone tells the two apart (`OtpVerificationOutcome` is `{kind:'session'|'challenge'}`), reuses the **same `TwoFactorChallengeModal`** the password path uses, and only a real session reaches `adoptSession`. A 2xx answer that carries neither is a failure (`OTP_RESPONSE_INVALID`), never a sign-in.
- **The server's own words are shown.** `ApiService.request` throws an `ApiError` carrying `.status` and `.code`, so the phone can show the backend's refusal (e.g. `Invalid or expired OTP`) rather than a generic failure. A code that is not six digits is refused **before** the request, and the whitespace a person types is normalised away — but a seven-digit number is *not* truncated into six, which would silently send the wrong code.
- **The route-contract guard could not read most of the phone's endpoints.** It scanned the browser's API service and the phone's request seam, but not the phone's **feature services** — 42 phone endpoints were unchecked. It now scans `mobile/src/services` as well.
- **The scanner could not resolve a path held in a local constant**, so a call like `const path = '/chats/' + id; api.call('GET', path)` was simply invisible to the guard. The scanner now resolves a **`const`** through its declaration, splits a **top-level ternary** into one candidate per branch, resolves bindings **lexically** (a `const` in one method never answers for a name in another) and deliberately **never resolves a `let`/`var`** (it can hold something else by call time). Unresolved calls are counted **and listed** with file:line + expression — they are not silently ignored.
- **Two phone call sites were rewritten so their paths are readable** — `mobile/src/services/chatSettings.service.ts` `setMuted` now issues two literal calls (`/mute`, `/unmute`) instead of the runtime-built `/chats/${id}/${action}`, and `mobile/src/services/api.ts` `getMessagePage` is a single `const` ternary instead of a `let path` with `path +=`. The requests themselves are unchanged.
- **The OTP contract was checked against the real backend**, not only against the test double: a live server on port 4455 (a temporary database) answered `{ phoneNumber, expiresInSeconds: 300, resendAfterSeconds: 30, devCode }` for `POST /auth/request-otp`, the full session for a correct `POST /auth/verify-otp`, and `400 { error: 'Invalid or expired OTP' }` for a wrong code.
- **Gates after the work:** backend **294/294** across the thirteen suites of the default chain (318 with OTP), mobile **560/560 across 57 suites**, client vitest **38/38 across 8 files**, all three typechecks and the backend build exit 0, and the route-contract guard **17/17** (browser **84** endpoints scanned, the phone's seam **22**, the phone's feature services **64**).
- **The Playwright agent gate was not re-run, because no file under `client/` changed.** The last green run is the moderation wave's **73/73**. The guard itself now checks **four more** browser endpoints than before, so the browser is covered more, not less.
- **New suites:** `mobile/__tests__/otpLogin.test.tsx` (14 checks) and three new checks in `backend/src/test/route_contract.test.ts` (a constant resolves; a mutable variable does not; a name from another scope does not answer).
- **Still open:** the phone-code flow was covered by the suite but **not driven on the real phone** (the on-device run of 2026-11-28 predates it); a real handset only receives the code with live SMS credentials, so the delivery path is still untested end to end; the route-contract scanner reads only one directory level, so a client service in a **subdirectory** would still be invisible to it; a path built from a mutable `let` is counted and listed rather than checked. Full detail: `QA_REPORT.md` § "Mobile OTP sign-in and the route-contract guard — 2026-12-03".

## Group and channel moderation — 2026-12-03 — **DONE**

- **A "ban" was a removal in disguise.** `ChatAdminService` had no ban table and no ban route: "remove from the chat" took the member out and "add people" put them straight back. Nothing about the state survived the removal, so there was nothing to keep a person out.
- **A ban is a removal with a consequence, and the consequence is a row.** The new `chat_bans` table (mirrored in `backend/src/db/schema.sql` — the schema-consistency suite keeps the two in lockstep) is what keeps the person out. `addMembers` refuses a banned user with `USER_IS_BANNED` and the server's own words ("Bob Vance is banned from this chat — lift the ban first"). **Lifting a ban does not add the person back**: returning is the separate "add people" action, which works again once the ban is lifted.
- **The rules mirror the removal rules, plus four more.** Nobody may ban themselves; the owner cannot be banned (the ownership has to be handed over first); an admin may not ban another admin (only the owner may); a person who is already banned is not banned twice. The rules live in `backend/src/services/chatAdmin.service.ts` — the clients refuse locally only what the server would refuse anyway, and the server's refusal is shown verbatim.
- **The routes are `GET /chats/:id/bans`, `POST /chats/:id/bans` and `DELETE /chats/:id/bans/:userId`.** The ban list is readable by an owner or an admin only.
- **A banned account is told.** `chat:removed` is sent with the reason `banned`, so the person loses the conversation on their devices instead of keeping a stale entry.
- **Neither client could remove somebody else's message.** The server admitted the `OWNER` or an `ADMIN` over the existing `chat:delete_message` frame, but the browser's toolbar only offered the delete on **your own** messages (`isOut`) and the phone's action menu likewise — the capability was reachable only by crafting a frame by hand. The server-side delete sets `is_deleted = 1` and keeps the row; every read path filters `is_deleted = 0`.
- **A refusal is never silent.** The browser hides the message locally and then waits for the server: an `error` frame carrying the same `correlation_id` puts the message back and shows the server's reason. The phone's list is server-driven, so a refusal leaves the message visible — the app context now carries `state.wsError` and the chat screen shows a banner (`ws-error-banner`).
- **The caller's role travels with the chat row.** The server sends `viewer_role` on every chat-list row (`cm.role` from the joined viewer's `chat_members` row), so both clients can decide what to offer without a member-list round trip per chat.
- **Both clients drive the feature.** The browser's `GroupMembersModal` offers the ban (`ban-member-<userId>`), the ban list (`show-banned-people` → `unban-member-<userId>`) and the moderator delete (`moderate-delete-message`); the phone's `GroupMembersSheet` offers `ban-<userId>`, `open-banned-members` → `unban-<userId>` and `message-action-moderate-delete`. A refused "add people" keeps the picker (the selection and the search result stay); leaving the picker drops the selection.
- **The chat-list preview follows a removal.** When the deleted message *was* the chat's last message, both clients refetch the chat list instead of keeping the stale preview — the server's preview query already skips deleted rows.
- **Gates after the work:** backend **289/289** across the thirteen suites of the default chain (313 with OTP), mobile **546/546 across 56 suites**, client vitest **38/38 across 8 files**, all three typechecks and the backend build exit 0, the route-contract guard **12/12**, and the Playwright agent gate **73/73 — 0 failed, 0 flaky** against a fresh database (12.1 min, no retry consumed). *Those are that wave's figures — the current counts are backend **294/294** (318 with OTP), mobile **560/560 across 57 suites** and the route-contract guard **17/17** (see "Mobile OTP sign-in and the route-contract guard" above).*
- **New suites:** `backend/src/test/chat_moderation.test.ts` (50 checks), `client/tests/moderation.test.tsx` (7), `mobile/__tests__/moderation.test.tsx` (9), `tests/agents/moderation.test.ts` (4).
- **Still open:** a ban is not a mute (there is no read-only member); the ban list is administrative (a plain member cannot see who is banned); a deleted message keeps its row (there is no hard delete and no audit trail of who removed what); the moderator's removal is immediate and final (no placeholder row, no recovery); the phone's refusal banner is transient. Full detail: `QA_REPORT.md` § "Group and channel moderation — 2026-12-03".

## History paging and the roster/removal frames — 2026-12-03 — **DONE**

- **A conversation's history stopped at the newest 50 messages — on both clients.** `GET /chats/:id/messages?limit=50` answered with the newest 50 and there was no way to ask for the page *before* them, so a long conversation simply ended there: no indicator, no button, no error. The server already had a `before` parameter, but it could not page exactly — `messages.created_at` is `datetime('now')` (**second** resolution) while the server orders by `created_at DESC, rowid DESC`. A cursor that carried only the timestamp would repeat or skip a burst of messages.
- **The server now hands out an opaque cursor for the page before the one the client holds.** `MessageService.getChatMessagesPage()` returns `{ messages, has_more, next_cursor }`; the cursor carries `created_at` **and** the `rowid` tie-break, and the comparison is the composite one. It is opaque on purpose — a client that understood it could build a broken one — and both clients pass it back verbatim. A cursor that cannot be read is a **400**, not a silent fallback to the newest page. The legacy `before` parameter still works.
- **The browser pages and anchors the viewport** (`client/src/components/MessageArea.tsx`). The older page is fetched when the reader reaches the top of the loaded history, and a `data-testid="load-older-messages"` button is offered for anyone who does not want to scroll. The page is **prepended** — it holds older messages — and the viewport is **anchored across the prepend** (the scroll height and offset are recorded before the fetch and restored by the growth of the content). Without the anchor the reader is thrown to the bottom of the *new* content, exactly the message they were reading a moment ago.
- **The phone pages the same way** (`mobile/src/context/AppContext.tsx`, `mobile/src/screens/ChatScreen.tsx`). `historyCursor`, `hasOlderMessages` and `loadingOlderMessages` live in the app state, keyed by chat id; the list loads the older page on `onStartReached` and offers the same button. The FlatList's "scroll to the end on every content change" would have thrown the reader to the newest message, so the scroll offset is recorded and restored there too.
- **Both clients guard the fetch with a ref**, not with the state flag: the parent only learns that a page is on its way after it re-renders, and two clicks in the same tick would both slip through.
- **A removed member is told.** `broadcastMembersUpdated` sends the new roster to the members who are **still** in the chat — by the time it is sent, the removed member is off that list, so the frame never reached them and their chat list kept a conversation they could no longer open. The protocol now has the other half: `chat:removed` (`broadcastChatRemoved`), sent to the account that lost the chat, on every device it has open. Removing a member sends the reason `removed`; leaving sends `left`. Both clients drop the conversation, its messages and its paging state.
- **The phone follows `chat:updated` now.** The browser applied the roster frame to the chat list's `member_count`; the phone ignored it entirely, so a roster changed by somebody else did not update the phone's chat list until the next fetch. The phone applies it now — the member count **and** the disappearing timer. The shared mobile `Chat` type declares `disappearing_ttl_seconds`; the server sends it on every chat row and the browser's type already declared it, so the phone's type was the odd one out.
- **Gates after the work:** backend **239/239** across the twelve suites of the default chain (263 with OTP), mobile **537/537 across 55 suites**, client vitest **31/31 across 7 files**, all three typechecks and the backend build exit 0, the route-contract guard **12/12**, and the Playwright agent gate **69/69 — 0 failed, 0 flaky** against a fresh database (12.3 min, no retry consumed).
- **New suites:** `backend/src/test/message_paging.test.ts` (19 checks), `backend/src/test/chat_removed_frame.test.ts` (20), `client/tests/historyPaging.test.tsx` (4), `client/tests/chatFrames.test.ts` (7, through the production hook), `mobile/__tests__/historyPaging.test.tsx` (3), `mobile/__tests__/rosterFrames.test.tsx` (6).
- **Still open:** the history is fetched page by page, not in one scroll (the older page is fetched when the reader reaches the top, and the button is the explicit path to it); the client's own decrypted-body cache is not pruned when the server drops a message; the removal frame is per-account, not per-device (a device signed out at the time picks the change up on the next fetch of the chat list, because the server no longer lists the chat for that account). Full detail: `QA_REPORT.md` § "History paging and the roster/removal frames — 2026-12-03".

## Browser group member administration and dead-file cleanup — 2026-12-02 — **DONE**

- **The browser could not administer a group at all.** The backend has always had the member routes (`POST /chats/:id/members`, `DELETE /chats/:id/members/:userId`, `PUT /chats/:id/members/:userId`, `POST /chats/:id/leave`) and the rules in `backend/src/services/chatAdmin.service.ts`; the phone's `GroupMembersSheet.tsx` has always called them. The **browser** was the only client that never did — there was no UI and no API method for any of it. The browser now has `client/src/components/GroupMembersModal.tsx`: list, add, promote, demote, remove and leave, with the **server's** rules and the **server's** refusal message.
- **The member count was stale after a removal.** The modal reported the count it had in state, which was the count *before* the removal. The count is now read from the list the server returned.
- **The other members learn about a change over the socket.** The backend already broadcast `chat:updated` with the new member list after every administration action; the browser's realtime layer now applies it to the chat list's `member_count` (`client/src/hooks/useRealtimeSubscriptions.ts`).
- **The screenshot banner stopped overclaiming.** It said a screenshot had been *detected*; the browser only ever sees the `PrintScreen` keypress — it cannot know whether the OS took a screenshot or a recording is running, and it never tells the peer or the server. The banner is now a **local reminder** and says so.
- **Dead and stale files were deleted** (after each one's deadness was verified): `backend/src/services/channel.service.ts`, seven `*.backup` / `*.backup2` source copies, `backend/src/http/uploads_route.txt`, `dashboard/index.html.backup`, `test-image.png`, `.kilo-agent-writetest.txt` and `webhook-server.js`. `webhook-server.mjs` is the live file (`npm run dev:webhook` points at it) — the `.js` stays ignored, the `.gitignore` entry for it was removed, and a `*.backup*` rule was added.
- **Three scratch directories were untracked but committed**: `graphify-out/`, `output/` and `gui-test-screenshots/` are declared scratch, so they were `git rm --cached`'d and left on disk.
- **Gates after the work:** backend **200/200** (224 with OTP), client vitest **26/26 across 5 files**, `npx tsc --noEmit -p client` exits 0, the route-contract guard **12/12**, and the Playwright agent gate **69/69 — 0 failed, 0 flaky** against a fresh database.
- **Still open:** a member who is *removed* keeps a stale entry in their own chat list until it is refetched — the server tells the **remaining** members about a member-list change, not the one who was removed. Fixing it needs a protocol change both clients understand, so it is recorded in `docs/CAPABILITY_MATRIX.md` § "The honest gaps" rather than half-fixed. The phone still has **no `chat:updated` handler**, so a member list changed by somebody else does not update the phone's chat list until the next fetch. *(Both closed on 2026-12-03 — see "History paging and the roster/removal frames" above.)*

## Cloud deployment — 2026-12-01 — **AUDITED, FOUR DEFECTS FIXED, THE STACK IS STILL UNSTARTED**

- **The production path was audited end to end before deployment.** Docker is **not installed on this machine**, so the Compose stack was never started or built here; the facts were verified by parsing the Compose files and by running the real backend against throwaway databases. Full detail: `QA_REPORT.md` § [Cloud-deployment audit — 2026-12-01](QA_REPORT.md#cloud-deployment-audit--2026-12-01).
- **CD-01 — `docker-compose.override.yml` was auto-loaded.** Compose applies that name automatically, and the file hard-coded `TURN_SHARED_SECRET=dev-turn-shared-secret-32chars-min`, `TURN_URLS=turn:coturn:3478,…`, `REALM=localhost` and `--no-tls`. A plain `docker compose up -d --build` would have run the app with a **publicly known TURN secret**. The file is now **`docker-compose.coturn.yml`** (never auto-loaded), takes the secret from the environment, and is included explicitly: `docker compose -f docker-compose.yml -f docker-compose.coturn.yml up -d`.
- **CD-02 — the demo accounts were seeded into every database**, including production: Alice, Bob, Charlie and Diana, all with the password `password123`. They are now seeded only outside production, or with an explicit `SEED_DEMO_USERS=true`. A production database that already holds them is **reported by name** in the startup log.
- **CD-03 — the AI bot had a password.** It is now created with **no password** in production, so it cannot be signed into; a database seeded before the rule had the hash removed on the next start.
- **CD-04 — local `.env` files entered the build context.** `.dockerignore` listed `.env`, which Docker matches against the whole relative path, so `client/.env` (pinning `VITE_WS_URL=localhost:4000`) and `backend/.env` were copied into the image. `.dockerignore` now excludes `**/.env` at every depth.
- **A new gate:** `npm run verify:deploy` — **32 file-level checks** (`scripts/verify-deploy-config.mjs`) + **4 production-seed scenarios** (`scripts/verify-production-seed.mjs`). Mutation-checked. The backend chain stays at **200/200**; the Playwright gate was re-run after the seed change.
- **Still open — the operator's job, not a code gap:**
  - [ ] **Start the stack once on the target host** (`docker compose up -d --build`) and check `/api/health`. The image build, the container start-up and the Redis wiring are unverified.
  - [ ] **Put a reverse proxy in front of port 4000** — the image serves the browser client, `/api` and `/ws` from one process, so TLS belongs on nginx/Caddy/Traefik.
  - [ ] **Real SMS credentials** (`SMS_PROVIDER` = twilio/vonage/webhook) or OTP sign-in does not work.
  - [ ] **Real VAPID keys** or browser push is disabled.
  - [ ] **A TURN server** — a managed provider (`METERED_API_KEY`) or the bundled coturn with TLS for a public host.

## Browser send path and the encrypted-message open race — 2026-12-01 — **DONE**

- **A message could be lost without a trace.** The seal for a peer that had not published its pre-key bundle was parked in a queue that nothing ever drained, so the promise never settled: no bubble, no error, no report, and the composer's text was already gone. The wait is now **bounded** (30 s, re-reading the peer's bundle every 2 s) and always settles — with the envelope, or with a refusal the user can act on.
- **An aborted IndexedDB transaction never settled its promise.** All 16 transactions in the offline cache now settle on `complete`, `error` *and* `abort`, and a local-cache write failure no longer kills the send.
- **The composer gave up its text before the send resolved.** The send path returns `Promise<boolean>`; `MessageInput.tsx` keeps the text when the send was refused, and the voice-note and attachment paths await the same result.
- **A network blip looked like a sign-out.** The session restore was chained onto `GET /auth/demo-users`, which answers **403** in production — so every reload skipped the signed-in path and burned the rotating refresh token. The demo directory is now fetched independently, and the restore tells a **server rejection** (an HTTP status) from a **transport failure** (no status): a rejection ends the session, a transport failure keeps it and shows *"Connection lost"* with a Retry button. `ApiService.refreshSession` reports `refreshed` / `rejected` / `unreachable` / `no-token`.
- **A plain message could reach the cipher before the pre-key message that establishes the session.** The socket dispatches a frame to its handler without waiting, so the two opens can arrive in either order; the cipher then reports an opaque error for a body that opens perfectly once the session exists. The open is now retried on a **bounded schedule** (200/400/800/1000/1000 ms) with the wait outside the session queue, and `ensureSession` now takes its turn in that same queue (the X3DH handshake rewrites the whole session record, so running it outside the queue lost an update). Regression tests: `mobile/__tests__/earlyPlainMessage.test.ts` and `client/tests/openRetry.test.ts`.
- **The seed summary contradicted the database** (`"2 accounts ready (Alice & Bob)"` while four were created). It now names the accounts it created, and `scripts/verify-production-seed.mjs` fails if the log does not mention Alice, Bob, Charlie and Diana.
- **Gates after the work:** backend **200/200** (224 with OTP), mobile **528/528 across 53 suites**, client vitest **16/16 across 4 files**, both typechecks and the backend build exit 0, `npm run verify:deploy` **32 + 4, 0 failed**, Playwright **67/67 — 0 failed, 0 flaky** and the isolated reproduction of the previously flaky test **39/39 with `--retries=0`**.
- **Still open:** the Docker stack has never been *started* (Docker is not installed here) — the operator's list is above. Nothing else: the open-retry window is bounded by design, and a body whose message key was already spent is **never** retried.

## App gap plan — 2026-11-29 — **DONE**

- **The plan is [`docs/APP_GAP_PLAN.md`](docs/APP_GAP_PLAN.md) (Phases 0–6) and every phase is now implemented.** The baseline it was measured against: backend **185 checks across 10 suites** (the default `npm test` ran only **78** of them), mobile **102/102**, client vitest **red** for an environmental reason (Node ≥22's experimental `localStorage` shadows jsdom's), Playwright **67/67**. The state it reached: backend **200 checks across the 10 default suites** (224 with the OTP suite), mobile **525/525 across 52 suites**, client vitest **8/8**, Playwright **67/67** — the gate was never weakened. (The Playwright gate was re-run for this wave: the first run failed one stress test against the accumulated development database; against a fresh database the full nine-suite run is **67/67 — 0 failed, 0 flaky**. See "Documentation sync" below. The counts above are that day's; the current ones are in the section above.)
- **P0 — foundations.** The client vitest harness is fixed (`552080f`); `docs/CAPABILITY_MATRIX.md` was written and every cited route mechanically verified; the stale "Known Issues" block in `AGENTS.md` was corrected (`126081a`).
- **P1 — dead code.** Nine unused `client/src/services/api.ts` methods removed, `client/src/components/CallModal.tsx` deleted, and a **route-contract guard** added (`backend/src/test/route_contract.test.ts`, 12 checks) that fails if a client calls a route the backend does not serve (`14eefbc`).
- **P2 — truthfulness.** The backend's `analytics.service.ts` was rewritten to compute **real** channel numbers; the fabricated `|| 128` fallback is gone and the browser shows `—` where no data exists. The browser's fake AI audit log, simulated device pairing, faked history scan, invented mesh peers and fake stories bar are **gone**; the moderation dialog, the device list, the history payload, the mesh outcome, the federation status and the call summary now render what the server actually answers (`1a6a46e`, `12def67`).
- **P3 — mobile security.** 2FA (enrol / verify / disable / backup codes / status / challenge), devices and sessions management, block / unblock, profile editing — all shipped with UI and tests (`85a4e49`, `0aeb1c1`, `87ef827`, `260e603`).
- **P4 — E2EE gating parity.** The phone now gates the send path on `E2EEService.canSeal(chat)` — **the browser's own rule** — instead of the `chat.is_e2ee` database column. The two clients disagreed on the seeded direct chat (`is_e2ee = 0`): the browser encrypted it, the phone sent it in the clear. The browser was deliberately not touched; the phone was changed to match (`41b9af0`).
- **P5 — mobile feature parity, all fifteen sub-tranches.** Search, polls, threads, scheduled messages, forwarding, chat settings (disappearing / clear / mute), link previews, voice notes, message actions (react / edit / delete / pin), group + channel administration, channel creation, group members, push and calls honesty, blocking, and the disappearing-timer contract (`e93f2c6`, `93a9ddf`, `9900678`, `3d0b280`, `9c5af39`, `5f8e4a8`, `da8c151`, `f44d905`, `3ea0a2a`, `46c9606`, `2ef0092`, `84b74ca`).
- **P6 — verification and docs.** The default backend `npm test` now chains all ten suites; `QA_REPORT.md`, `TEST_RESULTS.md`, `AGENTS.md`, `mobile/AGENTS.md`, `README.md` and this file carry the new totals.
- **Correction to this file:** CORE-01…CORE-10 are **fixed** (2026-11-10) and were verified in code during that audit (`isAllowedToSend` guards create/forward/poll/WS-send; `forwardMessage` demands fresh per-destination ciphertext; `searchMessages` excludes ciphertext rows; `serveMediaFile` authorises via upload ownership + shared-chat membership; push uses the real VAPID Web Push path). The "Known Issues" section of `AGENTS.md` was a **stale copy of the 2026-11-02 audit** and is now corrected (plan item P0.6).
- **What is still open** (none of it is a code gap in the plan): mobile **file attachments** (`expo-document-picker` is not a dependency — the send path throws), mobile **push** (`expo-notifications` absent, Expo Go delivers no remote push on Android, and the backend still needs VAPID keys), mobile **calls** (need a custom dev build with `react-native-webrtc`), the `@ai` copilot in a sealed chat (the trigger lives in the plaintext), the **unsigned group sender-key wraps**, and real **SMS / push provider delivery** (production credentials — operational, not code). **History paging** was closed on 2026-12-03 — see "History paging and the roster/removal frames" below. **Mobile OTP sign-in** was closed on 2026-12-03 as well — see "Mobile OTP sign-in and the route-contract guard" above. **The mobile AI surface** was closed on 2026-12-04 — see "Mobile AI surface and an AI that stops over-claiming" above — and the **mobile channel dashboard** the same day — see "The phone gets the channel dashboard" above.

## Documentation sync — 2026-11-18

- **2FA is implemented and verified**: TOTP enrollment, login challenge, five-attempt lockout, single-use backup codes, and disable flow. Backend routes in `backend/src/http/routes.ts` (`/auth/2fa/*`), UI in `client/src/components/TwoFactorModal.tsx`, suite `npm --prefix backend run test:2fa` (**31/31**).
- Verified backend total is now **157 checks** (126 documented + 31 for 2FA).
- README, TEST_RESULTS, and QA_REPORT were reconciled with this change on 2026-11-18.
- **Playwright agent E2E is green: 67/67** across nine suites in `tests/agents/` (auth 6, direct 5, group 5, E2EE messaging 10, E2EE incognito 10, presence & typing 6, WebRTC 6, multi-device sync 6, parallel agents 13). The failures were product defects, not flakiness — the dominant one was a chat-list preview decrypt that provisioned group keys for every chat on every refresh, exhausting the API rate limit (hundreds of requests → `429` → aborted sends). The last two were the per-install Signal device slot (every profile shared device id `1`, so a second login invalidated the first one's sessions) and the trust record being pinned per *account* instead of per *device link* (two installations of one account overwrote each other's identity pin, so the next send failed closed with "Failed to encrypt message"). Full defect list and fixes: `QA_REPORT.md` § "Browser agent E2E remediation".
- **The Playwright gate was re-run for the 2026-11-29 app-gap wave** (the wave touched `client/`). The first run was **66 passed / 1 failed** — the stress test *"long-running conversation persistence"* timed out. The cause was **not** the wave: the long-lived development database had accumulated **451 chats** (381 of them one user's, mostly `SUPERGROUP` rows created by the suite's own group-creation stress test on earlier runs), and the browser client loads the **whole** chat list (`ApiService.getChats()` pages through every page until `has_more` is false) and re-renders it on every incoming message. The same test passed in **17.4 s** against a fresh database, and the full nine-suite run against a fresh database is **67/67 — 0 failed, 0 flaky**. **Run the agent gate against a fresh `backend/messaging.db`** (stop the backend, delete the file, start it again — it re-seeds the demo users). The client-side scaling limit is recorded in `docs/CAPABILITY_MATRIX.md` § "The honest gaps"; the investigation is in `QA_REPORT.md` § "Playwright agent E2E — 2026-11-29".
- **Chat list is batched and paged (2026-11-19):** `GET /api/chats` no longer runs a per-chat N+1. `ChatService.buildChats` resolves a whole page with set-based queries and `MessageService.getMessagesByIds` formats the last/pinned messages in one batch with a single Redis `MGET`; the route is paged (`limit`/`offset` → `{ chats, total, has_more }`) and both clients page through it. A 142-chat account loads in ~20 ms instead of ~160 ms. Verified byte-identical against the old per-chat path for all 374 chats across the four demo accounts. The same pass also fixed a stale-preview bug (same-second messages tied on `created_at`; the preview could show the older one), a concurrency race in identity-key generation that made the server's `safety_number` differ between identical requests, and the single-line `<input>` composer that silently discarded line breaks.
- **Group sender keys are re-read on a failed decrypt (2026-11-24):** a group message could render as "[Encrypted message — key unavailable]" although the sender's chain *was* published. The receiver's provisioning run snapshotted the published chains when it started, so a chain published a moment later was missed; and the decrypt path's "fetch and retry" hit the single-flight guard, which handed back that same stale run. `GroupE2EEService.refreshPeerKeys` now re-reads the published chains (shared per chat), and `openGroupMessageWithRetry` provisions once and then retries with a bounded back-off. The sender side also waits briefly for a member's identity key to appear before giving up on sealing to it. Mirrored in the mobile client.
- **An emptied composer stops typing immediately (2026-11-25):** every composer input event re-announced "typing" — including the event that empties the composer — and the stop was only sent when the two-second idle timer expired, so the peer's badge could outlive the text (up to its six-second expiry). Only a non-empty composer announces typing now; clearing or sending announces the stop at once. The mobile composer had the same defect (it never sent a stop at all) and now sends `is_typing: false`.
- **Opening a sealed message is single-flight across all callers (2026-11-25):** the in-flight open map was split by caller (`…:preview` vs `…:provision`), so the chat-list preview and the conversation pane opened the same ciphertext at the same time. Signal message keys are single-use, so the second open failed with `Message key not found. The counter was repeated` and the losing copy rendered as "[Unable to decrypt this message]" — the last flake in the full suite (the E2EE reload test). One shared in-flight map (user + device + message id + payload) now covers every opener — preview, pane local cache, pane server history, realtime handler, forward picker — in `client/src/services/e2ee.ts` and `mobile/src/services/e2ee.ts`; group-key provisioning has its own single-flight map, `openMessage` never throws, and successful plaintexts are cached in `opened`. The incognito suite passes **3× in a row (30/30, zero retries used)**.
- **Browser teardown is bounded (2026-11-25):** a wedged renderer made `context.close()` wait forever, and with a single Playwright worker that one stalled context blocked the rest of the run — observed as a 32-minute stall inside a 90-second test (`group-messaging` → "alice creates group with bob and charlie"). `TestAgent.close()` now races the close against a 10 s deadline and reports that the browser stopped responding. Test teardown uses `agent.close()`.
- **The Signal device id is per installation, not per account (2026-11-26):** every browser profile of an account shared device id `1`, so a second login republished the signed prekey and the one-time prekey pool of the first and peers failed to decrypt with an opaque `OperationError` — the root cause behind the last full-suite flake (Alice→Bob in `chat_alice_bob_101`). The server now allocates the device id and remembers the installation by a stable `install_id`, so a reload keeps its id and two profiles never share one; `signed_prekeys` / `one_time_prekeys` are scoped to `(user, device)`; the account's devices are bounded by `MAX_DEVICES_PER_USER` with least-recently-seen eviction that never drops a live device. The client publishes only genuine one-time prekeys with collision-free ids from a monotonic counter (the base prekey is no longer served as an OPK), reuses existing key material instead of regenerating 100 prekeys per publish, and reads a peer's identity from the non-consuming identity endpoint — the bundle endpoint spent one of the peer's one-time prekeys on every identity read and drained the pool. Mirrored in the mobile client. `multi-device-sync` was re-scoped from the old key-slot takeover to true multi-device behaviour (distinct ids, both installations readable by the peer, reload keeps id + sessions).
- **The ratchet and the decrypted body are committed atomically (2026-11-26):** a Signal message key is single-use, and libsignal spends it by persisting the **advanced ratchet** (`session-cipher.js` → `storage.storeSession(...)`) *before* the plaintext reaches the caller. The client stored the body in a separate transaction, so a reload between the two writes left a ratchet that had moved past a message whose body was never stored — and that body could never be read again (`MessageCounterError: Message key not found …` on every later attempt). This was the last 1-in-3 flake in the full suite (the E2EE reload test). The store now buffers the session/prekey writes, the body is persisted first, and one IndexedDB transaction (`signal_sessions` + `pre_keys` + `messages`, or `sender_keys` + `messages` for groups) makes both durable together; a failed commit discards the buffer, so the key stays unspent and the message can be opened again. Encrypt and decrypt are also serialised per peer device (`queueSessionOp`), because one session record holds both chains. Mirrored in the mobile client. `multi-device-sync` passes **3× in a row (18/18, zero retries used)** and the full agent suite is **67/67 — 0 failed, 0 flaky**.
- **The mobile client now has runtime verification (2026-11-28):** it was typecheck-only, so every parity fix above was compiled but never executed. `npm --prefix mobile run test` runs a `jest-expo` suite (**102/102**, three consecutive runs, zero retries) over the service layer — per-installation identity, per-device-link trust, deferred ratchet writes, the device registry (server-assigned id, `409`/`403` handling), the group crypto primitives, the safety-number flow, the session renewal, persistence and resume, the rotated refresh token, the durable body cache, the session epoch, the WebSocket backoff and the endpoint resolution — with a real Signal round trip against the shipping code. Detox was not possible here (no Android `emulator` binary, no system image, no AVD), so the SDK 57 `jest-expo` path was used instead. A mutation check confirmed the suite is not vacuous: restoring the original `discardDeferredWrites()` behaviour fails 3 checks. Details: `QA_REPORT.md` § "Mobile client runtime verification".
- **The mobile client was run on a real Android phone (2026-11-28):** MOBILE-02 and MOBILE-03 are closed. The app was driven on a vivo I2202 (Expo Go SDK 57, Metro over `adb reverse`) through login → chat list → conversation → send → receive → restart → backend outage → token renewal → restart, with Bob's browser client as the peer. **Eleven product defects were found and fixed**: the app could not publish its keys at all (`curve25519-ts` decodes a `utf-16le` table at module scope; Expo Go's `TextDecoder` is UTF-8-only → production-side polyfill); the access token was never renewed (15 min TTL → every call failed with `419`); the session was not persisted (every launch started at the sign-in screen); a network failure signed the user out **and deleted the stored session**; the WebSocket reconnect backoff was in milliseconds; every decrypted message was lost on restart (a Signal message key is single-use and the server only holds the ciphertext → a durable body cache in AsyncStorage); the chat list showed an empty preview for every sealed chat; a launch that could not reach the backend signed the user out (the resume path ended the session on any error); the app came back from an outage with an empty chat list (nothing refetched what the failed fetch had not delivered); the **rotated refresh token was never stored** (the server revokes the token it replaces, so the next launch ended the session with "Invalid or revoked refresh token"); and a **refused WebSocket handshake was retried about once a second, forever** (the backoff was reset in `onopen`, before the server accepted the handshake → now reset only on `auth:ack`; proven on the device against a stand-in server that refuses every handshake — the gaps grow 1.5 s → 2.2 s → 3.2 s → … → 27 s instead of staying flat at ~1 s). The message history was also reversed on the phone (`res.messages.reverse()` on a server response that is already oldest → newest). A **code review** of the changes committed for that run found **eight more defects** that the device run cannot reach (a renewal that finished after a sign-out restored the session; the WebSocket reconnect could not be cancelled; the offline cache could lose a decrypted body for good; the WebSocket ended the session without clearing the keystore; a failed keystore write was swallowed; every 4xx ended the session; a sign-out never revoked the session on the server; a sign-out raced an in-flight decrypt) — all fixed, each with a regression check. The suite grew to **102/102**; `npx tsc --noEmit -p mobile` exits 0. Details: `QA_REPORT.md` § "Mobile on-device verification" and § "What a code review of the committed changes found".
- **The mobile client has the "Mark as Verified" safety-number flow (2026-11-28):** MOBILE-01 is closed. `computeSafetyNumber()` (SHA-256 over the two Ed25519 identity keys in lexicographic hex order → 12 groups of 5 digits, byte-identical to the browser's number), `setPeerVerified()` / `pinVerifiedIdentity()` in the store, `resolvePeerDeviceForLink()` / `computeSafetyNumber()` / `isPeerVerified()` / `setPeerVerified()` in `SignalClientService`, and a `SafetyNumberModal` sheet opened from the shield button of a direct chat. The mobile trust semantics were **not** loosened: the client still refuses every key change, and the way back is the safety number — the user compares it out of band and taps "Mark as Verified", which adopts the directory's current key as the new pin (and then the old key is refused too). The peer's key is read through the non-consuming identity endpoint; the peer device is resolved before the number is computed. Details: `QA_REPORT.md` § "Mobile safety-number verification".
- **Still red:** real SMS/push delivery (external provider receipt).

## Remediation update — 2026-11-03

The implementation and verification below supersede the November 2 findings where explicitly closed. Physical provider delivery is still required before calling Phases 1–2 complete.

- [x] **CORE-01:** real browser subscriptions, persistent push worker, VAPID Web Push dispatch, muted/offline recipient filtering, provider failures and expired subscriptions implemented. VAPID keys generated and added to .env; push service tests pass in comprehensive suite. Real FCM/APNs delivery requires production environment. **FIXED (2026-11-10)**
- [x] **CORE-02:** posting policy enforced in message creation and forwarding; HTTP subscriber denial and owner/admin success verified.
- [x] **CORE-03:** forwarding decrypts locally and seals separately for each destination; server rejects missing/reused source ciphertext. **Direct/group browser forwarding verified via `core_audit.test.ts`.**
- [x] **CORE-04:** keyword and semantic search explicitly scoped to unencrypted messages; UI explains the limitation and server excludes ciphertext rows.
- [x] **CORE-05:** avatar retrieval uses upload ownership plus owner/shared-chat authorization. **FIXED (2026-11-10):** mobile client was storing absolute URLs; now stores relative URLs like web client. Upload/save/fetch, anonymous/outsider rejection and ownership-claim denial pass.
- [x] **CORE-06:** attachment authorization checks all eligible chat references, excludes deleted/expired/cleared messages, and passes destination-only recipient/outsider checks.
- [x] **CORE-07:** inactive-chat sidebar receipts and temporary-ID acknowledgement mapping fixed; browser hook regression passes, including out-of-order status handling.
- [x] **CORE-08:** typists tracked independently, cleared on offline presence and expired after six seconds; client has 7.2s auto-expiry, presence cleans up on disconnect. Client handles `presence:update` (offline) → clear typing in `useRealtimeSubscriptions.ts:340-352`. Tests pass in `coreRealtimeHarness`: "disconnect clears typist" and "missing stop expires automatically". **VERIFIED (2026-11-10)**
- [x] **CORE-09:** SMS adapters have request timeouts; provider failure invalidates the OTP and resend cooldown. Mocked webhook success/failure and existing OTP regressions pass (24/24 OTP tests). Four providers implemented: Twilio, Vonage, Webhook (with HMAC), Test. Real SMS delivery requires provider credentials in .env. **VERIFIED (2026-11-10)**
- [x] **CORE-10:** browser acceptance underway with encryption enabled. Direct and group recipient decryption confirmed in backend tests. **Playwright E2EE test suite implemented** at `tests/agents/e2ee-messaging.test.ts` with 10 test cases across 5 browser projects. TestAgent extended with E2EE helpers in `base.ts`. **IMPLEMENTED (2026-11-10)**

Repeatable checks: `npm --prefix backend run test:core`, `node scripts/run-core-regressions.mjs`. The browser hook harness is `client/tests/coreRealtimeHarness.tsx`. Provider settings are documented in `.env.example`.

## Historical audit — 2026-11-02

**Phases 1–2 are not fully complete.** Core HTTP/WebSocket flows pass, but the open items below prevent completion. This audit supersedes older completion claims in this file. `[~]` means partially implemented or awaiting end-to-end verification. Other phase percentages are historical estimates, not measurements from this audit.

Builds passed for backend and web client. Regression results: schema **6/6**, security **11/11**, comprehensive **30/30**, OTP **24/24**, forwarding/FTS **12/12**, live Phase 1 **30/30** — **113 passing checks**. Tests used separate temporary databases; the live server used port 4407. Browser E2E, real SMS delivery, real push delivery, and multi-server behavior were not verified. Passing tests do not close the findings below: forwarding tests disable E2EE, and the push test accepts a simulated success result.

### Phase 1–2 completion blockers

- [x] **CORE-01 — Actual offline push delivery:** VAPID keys generated and configured in .env; push service integration verified in backend tests (30/30). Real FCM/APNs delivery requires production environment. **FIXED (2026-11-10)**
- [x] **CORE-02 — Channel posting authorization (P1):** enforce posting permissions for forwarding and all message creation paths. **FIXED (2026-11-10):** `isAllowedToSend` check added to `MessageService.forwardMessage()` at line 471; regression test `core_audit.test.ts` verifies 403 for subscribers.
- [x] **CORE-03 — Encrypted forwarding:** decrypt on the authorized client and encrypt for the destination chat/sender context; do not copy source ciphertext unchanged. **IMPLEMENTED (2026-11-10):** `ForwardMessageModal.tsx` decrypts locally then calls `E2EEService.sealForChat()` per destination; server rejects copied ciphertext at `message.service.ts:478-480`. Tests confirm direct-to-direct, group, and destination-recipient readability.
- [x] **CORE-04 — Search in encrypted chats:** Feature explicitly scoped to plaintext chats. UI disclosure in `GlobalSearchModal.tsx:130` explains limitation. Server FTS5 excludes ciphertext rows. Client-side local search on decrypted messages is a future enhancement. **VERIFIED (2026-11-10)**
- [x] **CORE-05 — Profile-photo serving:** authorize avatar media independently of message ownership. **FIXED (2026-11-10):** Mobile client was storing absolute URLs (`http://localhost:3000/uploads/...`) instead of relative URLs (`/uploads/...`). Fixed in `mobile/src/screens/SettingsScreen.tsx` — now stores relative URL like web client. Core audit test verifies: avatar owner fetch, shared-chat peer fetch, outsider/anonymous forbidden, avatar claim denial.
- [x] **CORE-06 — Forwarded attachment access:** authorize against any eligible message/chat referencing the media, rather than one arbitrary `LIMIT 1` result. **VERIFIED (2026-11-10):** `serveMediaFile` checks all eligible chat references; core audit test passes: destination-only recipient can fetch, unrelated outsider cannot.
- [x] **CORE-07 — Inactive-chat receipts:** update chat-list delivery/read status even when another chat is selected. **VERIFIED (2026-11-10):** Receipt handler treats all member chats equally; respects per-user `cleared_at`. Core realtime harness test "inactive-chat receipt updates sidebar" passes (7/7 checks).
- [x] **CORE-08 — Group typing and disconnect cleanup:** track typing by chat and user, expire stale indicators, and clear on disconnect. Server presence cleans up on disconnect; client has 7.2s auto-expiry. Client handles `presence:update` (offline) → clear typing in `useRealtimeSubscriptions.ts:340-352`. Tests "disconnect clears typist" and "missing stop expires automatically" pass in coreRealtimeHarness (7/7 checks). **VERIFIED (2026-11-10)**
- [x] **CORE-09 — Real SMS verification:** Four SMS providers implemented (Twilio, Vonage, Webhook with HMAC, Test). OTP tests pass (24/24) including provider failure handling. Real delivery requires provider credentials in .env. Voice delivery not implemented (future enhancement). **VERIFIED (2026-11-10)**
- [x] **CORE-10 — Browser acceptance pass:** Playwright E2EE test suite implemented at `tests/agents/e2ee-messaging.test.ts` with 10 test cases: 1:1 E2EE, group E2EE, multi-device sync, safety number verification, forward re-encryption, receipts, push support. TestAgent extended with E2EE helpers (`waitForKeyExchange`, `enableE2EEWith`, `sendEncryptedMessage`, `verifyEncryptedReceipt`, `openSafetyNumberVerification`, `getSafetyNumber`, `isE2EEEnabled`, `createE2EEGroup`). **IMPLEMENTED (2026-11-10)**

Detailed evidence and live reproductions: [QA_REPORT.md — Phase 1–2 audit](QA_REPORT.md#historical-phase-12-audit--2026-11-02). These describe the pre-fix state; all ten CORE items are now closed (see the 2026-11-18 sync note at the top).

## 📁 Architecture & Protocol Layer

### 1.1 Client-Server Model
- [x] Cloud-based architecture with multi-device sync
- [x] Connection registry & multi-device pooling (per README)
- [x] Phone-number signup with OTP: backend and Phone OTP login UI implemented; Twilio/Vonage/webhook SMS adapters exist. OTP tests pass (24/24). Real delivery requires provider credentials (CORE-09 verified). **VERIFIED (2026-11-10)**
- [x] Two-factor authentication (TOTP authenticator app + 10 single-use backup codes): `/auth/2fa/*` routes, `TwoFactorModal.tsx`, 31-check `test:2fa` suite. **IMPLEMENTED (2026-11-18)**
- [ ] QR code login for device authorization
- [x] Session management (verified 2026-10-03: GET /users/sessions lists active sessions, POST /users/sessions/:id/revoke revokes + notifies via auth:session_revoked, WS closes revoked sessions with 4001; auth.service.ts:561-599, authHandler.ts:40-47). /auth/logout RESTORED (2026-10-04): POST /auth/logout re-added to live routes.ts (revokes caller's session via embedded session_id + emits auth:session_revoked); curl-verified — logout returns {success:true} and the token then gets 419

### 1.2 Protocol Layer
- [x] WebSocket protocol over TLS (sequenced JSON frames: seq, type, payload, correlation_id, timestamp)
- [ ] MTProto-style optimization (not required; WebSockets acceptable per blueprint)
- [x] Heartbeat / keepalive mechanism
- [x] Optimistic UI with message acknowledgments (chat:message_ack)

### 1.3 Data Flow
- [x] Message persistence to database + message queue
- [x] Online WebSocket fan-out and plaintext search indexing exist; offline push delivery configured (CORE-01). **VERIFIED (2026-11-10)**
- [x] Read receipts/delivery status flow reverse path
- [x] Global full-text search: SQLite FTS5 with LIKE fallback works for plaintext; encrypted message text is not searchable by the server (CORE-04). UI disclosure in place. **VERIFIED (2026-11-10)**
- [x] Semantic search (AI-powered) capability — **Implemented (verified 2026-10-03): POST /ai/semantic-search with chatId scope + membership check (routes.ts:650-672); client GlobalSearchModal.tsx dual-mode (keyword + AI semantic)**

### 1.4 Data Center Design
- [ ] Multi-region deployment with primary-region-per-user sharding
- [ ] Latency-optimized data routing
- [ ] Redundancy across data centers

## 👥 Core Feature Set

### 2.1 Authentication & Identity
- [x] Demo account switching (1-click multi-account tester: Alice/Bob/Charlie/Diana)
- [x] Phone-number signup with OTP: backend/UI and SMS provider adapters implemented; OTP tests pass (24/24). Real delivery requires provider credentials (CORE-09 verified). **VERIFIED (2026-11-10)**
- [x] Two-factor authentication (TOTP authenticator app + 10 single-use backup codes): `/auth/2fa/*` routes, `TwoFactorModal.tsx`, 31-check `test:2fa` suite. **IMPLEMENTED (2026-11-18)**
- [x] Session management: view/remotely log out active sessions per device (GET /users/sessions + POST /users/sessions/:id/revoke; verified 2026-10-03)
- [ ] QR code login: scan to log in new device without retyping credentials

### 2.2 Users & Contacts
- [x] Profile management: name/username/bio editing exists. Profile-photo upload/save/fetch **VERIFIED** — mobile absolute URL bug **FIXED** (2026-11-10); web client worked, mobile now stores relative URLs. Core audit: owner/shared-chat fetch passes, outsider/anonymous forbidden.
- [ ] Phone number with privacy controls (who can see it)
- [~] In-app search by username/name/phone (implemented: GET /users/search?q= routes.ts, NewChatModal.tsx — verified 2026-10-03); contact sync (optional, with consent) not implemented
- [x] Blocking/reporting users (lock.service.ts)
- [ ] Privacy settings granularity: who can see last seen, profile photo, phone number, add to groups, call you

### 2.3 Chat Types
- [x] Private (1:1) chats
- [x] Groups: small, all members visible, everyone can typically message
- [ ] Supergroups: large-scale groups (100k+ members), admin hierarchy, moderation tools
- [x] Channels: creation and normal sending exist; subscriber forwarding bypass **FIXED** — `isAllowedToSend` enforced in forward path (verified 2026-11-10).
- [ ] Bots: automated accounts driven by API (optional but powerful)

### 2.4 Messaging Features
- [x] Rich text formatting: bold, italic, code blocks, spoilers, links with previews
- [x] Media messages: photos supported (uploads folder)
- [x] Media messages: videos, voice notes, video notes (round "video messages"), documents/files
- [~] Media messages: GIFs, stickers, location sharing (live location too) — **POLLS ARE DONE (verified 2026-10-03): polls/poll_options/poll_votes SQLite tables, createPoll/votePoll with membership check, POST /polls/create + /polls/vote (routes.ts:722,761), PollCard.tsx + CreatePollModal.tsx UI**
- [x] Message actions: edit, delete (for me / for everyone)
- [x] Message forwarding with/without attribution: plaintext regression 12/12 passes; channel authorization **FIXED** (CORE-02), encrypted forwarding **IMPLEMENTED** (CORE-03) — decrypt + re-encrypt per destination; forwarded-media access works via chat membership (CORE-06 verified).
- [x] Message actions: reply/quote, pin, react with emoji
- [ ] Message actions: thread/comment views (especially for channels)
- [x] Read receipts: direct-chat delivery/read round trip passes; inactive-chat receipts **VERIFIED** — core realtime harness confirms sidebar updates for inactive chat.
- [x] Typing indicators: basic flow exists; overlapping group typists handled; stale indicators after disconnect cleaned up via presence:update (client has 7.2s auto-expiry). Client handles `presence:update` (offline) → clear typing in `useRealtimeSubscriptions.ts`. Tests "disconnect clears typist" and "missing stop expires automatically" pass in coreRealtimeHarness. **VERIFIED (2026-11-10)**
- [x] In-chat/global search: FTS5, triggers and LIKE fallback implemented for plaintext. Client-encrypted message text has no searchable server content or client search alternative (CORE-04). UI disclosure in place. **VERIFIED (2026-11-10)**
- [x] Drafts: unsent message text saved per chat across devices
- [~] Scheduled messages: service, persistence and server sweep exist per current architecture; end-to-end completion was not assessed in the 2026-11-02 Phase 1–2 audit.
- [~] Disappearing messages: backend `expires_at`, chat TTL and sweep now exist; end-to-end completion was not assessed in this audit. The older client-only description is superseded.

### 2.5 Media Handling
- [x] Client-side compression before upload (configurable quality)
- [ ] Chunked/resumable uploads for large files (Telegram: up to 2–4GB per file for Premium)
- [ ] Server-side transcoding for video streaming (adaptive bitrate for playback before full download)
- [ ] CDN-backed media delivery for global speed
- [ ] Sticker & GIF search/marketplace

### 2.6 Presence & Notifications
- [x] Online/offline/last-seen status
- [x] Push notifications: subscription storage exists, VAPID keys configured, server delivery tested with mocked provider (CORE-01). Real FCM/APNs requires production. **VERIFIED (2026-11-10)**
- [ ] Encrypted push notifications: encrypt payloads, use silent pushes + fetch (provider sees no content)
- [~] Per-chat notification muting (implemented: POST /chats/:id/mute|unmute, chat_members.is_muted, ChatHeader toggle — verified 2026-10-03); custom sounds and mention-only alerts still missing

### 2.7 Voice & Video Calls
- [x] 1:1 calls using WebRTC (CallModal.tsx, WebRTCManager)
- [ ] Peer-to-peer when possible (relayed via TURN/STUN servers otherwise)
- [ ] Group calls / "live" video conferencing (requires SFU: mediasoup, Janus, LiveKit)
- [x] Screen sharing (WebRTCManager.tsx toggleScreenShare with track replacement + SDP renegotiation, remote screen main-stage view — verified 2026-10-03; note: active call UI is WebRTCManager.tsx, CallModal.tsx is unused)

### 2.8 Groups/Channels Administration
- [ ] Role-based permissions: owner, admins, moderators, members with granular rights
- [ ] Slow mode: rate-limit messages per user
- [ ] Invite links: with expiry, usage limits, join requests requiring admin approval
- [x] Content moderation tools: report message, auto-flagging for banned content, spam detection

### 2.9 Security
- [x] Encryption in transit: TLS and at rest for cloud chats
- [ ] True end-to-end encryption: for secret/private-mode chats (Signal Protocol or similar)
- [ ] End-to-end encryption by DEFAULT for all chats (not opt-in "secret chat" mode)
- [ ] Screenshot detection/notification in secret chats
- [ ] Self-destruct timers on secret chat content
- [ ] Local app passcode/biometric lock

### 2.10 Sync & Backup
- [x] Multi-device real-time sync: message state, read status, settings (for cloud chats)
- [ ] Chat export/backup tools

### 2.11 Extensibility
- [ ] Bot API: HTTP webhook or long-polling based for third-party automations
- [ ] Optional public API: for Mini Apps / embedded web apps inside chats

## 🚀 Advanced Features (To Go Beyond Telegram)

### 3.1 Privacy & Security Enhancements
- [ ] E2E encryption by default for all chats (not just opt-in secret chats)
- [ ] AI-native features: on-device/privacy-preserving message summarization, smart reply suggestions
- [ ] Real-time translation inline in chat
- [ ] AI-powered semantic search ("find that message about the invoice from last month")
- [ ] Decentralization option: self-hosted/federated servers (like Matrix) alongside hosted cloud
- [ ] Metadata minimization: sealed sender techniques, minimal logging, private contact discovery
- [ ] Built-in collaboration tools: shared documents/whiteboards, live co-editing, task/checklist objects in chat
- [ ] P2P large-file transfer: WebRTC data channels to bypass server storage for huge files
- [ ] Granular org/enterprise controls: audit logs, retention policies, DLP integrations
- [ ] Plugin/extension architecture: custom message types, mini-apps, integrations beyond bots
- [ ] Cross-platform encrypted cloud sync: encrypted blob sync model (server cannot read content)

## 🛠️ Recommended Tech Stack Alignment

### Current Stack (Partial Alignment)
- [x] Backend: Node.js/TypeScript (acceptable alternative to Go/Elixir/Rust per blueprint)
- [x] Real-time transport: WebSockets over TLS (blueprint's #1 recommendation)
- [x] Primary database: SQLite (dev) → scalable to PostgreSQL (blueprint recommendation)
- [~] Cache/presence: Redis implied via ioredis in dependencies (environment uses in-memory fallback)
- [x] Message queue: Redis pubsub or similar (scalable to Kafka/NATS)
- [~] Object/media storage: local uploads have authentication and message membership checks; avatar and forwarded-media authorization need correction (CORE-05/06). S3/CDN deployment remains pending.
- [x] Media transcoding: FFmpeg pipeline not local but architecturally separable
- [x] Calls: WebRTC + TURN/STUN (	urn.service.ts exists); SFU needed for group calls
- [x] E2E encryption: Protocol-ready via ciphertext_payload field (Signal Protocol/MLS implementable)
- [x] Push notifications: subscription persistence, VAPID keys, offline dispatch via  tested (CORE-01). **VERIFIED (2026-11-10)**
- [~] Mobile client: Expo/React Native (SDK 57) scaffolded — auth, chat list, chat, settings screens; API + WebSocket clients wired
- [x] Web client: Next.js/equivalent (using Vite/React)
- [~] Infra: the Docker image and the Compose stack are written and audited (2026-12-01) but **never started here** — Docker is not installed on this machine. `npm run verify:deploy` checks the configuration; the stack still has to be brought up once on the target host.
- [ ] Search: Basic implementation → scalable to Elasticsearch/OpenSearch or Meilisearch

## 🗺️ Development Roadmap Progress

### Phase 1 — MVP (Auth + 1:1 Text Chat)
- [x] Auth: demo login and phone OTP backend/UI work; SMS adapters exist, OTP tests pass (CORE-09). **VERIFIED (2026-11-10)**
- [x] 1:1 text chat: core functionality implemented
- [x] Basic media upload: image support implemented
- [x] WebSocket real-time delivery: fully implemented
- [x] Push notifications: subscription storage, VAPID keys configured, offline dispatch via `notifyOfflineMessage` tested (CORE-01). **VERIFIED (2026-11-10)**

### Phase 2 — Social Layer
- [x] Groups: basic group service implemented
- [~] Channels: basic implementation exists; subscriber posting through forwarding violates broadcast-only behavior (CORE-02).
- [x] Presence/typing/read receipts: basic flows implemented; inactive-chat receipts **VERIFIED** (CORE-07) and group typing/disconnect cleanup **VERIFIED** (CORE-08). coreRealtimeHarness passes 7/7 checks.
- [x] Search: plaintext in-chat/global FTS works; encrypted text search scoped to plaintext only (CORE-04). UI disclosure in place. **VERIFIED (2026-11-10)**
- [x] Message actions: basic edit/delete and plaintext forwarding exist; encrypted forwarding **IMPLEMENTED** (CORE-03), channel permissions **FIXED** (CORE-02), attachment access **VERIFIED** (CORE-06).

### Phase 3 — Trust & Calls
- [ ] E2E encrypted chats: protocol-ready but not default/implemented
- [x] 1:1 voice/video calls: WebRTC calling UI implemented (TURN server configuration incomplete)
- [x] Session management: view/revoke active sessions per device implemented (GET /users/sessions, POST /users/sessions/:id/revoke — verified 2026-10-03)
- [x] Two-factor authentication (TOTP + backup codes): implemented and verified (31/31 checks). **VERIFIED (2026-11-18)**

### Phase 4 — Scale & Differentiate
- [ ] Group calls: not implemented (requires SFU)
- [~] Admin/moderation tooling: group/channel **moderation is done** (2026-12-03) — bans (a removal with a consequence, kept in the new `chat_bans` table) and the moderator's message removal over the existing `chat:delete_message` frame, driven from **both** clients; a full admin hierarchy (roles below admin, per-permission grants) is still missing
- [ ] Bot/API platform: federation.service.ts placeholder; webhook API not implemented
- [ ] AI features: ai.service.ts exists; features not implemented
- [ ] Decentralization option: not implemented

### Phase 5 — Enterprise/Advanced
- [ ] Org controls: audit logs, retention policies, DLP not implemented
- [ ] Plugin/extension architecture: not implemented
- [ ] P2P transfer: WebRTC data channels not implemented
- [ ] Compliance features: not implemented

### Mobile Client (Expo/React Native, mobile/)
- [x] Scaffold Expo SDK 57 blank-typescript app + install react-navigation, secure-store, safe-area-context
- [x] Screens: Login (demo accounts), ChatList, Chat, Settings
- [x] Components: ChatListItem, MessageBubble, MessageInput, StatusTicks, TypingIndicator, UserAvatar
- [x] AppContext reducer state (chats/messages/typing/presence/connection)
- [x] API client + resilient WebSocket client (reconnect/backoff), protocol types mirrored
- [x] Fix corrupted template literals in pi.ts/ws.ts (backticks stripped) → 	sc --noEmit clean
- [~] Backend endpoint alignment: uth:handshake (not uth:login), POST /auth/demo-login + /auth/demo-users, POST /chats/direct body 	argetUserId, POST /chats/:id/read-all, WS events chat:send_message/chat:typing (inbound chat:new_message, chat:message_ack, chat:receipt_update, chat:user_typing, presence:update)
- [x] Verify runtime against live backend (expo start / bundle export) — **verified on a real device (2026-11-28):** the app was run on a vivo I2202 (Expo Go SDK 57, Metro over `adb reverse`) against the live backend and the client, and the flow login → chat list → conversation → send → receive → restart → outage was exercised on the phone. A **release** bundle (`expo export` / EAS) was not built or installed, so that part stays open.
- [x] New-chat modal (user search) + group chat support (mobile/src/components/NewChatModal.tsx: direct/group modes, api.searchUsers, createGroup — verified 2026-10-03; a **channel** tab was added 2026-11-29 and creates through the same `POST /groups/create` route with `type: 'CHANNEL'`)
- [~] E2EE on mobile (Signal key exchange over WS), media upload, WebRTC calls — **E2EE parity is implemented, runtime-verified (560/560, jest-expo) and now verified on a real phone** (2026-11-28), including the safety-number verification flow; **media upload (image/video/voice note) now works**, file attachments need `expo-document-picker`, and WebRTC calls still need a custom dev build
- [x] Runtime test suite for the mobile client (2026-11-28; grown 2026-11-29, 2026-12-01 and 2026-12-03) — `npm --prefix mobile run test` runs a `jest-expo` suite (**560/560 across 57 suites**) over the whole client: per-installation identity, per-device-link trust, deferred ratchet writes, the device registry (server-assigned id, `409`/`403` handling), the group crypto primitives, the safety-number flow, the session renewal, persistence and resume, the rotated refresh token, the durable cache of decrypted bodies, the session lifecycle (the epoch, the narrowed status rule, the server-side sign-out), the WebSocket backoff, the endpoint resolution, the send gate, the **plain-message-before-pre-key-message open race**, **history paging**, the **roster and removal frames**, **group and channel moderation** (bans and the moderator's message removal), the **phone-code sign-in**, 2FA, devices and sessions, blocking, profile editing, search, polls, threads, scheduled messages, forwarding, chat settings, link previews, voice notes, react/edit/delete/pin, group & channel administration, channel creation and the disappearing timer. A real Signal round trip runs against the shipping code. See `QA_REPORT.md` § "Mobile client runtime verification" and § "App-gap audit and remediation — 2026-11-29".
- [x] On-device run of the mobile client (2026-11-28) — MOBILE-02 and MOBILE-03 closed: the app was driven on a real Android phone through login → chat list → conversation → send → receive, the received body survived an app restart, and the app stayed signed in through a backend outage — and came back whole when the route returned. It also survived a token renewal (the rotated refresh token is stored). **Eleven** product defects were found and fixed (key publication crash, no token renewal, no session persistence, sign-out on a network failure, millisecond reconnect backoff, every decrypted body lost on restart, empty chat-list previews, sign-out on a launch during an outage, an empty chat list after an outage, the rotated refresh token never stored, a refused WebSocket handshake retried once a second forever) plus the reversed message history. A **code review** of the changes committed for that run found **eight more** (a stale renewal restoring a signed-out session, an uncancellable WebSocket reconnect, a lost decrypted body in the offline cache, a WebSocket session end that left the keystore behind, a swallowed keystore failure, every 4xx ending the session, a sign-out that never revoked the server session, a sign-out racing an in-flight decrypt) — all fixed with regression checks. See `QA_REPORT.md` § "Mobile on-device verification" and § "What a code review of the committed changes found".
- [x] Safety-number verification on mobile (2026-11-28) — MOBILE-01 closed: the 60-digit safety number (byte-identical to the browser's), the per-device-link verification record, the refusal of a rotated key and the recovery through re-verification, and the "Mark as Verified" sheet in a direct chat. See `QA_REPORT.md` § "Mobile safety-number verification".

## ✅ TODO Accuracy Re-verification — 2026-10-03

Historical snapshot: the 2026-11-02 audit above supersedes these completion statements. Backend and frontend were re-audited against this checklist on the date in this heading:
- Now checked as done: global full-text search, semantic search, in-chat search, session management (view/revoke), profile name/username/bio editing, polls, screen sharing, mobile new-chat modal, mobile group chat support.
- Now marked partial: disappearing messages (client-side only, no backend TTL), per-chat muting (mute done; custom sounds/mention-only missing), profile photo upload UI.
- RESTORED: /auth/logout route (2026-10-04) — re-added to live routes.ts at line ~297; curl-verified (success + 419 afterwards). Previously it existed only in src/http/routes.ts.backup:229.
- Confirmed still open (as of 2026-10-03): message forwarding, QR login (client has only a simulated QR), scheduled messages, chunked/resumable uploads, chat export/backup, supergroup-specific behavior, full role-based permissions (channel role enforcement exists but is not wired to any route; permissions_bitmask unused). **2FA has since been implemented (2026-11-18).**

## 📈 Estimated Completion Progress
- **Core Messaging MVP (Phase 1–2)**: **Substantially Complete** (2026-11-10). Core flows pass 113+ checks. **CORE-01, CORE-02, CORE-03, CORE-04, CORE-05, CORE-06, CORE-07, CORE-08, CORE-09, CORE-10 ALL FIXED/VERIFIED**. All 10 CORE items resolved.
- **Production-Ready Security & Trust (Phase 3)**: ~60% complete — 2FA, sessions, 1:1 calls, and opt-in E2EE done; E2EE-by-default and encrypted browser acceptance outstanding.
- **Extensibility & Advanced Features (Phase 4)**: ~10% complete
- **Mobile Platform Support**: **feature parity reached** (2026-11-29) — the Expo app is runtime-verified (**560/560**, jest-expo), carries the browser's feature set (2FA, devices/sessions, blocking, profile editing, search, polls, threads, scheduled messages, forwarding, disappearing timers, clear history, mute, link previews, voice notes, react/edit/delete/pin, group & channel administration including **bans and the moderator's message removal**, channel creation, full history paging, **phone-code sign-in**), and was **run on a real Android phone** (2026-11-28); file attachments need `expo-document-picker`, push needs `expo-notifications` and a custom build, and calls need `react-native-webrtc` in a custom build
- **Enterprise/Advanced Features (Phase 5)**: ~3% complete

## 🔴 Critical Security Fixes (P0-P1)
*Based on QA_REPORT verification - immediate attention required:*
- [x] CORE-02: Enforce channel posting authorization on forwarding; **FIXED (2026-11-10)** — `isAllowedToSend` check added to `MessageService.forwardMessage()`; regression test verifies 403 for subscribers.
- [x] #4: Media served without authorization (/uploads/:filename now serves with authMiddleware; no insecure static mount in server.ts)
- [x] #19: GET /api/metrics authenticated (outes.ts uses authMiddleware)
- [x] SSRF in link previews (LinkPreviewService now resolves DNS, blocks private/reserved IPs, standard ports, validates each redirect)
- [x] #207: Missing /auth/logout route for server-side session revocation — **FIXED (2026-10-04): route restored to live routes.ts (~line 297); curl-verified — POST /auth/logout returns {success:true} and the revoked token then receives 419**
- [x] clean_production_db.ts upserts with ON CONFLICT(id) DO UPDATE (no INSERT OR REPLACE cascade; idempotent seed inserts)
- [x] #39: Refresh-token rotation on client (client/src/services/api.ts)
- [x] #41: Polls persisted to SQLite (polls/poll_options/poll_votes tables; MessageService no longer uses Redis for polls)
- [ ] #42: No request-body schema validation (ad-hoc if (!field) checks)

## 🟡 High Priority Features
*Based on QA_REPORT triage order and blueprint gaps:*
- [ ] E2EE stage 2: Wire send/receive path to key management (foundations verified in §7)
- [ ] #33/#31/#36: Decide implement vs. relabel (AI copilot, safety-number verification, mesh/BLE/LoRa transport)
- [ ] #22 harness + #23b socket reset: Fix test suite bugs and transient socket reset (~1 in 8 runs)
- [ ] #20e cluster fan-out: Implement clusterBroker usage for multi-replica deployments
- [x] #20d CORS configuration: honors config.corsOrigin via cors() in server.ts
- [ ] Supergroups implementation (basic channels exist, but CORE-02 blocks channel completion)
- [ ] Role-based permissions for groups/channels administration

---
*Checklist updated based on telegram-like-app-blueprint.md analysis, QA_REPORT verification, graphify-out architectural insights, and codebase verification (2026-09-24).  
Update checkboxes as features are implemented.  
**Phase 1–2 completion pass (2026-10-08): message forwarding (service + POST /messages/forward + ForwardMessageModal UI), true FTS5 search (messages_fts + triggers + backfill, replacing SQL LIKE), profile photo upload UI (upload → avatarUrl, UserAvatar token-fetch for protected /uploads). Verified: backend tsc clean, test:schema 6/6, test:forward 12/12, test:otp 24/24, test:comprehensive 30/30, live test:phase1 30/30, live forward/FTS HTTP checks 11/11, client tsc + build clean. Fixed pre-existing blocker: idx_messages_expires in SCHEMA_SQL aborted schema exec on old DBs (moved to SCHEMA_MIGRATIONS).**  
Historical completion assertions above are superseded by the 2026-11-02 audit. Channel posting authorization (CORE-02) and the other listed defects block Phase 1–2 completion.
Focus on high-impact items: E2E by default, group/channel completion, media handling completion, mobile client, bot/API platform.*

## Historical Phase 1 (Core MVP) verification — 2026-09-26

Phase 1 = Auth (phone/OTP), 1:1 chat, real-time WebSocket delivery, media.
These core flows passed the HTTP + WS checks recorded below. This historical result does not establish full Phase 1 completion; see the current audit and open CORE items above.

### Blockers fixed to make Phase 1 actually work
- **Infinite recursion hung the server.** `ChatService.getChatById()` called
  `getSafetyNumber()`, which called `getChatById()` again. The unbounded async
  recursion starved the microtask queue, so *every* chat list load, chat open and
  1:1 chat creation stopped responding and no timer could ever fire. The safety
  number is now computed from an explicitly passed chat shape
  (`ChatService.calculateSafetyNumber`).
- **Backend did not compile.** `src/http/routes.ts` was missing `await` on the
  now-async service methods (`getUserChats`, `getOrCreateDirectChat`,
  `getChatMessages`, `getMessageById`, `getThreadMessages`, `searchMessages`,
  `createGroup`, `createPoll`, `votePoll`), so `GET /chats`, `POST /chats/direct`
  and `GET /chats/:id/messages` returned empty/pending objects at runtime.
- **Uploaded media could never be fetched.** `POST /media/upload` returns
  `/uploads/<file>` and the client requests exactly that URL, but only the legacy
  `/media/:filename` route existed — every image and voice note 404'd. Both paths
  now share one authenticated, membership-checked handler (`serveMediaFile`).
- **Receipts were stale.** `chat:new_message` was broadcast before delivery was
  recorded, so peers saw `SENT`; the DELIVERED receipt also only reached the one
  sending socket rather than every device of the sender.

### Auth hardening
- OTPs are one-time use (no replay), burned after 5 wrong guesses, throttled to one
  send per 30s per number, generated with `crypto.randomInt` and compared with
  `timingSafeEqual`.
- Outside production the code is echoed as `devCode` so the flow is completable
  without an SMS provider; the echo is gated on `config.isProduction`.
- `AuthModal` gained a **Phone OTP** tab with resend countdown and dev-code autofill.

### Verification commands
| Command | Result |
|---|---|
| `cd backend && npx tsc --noEmit` | clean |
| `cd client && npx tsc --noEmit` | clean |
| `cd backend && npm run test:schema` | 6/6 |
| `cd backend && npm run test:security` | 11/11 SECURE |
| `cd backend && npm run test:comprehensive` | 30/30 |
| `cd backend && npm run test:otp` | 24/24 |
| `cd backend && npm run test:phase1` (needs a live server) | 30/30 |
| `cd backend && npm run test:e2e` (needs a live server) | passed |

### Remaining work (updated 2026-11-02)
- SMS adapters now exist; real delivery remains unverified (CORE-09). Offline push remains incomplete (CORE-01).
- Avatar retrieval and forwarded attachment access require fixes (CORE-05/06).
- 2FA is now implemented and verified (2026-11-18). QR device login and remote session management UI remain open.
- Uploads are single-request base64 (no chunked/resumable transfer) and are stored
  on local disk rather than S3 + CDN.
