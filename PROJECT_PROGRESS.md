# PROJECT_PROGRESS — Twine messenger

Persistent status file for the Twine real-time messaging platform.
Last verified checkpoint: **the browser chat list is paged (2026-12-08)** — the
one measurable performance defect left in the browser is closed. The sidebar used
to download **every** conversation of the account and render them all, which is
what made the Playwright stress test time out against a long-lived database with
~380 extra groups (17 s against a fresh one). The list is now loaded **one page
at a time** (50 rows) over an **opaque keyset cursor** (`updated_at|id` — the
stamp has second resolution, so the id is the tie-break), the **filter** and the
**search** moved to the server (a paged list cannot be filtered over the rows a
client happens to hold), a conversation outside the loaded window is still
openable through `GET /chats/:id`, and the account badge reads the server's
`unread_total` instead of guessing from the rows in hand. The previous
checkpoint was the stale-row cleanup of 2026-12-08 — five checklist
rows still described a state the code had already left behind, and each was
checked against the code before it was corrected: the phone's **file attachments**
shipped on 2026-12-05, the mobile suite is **793/793 across 71 suites** (not
560/560), **"E2EE stage 2"** (wire the send/receive path to key management) has
been wired and ratcheted for months, the **#22 harness** bug (a self-direct-chat
assertion that never `await`ed its promise, so it could not fail) is fixed, and
the phone's **scroll prepend** *was* driven on the hardware on 2026-12-07.
`#23b` (the transient socket reset) is **kept open** and re-scoped, because the
spec that reported it is an untracked scratch file that no longer runs. The
previous checkpoint was the free-provider wave of 2026-12-07 — the platform was
framed as if four things needed a paid service (an SMS gateway, a push
provider, object storage and a TURN server). Three of the four were never paid
at all and the fourth has a free path. The one-time code now travels **by email
over SMTP** with the server's own client (no gateway, no per-message bill), one
`identifier` field carries a phone number **or** an address, media lives on
**local disk** by default with an **S3-compatible** backend (MinIO, Cloudflare
R2 — both free tiers) when you want one, TURN is the **bundled coturn** with the
managed Metered key optional, and the **Web Push** path was already free
(VAPID) — the old *"FCM/APNs are paid and blocking us"* framing was wrong. One
real defect came out of the wave: a provider that could not even be *created*
(`SMS_PROVIDER=none`) left a **usable stored code and a resend cooldown** — the
provider is now built inside the try/catch and a failure deletes both. (Before
that, the Azure deployment fix of 2026-12-07 — see **§10** and
`docs/AZURE_DEPLOYMENT.md` — and the voice-note wave of 2026-12-07.)

> This file names its checkpoint **by content, not by SHA**. The history was
> rewritten once (to remove an AI co-author trailer), so a SHA pinned here
> would rot the next time the tip is rewritten.

Update this file **in the same commit** as any change it describes. It is the
single place that says what is actually working, what is half-working, and what
is still open. Claims here are backed by a gate run or a device run — never by
intention.

---

## 1. Project shape

| Area | Path | Stack |
|---|---|---|
| Backend | `backend/` | Express + `ws` + SQLite (`node:sqlite`) + Redis (presence) + Signal-protocol server halves |
| Browser client | `client/` | React + Vite + TypeScript, WebCrypto, `libsignal-protocol-typescript` |
| Mobile client | `mobile/` | Expo SDK 57 (Expo Go), React Native, `jest-expo` suite, `libsignal-protocol-typescript` |
| Agent E2E | `tests/agents/` | Playwright (chromium), 73 tests across 9 suites |
| Deployment | `docker-compose.yml`, `docker-compose.coturn.yml`, `Dockerfile` | Docker **not installed on this machine** — the compose stack has never been built here |

Ports: backend `4000` (REST + `/ws`), client `3000`, Metro `8081`, TURN `coturn`.
Demo accounts: `alice`/`bob`/`charlie`/`diana`, password `password123`, seeded
outside production only (`SEED_DEMO_USERS=true` opts in).

---

## 2. Verified working (gate- or device-proven)

### Messaging and realtime
- Direct + group + channel messaging, REST and WebSocket, sequenced frames
  (`seq`/`type`/`payload`/`correlation_id`/`timestamp`) — `backend/src/types/protocol.ts`.
- **E2EE for direct chats and groups** (Signal X3DH + Double Ratchet). The server
  stores only public halves and opaque group sender-key wraps; it cannot read a
  sealed body. Verified by a live browser↔browser probe (27 checks, two real
  libsignal Ed25519 identities) and by the phone's half of the history transfer.
- **Per-installation Signal device identity.** The server allocates the device id
  and remembers the installation by `install_id`; trust is pinned **per device
  link**, not per account. Two installations of one account hold different
  identity keys and both decrypt.
- **Bounded, honest failures** for every "the peer is not ready yet" case:
  a missing pre-key bundle refuses the send after 30 s (browser) with the
  composer's text kept; an early plain message is retried on a fixed schedule
  (200/400/800/1000/1000 ms) outside the session queue.
- Forwarding re-seals **fresh ciphertext per destination** (a copied payload is
  refused by the server — 12/12 forward checks).
- Scheduled messages (15 s sweep), disappearing messages (TTL sweep), FTS5
  plaintext-only search, polls, threads, reactions, edit/delete/pin, voice notes,
  file/photo attachments, link previews, read receipts, typing indicators,
  presence, multi-device sync (`device_sync_state` catch-up).
- **History paging** with the server's opaque cursor (`created_at` **plus** the
  `rowid` tie-break — `datetime('now')` only has second resolution). Both
  clients prepend the older page and anchor the viewport.
- **The scroll anchor is proven on the hardware**: 50 → 50 → 28 rows,
  `has_more` true → true → false, and the reader reached the oldest message
  **without a jump to the newest**. The policy itself is a pure function
  (`mobile/src/services/conversationScroll.ts`, 9 checks).

### Security and identity
- OTP/2FA (31 checks), device/session management, blocking (symmetric, hidden,
  refuses the send before anything is sealed), audit trail, safety-number
  verification with a per-device-link pin that **never moves on its own**.
- Rate limiting (300 tokens / 20 s), production refuses to start without
  `JWT_SECRET` (≥32), `TURN_SHARED_SECRET` (≥16) and `TURN_URLS`; demo users
  are not seeded in production; the AI bot is seeded with **no password**.

### Clients
- **Browser**: full feature parity, including the 10-second acknowledgement
  timeout and the offline outbox. 100/100 vitest across 12 files. The chat list
  is **paged** — one page at a time, with the filter and the search on the
  server (see *The browser chat list is paged* below).
- **Mobile**: 793/793 across 71 suites. Every phone feature that the browser
  has is implemented on the phone (search, polls, threads, schedule + pending
  list, forward, voice notes, react/edit/delete/pin, group administration,
  bans, blocking, OTP sign-in, AI surface, channel dashboard, federation
  status, file attachments, history transfer, device/session management).
- **One identifier, two channels.** The sign-in screens ask for an
  **`identifier`**: an address with an `@` goes **by email**, a number by
  **SMS**. `backend/src/services/identifier.service.ts` classifies it, the
  answer carries the **`channel`** the server used, and the legacy
  `phoneNumber` field still works. **Email is the free default** —
  `EMAIL_PROVIDER=smtp` sends the code over SMTP with a **hand-written client**
  on `node:net` / `node:tls` (`backend/src/services/email.service.ts`).
- **The email account lives in the schema.** `users.phone_number` is nullable
  and `users.email TEXT UNIQUE` exists. `node:sqlite` enforces foreign keys,
  so `ensureUserEmailSupport()` rebuilds the table in a transaction with the
  keys off, copies the rows **generically** (`PRAGMA table_info`) and runs
  `PRAGMA foreign_key_check` before the keys go back on. Proven on a
  WAL-consistent `VACUUM INTO` snapshot of the live database: **users 20→20,
  chats 70→70, messages 310→310, 0 FK violations**.
- **The server accepts what the phone records.** The phone's voice notes are
  `audio/mp4`; the server had **refused** that type while accepting the
  browser's `audio/webm`. The server now allows `audio/mp4` / `audio/x-m4a`
  **and verifies the bytes** (an ISO-box signature check), the phone's copy of
  the allow-list follows it, and a contract test pins the two together
  (`mobile/__tests__/voiceNoteService.test.ts` reads the backend's source).
- The phone **says what happened**: a transport failure is typed
  (`NETWORK_UNREACHABLE`, `status === undefined`), a failed load never wipes
  what is on screen, and a `Retry` is offered (browser parity).

### The free-provider wave (2026-12-07)

The platform was framed as if four things needed a paid service. Three were never
paid and the fourth has a free path. The wave replaces the framing with the code
— no behaviour was weakened and no assertion was relaxed.

| Dependency | The truth | What changed |
|---|---|---|
| **One-time code** | email over SMTP is free; `webhook`/`test` SMS are free; `twilio`/`vonage` are **paid and optional** | `EMAIL_PROVIDER=smtp` sends the code with a **hand-written SMTP client** on `node:net` / `node:tls` (EHLO, STARTTLS, AUTH LOGIN, MAIL FROM, RCPT TO, DATA with dot-stuffing, QUIT) — no gateway, no per-message bill |
| **One field, two channels** | one identifier can carry either channel | the clients send **`identifier`**; `backend/src/services/identifier.service.ts` classifies it, the answer carries the **`channel`**, and the legacy `phoneNumber` still works |
| **Push** | the implementation was already **VAPID Web Push** — free by definition | **no code change needed**: the *"FCM/APNs are paid and blocking us"* framing was wrong. The mobile blocker is `expo-notifications` and a custom build — a build question, not a bill |
| **Media** | local disk **is** the free default | `MEDIA_BACKEND=s3` points the uploads at any S3-compatible store (**MinIO**, **Cloudflare R2** free tier) through a hand-written **SigV4** client (`backend/src/services/media-storage.service.ts`); the authorisation rules did not change. There is still no CDN |
| **TURN** | the **bundled coturn** is free and was already in `docker-compose.coturn.yml` | no code change needed: the server already mints real HMAC-SHA1 credentials with the shared secret. `METERED_API_KEY` is **optional** |

- **One real defect came out of the wave.** `OTPService.sendOTP` built the SMS
  provider **outside** its try/catch, so a provider that could not even be
  *created* (`SMS_PROVIDER=none`) left a **usable stored code and a resend
  cooldown** — a code that was never sent could still sign someone in. The
  provider is now built inside the try, and any delivery failure deletes both.
- **The refusals name the free options first** — `webhook`, `test` and email
  over SMTP; `twilio` / `vonage` are listed as paid and optional.
- **The new suite** is `backend/src/test/free_providers.test.ts` (84 checks) —
  the identifier classifier, the provider selection (including the production
  refusal), the **SMTP conversation** against an in-process mail server (multi-line
  `250-` replies, AUTH LOGIN, dot-stuffing, a refused recipient, an unreachable
  server, a refused STARTTLS), the email code path and the **code deletion** on a
  failed delivery, the free SMS providers, local-disk media, the **S3 backend**
  against an in-process stub and the **coturn HMAC-SHA1** credentials. It is wired
  into the default chain as `npm run test:free-providers`, so the chain is **18
  suites**. The phone's `mobile/__tests__/otpLogin.test.tsx` grew 14 → 19 checks.
- **Still open:** no real mailbox has received a code, no real handset has
  received an SMS, no live S3 bucket has been used, the Docker image has never
  been built, the browser's Playwright gate was not re-run for this wave (the
  browser changed only in the OTP surface) and the phone's code sign-in was not
  driven on the real phone.

### The stale-row cleanup (2026-12-08)

Five checklist rows described a state the code had already left behind. Each was
checked against the code first, then corrected — no figure was invented and no
wave section was rewritten:

- **Mobile file attachments** (`TODO.md`) said they "need `expo-document-picker`".
  They shipped on 2026-12-05: `expo-document-picker` ~57.0.3 and `expo-asset`
  ~57.0.22 are in `mobile/package.json`, and the native picker was driven on a
  real I2202 — a real `content://` document picked, uploaded and sent.
- **The mobile suite figure** in the same two rows still said `560/560`. The
  current count is **793/793 across 71 suites**.
- **"E2EE stage 2: wire the send/receive path to key management"** was still
  unchecked. The path is wired and ratcheted (`client/src/services/e2ee.ts`,
  `client/src/services/signalClient.ts`, mirrored in
  `mobile/src/services/e2ee.ts`), with device-scoped keys, an atomic
  ratchet+body commit and a per-device-link trust pin. *E2EE **by default** is a
  separate item and stays open.*
- **"#22 harness"** was still open. The one real test bug — the self-direct-chat
  assertion that never `await`ed its promise, so it could not fail — is fixed in
  `backend/src/test/comprehensive_suite.ts`.
- **The phone's scroll prepend** (`docs/CAPABILITY_MATRIX.md`) said it "has not
  been driven on a device". It was, on the I2202 on 2026-12-07: 50 → 50 → 28
  rows, and the reader reached the oldest message without a jump to the newest.
  The bullet has left *The honest gaps* — it is not a gap any more, and the
  proof now lives in the capability rows (*Message history pagination*, *File
  attachments*, *Offline outbox and retry*).

`#23b` (the transient socket reset) is **kept open** and re-scoped: the spec
that reported it is an untracked, gitignored scratch file that no longer runs
under the ESM root package, and the maintained Playwright gate has never
reproduced it. Closing it on the strength of a spec that cannot run would be
exactly the kind of claim this file exists to prevent.

### The browser chat list is paged (2026-12-08)

The browser downloaded **every** conversation of the account and rendered them
all. The server already paged; the client simply asked for all of it. The
symptom was measurable — the Playwright stress test *"long-running conversation
persistence"* timed out against a long-lived development database that had
accumulated ~380 extra groups for one user, and passed in 17 s against a fresh
one. This was the one measurable performance defect left in the browser.

- **The list is loaded one page at a time.** `CHAT_LIST_PAGE_SIZE = 50`; the
  sidebar asks for the next page on demand (`client/src/App.tsx` —
  `loadChatPages` / `loadMoreChats`), and a refresh re-reads the number of
  pages the reader has opened, so the list does not collapse back to one page
  every time a message arrives.
- **The page is a keyset page, not an offset page.** `GET /chats?cursor=…`
  hands out an **opaque** cursor — base64url of `updated_at|id`. The stamp has
  second resolution, so a hundred chats can share one; the id is the
  tie-break. A cursor that cannot be read is a `400 {"error":"Invalid cursor"}`
  (a typed `InvalidChatCursorError`, never a regex on the message), never a
  silent restart from the newest page. The legacy `limit`/`offset` path is
  **unchanged** — that is what the phone walks.
- **The filter and the search moved to the server.** `GET /chats?filter=all|
  direct|groups|channels|unread` and `GET /chats/search?q=`. A paged list
  cannot be filtered over the rows a client happens to hold — a client-side
  filter would quietly hide every conversation that is not on the loaded page.
  The unread filter's SQL repeats the per-chat unread counter's four
  conditions exactly, so the **Unread tab and the account badge cannot
  disagree**.
- **A conversation outside the loaded window is still openable.** `GET
  /chats/:id` answers the same row shape as a list row (`viewer_role`, the mute
  flag, the unread count) and `404`s for a non-member. The browser keeps a
  detached row for the conversation it has open, so it survives a filter change
  or a smaller page.
- **The badge is the server's number.** `GET /chats` answers `unread_total`
  across **every** chat of the account. A client that held one page would
  report a number wrong in both directions — too small while older pages are
  missing, too large once a chat has been read. The browser keeps it live with
  a local delta on a realtime increment and on mark-read, and the server's
  number is authoritative on the next refresh.
- **The two readers that genuinely need every chat still get every chat.**
  `ApiService.getChats()` is kept for the **history transfer** (every chat of
  the account is an export candidate) and the **forward picker** (a message can
  be forwarded to any conversation) — the forward modal reads the whole list
  itself on mount instead of trusting the page the sidebar holds.
- **A new conversation is still noticed.** The realtime layer tells a **new**
  conversation from one the client already knows: the list is refreshed for a
  conversation it has never seen, and not for one that already sits beyond the
  loaded window — a refresh would re-read the same pages and change nothing.

The server keeps its side cheap: every chat-list reader (the paged list, the
search and the single chat) funnels through one `buildChatsByIds` helper, so
all three answer with the same row shape and the same set-based queries. The
**new backend suite** `backend/src/test/chat_list_paging.test.ts` (50 checks —
the paging walk, the same-second tie-break, keyset stability when a row moves,
the filters, the unread-filter/badge agreement, the search, the single-chat
read, the 404 for a non-member, the broken cursor and the legacy offset page)
is wired into the default chain as `npm run test:chat-list`, so the chain is
**19 suites**. The browser's half is pinned by
`client/tests/chatListPaging.test.tsx` (20 checks — the page-1 load, the load
more control, the controlled tabs and the server-side search, the detached
active conversation and the badge's live delta).

**The gap was measured, not assumed.** A throwaway script seeded a temporary
database with **401 conversations** for Alice, booted the compiled backend in
production mode, served the built client through
`scripts/serve-production-build.mjs` and ran the exact stress test that used
to time out: *"long-running conversation persistence" — **passed in 37.5 s**
(39.1 s wall). The script was deleted after the run; it is not in the repo.
With the wave, the gates are backend **610/610** across **19** suites (634 with
OTP), client vitest **100/100** across 12 files, and the Playwright agent gate
**73/73** re-run on 2026-12-08 against a production build of the current code
(13.2 min, no retry consumed).


- **I2202 (vivo)**: file picker → upload → `FILE` message; offline send refusal
  (banner *"Message not sent: you are offline…"*, composer text kept, **no
  bubble**); back navigation; "the phone says what happened"; the settings
  screen is not a dead end; the channel dashboard; the federation sheet; the AI
  caption.
- **I2202 — the final operator sweep (2026-12-07, text snapshots only):** the
  voice note recorded → uploaded → sent (`msg_a3919b4cdd8e4e97`, `type = VOICE`,
  `audio/mp4`, 386 577 bytes, bubble "0:24" with a `▶`); history paging and the
  scroll anchor on hardware; the action menu; reactions; threads; conversation
  search; a poll created **and** voted; group administration with a **ban**
  (Diana off the roster, "Banned (1)", lift-ban → "Nobody is banned"); blocking
  and unblocking (`blocked_users` row `blk_dd2891ddafbc08dd`); the schedule
  composer (preset → pending row → cancel); edit / forward / translate / pin /
  delete; a photo sent through the native picker (`msg_7fee364fab1844cc`,
  `type = IMAGE`); the seven-entry attach sheet; the "Ask Aether AI" trigger
  answering honestly in a sealed chat; the settings screen and its four
  sub-sheets.
- **V2146 (vivo, WiFi ADB)**: the history transfer in all three directions
  (source, destination, same-account); the back-navigation gesture in three
  states; the key-publication crash fix (sync `require` for libsignal).
- Server heartbeat (30 s ping/pong) — **re-verified 2026-12-07**: 95 s of live
  phone connection produced **zero** `CLOSED`/`REMOVED` events across three
  heartbeat cycles. The `1006` storms seen earlier came from the backend
  restarting under `tsx watch` and the adb tunnel resetting, **not** from the
  heartbeat.

### Every request body is described once (2026-12-09)

`#42` was a **real code gap**, not a stale row: every route that read a request
body checked it with its own ad-hoc `if (!field)` — one per route, each with its
own wording, and **none** of them checking a type. A number where a string was
expected reached the service, and a service that called `.trim()` on it answered
with an internal error message (`params.phoneNumber.trim is not a function`)
instead of a refusal.

- **One description per body.** `backend/src/http/bodySchemas.ts` holds a schema
  for each of the **41** bodies the server accepts — the kind of a field, whether
  it is required, its bounds, its length limits.
- **One reader.** `backend/src/http/validation.ts` — `validateBody(schema, body)`
  answers `{ok:true, body}` or `{ok:false, error, code, field}`; `readBody(res,
  schema, raw)` is what the routes use and it answers the refusal itself — `400`
  with `{error}`, plus `{code}` **only when the schema carries one**. All **41**
  `req.body` reads in `backend/src/http/routes.ts` go through `readBody`.
- **The wording is a contract, so it did not change.** A missing value keeps the
  route's exact wording and its exact code (`VALIDATION_00x`, `TRANSFER_00x`,
  `KEYS_00x`, `DEVICE_00x`, `CHAT_ADMIN_ERROR_CODES`, and the plain-worded
  messages like `'targetUserId is required'`). A **wrong type** gets a precise
  wording of its own (`phoneNumber must be a string`) — the old path called a
  value that was there "is required", or leaked an internal error message. No
  client branches on those message strings.
- **Three details keep the old behaviour:** an `allOf` group reproduces a check
  that looked at several fields at once, with the combined wording it used; an
  `alias` lets a field arrive under a legacy name (`phoneNumber` for
  `identifier`) without the route knowing about it; the helper works on a copy,
  so the request's own body is never touched.
- **The rules that are not about the body still come first.** A member who may
  not administer a chat is told that, not told about their body — `403` before
  `400` — and the same for a non-member on the disappearing timer and on the
  sender keys.
- **One route is deliberately permissive.** `POST /ai/call-summary` fills its own
  gaps (`durationSeconds || 120`, `callerName || 'Peer'`) and never 400s on a bad
  body; the new suite asserts that it still answers `200` with no body at all.
- **Two accepted wording differences,** both 400s with a more accurate wording,
  and both from the old truthiness check refusing a legitimate `0` for the wrong
  reason: `POST /keys/bundle` with `deviceId: 0` answers `'Invalid deviceId'`
  (`KEYS_001`) instead of the combined `'Missing required pre-key bundle fields'`
  (`KEYS_002`), and `POST /history-transfer/initiate` with `sourceDeviceId: 0`
  answers `'Invalid deviceId'` (`TRANSFER_002`) instead of `TRANSFER_001`.
- **The new suite** is `backend/src/test/request_validation.test.ts` (172 checks)
  — the helper (what "required" means: `0` is sent, `''` is not, `null` is not;
  the first problem wins; the combined check before the single-field rules; the
  bounds; the alias; the extra keys are left alone; the request's own body is
  never touched) and the routes over HTTP against the real router (the exact old
  wording and code, the ordering proofs, the permissive call summary). It is
  wired into the default chain as `npm run test:validation`, so the chain is
  **20 suites**.
- **Gates:** backend **782/782** across the **20** suites of the default chain
  (806 with the OTP suite) and `npm --prefix backend run build` exit 0 · client
  vitest **100/100** across 12 files, `npx tsc --noEmit -p client` exit 0 and
  `npm --prefix client run build` exit 0 · the route-contract guard **17/17** ·
  the Playwright agent gate **73/73 — 0 failed, 0 flaky** (11.0 min,
  `npm run test:agents:prod`, `--retries=1`, **no retry consumed** — the backend
  routes changed, so the gate was re-run). The mobile suite was **not** re-run:
  no file under `mobile/` changed in this wave, and its last green run is
  **793/793 across 71 suites**.

---

## 3. Partially complete

| Feature | What works | What is missing |
|---|---|---|
| AI surface | All six routes on both clients, deterministic (no model provider) | The server cannot read a sealed chat; the `@ai` trigger lives in the plaintext so it cannot fire inside one. |
| Federation bridge | Honest status page on both clients | No Matrix/XMPP adapter — the bridge moves no event. |
| Channel analytics | Real numbers, a dash for what the server cannot compute | Views are a counter, not a timestamped event; "last 24 h" means "published in the last 24 h". |
| Mesh / LoRa | The UI states plainly that no byte moves | No GATT write, no Meshtastic frame protocol, no backend route. |
| Media | Authenticated upload, authorised download, local disk (the **free default**) | An S3-compatible backend is **optional** (`MEDIA_BACKEND=s3` — MinIO, Cloudflare R2, both free tiers; a hand-written SigV4 client). There is still **no CDN**, and the file travels in the clear by design. |
| Push | Real Web Push path (VAPID — **free**), real error codes | `expo-notifications` absent; Expo Go delivers no remote push on Android; the backend needs the VAPID trio. **No paid provider is involved** — the old "FCM/APNs credentials" framing was wrong. |
| Calls | Honest "not available in this build" notice | `react-native-webrtc` needs a custom dev build. |

---

## 4. Pending work (mine, next)

1. **Keep the nine doc surfaces honest** (`README.md`, `AGENTS.md`,
   `mobile/AGENTS.md`, `TEST_RESULTS.md`, `QA_REPORT.md`, `TODO.md`,
   `docs/APP_GAP_PLAN.md`, `docs/CAPABILITY_MATRIX.md`) plus this file.
2. **The next device sweep, if a phone is free** — the I2202 sweep (2026-12-07)
   closed the operator checklist on the I2202; the **V2146** has not been driven
   through it (it was the history-transfer device).
3. **The protocol work** — the `@ai` trigger inside a sealed chat (the trigger
   lives in the plaintext, so the copilot cannot fire in an encrypted
   conversation), and **signed group sender-key wraps** (the one open
   cryptographic weakness: a malicious server can substitute a wrap under
   another member's `sender_id`). Both are real code gaps, not stale rows.

---

## 5. Open by external dependency (must never be reported as closed)

- **Real one-time-code delivery** — the code travels **by email over SMTP**
  (the free default) or by SMS through the free `webhook` provider; `twilio` /
  `vonage` are **paid and optional**. No real mailbox and no real handset have
  received a code yet: the SMTP client was exercised against an in-process mail
  server, and the webhook provider against a local receiver.
- **Real push delivery** — needs the VAPID trio and a custom Android build.
  The transport itself is **VAPID Web Push** — free by definition; there is no
  FCM/APNs credential in the loop and never was.
- **Docker image build / compose stack** — Docker is not installed on this
  machine; `npm run verify:deploy` (**46** file-level checks + 4
  production-seed scenarios) is the only local proof.
- **A live S3 bucket** — the S3-compatible media backend was exercised against
  an in-process stub; no live bucket (MinIO, R2) has been used.
- **Mobile calls** — need a custom development build with `react-native-webrtc`.

The **signed group sender-key wraps** are **not** an external dependency — they
are our own protocol work, so they are listed under §4 pending work, not here.
They are the one open cryptographic weakness: a malicious server can substitute a
wrap under another member's `sender_id`.

---

## 6. Known bugs / traps (each one cost a real defect)

- **A Signal message key is single-use.** The ratchet and the decrypted body must
  be committed in one IndexedDB transaction, or the body is unrecoverable.
- **A placeholder must never overwrite a known body** (offline cache).
- **`send()` must return whether the frame left the device.** A dropped frame
  with an optimistic bubble is a lie; the phone now refuses the send *before*
  sealing when the socket is closed, and marks the bubble `FAILED` after 10 s
  without an acknowledgement.
- **A network failure is not a credential rejection.** Only `401`/`419` end a
  session; `403`/`404`/`5xx` do not.
- **The server rotates the refresh token** — a renewal must be written back to
  the keystore, and a renewal that lands after a sign-out must be dropped
  (session epoch).
- **The WebSocket backoff is in seconds** and resets **only** on `auth:ack`.
- **Never `await import()` libsignal** — Metro splits it into a second chunk
  and the phone dies with *"Bundle Splitting — Metro disconnected"*.
- **`React Native`'s `Alert.alert` keeps three buttons on Android** — seven
  entries need a real `Modal` sheet.
- **A `datetime('now')` timestamp has second resolution** — every ordering
  needs the `rowid` tie-break.
- **The mobile Jest suite must run alone** (two workers, ~50 s) — CPU
  contention produces spurious 5-second timeouts in the component suites.
- **Dev-server gotcha**: Vite/Metro do not always pick up a *newly created*
  source file; restart the dev server after adding a module.

---

## 7. Test results (last verified)

| Gate | Result |
|---|---|
| Backend default chain | **782/782** across 20 suites (806 with OTP) |
| Backend build | `npm --prefix backend run build` exit 0 |
| Mobile Jest | **793/793** across 71 suites (~70 s, alone) |
| Mobile typecheck | `npx tsc --noEmit -p mobile` exit 0 |
| Browser vitest | **100/100** across 12 files |
| Browser typecheck | `npx tsc --noEmit -p client` exit 0 |
| Route-contract guard | **17/17** |
| Playwright agent E2E | **73/73** — 0 failed, 0 flaky (re-run 2026-12-09 against a production build of the current code, 11.0 min, no retry consumed) |
| Deployment gate | `npm run verify:deploy` — **46** file-level checks + 4 production-seed scenarios, 0 failed |

---

## 8. Implementation decisions (do not relitigate without evidence)

- **The server says why.** The AI caption comes from the server's `reason`
  (`available` / `no_messages` / `unreadable` / `no_human_message` /
  `own_message`), never from a client-side guess. A legacy bare array is
  tolerated as `unknown` with a neutral caption.
- **A transport failure is typed**, and only a transport failure says
  *"Connection lost"*. The server's own words are shown for a refusal.
- **A failed load never wipes the screen.**
- **The cursor is the server's and opaque.** A phone-built cursor would skip a
  burst of same-second messages.
- **The phone never claims a capability it does not have** — calls, push, mesh,
  the federation bridge all have honest notices with real entry points.
- **The browser is the reference implementation.** The phone matches the
  browser's rules; the browser is not changed to match the phone.
- **The server is never a key holder.** The history transfer's server challenges
  and relays; the ephemeral X25519 exchange and the identity signatures are
  the clients'.
- **The heartbeat terminates a dead socket** (30 s, `unref`'d, cleared on close).
  Verified harmless on the phone over 95 s.
- **An allow-list is not a free pass.** The server accepts `audio/mp4` for the
  phone's voice notes, and then **verifies the bytes** — a renamed text file is
  refused. The type is a hint; the signature is the proof.
- **A client and a server share one allow-list, and a test reads the other's
  source.** The phone's copy of the server's MIME list lives in
  `mobile/src/services/documentPicker.service.ts` and is checked against
  `backend/src/services/media.service.ts` by the phone's own suite.
- **A reported defect is verified before it is "fixed".** The "wrong voice-note
  duration" was a **false alarm**: the file's own `mvhd` box reads 23.638 s
  against a reported 23.688 s. No code changed.
- **An example in the UI is relative.** A fixed date written into a composer
  becomes invalid the next day — `exampleWhenText(now)` computes tomorrow 09:00
  local and drives both the placeholder and the invalid-date reason.
- **A code that was never sent must not sign anyone in.** A provider that cannot
  be *created* is still a delivery failure: the stored code and the resend
  cooldown are deleted. The provider is built inside the try/catch.
- **Email is the default channel for a one-time code.** The SMTP client is the
  server's own code — no gateway, no per-message bill — and `twilio`/`vonage`
  stay available but paid and optional.
- **A foreign key means a rebuild, not an `ALTER TABLE`.** `node:sqlite`
  enforces them, so the `users` table is rebuilt inside a transaction with the
  keys off, the rows are copied **generically** (`PRAGMA table_info`) and
  `PRAGMA foreign_key_check` runs before the keys go back on.

---

## 9. How to work in this repository

- Read `AGENTS.md` (root) and `mobile/AGENTS.md` before touching code — they
  carry the architecture traps and the device facts.
- `graft ask "<question>" --source` is indexed for this repo.
- Mobile tests: `npm --prefix mobile run test` (alone). Backend:
  `npm --prefix backend run test`. Browser: `npm run test:realtime` in `client/`.
- Device: `agent-device` (the clipboard is unsupported — move text with `fill`;
  the Android keyboard is dismissed with `back {mode:"system"}`; the notification
  shade breaks the snapshot — collapse it first). `agent-desktop` is
  `PERM_DENIED` on this machine.
- Never commit `deploy.zip`, `session-opencode`, `_*.out`, `_*.err` scratch files.
- The mobile suite count is a **floor**: it must never shrink back.

---

## 10. Azure deployment (2026-12-07)

The GitHub-connected deployment is **live** on
`https://twine-app.azurewebsites.net/`. The full description — every setting,
the identity, the package layout and the troubleshooting table — is in
`docs/AZURE_DEPLOYMENT.md`. What was wrong and what fixed it:

| Was wrong | Fix |
|---|---|
| The site was on an **F1 (Free)** plan in `state: QuotaExceeded`, which Azure serves as **HTTP 403 "Web App – Unavailable"** | the plan was upgraded **in place** to **B1 (Basic)** (`az appservice plan update --sku B1`); a stop/start does **not** clear the quota state, and the site cannot be *moved* to another plan ("hosting constraints") |
| The CI **build** job installed only the root package, which has **no npm workspaces** — so the backend compiled without `dotenv`, `bcryptjs`, `ws`, … (a wall of `TS2307`) and the deploy never ran | the job installs `backend` and `client` **separately** (`npm ci --prefix …`), then builds and tests each |
| The deploy shipped the **repository root**, which has no backend `node_modules` and no built client | the job assembles a **flattened app root** — `dist/` ← `backend/dist`, `public/` ← `client/dist`, `node_modules/` ← the backend's production deps, plus a minimal `{"type":"module"}` package.json — and deploys *that* |
| There was **no `server.js`** at the repository root while the site's startup command asked for one | the startup command is **`node dist/server.js`**, matching the flattened layout |
| `TURN_URLS` was **empty** and `SMS_PROVIDER` was **`test`** — both are refused in production, and the empty TURN list aborts the boot | `TURN_URLS` holds public STUN URIs (the client falls back to STUN-only), `SMS_PROVIDER=webhook` |
| `alwaysOn` was off and `httpsOnly` was off | `alwaysOn=true`, `httpsOnly=true`, TLS 1.2, WebSockets enabled |

- **The identity is OpenID Connect** — the user-assigned identity
  `gha-twine-app-929a5cc0` (client id `9920bec1-defc-4892-ac50-63aa219e41c6`),
  a federated credential bound to `refs/heads/main`, and **Website Contributor**
  scoped to the site. No publish profile and no client secret exist anywhere.
- **The layout was proved before it was deployed**: the exact CI assembly was
  built locally, booted with the production settings, and answered
  `/api/health` with `200`, served the SPA from `/`, accepted a login, listed
  the chats and handed out TURN credentials.
- **A second, manually deployed copy** of the full stack already runs at
  `https://twine-backend-11234.azurewebsites.net/` (health `200`, SPA served) —
  it is the reference for what a healthy deployment looks like.
- **The SMS relay no longer leaks.** `SMS_WEBHOOK_URL` pointed at
  `httpbin.org/post`, which meant **every one-time code went to a third
  party**. The relay is now `scripts/sms-relay.mjs`, deployed as its own App
  Service **`twine-sms-relay`** on the **same Basic plan** as the main app
  (App Service bills the plan, not the app, so it costs nothing extra). It
  authenticates with a bearer token **and** an HMAC-SHA256 signature over the
  raw body, and the code goes to the Azure log stream — never to a third
  party.
- **Still no paid service:** Redis is optional (in-memory fallback), push uses
  VAPID, and the relay has no SMS gateway behind it — it delivers the code to
  the operator, not to a handset. There is no free, reliable hosted SMS
  provider. The **email channel is now the free default**
  (`EMAIL_PROVIDER=smtp` — the server's own SMTP client): it needs an SMTP
  account, not a paid gateway. See the free-provider wave above.
- **The Basic plan is *not* free.** `twine-rg/twine-plan` reports
  `freeOfferExpirationTime: null`, so it bills at the measured **1.6724
  INR/hour** (≈ 40 INR/day). The free offer until **2027-02-27** belongs to
  `twine-india-rg/twine-plan` — a *different* plan, hosting a *different*
  app — and two plans in one subscription have two separate free-offer states.
  Actual pre-tax cost for the whole subscription, month-to-date: **533.04
  INR** (`twine-india-rg` B1 245.84, `ppl-auction-rg` B1 191.71, ACR 95.45,
  `twine-rg` B1 0.04 — the last one only from the upgrade on 2026-12-07). The
  subscription is **Azure for Students** with `spendingLimit: On`, so it stops
  the resources rather than charging a card.
- **Still open:** the Basic plan bills every day it stays there; the SQLite
  database lives on an Azure Files SMB mount (a WAL locking caveat); there is
  **no Redis** and **no TURN relay** on the cloud instance; the deploy gate has
  not been re-run against the deployed host yet.
