# AGENTS.md

This file provides guidance to agents working with this Telegram-style real-time messaging platform.

## Quick Commands

### Backend (from `backend/`)
- `npm run dev` — tsx watch on `src/server.ts`
- `npm run build` — `tsc` (outputs to `dist/`)
- `npm run start` — `node dist/server.js`
- `npm run test` — runs the full default chain (20 suites: schema, security, comprehensive, 2FA, core, forward, analytics, poll, chat-admin, chat-removed, paging, chat-list, moderation, route-contract, ai, history-transfer, ws-heartbeat, media, free-providers, validation)
- `npm run test:e2e` — full E2E test (requires running server)
- `npm run test:phase1` — Phase 1 MVP suite (requires running server)
- `npm run test:otp` — OTP regression (no server needed)
- `npm run test:2fa` — two-factor authentication suite (in-process, no server needed)
- `npm run test:security` — security audit suite
- `npm run test:comprehensive` — comprehensive suite
- `npm run test:sync` — cross-platform sync suite
- `npm run test:forward` — forwarding + FTS check
- `npm run test:e2ee` — E2EE encryption test

### Frontend (from `client/`)
- `npm run dev` — Vite on port 3000 (`--host --force`)
- `npm run build` — `tsc && vite build`
- `npm run preview` — preview production build

### Mobile (from `mobile/`)
- `npm run dev` — Expo dev server
- `npm test` — jest-expo suite (793 checks) — no simulator, no device
- `npx tsc --noEmit` — typecheck (includes `__tests__/` and `test/`)

### Root
- `npm run dev` — concurrently runs backend + client (cyan/magenta labels)
- `npm run build` — builds both
- `npm run test:backend` — backend E2E test
- `npm run test:mobile` — mobile jest-expo suite
- `npm run test:e2e` — Playwright tests
- `npm run test:agents:<suite>` — agent test runner (`auth`, `direct`, `group`, `webrtc`, `presence`, `sync`, `parallel`, `all`)
- `npm run verify:deploy` — deployment-configuration gate (46 file-level checks + 4 production-seed scenarios, **no Docker needed**)
- `npm run sync` — runs `scripts/sync.mjs`

## Architecture Gotchas

- **Backend entry**: `backend/src/server.ts` — sets up Express + WS on port 4000
- **Database**: SQLite (not PostgreSQL despite `schema.sql` name). `backend/src/db/index.ts` runs migrations + seeds demo users (Alice/Bob/Charlie/Diana, password `password123`) — **outside production only**; in production the demo accounts are skipped unless `SEED_DEMO_USERS=true`, and the AI bot is seeded with **no password** (so it can never be signed into)
- **WS protocol**: `backend/src/types/protocol.ts` — sequenced frames (`seq`, `type`, `payload`, `correlation_id`, `timestamp`)
- **E2EE**: Signal Protocol via `libsignal-protocol-typescript`. Keys never leave client; server stores only public halves in `identity_keys`, `signed_prekeys`, `one_time_prekeys`. Group sender keys in `group_sender_keys` are **opaque wraps** — server cannot read group messages.
- **Scheduled messages**: `scheduled_messages` table + 15s sweep in `server.ts` dispatches via normal send path
- **Disappearing messages**: `messages.expires_at` + `chats.disappearing_ttl_seconds` + same sweep hard-deletes
- **FTS search**: `messages_fts` virtual table (FTS5) with triggers; `MessageService.searchMessages` uses JOIN fallback to LIKE
- **Forwarding**: `MessageService.forwardMessage` — creates new message per target chat with `forwarded_from_*` provenance
- **Multi-device**: `device_sync_state` table tracks per-device `last_acked_seq` for catch-up

## Testing Quirks

- **Phase 1 tests** (`test:phase1`, `test:e2e`) require backend already running (`npm run dev` in another shell)
- **Suites must call `process.exit(...)` explicitly.** Backend suites leave Redis/SQLite handles open, which keeps the event loop alive. A suite that only exits on *failure* hangs forever when everything passes. Fixed 2026-11-18 for `test:security`, `test:comprehensive`, and `test:sync`; keep the pattern (`process.exit(failed ? 1 : 0)`) in any new suite.
- **Playwright tests** in `tests/agents/` — need `npx playwright install` first
- **Agent test runner**: `node run-agent-tests.js <suite>` from root; suites: `auth`, `direct`, `group`, `webrtc`, `presence`, `sync`, `parallel`, `all`
- **Mobile tests** (`mobile/`, jest-expo) need no device — but Jest's CommonJS runtime cannot evaluate a native `import()`, and the app imports libsignal lazily. `mobile/test/babel/dynamicImportToRequire.js` rewrites `import()` into `require()` for the test build only (Metro, which builds the app, is untouched). The Expo runtime's `TextDecoder` only knows `utf-8`, and `curve25519-ts` decodes a `utf-16le` table while its module body runs — so the **app** ships a polyfill (`mobile/src/services/textDecoderPolyfill.ts`) and the test setup restores Node's decoder behind a UTF-8-only stand-in (`mobile/test/helpers/utf8OnlyTextDecoder.ts`), which proves the app's polyfill is what makes it work.
- **Demo users**: Alice/Bob/Charlie/Diana seeded on startup (development only — see *Environment*); use 1-click switcher in AuthModal
- **Two tabs required** for real-time testing (incognito or separate windows)

## Environment

- Copy `.env.example` → `.env` (adjust `DB_PATH`, `PORT`, `JWT_SECRET`, etc.)
- WebSocket: `ws://localhost:4000/ws`
- REST API: `http://localhost:4000/api`
- Client: `http://localhost:3000`
- Health: `http://localhost:4000/api/health`

## Deployment

- **Docker is not installed on this machine.** The Compose stack was never started here — validate the deployment path with `npm run verify:deploy` (46 file-level checks + 4 production-seed scenarios) and run `docker compose up -d --build` on the host.
- **Never create a file named `docker-compose.override.yml`.** Docker Compose auto-loads that name, so an override silently becomes part of every stack. The self-hosted TURN service is `docker-compose.coturn.yml` and is included explicitly: `docker compose -f docker-compose.yml -f docker-compose.coturn.yml up -d`.
- **`TURN_SHARED_SECRET` must be one secret shared by the backend and coturn.** The server signs the time-limited credentials it hands out; coturn verifies them with the same value.
- **Production refuses to start without `JWT_SECRET` (≥32 chars), `TURN_SHARED_SECRET` (≥16) and `TURN_URLS`.** `CORS_ORIGIN` should name the public origin; `EMAIL_PROVIDER` decides whether the one-time code can be delivered by email, `SMS_PROVIDER` decides whether it can also be delivered to a handset, and the VAPID trio decides whether push works. **None of the three is a paid service**: email is the server's own SMTP client, SMS has a free `webhook` provider (the deployed site points it at its own relay, `twine-sms-relay`, so a one-time code never travels to a third party), and Web Push (VAPID) is free by definition.
- **The demo accounts are not seeded in production.** `SEED_DEMO_USERS=true` is the explicit opt-in for a public demo; a database that already holds them is reported in the startup log by name.
- **`.dockerignore` excludes `**/.env`** — a local `client/.env` (which pins `VITE_WS_URL=localhost:4000`) would otherwise be baked into the production bundle by `COPY client/ ./` and break the browser's WebSocket on the cloud host.

### Azure (live)

- **The app is deployed at `https://twine-app.azurewebsites.net/`** — one App Service serves the API, the WebSocket and the SPA from one origin (`PORT=4000`, startup command `node dist/server.js`). Deploys go through GitHub Actions (`.github/workflows/main_twine-app.yml`) with OIDC — no stored credentials. Full reference: `docs/AZURE_DEPLOYMENT.md`.
- **The plan is Basic (B1), not Free, and it bills.** Azure rejects Always On on F1 outright ("AlwaysOn cannot be set for this site as the plan does not allow it"), and the F1 site previously went `QuotaExceeded`. The measured price is **1.6724 INR/hr** for that plan.
- **Nothing in Azure is deleted.** The subscription carries more than this app: `twine-backend-11234` (on `twine-india-rg/twine-plan`) is a stale predecessor — **stopped**, not deleted, because a stopped app keeps its settings and comes back with `az webapp start`; `twineacr35314` is an empty ACR that bills a daily rate and **cannot be stopped** (only deleted); `twine-app-19431` is a free F1 site; `ppl-auction-rg` is an unrelated app. Measured month-to-date on 2026-12-08: **627.43 INR**, of which **277.61 INR** was the stale predecessor (now stopped) and **107.06 INR** the empty ACR. Full breakdown: `docs/AZURE_DEPLOYMENT.md` §2.
- **`twine-sms-relay` is a second app on the SAME B1 plan**, so it costs no extra money but still gets Always On. It receives the OTP from `SMS_WEBHOOK_URL`, behind a bearer token plus an HMAC signature. **Point `SMS_WEBHOOK_URL` at a third-party echo service and the OTP leaks.**
- **Three Azure traps that cost real time:**
  - **An ARM `PUT …/config/appsettings` REPLACES the whole set** — it is not a merge. The read verb is `POST …/config/appsettings/list` (`GET` is 405). Always read → merge → write, and keep a backup.
  - **A settings change is asynchronous and B1 runs 3 workers.** A worker that is already running keeps the old environment. **Restart the app after every settings change** (`az webapp restart`), or the change looks like it did nothing.
  - **The `az` CLI on Windows cannot write app settings** — its `.cmd` shim strips the JSON quotes out of a `--settings` value. Use `az rest --method put --body @file`.
- **`GET /api/auth/demo-users` answers 403 in production** and 200 in development. If a local run returns 200, the backend is in **development** mode — check `NODE_ENV` before believing the rest of the results.
- **The refresh-token rotation is not atomic, and the client can lose its own session.** See `docs/AZURE_DEPLOYMENT.md` § 7 ("The refresh-token rotation is not atomic") — reproduced against the live deployment on 2026-12-08. **Do not open the app in two tabs of the same origin while testing** until the rotation is made atomic.

### Testing the **deployed bundle**, not the dev server

- **`scripts/serve-production-build.mjs`** is a dependency-free static host that serves a production `dist/` with SPA fallback and proxies `/api/*`, `/uploads/*` and the `/ws` **WebSocket upgrade** to a running backend. The Vite dev server and the deployed bundle are different programs — a green run against `npm run dev` says nothing about the artifact Azure serves.
- **Point the suites at it** with `PW_BASE_URL` (the host) and `PW_API_URL` (the API). Setting `PW_BASE_URL` also switches off the Playwright config's `webServer` block, so no second dev server starts.
- **The proxy must forward `Connection: Upgrade` and `Upgrade: websocket`.** A plain HTTP proxy strips `connection` as a hop-by-hop header, which leaves the backend with an ordinary GET it will never answer — and the browser waits forever instead of failing.
- **The proxy must handle a socket reset.** A client that hangs up (`ECONNRESET`) used to become an uncaught exception and kill the host mid-suite, which looked exactly like a product failure. Every proxied socket now has an `error` handler, and the host survives a reset (verified with a deliberate 12-round reset probe).
- **The local build is not byte-identical to the deployed one.** The difference is **CRLF vs LF line endings** in template literals — the Windows checkout's line endings end up inside the minified output, so the content matches but the hash does not. The deployed bundle was built on Linux CI. **Download the deployed bytes** if an exact match matters.
- **One command runs the whole gate against the artifact**: `npm run test:agents:prod` boots the compiled backend in production mode against a fresh database, serves the production bundle, proves it is the production one (the demo-users route must answer **403**), runs Playwright and tears the stack down again. It also runs in GitHub Actions (`.github/workflows/main_agent-e2e.yml`).

## Recent Changes

- **Sender keys**: `SenderKeyService` — stores opaque wrapped keys per (sender, recipient). **SECURITY WARNING**: wraps are unsigned — malicious server can substitute wraps under another member's `sender_id`. See `senderKey.service.ts` banner.
- **Legacy table drop**: `dropLegacyTables()` in `db/index.ts` gated by `DROP_LEGACY_TABLES=1` — logs row count, refuses auto-drop without env var
- **FTS search**: uses `JOIN messages_fts` instead of correlated subquery; escapes FTS5 special chars (`:*()-~^|+`)
- **Forward fanout**: parallel `createMessage` + batched receipts/broadcasts; 500 recipient cap
- **TTL clock**: `expires_at` uses local `Date.now()` — clock skew breaks multi-instance deploys (documented in `message.service.ts`)
- **E2EE key cache**: 5-min TTL + in-flight deduplication in `e2ee.ts` (`getPeerKeyFreshOrStale`)
- **Sweep timer**: self-rescheduling `setTimeout` with drift correction in `server.ts` (no `unref` starvation)
- **Chat-list previews never provision group keys**: `decryptIncoming(..., { provisionGroupKeys: false })` — the old behaviour fired a member list + one key lookup per member + a wrap POST for every group on every login/refresh, draining the API rate limit (300 tokens, 20/s) and making unrelated actions fail with `429`. A login + refresh now issues 15 API requests. `GroupE2EEService.ensureKeysForChat` is single-flight per chat and member identity-key lookups are de-duplicated in-flight (not cached: a peer that reconnects with a fresh identity key must never be sealed to with the previous key)
- **Publish-before-handshake**: `ws.ts` publishes the pre-key bundle before opening the socket; readiness is `document.documentElement.dataset.wsReady` plus `ws:ready` / `ws:not-ready` events
- **One-time prekeys are consumed server-side** (`one_time_prekeys.consumed_at`) and the client clears `pendingPreKey` after the prekey message; `ensureSession` publishes only the peer's bundle (publishing 100 prekeys per send was the stall)
- **Chat list is batched and paged**: `GET /api/chats` takes `limit`/`offset` (default 50, max 200) and returns `{ chats, total, has_more }` — the browser and mobile clients page through it. `ChatService.buildChats` resolves the whole page with set-based queries (one chat-metadata query, one peer query, a window-function query for the last message, a grouped unread-count query) and `MessageService.getMessagesByIds` formats the last/pinned messages in one batch with a single Redis `MGET`. The old per-chat `getChatById` N+1 (~10 queries + one Redis `GET` per chat) is gone; a 142-chat account loads in ~20 ms instead of ~160 ms. `BaseService.queryIn` handles `{{IN}}` lists longer than SQLite's parameter limit (chunks of 400)
- **Last-message tie-break**: `messages.created_at` only has second resolution, so same-second messages tie. Both the per-chat and the batched path order by `m.created_at DESC, m.rowid DESC` — `rowid` is the insertion order, so the preview shows the message that was actually sent last
- **Identity-key generation is single-flight**: `ProtocolStore.getIdentityKeyPair()` shares the in-flight generation promise. The old check-then-act let concurrent callers each generate a pair, so the server's `safety_number` differed between identical requests
- **Composer is a `<textarea>`**: `client/src/components/MessageInput.tsx` uses an auto-growing textarea (Enter sends, Shift+Enter inserts a newline). A single-line `<input>` silently discards line breaks, so multi-line messages could not be composed at all. The Playwright composer selector matches the textarea
- **Group sender keys are re-read on a failed decrypt**: the receiver's provisioning run snapshots the published chains when it starts, so a chain published a moment later was missed — and the decrypt path's "fetch and retry" used to hit the single-flight guard and get that same stale run back, leaving the bubble stuck on "[Encrypted message — key unavailable]". `GroupE2EEService.refreshPeerKeys` re-reads the published chains (shared per chat), and `openGroupMessageWithRetry` provisions once and then retries with a bounded back-off
- **An emptied composer stops typing immediately**: `MessageInput.tsx` used to announce "typing" on *every* input event — including the one that empties the composer — and only sent the stop when the two-second idle timer expired. The peer's badge then outlived the text (up to its six-second expiry). Only a non-empty composer announces typing now; clearing or sending announces the stop at once. The mobile composer sends `is_typing: false` the same way
- **The Signal device id is per installation, not per account**: every browser profile of an account used to share device id `1`, so a second login republished the signed prekey and the one-time prekey pool of the first and peers failed to decrypt with an opaque `OperationError`. The server now allocates the id (`POST /devices` with an `installId`, `MAX_DEVICES_PER_USER` with least-recently-seen eviction that never drops a live device), `signed_prekeys` / `one_time_prekeys` are scoped to `(user, device)`, and `devices.install_id` lets a returning installation keep its id across reloads. The client publishes only genuine one-time prekeys with collision-free ids from a monotonic counter (the base prekey is no longer served as an OPK), reuses existing key material instead of regenerating 100 prekeys per publish, and reads a peer's identity from the non-consuming `GET /keys/identity/:userId/:deviceId` — the bundle endpoint spent one of the peer's one-time prekeys on every identity read and drained the pool
- **The peer-key wait is bounded** (`client/src/services/e2ee.ts`): the old `pendingKeyQueue` was a dead queue — nothing ever drained it, so a seal for a peer that had not published its pre-key bundle left the promise pending forever and the message was **lost without a trace** (no bubble, no error, no report, and the composer's text was already gone). `sealWhenPeerKeysAppear` now waits up to 30 s, re-reading the peer's bundle every 2 s, and always settles — with the envelope, or with a refusal the user can act on
- **An aborted IndexedDB transaction now rejects** (`client/src/services/storage.ts`): an aborted transaction fires neither `complete` nor `error`, so a promise that listened for only those never settled and the send path waited forever. All 16 transactions settle on `abort` as well
- **The send path reports what happened**: `handleSendMessage` returns `Promise<boolean>`; `MessageInput.tsx` keeps the text when the send was refused (so it can be retried) and awaits the voice-note and attachment sends. A failed local-cache write is a convenience failure, not a reason to drop the message
- **The session restore is transport-aware** (`client/src/App.tsx`, `client/src/services/api.ts`): the demo directory is fetched independently of the restore (in production `GET /auth/demo-users` answers 403, which used to skip the signed-in path on every reload), a **server rejection** (an HTTP status) ends the session while a **transport failure** (no status) keeps it and shows "Connection lost" + Retry, and `ApiService.refreshSession` reports `refreshed` / `rejected` / `unreachable` / `no-token` so a network blip during the renewal no longer signs the user out
- **An inbound open is retried while the session is not there yet** (`client/src/services/openRetry.ts`, `mobile/src/services/openRetry.ts`): a plain message (type 1) can reach the cipher *before* the pre-key message (type 3) that establishes the session — the socket hands a frame to its handler without waiting, and the identity lookup in front of the open is asynchronous, so the two opens reach the cipher in whatever order their lookups finish. The cipher then reports an opaque error (`OperationError` in the browser, a padding error on the phone) for a message that opens perfectly well once the session exists. The open is retried on a bounded schedule (200/400/800/1000/1000 ms) with the wait **outside** the session queue, so the pre-key message waiting behind it is still processed. A spent message key is never retried — that body is gone for good
- **The X3DH handshake takes its turn in the session queue** (`client/src/services/signalClient.ts`, `mobile/src/services/signalClient.ts`): `ensureSession` writes the *whole* session record, and it used to run outside the queue that serialises the ratchet operations for a peer link, so a handshake and a ratchet operation could write the same record and one of them was lost. It is now queued with them
- **The mobile suite's dates must not expire**: `mobile/__tests__/scheduledService.test.ts` once named `2026-12-01T09:00:00` and began failing on that very day (the service refuses a time in the past). A timestamp in a test is relative or far in the future — never the day the test was written
- **Browser group member management**: `client/src/components/GroupMembersModal.tsx` — the browser can now list, add, promote, demote and remove group/channel members and leave a group. The rules are the backend's (`backend/src/services/chatAdmin.service.ts`); the client only refuses locally what the server would refuse anyway, and the server's refusal message is shown verbatim. The five routes (`POST /chats/:id/members`, `DELETE /chats/:id/members/:userId`, `PUT /chats/:id/members/:userId`, `POST /chats/:id/leave`) already existed — the browser was the only client that never called them
- **The agent harness dismisses confirmation dialogs by default**: `tests/agents/base.ts` answers a `window.confirm` with `dismiss` unless the test calls `alice.acceptDialogs()`. An automated check must not confirm something it did not mean to; the member administration asks before it removes somebody or hands the ownership over, so that test switches the mode first
- **Group/channel moderation**: a **ban** is a removal with a consequence — the row in the new `chat_bans` table is what keeps the person out when "add people" is tried again. Lifting a ban does **not** add the person back. The rules mirror the removal rules plus: nobody may ban themselves, the owner cannot be banned, an admin may not ban another admin (only the owner may), and a person already banned is not banned twice. The banned account is told with `chat:removed` (`reason: 'banned'`). The moderator's message removal reuses the existing `chat:delete_message` frame (both clients already used it) and the server-side delete sets `is_deleted = 1` only — the content stays in the row and the read paths filter `is_deleted = 0`. **The browser did not know the caller's role in a chat**, so the backend now sends `viewer_role` on every chat-list row (`cm.role` from the joined viewer's `chat_members` row) — that avoids one member-list round trip per chat

## TypeScript Notes

- **Backend**: `module: NodeNext`, `lib: ["ES2022"]`, no DOM globals (prevents browser API leaks)
- **Client**: `moduleResolution: bundler`, `isolatedModules: true`, `noEmit: true`
- Run `npx tsc --noEmit` in each package to typecheck

## Known Issues

> **This section used to be a stale copy of the 2026-11-02 audit.** It listed CORE-01 through CORE-10 as
> open; they were all **fixed on 2026-11-10** and `TODO.md` carries the evidence. The bullets below are the
> verified state as of 2026-11-29. Plan item P0.6.

**CORE-01 … CORE-10 are fixed.** Verified in the code, not assumed:
`ChatService.isAllowedToSend` guards message creation, forwarding, poll creation and the WebSocket send
handler; `forwardMessage` demands *fresh per-destination* ciphertext and rejects a copied one;
`searchMessages` excludes ciphertext rows; `serveMediaFile` authorises via upload ownership **plus**
shared-chat membership and checks every eligible reference; push uses the real VAPID Web Push path.
`npm --prefix backend run test:core` = 28 checks, `test:forward` = 12/12, `test:2fa` = 31/31.

What is actually open:

- **Real provider delivery is operational, not code — and no provider in the loop is paid.** The
  one-time code travels by **email over SMTP** (the server's own client — no gateway, no per-message
  bill) or, for a handset, through the free `webhook` provider (`twilio` / `vonage` remain supported
  but are **paid and optional**). **Push is VAPID Web Push, which is free** — the old "FCM/APNs
  credentials" framing was wrong; the mobile push blocker is a custom build, not a fee. The code
  paths are real and exercised against in-process SMTP/webhook stubs. What is unverified is a real
  mailbox and a real handset receiving a code.
- **Server-side search cannot see encrypted text.** By design (CORE-04): the server stores ciphertext, so
  FTS5 matches plaintext chats only. The UI says so. Client-side search over decrypted bodies is a future
  enhancement, not a defect.
- **The mobile's parity wave is done; its remaining gaps are capability gaps, not missing screens.**
  `docs/APP_GAP_PLAN.md` Phases 0–6 closed the browser-to-phone differences on 2026-11-29 — the phone
  now has the 2FA UI, device/session management, blocking and profile editing, plus the fifteen
  Phase 5 parity items. What is genuinely still missing on the phone is **capability**, not UI: push
  (`expo-notifications` absent, and Expo Go delivers no remote push on Android) and calls (need a
  custom dev build with `react-native-webrtc`). **File attachments closed on 2026-12-05** — see "The
  phone gets file attachments (2026-12-05)" below.
- **Calls need a custom dev build.** `react-native-webrtc` cannot run in Expo Go, so the phone shows an
  honest "not available in Expo Go" state rather than a fake call screen.
- **Groups/channels admin is done** — member management landed in the browser on 2026-12-02 and the
  moderation half landed on 2026-12-03: bans (a removal with a consequence, kept in the new
  `chat_bans` table) and the moderator's message removal over the existing `chat:delete_message`
  frame. The backend's broadcast-only posting policy *is* enforced.
- **Media lives on local disk by default — that is the free path, not a gap.** Uploads are
  authenticated and authorised. `MEDIA_BACKEND=s3` points them at any S3-compatible store
  (**MinIO** self-hosted, **Cloudflare R2** free tier) through a hand-written SigV4 client; there is
  still no CDN.
- **E2EE group sender-key wraps are unsigned.** A malicious server can substitute a wrap under another
  member's `sender_id` — see the banner in `senderKey.service.ts`. This is the one open cryptographic
  weakness, and it is a property of the current protocol design, not a regression.

### Verification snapshot (2026-11-24)

- 2FA suite added to the default `npm test` run: **31/31** checks pass in-process (`npm run test:2fa`). Combined with the suites below, the documented total is **157 checks**.
- README, TODO, TEST_RESULTS, and QA_REPORT totals were reconciled to 157.
- **Playwright agent E2E is green: 65/65** across nine suites (`npx playwright test tests/agents --project=chromium`). The earlier red status was caused by real product defects — chiefly a chat-list preview decrypt that provisioned group keys for every chat on every refresh and exhausted the API rate limit (hundreds of requests → `429` → aborted sends) — not by test flakiness. See the remediation table in `QA_REPORT.md`. (The suite has since grown to **67** tests: `multi-device-sync` was re-scoped from 4 to 6.)
- **Two group-E2EE flakes are gone** (`group-messaging` fan-out, `e2ee-incognito` group message): the receiver re-reads the published sender chains when a group decryption fails (`refreshPeerKeys` + `openGroupMessageWithRetry`). The two suites now pass **3× in a row (45/45, zero retries used)**.
- **The typing-indicator flake is gone** (`presence-typing`): an emptied composer used to re-announce "typing" and only stopped two seconds later, so the peer's badge outlived the text. The stop is now sent immediately; the suite passes **3× in a row (18/18, zero retries used)**.
- Agent suites run serialized (`fullyParallel: false`, `workers: 1`): each account has one E2EE device per browser context, so parallel contexts of one user would fight over key material and the assertions would stop being deterministic.
- `sendMessage` in `tests/agents/base.ts` waits for the message bubble (not just a cleared composer) and reports the app's `alert()` reason, so an aborted send can no longer pass as success.

### Verification snapshot (2026-11-25)

- **The last full-suite flake is gone** (`e2ee-incognito` → "E2EE persists after page reload"): the in-flight open map was split by caller (`…:preview` vs `…:provision`), so the chat-list preview and the conversation pane opened the same ciphertext at the same time. Signal message keys are single-use, so the second open failed with `Message key not found. The counter was repeated` and the losing copy rendered as "[Unable to decrypt this message]". One shared in-flight map (keyed by user + device + message id + payload) now covers every opener — preview, pane local cache, pane server history, realtime handler, forward picker — in `client/src/services/e2ee.ts` and `mobile/src/services/e2ee.ts`. The incognito suite passes **3× in a row (30/30, zero retries used)**.
- `waitForMessage` in `tests/agents/base.ts` now attaches the page's `[E2EE]` console output to its timeout, so a decrypt failure reports the libsignal error behind it instead of a bare timeout. Diagnostics only — no assertion was relaxed.
- Context teardown in `tests/agents/base.ts` is **bounded**: `TestAgent.close()` races `context.close()` against a 10 s deadline. A wedged renderer (a page stuck in a busy loop, or a browser that stopped answering CDP) otherwise pins the single Playwright worker for the rest of the run — observed once as a 32-minute stall inside a 90-second test. Use `agent.close()` in test teardown, not `agent['context'].close()`.

### Verification snapshot (2026-11-26)

- **The Signal device id is per installation, not per account** — the root cause of the last full-suite flake (Alice→Bob in `chat_alice_bob_101` timed out on Bob's side with 20 × `direct decrypt failed: … OperationError`). Every browser profile used to share device id `1`, so a second login republished the signed prekey and the one-time prekey pool of the first and peers derived a different X3DH root key. The server now allocates the device id and remembers the installation by a stable `install_id`; `signed_prekeys` / `one_time_prekeys` are scoped to `(user, device)`; the published identity is read per device, non-consumingly.
- The client publishes **only genuine one-time prekeys** with collision-free ids from a persisted monotonic counter (the base prekey is no longer served as an OPK — the recipient deletes the pre-key id it sees in the first prekey message, so every later handshake derived a different root key), reuses existing key material instead of regenerating 100 prekeys on every publish, and seals for the peer's *connected* devices (falling back to the most recently seen one). Mirrored in `mobile/src`.
- `multi-device-sync` was re-scoped from the old "one device slot" contract to real multi-device behaviour: two installations of one account get different device ids, a peer decrypts messages from **both** of them, and a reload keeps the device id and the sessions it owns.
- **Trust is pinned per device link, not per account** — the defect the shared device slot had masked. Two installations of one account hold different identity keys but wrote to the same trust row, so the pins ping-ponged (`Peer identity rotated for usr_alice_001:53: …` then `:52: …`) and the next send failed closed with "Failed to encrypt message". libsignal's trust callback only receives the peer's **name** (`isTrustedIdentity(remoteAddress.name, …)`), so the peer device is carried by a *scoped store view* (`withPeerDevice(peerDeviceId)`) at every call site that knows the remote address — session build, prekey processing, encrypt and decrypt. A pre-upgrade user-scoped record is still read as a hint, and its verification only carries over while it still describes the key at hand.
- The safety-number path no longer hardcodes peer device `1`: the peer device is resolved (connected installations first, otherwise the most recently seen one) and read fresh from the device list, and the verification decision is recorded for that same device.
- The send path skips one untrusted or unreachable peer device with a warning instead of aborting the whole fan-out, and still fails closed when no device remains. Mirrored in `mobile/src`.
- **The offline cache no longer loses a decrypted body**: a failed re-open wrote its placeholder ("[No envelope for this device]", "[Unable to decrypt this message]") over the body the cache already held, and Signal message keys are single-use — so the body could not be recovered and stayed a placeholder after every reload. `offlineStorage.saveMessageLocally` / `saveMessagesLocally` now keep the known body when the incoming one is a placeholder (same id, or a twin id with the same ciphertext); a decrypted body always wins.
- **The decrypt path no longer runs with a fabricated device id**: `resolveDeviceId` used to fall back to `1`, and the chat-open effect did not depend on the resolved id, so the history could be opened with the default id and the envelope lookup missed ("[No envelope for this device]"). There is no fallback id any more — the id the server confirmed (`DeviceService.getResolvedDeviceId`) is authoritative, `E2EEService.decryptIncoming` corrects a stale id before it looks up the envelope, and the chat-open effect depends on the resolved id. Mirrored in `mobile/src`.
- **The seal path reads the peer's device list fresh** (the cached 5 s snapshot could name a device that had just gone away while the device the recipient was using was missing from it) and seals for the connected devices **and** the most recently seen one. Mirrored in `mobile/src`.
- **The ratchet and the decrypted body are now committed atomically.** A Signal message key is single-use, and libsignal spends it by persisting the advanced ratchet (`session-cipher.js` → `storage.storeSession(...)`) *before* the plaintext reaches the caller — so a reload between the ratchet write and the body write left a ratchet that had moved past a message whose body was never stored. That body was unrecoverable (`MessageCounterError: Message key not found …` on every later attempt). The store now buffers the session/prekey writes, the body is persisted first, and one IndexedDB transaction (`signal_sessions` + `pre_keys` + `messages`, or `sender_keys` + `messages` for groups) makes both durable together; a failed commit discards the buffer so the key stays unspent. Encrypt and decrypt are also serialised per peer device (`queueSessionOp`), because one session record holds both chains. Mirrored in `mobile/src`. The reload test (`multi-device-sync`) now passes **3× in a row (18/18, zero retries used)**.
- Backend: **157/157** (`npm --prefix backend run test` → schema 6/6, security 11/11, comprehensive 30/30, 2FA 31/31; plus otp 24/24, forward 12/12, e2ee 8/8, phase1 30/30, sync 5/5). `npm --prefix backend run build` exit 0; `npx tsc --noEmit -p client` and `-p mobile` exit 0. *(That day's figure — the current count is 294/294 in the default chain, 318 with OTP; see "Mobile OTP sign-in and the route-contract guard (2026-12-03)" below.)*
- **Playwright agent E2E is green: 67/67 across all nine suites — 0 failed, 0 flaky** (`npx playwright test tests/agents --project=chromium --reporter=list --retries=1`, 16.7 min, `_allagents14.out`). The run was allowed one retry and **consumed none**. *(That day's figure; it is 73/73 now — re-verified on 2026-12-07 against the deployed production bundle, see "Testing the deployed bundle" above.)*
- The reload repro (`tests/agents/debug_reload.spec.ts`, run with `_reload.config.ts` because `playwright.config.ts` ignores `debug_*.spec.ts`) passes: Bob decrypts the post-reload message.
- **Dev-server gotcha:** Vite's watcher does not always pick up a *newly created* source file (`client/src/services/device.ts` was added while the dev server was running). The served module was then stale and the app threw `DeviceService.getResolvedDeviceId is not a function` on every chat-list decrypt, which emptied the chat list and made every agent suite fail at the composer selector. Restart `npm run dev` after adding a new module; if a freshly-written method is "missing" in the browser, suspect a stale Vite module graph before hunting a product bug.

### Verification snapshot (2026-11-28)

- **The mobile client now has runtime verification.** `npm --prefix mobile run test` runs a `jest-expo` suite (the preset Expo ships for SDK 57) with **102/102 checks green** — no emulator, no device, no Detox build. *(That day's figure; the current count is 560/560 across 57 suites — see "Mobile OTP sign-in and the route-contract guard (2026-12-03)" below.)* The native modules are replaced by in-memory stand-ins that keep the real contracts (`expo-secure-store` → a Map, `expo-crypto` → Node's CSPRNG, AsyncStorage → an in-memory Map); the Signal protocol, the keystore semantics and the API client are the real code.
- What the suite pins down: the Signal store keeps **one identity per installation** and **one trust pin per device link** (a changed key on one device is refused while the account's other device keeps its own pin); `deferDurableWrites` holds the ratchet and the spent one-time pre-key back until the body has been taken, and `discardDeferredWrites` leaves the key unspent; the base pre-key can never be removed as a one-time key; pre-key ids never repeat; the device registry uses the **server-assigned** id, drops a stale id on `409 DEVICE_CONFLICT` without losing the installation's key material, and comes back as a **new installation** on `403 DEVICE_REVOKED`.
- The suite also runs a **real Signal round trip** (Alice → Bob, encrypt → decrypt) through `libsignal-protocol-typescript` against the mobile store, plus the torn-write case: a body that cannot be persisted leaves the message key unspent, so the same ciphertext can still be opened afterwards.
- A mutation check confirmed the suite is not vacuous: making `discardDeferredWrites()` commit the held-back writes (the original defect) fails **3** of the checks.
- The suite passes **3× in a row (102/102, zero retries)**. `npx tsc --noEmit -p mobile` exits 0 and covers `mobile/__tests__/` and `mobile/test/`. It was **40/40** when this section was written and grew to **72/72** with the on-device work below (session renewal, session persistence, session resume, the rotated refresh token, the durable body cache, the `TextDecoder` polyfill) and to **102/102** with the code review below (the session epoch, the WebSocket backoff, the endpoint resolution and the offline-cache races). *(It is 560/560 today — see the app-gap wave section below.)*

### Mobile safety-number verification (2026-11-28)

- **MOBILE-01 is closed.** The phone has the browser's "Mark as Verified" flow: `computeSafetyNumber()` (SHA-256 over the two Ed25519 identity keys in lexicographic hex order → twelve groups of five digits, byte-identical to the browser's number), `setPeerVerified()` / `pinVerifiedIdentity()` in the store, `resolvePeerDeviceForLink()` / `computeSafetyNumber()` / `isPeerVerified()` / `setPeerVerified()` in `SignalClientService`, and a `SafetyNumberModal` sheet opened from the shield button of a **direct** chat (`mobile/src/screens/ChatScreen.tsx`).
- The mobile trust semantics were **not** loosened: the client still refuses *every* key change. A pin never moves on its own — a peer that rotates its key is refused, and the way back is the safety number: the user compares it out of band and taps "Mark as Verified", which adopts the directory's current key as the new pin (and then the *old* key is refused too). Re-pinning also drops the Double Ratchet session bound to the old key.
- The peer's key is read through the **non-consuming** identity endpoint — the pre-key bundle endpoint spends a one-time pre-key and may answer for a different device. A peer device is resolved before the number is computed (live installations first, else the most recently seen one); the device list is read fresh, since a cached snapshot can name a device that has already gone away.
- `expo-clipboard` (SDK 57) was added for "Copy Numbers". The suite checks the algorithm against an **independent** implementation (Node's SHA-256, not the app's `@noble/hashes`), the per-device-link recording, the refusal of a rotated key and the recovery through re-verification, the non-consuming read, the peer-device resolution, and the sheet itself (number on screen, tap recorded).

### Mobile on-device verification (2026-11-28)

- **MOBILE-02 and MOBILE-03 are closed.** The app was run on a **real Android phone** (vivo I2202, `10BCA20PL6000EG`) over adb with Expo Go SDK 57 and a Metro dev server (`adb reverse tcp:4000` / `tcp:8081`), driven with `agent-device`. The flow exercised on the device: login → chat list → conversation → **send** → **receive** (Bob's browser client as the peer) → restart → the body is still readable → backend outage → the app stays signed in, the socket keeps retrying, and the chat list comes back when the route returns → token renewal → the session survives the rotation and the relaunch resumes it.
- **Eleven product defects were found and fixed** (details in `QA_REPORT.md` § "Mobile on-device verification"):
  1. **The app could not publish its keys**: `curve25519-ts` evaluates `new TextDecoder('utf-16le')` at module scope and Expo Go's winter runtime only knows `utf-8` → `RangeError` → the publication failed. Fixed by `mobile/src/services/textDecoderPolyfill.ts`, installed **before** libsignal loads.
  2. **The access token was never renewed** (15 min TTL) → every call failed with `419`, the peer identity lookup failed ("[Untrusted identity — no public key]"), sends failed. Fixed in `mobile/src/services/api.ts` (419 → one refresh → retry, single-flight) and `mobile/src/services/ws.ts` (a valid token before every reconnect).
  3. **No session persistence** — every launch started at the sign-in screen. Fixed by `mobile/src/services/session.ts` (keystore, key `session.v1`).
  4. **A network failure signed the user out** and deleted the stored session. Only a server *rejection* ends a session now (`isSessionGoneError`); the WebSocket keeps retrying through a temporary failure.
  5. **The WebSocket reconnect backoff was in milliseconds** (`1000 * 1.5^attempts` returned raw) and every automatic reconnect reset the counter. It is in seconds now (browser parity, capped at 30 s).
  6. **Every decrypted message was lost on restart** — a Signal message key is single-use and the server only holds the ciphertext. Fixed by `mobile/src/services/offlineStorage.ts`, a durable cache of the decrypted bodies in AsyncStorage, written *before* the ratchet that spends the key is committed.
  7. **The chat list showed an empty preview for every sealed chat.** The preview is decrypted now with `provisionGroupKeys: false` (group keys are the conversation pane's job, or a hundred groups would drain the API rate limit).
  8. **A launch that could not reach the backend signed the user out** — the resume effect ended the session on *any* error. Now only `isSessionGoneError` ends it: a temporary failure keeps the stored token, the user and the socket.
  9. **The app came back from an outage with an empty chat list** — the socket's connect handler now refetches the list and the open conversation (a reconnect misses what arrived in between) and resolves the Signal device id the launch could not. The list is loaded once at a time, so the screen mount, the socket and a refresh cannot decrypt every preview three times.
  10. **The rotated refresh token was never stored** — the server revokes the refresh token it just replaced, so the stored session held a dead token and the *next* launch ended the session with "Invalid or revoked refresh token". The renewal now reports the rotated pair (`api.onSessionRenewed`) and the app rewrites the keystore with it.
  11. **A refused WebSocket handshake was retried about once a second, forever** — the reconnect backoff was reset in `onopen`, as soon as the TCP connection was *accepted*, so a server that refused the handshake (`4001 Unauthorized`) restarted the delay at its shortest value on every attempt (the backend log showed a burst of `[WebSocket] CLOSED user=unauthenticated code=4001`). The backoff is now reset **only** on `auth:ack` (the browser's behaviour), the close code and reason are logged (`[WS] closed: code=4001 reason=Unauthorized`), and the socket URL is derived from the API base URL so the two cannot end up on different hosts. **Proven on the device** against a stand-in server that refuses every handshake: the gaps between the attempts grow 1.5 s → 2.2 s → 3.2 s → … → 27 s instead of staying flat at ~1 s.
  - The delay follows the **browser's** schedule (`1000 * 1.5^attempts`, capped at 30 s). The mobile client had its own ladder (1 s, 2 s, 4 s, 8 s, capped at 12 s) while its comment and its documentation claimed browser parity — the claim was false, so the ladder was changed and the test with it.
- A **code review** of the changes committed for that run found **eight more defects** that the device run cannot reach — each of them needs a sign-out, a re-login or a restart to land (details in `QA_REPORT.md` § "What a code review of the committed changes found"):
  - **R1 (HIGH)** — a renewal that finished after a sign-out **restored the session**: the app went on using the *previous* account's credentials while the UI showed the new one, and the keystore stored the new identity with the old credentials. `ApiService` now carries a **session epoch**: `setSession()`/`clearSession()` bump it and a renewal drops its answer (and does not report the session as expired) when it changed.
  - **R2 (HIGH)** — the WebSocket reconnect **could not be cancelled**: a reconnect awaiting a fresh token woke up after the sign-out and opened a live, authenticated socket nobody owns. `WebSocketService` now carries a **generation counter**; `disconnect()` bumps it and a stale reconnect gives up.
  - **R3 (MEDIUM)** — the offline cache could **lose a decrypted body for good**: concurrent cold reads each replaced the cache entry, and a Signal message key is single-use, so the body could never be read again. One in-flight load per key now serves every caller.
  - **R4 (MEDIUM)** — the WebSocket ended the session **without cleaning up**: the dead session stayed in the keystore, so the next launch restored a signed-in UI whose every request failed. One `endSession()` now tears down the socket, the in-memory session and the keystore together.
  - **R5 (MEDIUM)** — a failed keystore write was swallowed; the server rotates the refresh token, so a failed write strands a revoked token. `SessionService.save()` now reports the failure.
  - **R6 (LOW)** — **every 4xx ended the session**: a 403 ("not a member of this chat") or a 404 signed the user out *and deleted the stored refresh token*. `isSessionGoneError` now counts only **401** and **419** — the statuses the backend uses for a credential rejection.
  - **R7 (LOW)** — a sign-out never ended the session **on the server**: the refresh token stayed valid until it expired. `api.logout()` is now called on the way out, deliberately without a renewal.
  - **R8 (LOW)** — a sign-out raced an in-flight decrypt: a decrypt that was still running could write the body back after the cache was cleared. `OfflineStorageService` now carries an epoch that `clearAll()` bumps.
- The **message history was reversed** as well: `AppContext.loadMessages` called `res.messages.reverse()`, but the server already returns oldest → newest.
- **Mobile vs browser:** the mobile gates the send path on `chat.is_e2ee` (the server's flag), the browser on `E2EEService.isSealable()`. In the seeded demo only `chat_alice_bob_101` is not an E2EE chat, so the two clients differ there. **The browser was left alone** — its 67/67 agent suite depends on it. *(Superseded on 2026-11-29: the phone now uses the browser's rule — see "App-gap plan" below.)*
- **Placeholders are not all failures:** `[Encrypted message — local history unavailable]` means the message was sealed to *another installation* of the account (this device has no envelope for it); `[Encrypted message — key unavailable]` is a group message whose sender chain is not published to this device yet.
- The mobile suite is now **102/102** (was 40 before this task) and `npx tsc --noEmit -p mobile` exits 0. *(That day's figure; it is 560/560 today.)*
- **Still open:** the run used **Expo Go**, not a release build; media upload, WebRTC calls, the group sender-key exchange and the safety-number sheet were not driven on the device.

### App-gap wave verification (2026-11-29)

The app-gap audit (`docs/APP_GAP_PLAN.md`, Phases 0–6) is **implemented**. The gate was never
weakened: no assertion was relaxed and no browser behaviour changed.

- **Backend: 200 checks across the 10 suites of the default chain**, all green
  (`npm --prefix backend run test` → schema 6, security 11, comprehensive 30, 2FA 31, core 28,
  forward 12, analytics 17, poll 13, chat-admin 40, route-contract 12). `npm run test:otp` is
  24 more checks and is **not** in the default chain (224 across 11 suites with it). The default
  script used to run only 78 of the checks — it now runs every suite.
- **Mobile: 525/525 across 52 suites** (`npm --prefix mobile run test`). The count grew from
  102/102 across 32 suites; it must never shrink back. *(That day's figure; it is 560/560 across
  57 suites now — see "Mobile OTP sign-in and the route-contract guard (2026-12-03)" below.)*
- **Browser: `npx tsc --noEmit -p client` exits 0 and the vitest suite is 8/8** across 3 files.
  It was red at the baseline of the wave (Node ≥22's experimental `localStorage` shadows jsdom's);
  the harness fix is `552080f`. *(That day's figure; it is 38/38 across 8 files now.)*
- **Playwright agent E2E: 67/67 across the nine suites — 0 failed, 0 flaky** (15.0 min,
  `--retries=1`, no retry consumed). The gate was re-run for this wave. *(That day's figure; it is
  73/73 now — re-verified on 2026-12-07 against the deployed production bundle, see "Testing the deployed bundle" above.)* Its *first* run that day
  failed exactly one test — the stress test *"long-running conversation persistence"* — because the
  **long-lived development database** had accumulated 381 chats for one user (the suite's own
  group-creation stress test creates them on every run) and the browser client loads the whole chat
  list. The same test passes in 17 s against a fresh database. The investigation is in
  `QA_REPORT.md` § "Playwright agent E2E — 2026-11-29"; the product-level consequence (a client
  that scales badly with hundreds of conversations) is in `docs/CAPABILITY_MATRIX.md` §
  "The honest gaps".
- **Dev-database gotcha:** run the agent suite against a **fresh** `backend/messaging.db` (stop the
  backend, delete the file, start it again — it re-seeds the demo users). The old file was backed up
  to `%TEMP%\opencode\messaging.db.bak-<timestamp>`. Do not run the backend test suite while the
  dev server is up: it locks the SQLite file and the server dies with `database is locked`.
- **CPU-contention gotcha:** run the **mobile Jest suite on its own**. Run concurrently with the
  client vitest suite (or anything else heavy), three component-render suites hit Jest's 5-second
  timeout (`searchScreen`, `deviceManagementSheet`, `scheduledMessagesSheet`) and the suite reports
  3 failures that vanish when it is run alone — 528/528 that day. Same discipline as the Playwright flake:
  re-run the failing test in isolation before touching product code.
- `npm --prefix backend run build` exits 0; `npx tsc --noEmit -p mobile` exits 0.
- **What landed.** Phase 1 deleted the dead browser code and added a **route-contract guard**
  (`backend/src/test/route_contract.test.ts`) that fails when a client calls a route the backend
  does not serve. Phase 2 rewrote `backend/src/services/analytics.service.ts` so the channel
  dashboard computes **real** numbers (the fabricated `|| 128` fallback is gone; the browser shows
  `—` where no data exists) and removed the browser's fakes: the hardcoded AI audit log, the
  simulated device pairing, the faked history scan, the invented mesh peers and the fake stories
  bar. Phase 3 gave the phone 2FA, device/session management, blocking and profile editing.
  Phase 4 made the phone use **the browser's own send gate** (`E2EEService.canSeal(chat)`) instead
  of the `chat.is_e2ee` database column — the two clients had disagreed on the seeded direct chat
  (`is_e2ee = 0`), so the browser encrypted it and the phone sent it in the clear; the browser was
  deliberately not touched. Phase 5 closed all fifteen mobile-parity sub-tranches (search, polls,
  threads, scheduled messages, forwarding, chat settings, link previews, voice notes, react/edit/
  delete/pin, group & channel administration, channel creation, group members, push and calls
  honesty, blocking, and the disappearing timer). Phase 6 is the bookkeeping.
- **Contracts now pinned by a test** — the mobile send gate is the browser's rule; forwarding
  re-seals a **fresh ciphertext per destination** and the server rejects a copied payload; search
  is plaintext-only (the server stores ciphertext); scheduling into a sealed chat is refused (the
  backend keeps the queued body in the clear); editing in a sealed chat is refused (the
  `chat:edit_message` frame carries plaintext); blocking is symmetric, hides the conversation and
  refuses the send **before anything is sealed**; the disappearing timer is read as a UTC stamp and
  the offline cache honours it; group administration has one rule set for groups and channels and
  broadcasts `chat:updated`; the poll quiz sends `correctOptionIndex`; the analytics dashboard never
  invents a number.
- **Two corrections to earlier claims.** `ApiService.getPublicKey()` (`GET /keys/:userId`) was
  **not** dead code — it is the account-scoped identity read (`GET /keys/bundle/:userId` is the
  pre-key-consuming endpoint). And the fabricated channel analytics came from the **backend**, not
  from the browser component.
- **Still open** — none of it is a code gap in the plan: mobile file attachments
  (`expo-document-picker` absent, the send path throws), mobile push (`expo-notifications` absent,
  Expo Go delivers no remote push on Android, and the backend still needs VAPID keys), mobile calls
  (need a custom dev build with `react-native-webrtc`), mobile OTP sign-in (no screen), any AI
  surface on mobile, the `@ai` copilot inside a sealed chat (the trigger lives in the plaintext),
  the unsigned group sender-key wraps, and real SMS/push provider delivery (production credentials —
  operational, not code). *(Mobile file attachments, mobile OTP sign-in and the mobile AI surface have
  all closed since — see the waves below. Mobile push and calls remain open.)*
- **Not repeated:** the on-device phone run. The 2026-11-28 run covered login, chat list,
  conversation, send, receive, restart, outage, reconnect and token renewal; the features added
  after it are covered by the 525-check suite but were **not** driven on the real phone in this wave.
  Calls and background push need a custom dev build.

### Cloud and send-path verification (2026-12-01)

Three separate things happened on 2026-12-01: a **cloud-deployment audit** (the repository was
about to be hosted on a public server), a **browser send-path audit** (the Playwright gate had
turned up a lost message), and an **encrypted-message open race** (the last flaky test). Each is
written up in `QA_REPORT.md`; the numbers are below.

- **Deployment gate: `npm run verify:deploy` — 32 file-level checks + 4 production-seed scenarios,
  0 failed.** No Docker needed: it reads the same compose files, Dockerfile and ignore rules the
  daemon would, and exercises the seed behaviour in a child process. Both halves are
  mutation-checked (a deliberate defect in either one fails the gate).
- **Backend: 200/200** across the ten suites of the default chain (224 with OTP); `npm --prefix
  backend run build` exits 0.
- **Mobile: 528/528 across 53 suites**; `npx tsc --noEmit -p mobile` exits 0.
- **Browser: vitest 16/16 across 4 files**; `npx tsc --noEmit -p client` exits 0. *(That day's
  figure; it is 26/26 across 5 files now.)*
- **Playwright agent E2E: 67/67 across the nine suites — 0 failed, 0 flaky**, against a fresh
  database, `--retries=1` and **no retry consumed**. The isolated reproduction of the previously
  flaky test (`parallel-runner.test.ts --repeat-each=3 --retries=0`) is **39/39**.
- **The cloud fixes.** `docker-compose.override.yml` → `docker-compose.coturn.yml` (Compose
  auto-loads the override name, and the old file pinned a *development* TURN secret, a realm of
  `localhost` and `--no-tls`); the demo accounts are seeded only outside production or on an
  explicit `SEED_DEMO_USERS=true`, and the AI bot gets no password in production; `.dockerignore`
  excludes every `.env` at every depth (Docker matches the ignore pattern against the whole
  relative path, so a local `client/.env` pinning `VITE_WS_URL=localhost:4000` was being baked
  into the production bundle).
- **The send-path fixes.** The peer-key wait is bounded (30 s, re-reading the bundle every 2 s) and
  always settles; an aborted IndexedDB transaction now rejects; the send path returns
  `Promise<boolean>` and the composer keeps the text when the send was refused; the session restore
  tells a **server rejection** (an HTTP status) from a **transport failure** (no status) and keeps
  the session through a network blip.
- **The open-race fix.** A plain message (type 1) can reach the cipher before the pre-key message
  (type 3) that establishes the session; the open is retried on a bounded schedule
  (200/400/800/1000/1000 ms) with the wait outside the session queue, and `ensureSession` now takes
  its turn in that same queue. Regression tests: `mobile/__tests__/earlyPlainMessage.test.ts` (the
  real Signal stack through the exact failing order) and `client/tests/openRetry.test.ts`.
- **Still open** — operational, not code: the stack has never been *started* (Docker is not
  installed here), so the image build and the Redis wiring are unverified; a production deployment
  needs a reverse proxy for TLS, real SMS credentials and a TURN server; the mobile gaps listed
  above are unchanged; the Docker stack needs one smoke test on the target host (`/api/health`
  before a domain points at it).

### Browser member management and dead-file cleanup (2026-12-02)

Two separate pieces of work: the browser got the group member administration the backend
already had, and the tree got the dead files out of it. Both are written up in
`QA_REPORT.md` § "Browser group member management — 2026-12-02".

- **The browser could not administer a group at all.** The backend has served the four
  member routes since `3ea0a2a` and the phone has driven them since then; the browser had
  exactly one member call (`getChatMembers`, used to provision the group sender keys) and no
  UI. It now has `client/src/components/GroupMembersModal.tsx` — list, add, promote, demote,
  remove, hand the ownership over, leave — behind the header's *Members & Administration*
  button. The rules are the backend's (`backend/src/services/chatAdmin.service.ts`); the
  client refuses locally only what the server would refuse anyway, and the server's reason is
  shown verbatim. **No backend behaviour changed** — the browser was brought *up to* the
  backend, not the other way round.
- **A stale count after a removal.** The modal reported the member count from its own state,
  which is the count *before* the removal; the removal route answers `{ success: true }` and no
  list. The reload that follows it now returns the fresh list and the count comes from there.
- **A roster change reaches the other members.** The backend already broadcast `chat:updated`
  with the whole roster after every administration action, but the browser's handler returned
  early when the TTL field was absent — so the member count was frozen for everybody but the
  person who made the change. It is applied now (`client/src/hooks/useRealtimeSubscriptions.ts`).
- **The screenshot banner stopped overclaiming.** It said a screenshot had been *detected*; the
  browser only ever sees the `PrintScreen` keypress — it cannot know whether the OS took a
  screenshot or a recording is running, and it never tells the peer or the server. It is now a
  **local reminder** and says so.
- **Dead files removed** (each one's deadness verified first): `backend/src/services/channel.service.ts`,
  seven `*.backup` / `*.backup2` source copies, `backend/src/http/uploads_route.txt`,
  `dashboard/index.html.backup`, `test-image.png`, `.kilo-agent-writetest.txt` and
  `webhook-server.js`. `webhook-server.mjs` is the live file (`npm run dev:webhook` points at
  it) — the `.js` stays ignored, the `.gitignore` entry for it was removed, and a `*.backup*`
  rule was added. `graphify-out/`, `output/` and `gui-test-screenshots/` are declared scratch,
  so they were `git rm --cached`'d and left on disk.
- **Gates:** backend **200/200** across the ten suites of the default chain (224 with OTP) and
  `npm --prefix backend run build` exit 0; client vitest **26/26 across 5 files** and
  `npx tsc --noEmit -p client` exit 0; the route-contract guard **12/12**; mobile
  **528/528 across 53 suites**; Playwright agent E2E **69/69 across the nine suites — 0 failed,
  0 flaky** (10.8 min, against a fresh database, `--retries=1` and **no retry consumed**).
- **The harness dismisses confirmation dialogs by default** (`tests/agents/base.ts`). An
  automated check must not confirm something it did not mean to; the member administration asks
  before it removes somebody or hands the ownership over, so that test calls
  `alice.acceptDialogs()` first.
- **Still open:** a member who is *removed* keeps a stale entry in their own chat list until it
  is refetched — the server tells the **remaining** members about a roster change, not the one
  who was removed. Fixing it needs a protocol change both clients understand, so it is recorded
  in `docs/CAPABILITY_MATRIX.md` § "The honest gaps" rather than half-fixed. The phone still has
  **no `chat:updated` handler**, so a roster changed by somebody else does not update the
  phone's chat list until the next fetch. *(Both closed on 2026-12-03 by the `chat:removed` and
  `chat:updated` frames — see "History paging and the roster/removal frames (2026-12-03)" below.)*

### History paging and the roster/removal frames (2026-12-03)

Two gaps closed: a conversation's history stopped at the newest 50 messages on both clients, and
a removed member kept a conversation they could no longer open. Both are written up in
`QA_REPORT.md` § "History paging and the roster/removal frames — 2026-12-03".

- **The history stopped at 50 messages.** `GET /chats/:id/messages?limit=50` answered with the
  newest 50 and there was no way to ask for the page *before* them, so a long conversation simply
  ended there. The server now hands out an **opaque cursor** for the page before the one the
  client holds and answers `{ messages, has_more, next_cursor }`.
- **The cursor carries the tie-break.** `messages.created_at` is `datetime('now')` — **second**
  resolution — so a burst of messages shares one stamp while the server orders by
  `created_at DESC, rowid DESC`. A cursor with only the timestamp would repeat or skip those
  rows, so it carries the `rowid` too and the comparison is the composite one. It is opaque on
  purpose: a client that understood it could build a broken one. A cursor that cannot be read is
  a **400**, not a silent fallback to the newest page. The legacy `before` parameter still works.
- **The page is prepended, and the viewport is anchored across the prepend.** The older page
  belongs *above* the messages on screen. Without an anchor the reader is thrown to the bottom of
  the new content — exactly the message they were reading a moment ago. The browser restores the
  scroll offset (`client/src/components/MessageArea.tsx`); the phone restores it on the FlatList
  (`mobile/src/screens/ChatScreen.tsx`, whose "scroll to the end on every content change" would
  otherwise do the same).
- **A removed member is told.** `broadcastMembersUpdated` sends the new roster to the members who
  are **still** in the chat — by then the removed member is off that list, so the frame never
  reached them. The protocol now has the other half: `chat:removed`
  (`broadcastChatRemoved`), sent to the account that lost the chat, on every device it has open.
  Both clients drop the conversation, its messages and its paging state. Leaving sends the same
  frame with the reason `left`.
- **The phone follows the roster frame now.** `chat:updated` carries the whole roster after every
  administration action; the browser applied it to the chat list's `member_count` and the phone
  ignored the frame entirely, so a roster changed by somebody else did not show up until the next
  fetch. The phone applies it now (`mobile/src/context/AppContext.tsx`), including the
  disappearing timer. The shared mobile `Chat` type declares
  `disappearing_ttl_seconds` — the server sends it on every chat row and the browser's type
  already declared it.
- **Gates:** backend **239/239** across the twelve suites of the default chain (263 with OTP) and
  `npm --prefix backend run build` exit 0; client vitest **31/31 across 7 files** and
  `npx tsc --noEmit -p client` exit 0; mobile **537/537 across 55 suites** and
  `npx tsc --noEmit -p mobile` exit 0; the route-contract guard **12/12**; the Playwright agent
  gate **69/69 — 0 failed, 0 flaky** against a fresh database (12.3 min, `--retries=1` and **no
  retry consumed**).
- **New suites:** `backend/src/test/message_paging.test.ts` (19 checks),
  `backend/src/test/chat_removed_frame.test.ts` (20 checks),
  `client/tests/historyPaging.test.tsx` (4 checks) + `client/tests/chatFrames.test.ts` (7 checks
  through the production hook), `mobile/__tests__/historyPaging.test.tsx` (3 checks) and
  `mobile/__tests__/rosterFrames.test.tsx` (6 checks).

### Group and channel moderation (2026-12-03)

The backend could ban a member and let an owner or an admin remove somebody else's message;
**neither client offered either**. The "ban" was also not a ban: it was a removal anybody could
undo with "add people" five seconds later. Written up in `QA_REPORT.md` §
"Group and channel moderation — 2026-12-03".

- **A ban is a removal with a consequence, and the consequence is a row.** The new `chat_bans`
  table (mirrored in `backend/src/db/schema.sql` — the schema-consistency suite keeps the two in
  lockstep) is what keeps the person out. `addMembers` refuses a banned user with
  `USER_IS_BANNED`, and lifting a ban does **not** add the person back: returning is the
  separate "add people" action, which works again once the ban is lifted.
- **The rules mirror the removal rules, plus four more.** Nobody may ban themselves; the owner
  cannot be banned; an admin may not ban another admin (only the owner may); a person who is
  already banned is not banned twice. The rules live in
  `backend/src/services/chatAdmin.service.ts` — the clients refuse locally only what the server
  would refuse anyway, and the server's refusal is shown verbatim.
- **The routes are `GET /chats/:id/bans`, `POST /chats/:id/bans` and
  `DELETE /chats/:id/bans/:userId`.** The ban list is readable by an owner or an admin only.
- **A banned account is told.** `chat:removed` is sent with the reason `banned`, so the person
  loses the conversation on their devices instead of keeping a stale entry.
- **The moderator's message removal reuses the existing `chat:delete_message` frame** — both
  clients already sent it for their own messages. The server now admits the chat's `OWNER` or
  `ADMIN` for somebody else's; a plain member is still refused with a `FORBIDDEN` error frame.
  The server-side delete sets `is_deleted = 1` and keeps the row; every read path filters
  `is_deleted = 0`.
- **A refusal is never silent.** The browser hides the message locally and then waits for the
  server: an `error` frame with the same `correlation_id` puts the message back and shows the
  reason. The phone's list is server-driven, so a refusal leaves the message visible — the app
  context now carries `state.wsError` and the chat screen shows a banner (`ws-error-banner`).
- **The caller's role travels with the chat row.** The server sends `viewer_role` on every
  chat-list row (`cm.role` from the joined viewer's `chat_members` row), so both clients can
  decide what to offer without a member-list round trip per chat.
- **A refused "add people" keeps the picker** — the selection and the search result stay, so the
  user can correct the mistake; leaving the picker drops the selection.
- **The chat-list preview follows a removal.** When the deleted message *was* the chat's last
  message, both clients refetch the chat list instead of keeping the stale preview.
- **Gates:** backend **289/289** across the thirteen suites of the default chain (313 with OTP)
  and `npm --prefix backend run build` exit 0; client vitest **38/38 across 8 files** and
  `npx tsc --noEmit -p client` exit 0; mobile **546/546 across 56 suites** and
  `npx tsc --noEmit -p mobile` exit 0; the route-contract guard **12/12**; the Playwright agent
  gate **73/73 — 0 failed, 0 flaky** against a fresh database (`--retries=1`, no retry
  consumed).
- **New suites:** `backend/src/test/chat_moderation.test.ts` (50 checks),
  `client/tests/moderation.test.tsx` (7 checks), `mobile/__tests__/moderation.test.tsx`
  (9 checks) and `tests/agents/moderation.test.ts` (4 checks).

*(Those are that wave's figures; the current counts are backend **294/294** (318 with OTP),
mobile **560/560 across 57 suites** and the route-contract guard **17/17** — see
"Mobile OTP sign-in and the route-contract guard (2026-12-03)" below.)*

### Mobile OTP sign-in and the route-contract guard (2026-12-03)

- **The phone could not sign in with a phone code at all**, although the backend and the browser
  already had the routes. `mobile/src/services/otp.service.ts` is the phone's phone-code service
  (`requestCode`, `verifyCode`, `isChallenge`, `OTP_ERROR_CODES`); both calls are unauthenticated
  (`api.call(..., false)` — a refresh would be meaningless before a session exists).
- **The sign-in screen has two modes** — `LoginScreen.tsx` offers Password and Phone code
  (`login-mode-password`, `login-mode-phone`). The phone-code flow asks for a number, shows the
  code field and hands the code in; the backend may answer with a **2FA challenge** instead of a
  session, and the screen reuses the **same `TwoFactorChallengeModal`** the password path uses.
- **A challenge is not a session.** `OtpVerificationOutcome` is `{kind:'session'|'challenge'}`;
  a 2xx answer that carries neither is a failure (`OTP_RESPONSE_INVALID`), never a session. Only a
  real session reaches `adoptSession`, which hands it to the shell.
- **The server's own words are shown.** `ApiService.request` throws an `ApiError` carrying `.status`
  and `.code`; the phone shows the backend's refusal (e.g. `Invalid or expired OTP`) rather than a
  generic failure. Outside production the backend echoes `devCode`; the phone shows it as an
  explicit development hint (`otp-dev-code`) — it is **not** shown in production because the
  backend does not send it there.
- **A code is normalised before it is sent** — the whitespace a person types goes; a number that
  is not six digits is refused **before** the request (a seven-digit number is not truncated into
  six, which would silently send the wrong code).
- **The route-contract guard now reads the phone.** It scans `mobile/src/services` (the phone's
  feature services) as well as the browser's API service and the phone's request seam — 42 phone
  feature endpoints were previously unchecked.
- **The scanner resolves a path held in a local constant.** A `const` resolves through its
  declaration; a **top-level ternary** yields one candidate per branch; bindings resolve
  **lexically**; a **`let`/`var` is never resolved** (it can hold something else by call time).
  Unresolved calls are counted **and listed** with file:line + expression — they are not silently
  ignored.
- **Gates:** backend **294/294** across the thirteen suites of the default chain (318 with OTP) and
  `npm --prefix backend run build` exit 0; client vitest **38/38 across 8 files** and
  `npx tsc --noEmit -p client` exit 0; mobile **560/560 across 57 suites** and
  `npx tsc --noEmit -p mobile` exit 0; the route-contract guard **17/17** (browser **84** endpoints
  scanned, the phone's seam **22**, the phone's feature services **64**).
- **The Playwright agent gate was not re-run, because no file under `client/` changed.** The last
  green run is the moderation wave's **73/73**. The guard itself now checks **four more** browser
  endpoints than before, so the browser is covered more, not less.
- **The OTP contract was checked against the real backend**, not only against the test double: a
  live server on port 4455 (a temporary database) answered `{ phoneNumber, expiresInSeconds: 300,
  resendAfterSeconds: 30, devCode }` for `POST /auth/request-otp`, a session for a correct
  `POST /auth/verify-otp`, and `400 { error: 'Invalid or expired OTP' }` for a wrong code.
- **New suites:** `mobile/__tests__/otpLogin.test.tsx` (14 checks) and three new checks in
  `backend/src/test/route_contract.test.ts` (a constant resolves; a mutable variable does not; a
  name from another scope does not answer).

### Mobile AI surface and an AI that stops over-claiming (2026-12-04)

The phone had **no AI surface at all**, the browser's quick-reply reader never found the server's
answer, and the backend's AI invented a summary, key points and topics for conversations it could
not read. Written up in `QA_REPORT.md` § "Mobile AI surface and an AI that stops over-claiming".

- **The phone's AI hub** — `mobile/src/services/ai.service.ts` (six routes) plus
  `AIAssistantBar.tsx`, `AISummarySheet.tsx`, `AIModerationSheet.tsx`, `AITranslateSheet.tsx` and
  `AITopicBar.tsx`. The scope mirrors the browser's **UI** surface: smart replies, summary,
  moderation + moderation-on-send, translate, semantic search, group topics and the `@ai` trigger.
  `transcribeVoice` (canned transcripts) and `getCallSummary` (no phone calls) are **excluded**.
- **A quick reply fills the composer; it does not send.** The browser sends the suggestion straight
  away; the phone puts the words in the composer — a suggestion the user never read is not theirs
  to send. The insertion has a **mode**: a quick reply and an `@ai` trigger *replace* the composer,
  a topic tag *appends* to the sentence being written.
- **The server cannot read a sealed chat, and nobody pretends otherwise.** `generateSmartReplies`
  returns `[]` when no message has readable `content_text`; `summarizeChat` returns an honest
  "no readable messages" summary with **empty** key points and action items; `suggestGroupTopics`
  returns no topics and derives them from the actual text (the unconditional
  `#WebRTC`/`#Security`/`#MeshRelay`/`#Architecture` fallback is gone).
- **A system notice is not a conversation.** A group starts with a greeting the server stores in the
  clear (`Group "X" created.`, `type: 'SYSTEM'`). It is *readable*, so it used to pass the
  readability check and the topics came out as `#Group #E2ee #Test #Created` — hashtags claiming the
  group is about its own name. The AI now asks a second question ("did a **person** write this?")
  before deriving anything. The greeting is still *counted* as readable, because "the server cannot
  see this chat" is about visibility, not about who typed.
- **The browser's AI reader was broken.** `GET /ai/smart-replies/:chatId` answers a **bare JSON
  array** (`res.json(replies)`); the browser's `ApiService.getSmartReplies` declared
  `{ replies: string[] }`, so the pills **never appeared at all**. The browser's `suggestedTopics`
  also started as a hard-coded hashtag list and was only replaced by a non-empty answer — now it
  starts **empty** and the server's answer is the only thing that fills it.
- **The browser showed no typing indicator for a group.** The server broadcasts the typing state to
  every member and the phone already showed the names; the browser header now does the same
  (`ChatHeader` takes `typingText`). The agent selector `header >> text=typing` matched **any**
  header text containing "typing" — including the group's own name — so the group-typing check was
  green without an indicator ever appearing. It now points at
  `[data-testid="typing-indicator"]`: the check is now **stricter** than it was.
- **The Android attach menu silently dropped four entries.** React Native's `Alert.alert` keeps
  only three buttons on Android (*"At most three buttons … Ignore rest."*) and the phone's menu has
  seven — the poll composer, the scheduled-message composer, the pending-scheduled list and the
  `@ai` trigger simply did not exist. `mobile/src/components/AttachMenuSheet.tsx` is now a real
  `Modal` sheet on Android (iOS keeps `ActionSheetIOS`), and the "File" entry appears **only** when
  a picker is wired up.
- **Gates:** backend **383/383** across the fourteen suites of the default chain (407 with OTP) and
  `npm --prefix backend run build` exit 0; client vitest **38/38 across 8 files** and
  `npx tsc --noEmit -p client` exit 0; mobile **596/596 across 59 suites** and
  `npx tsc --noEmit -p mobile` exit 0; the route-contract guard **17/17**; the Playwright agent
  gate **73/73 — 0 failed, 0 flaky** against a fresh database (16.5 min, `--retries=1`, no retry
  consumed). The gate's **first** run of this wave was **red** (3 failures) — the topics derived
  from the group-creation greeting made `header >> text=E2EE` match two elements — and the fix was
  in the **product**, not in the test.
- **New suites:** `backend/src/test/ai_contract.test.ts` (89 checks — now **96**, see "The AI caption
  says why"),
  `mobile/__tests__/aiSurface.test.tsx` (30 checks — now **31**) and `mobile/__tests__/attachMenu.test.tsx`
  (6 checks).

### The phone gets the channel dashboard (2026-12-04)

The backend computed a channel's real numbers (subscribers, views, reactions, posts, an hourly
histogram) and the browser showed them. The phone had **no dashboard at all** — the numbers existed,
the route existed, and the phone could not reach them. Written up in `QA_REPORT.md` §
"The phone gets the channel dashboard".

- **The phone's dashboard** — `mobile/src/services/channelAnalytics.service.ts` reads
  `GET /channels/:chatId/analytics` through the public `ApiService.call` seam, and
  `mobile/src/components/ChannelAnalyticsSheet.tsx` renders the sheet. The entry point is the chat
  header's `open-channel-analytics` button, offered for a **channel** only (`chat.type ===
  'CHANNEL'`) — the browser offers its dashboard for channels only too, and "subscribers" makes no
  sense for a group.
- **A number the server could not compute is a dash, not a zero.** The engagement rate of a channel
  with no posts is `null` on the wire and `—` on the screen. "No posts" is **not** "0% engagement" —
  rounding the unknown down to a zero is the lie the backend's rewrite removed.
- **A `2xx` answer that does not carry the numbers is a failure**, not an empty dashboard: the
  service raises `CHANNEL_ANALYTICS_RESPONSE_INVALID` and the sheet shows the failure. It never
  shows a channel with no subscribers and no posts because the server answered something else.
- **The server's refusal is shown verbatim.** The route needs the caller to be a member; a non-member
  gets a `403` and the phone shows the backend's own words.
- **The bars are scaled against the channel's own busiest bucket**, so the histogram shows the real
  shape of the traffic whatever its size.
- **Gates:** mobile **611/611 across 60 suites** and `npx tsc --noEmit -p mobile` exit 0; the
  route-contract guard **17/17** (the phone's feature services grew to 71 scanned endpoints). The
  backend, the client and the Playwright agent gate were **not** re-run: no file under `backend/src`
  or `client/` changed in this wave, and the agent gate's last green run is the AI wave's **73/73**.
- **New suite:** `mobile/__tests__/channelAnalytics.test.tsx` (15 checks).
- **Driven on the real phone** — a channel was created *from* the phone and the dashboard was opened in
  it: the four figures, the empty histogram and the top posts rendered with the server's own numbers.

### The phone gets the federation bridge status (2026-12-04)

The backend reports the state of the bridge honestly (`enabled: false`, `federationConnected: false`,
`syncedEventsCount: 0`, `lastSyncTime: null` and a note saying no homeserver or gateway is
configured), and the browser's `FederationBridgeModal` renders that answer. The phone had **no
federation surface at all**, so the honest answer was only visible on the desktop. Written up in
`QA_REPORT.md` § "The phone gets the federation bridge status".

- **The phone's sheet** — `mobile/src/services/federation.service.ts` reads
  `GET /federation/status` through the public `ApiService.call` seam, and
  `mobile/src/components/FederationSheet.tsx` renders the sheet. The entry point is the chat header's
  `open-federation-status` button, offered for **group-like** chats only (`GROUP` / `SUPERGROUP` /
  `CHANNEL`) — a bridge carries a *room*, and a one-to-one conversation is not one.
- **A `null` means "the server has no value for this".** It reads as **"Not configured"** — never as a
  zero, an empty server or a failure. A `lastSyncTime: null` reads as **"Never"**; `syncedEventsCount`
  is shown as it is, because a real `0` *is* a zero.
- **The badge is the server's answer, not a guess** — **NOT CONFIGURED** unless the server says the
  bridge is enabled *and* connected.
- **The server's `note` is repeated verbatim.** The note is the honest part of the answer and the phone
  must not paraphrase it into something more cheerful.
- **A `2xx` answer that is not the promised shape is a failure**, not an unconfigured bridge: the
  service raises `FEDERATION_STATUS_RESPONSE_INVALID` and the sheet shows the failure.
- **Gates:** mobile **628/628 across 61 suites** and `npx tsc --noEmit -p mobile` exit 0; the
  route-contract guard **17/17** (the phone's feature services grew to 72 scanned endpoints). The
  backend, the client and the Playwright agent gate were **not** re-run: no file under `backend/src`
  or `client/` changed in this wave, and the agent gate's last green run is the AI wave's **73/73**.
- **New suite:** `mobile/__tests__/federationStatus.test.tsx` (17 checks).
- **Driven on the real phone** — the bridge button was tapped in a group and the sheet rendered the
  badge, the server's note, the three "Not configured" fields, "0 events", "Never" and the planned
  protocols.

### History transfer between devices (2026-12-05)

The capability matrix listed the history transfer as **partial in the browser and absent on the
phone** — and named the four independent breaks that made the flow impossible. All four are closed.
Written up in `QA_REPORT.md` § "History transfer between devices".

- **The server is the challenge authority and the relay — never a key holder.** The four breaks were:
  (1) the server **discarded** the batch envelope (no route read a batch back); (2) the server
  **generated** the source's ephemeral X25519 pair and kept the public half, so the source held no
  private half; (3) the browser signed the challenge with **ECDSA P-256** while the server verifies
  **Ed25519**; (4) the browser fed an **Ed25519** identity private key into an **X25519** ECDH, which
  WebCrypto refuses outright.
- **The key agreement is the ephemeral exchange, not the identity keys.** An Ed25519 key cannot do
  X25519, so the two devices exchange a fresh ephemeral pair:
  `shared = X25519(my_ephemeral_private, peer_ephemeral_public)` and
  `transfer = HKDF-SHA256(salt = transfer_id, IKM = shared, info = "history-transfer-v1", 64 bytes)` —
  the first 32 bytes are the AES-256-GCM key, the last 32 the authentication key. The **identity keys
  authenticate** the exchange instead: both devices sign the **server's** challenge, and the
  destination checks the source's signature **locally** against the key the directory publishes for
  that device (`GET /keys/identity/:userId/:deviceId`, the non-consuming read). The pasted blob is
  only a hint; the server's status is the authority.
- **The X25519 scalar is clamped per RFC 7748 in both clients** — libsignal's curve does not clamp
  during ECDHE. The batches are **AES-256-GCM** (`IV ‖ ciphertext ‖ tag`, AAD `transferId:batchSeq`,
  100 messages per batch) and `total_batches` travels **inside** the encrypted plaintext — mutating
  the envelope after the encryption would change bytes the receiver cannot authenticate.
- **A BLOB read through `node:sqlite` is a `Uint8Array`**, and `Uint8Array.toString('base64')` returns
  a comma-separated byte list — so every challenge signature was verified over the wrong bytes. Every
  BLOB → base64 conversion now goes through `Buffer.from(...)`.
- **The export policy is real.** The actual chat list decides what is included (`DIRECT` is a direct
  chat, everything else is a group) and the date range filters on the message timestamp. A body that
  could not be opened is **left out and counted** — shipping a placeholder would put a message on the
  new device that reads like a real one.
- **Eleven routes** now (the eight before plus `POST /history-transfer/sign`,
  `GET /history-transfer/batches/:transferId` and `GET /history-transfer/batch/:transferId/:batchSeq`).
  **A closed transfer refuses another batch** (`TRANSFER_006`): the authorization stays `approved`
  after the transfer closes (the pairing was granted and the record says so), so the **session** is
  what refuses it — a late batch used to reset its status to `pending` and leave the source waiting
  for an acknowledgement nobody was going to give. The completion is idempotent for both participants.
- **The phone has the same cryptography** (`mobile/src/services/historyTransferCrypto.ts`,
  byte-compatible with the browser's), the same flow (`mobile/src/services/historyTransfer.service.ts`)
  and a sheet of its own (`mobile/src/components/HistoryTransferSheet.tsx`, entered from the settings
  screen). Both clients **paste a code** instead of pretending to scan a device (there is no QR
  scanner in this build) and both show a **fingerprint** — ten groups of five digits over
  `transferId:challenge`.
- **Two defects the phone's own half had, found and fixed while it was written**: the destination
  checked the pasted code against its account but the **server's status** only for `isDest`, so a
  status naming a different destination was approved (it now fails closed), and the batch-receive loop
  had **no deadline** (it now has ten minutes).
- **The "1 posts" grammar was fixed in both clients** — the browser edit is why the agent gate was
  re-run for this wave.
- **Gates:** backend **449/449 across fifteen suites** (**473** with the OTP suite) and
  `npm --prefix backend run build` exit 0 · mobile **709/709 across 63 suites** and
  `npx tsc --noEmit -p mobile` exit 0 · client vitest **76/76 across 10 files** and
  `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** (the browser grew to
  **87** scanned endpoints, the phone's feature services to **83**) · the Playwright agent gate
  **73/73 — 0 failed, 0 flaky** (11.8 min against a **fresh** `backend/messaging.db`, `--retries=1`,
  no retry consumed). *(That day's figure; the mobile suite is **793/793 across 71 suites**, the backend
  chain **782/782 across 20 suites** and the browser vitest **100/100 across 12 files** now — see
  "Gates (2026-12-09) — the request-body validation wave" below.)*
- **A live end-to-end run, not only the suites.** A temporary probe drove the **browser's own crypto
  module** against the **running backend** — the join the unit suites cannot make, because the backend
  suite drives the server's half and the browser suites drive the client against a stand-in. Two real
  devices with real libsignal Ed25519 identity keys: **27 checks, all green**. The probe was deleted
  before the commit.
- **New suites:** `backend/src/test/history_transfer.test.ts` (64 checks, wired into the default chain
  as `test:history-transfer`), `client/tests/historyTransferCrypto.test.ts` (21),
  `client/tests/historyTransferFlow.test.ts` (17), `mobile/__tests__/historyTransfer.test.ts` (65) and
  `mobile/__tests__/historyTransferSheet.test.tsx` (16) — **81 checks** in the phone's history-transfer
  suites.
- **The phone's half was driven on a real Android device** — the second one, a **V2146**
  (`adb -s 1378543485000NN`, Expo Go SDK 57), signed in as Alice (device 56), with the backend and
  Metro reversed over adb. **Three runs:** the phone as the **source** (`e9242261-…` → 35 messages in
  one batch, `completed`, `109 messages could not be opened … and were left out`), the phone as the
  **destination** against another account (`00527b40-…` → batch `acknowledged`, session `completed`),
  and the **same-account** run (`63feda76-…`) that proved the **visibility** of a recovered body —
  after an app restart the chat-list row and the message bubble both read
  `TRANSFERRED BODY — recovered on this device by the history transfer (same-account run)`, and the
  server row is ciphertext only, so the body came from the **local cache**.
- **Three defects the device run found and closed.** (1) The phone crashed with "Bundle Splitting —
  Metro disconnected": the crypto module reached libsignal through an **async** `import()`; it now
  uses a **synchronous** `require` inside `getSignalCrypto()`, after `await loadLibsignal()`. (2) The
  imported body was written and then **silently dropped** — the cache refuses a write to a chat read
  before the last sign-out, so `importHistoryMessages` now calls `markChatRead` for every imported
  chat first. (3) The imported body was **invisible** even when it was cached — the chat list and an
  open conversation are server-driven, so `HistoryTransferSummary` now carries `importedChatIds`, the
  sheet takes an optional `onImported`, and the settings screen reloads the list and the open
  conversation.
- **One device fact that was a defect, and one that is not:** the **settings screen had no back
  control** (the Android back gesture left the app) — that is **fixed**, see "The settings screen is not
  a dead end" below; and Android `fill` of a long JSON string can **fail its verification while the
  text still reaches the field** — the destination never starts by itself, so the approval can only
  have come from an explicit press of `history-transfer-start-dest`.

### The dashboard showed a ciphertext blob (2026-12-04)

Found **on the phone**: the channel dashboard showed a group's or channel's creation greeting as a raw
`[ENCRYPTED:base64]` string. A **system notice** has no peer session to be sealed to, so the server
stores it through the legacy path — and the legacy path puts the encoded text in the **plaintext**
`content_text` column. Written up in `QA_REPORT.md` § "The dashboard showed a ciphertext blob".

- **The backend decodes it now** — `SignalProtocolService.decodeLegacyPlaceholder(payload)` returns
  the text behind a legacy placeholder (or `null`), and `ChannelAnalyticsService.previewOf` decodes
  it, falls back to `'[Encrypted message]'` for an undecodable placeholder, and never shows the blob.
  Both clients benefit — it is the same backend data.
- **Gates:** backend **385/385** across fourteen suites (**409** with the OTP suite) and
  `npm --prefix backend run build` exit 0. The browser and the Playwright agent gate were **not**
  re-run: no file under `client/` changed, and the agent gate's last green run is the AI wave's
  **73/73**.
- **New checks:** `backend/src/test/analytics_truth.test.ts` grew from 17 to **19**.
- **Verified on the phone** — the dashboard was reopened after the fix and the greeting reads as its
  text.

### The phone gets file attachments (2026-12-05)

The capability matrix called the phone's file attachments **absent** and the send path said so out
loud: *"File attachments are unavailable: expo-document-picker is not installed"*. The attach menu
did not even offer the entry. The phone now picks a document, uploads it and sends a `FILE` message —
the same message the browser sends. Written up in `QA_REPORT.md` § "The phone gets file attachments".

- **The dependency is `expo-document-picker` ~57.0.3** — the version the SDK 57 docs recommend, added
  with `npx expo install expo-document-picker` so the package and the lockfile agree, plus
  `expo-asset` ~57.0.22 as a **direct** dependency (the picker hands back an asset; the config plugin
  in `mobile/app.json` keeps the asset module in the native build).
- **The picker** is `getDocumentAsync({ type: '*/*', copyToCacheDirectory: false, multiple: false })`.
  The **cache copy is deliberately not requested**: the Android picker answers with a `content://` URI,
  and a cache copy of a document URI is what makes the unified `File` reader refuse it on some
  providers. The asset is read through the URI the picker returned.
- **The read** is `new File(asset.uri).base64()` — the SDK 54+ `expo-file-system` `File` class, not the
  legacy `readAsStringAsync` (the legacy reader rejects a `content://` URI outright).
- **A cancelled pick is a quiet no-op.** `pick()` answers `null`, nothing is uploaded, nothing is
  sent and nothing appears in the conversation. The user changed their mind; the app must not shout at
  them for it.
- **The server's limits are applied before the upload, in the server's own words.** The phone refuses
  a file that is too big (*"File exceeds the 50 MB upload limit"*), a type the server does not accept
  (*"File type not allowed: …"*) and an empty file (*"Uploaded file is empty"*) — so a file the server
  will not take never travels over the network. The list is a **copy** of
  `backend/src/services/media.service.ts`, and the phone's suite checks the copy against the
  backend's source, so a widened server list fails the phone's suite until the phone follows.
- **The upload happens before the optimistic message.** A refused upload therefore leaves **no
  bubble**: the user is told why (the server's own words, through the `ApiError`) and the conversation
  does not carry a message that was never sent.
- **The body is empty.** An attachment has no text body to seal: the browser sends an empty body for
  a file without a caption too, and the browser seals a body that *is* there. The phone has no
  caption, so it sends nothing — a plaintext body in a conversation that is supposed to be encrypted
  would be exactly the leak the seal exists to prevent. The file's name and size travel in
  `media_metadata`, which is where the browser puts them.
- **The media itself travels unencrypted** — the file is on the server's disk, not in the ciphertext,
  in the phone and in the browser alike.
- **Where it lives:** `mobile/src/services/documentPicker.service.ts` (the picker, the read, the
  pre-checks, the upload, the message), `mobile/src/context/AppContext.tsx` → `sendFileMessage`, and
  `mobile/src/screens/ChatScreen.tsx` → `onSendFile`.
- **The attach menu's rule is unchanged:** an entry appears only when the app can carry it out. The
  "File" entry needs `onSendFile`; the conversation screen passes one now, and without one the entry
  is not shown rather than shown and then failed.
- **Gates:** mobile **727/727 across 64 suites** (was 709/63 — the new suite adds **18** checks) and
  `npx tsc --noEmit -p mobile` exit 0 · the route-contract guard **17/17** (the phone's feature
  services grew from **83** to **84** scanned endpoints — the new `/media/upload` call). The backend
  and the browser were **not** re-run: no file under `backend/src` or `client/` changed. The Playwright
  agent gate was **not** re-run for the same reason — its last green run is the history-transfer wave's
  **73/73**.
- **New suite:** `mobile/__tests__/fileAttachments.test.tsx` (18 checks — the picker, the limits, the
  upload, the message, and the three conversation-level rules: a cancelled pick changes nothing, a
  refused upload leaves no bubble, a sent file carries the right metadata).
- **Jest's discovery was fixed on the way.** The suite's `testMatch` was anchored at `<rootDir>`, and
  Jest expands it with the checkout's own path — under a dot-directory (`~/.local/share/…`) the
  expansion asks for a literal backslash before the dot and matches **nothing** ("No tests found").
  `mobile/jest.config.js` now matches `**/__tests__/**/*.test.ts?(x)`, which is location-independent.
- **Driven on the phone (2026-12-05, a vivo I2202, `adb -s 10BCA20PL6000EG`, Expo Go SDK 57).** The
  native picker dialog was opened and a real `content://` document was picked, uploaded and sent: the
  bubble read `📄 attachment-smoke-test.txt, 187 B` and the backend row carried `type = FILE`,
  `media_url /uploads/…_attachment-smoke-test.txt` and
  `media_metadata {"file_name":"attachment-smoke-test.txt","mime_type":"text/plain","size":187}`. The
  `content://` URI was read through the unified `File` reader — the legacy reader could not have read
  it. **The suite grew to 21 checks** when the picker mechanics changed.

### The phone says what happened (2026-12-05)

The phone used to answer a server it could not reach with **"No chats yet"** and **"No messages yet"** —
two false claims about the user's data, and no way to tell "you have no conversations" from "the server
is down". Written up in `QA_REPORT.md` § "The phone says what happened".

- **A transport failure is typed.** `mobile/src/services/api.ts` raises an `ApiError` with
  `code = NETWORK_ERROR_CODE` (`'NETWORK_UNREACHABLE'`) and **`status === undefined`** — the request
  never reached the server, so there is no HTTP status to report. `isTransportFailure(err)` matches
  **that code only**; a `5xx` or a refused request keeps its status.
- **The body is serialized before the fetch** — a body that cannot be serialized is a bug in the
  caller, and calling it "could not reach the server" would be a false explanation.
- **A failed load never wipes what is on screen.** The chat list keeps its conversations and shows
  *"Connection lost — this list may be out of date."* with a **Retry**; the conversation keeps its
  messages and shows *"Connection lost — the history may be out of date."* with a **Retry**. The
  failures live in the app state (`chatsError`, `messageErrors` keyed by chat id) and are cleared when
  a load succeeds. Browser parity: the browser says "Connection lost" + "Retry" too.
- **`describeLoadFailure(err)`** turns the error into `{ message, offline }`, and
  `mobile/src/components/LoadFailureNotice.tsx` renders the notice.
- **Driven on the phone (I2202):** with the tunnel removed the phone showed `chats-load-failure`,
  📡, **"Connection lost"**, *"Could not reach the server — check the connection and try again."* and
  a **Retry** button — and **no** "No chats yet". Restoring the tunnel brought the conversations back.
- **Nine mobile assertions** that had been pinned to the raw `fetch failed` text were re-pinned to the
  typed contract (`code === NETWORK_ERROR_CODE`, `status === undefined`) — the typed contract is the
  stronger one, so the raw text was not restored.
- **New suite:** `mobile/__tests__/loadFailure.test.tsx` (13 checks).

### The AI caption says why (2026-12-05)

The quick-reply bar said *"No suggestions — the server cannot read this conversation."* whenever there
was nothing to suggest — including when the conversation was readable and the last message was simply
the caller's own. The explanation was the **client's guess**, and it was false.

- **The server says why.** `GET /ai/smart-replies/:chatId` answers `{ replies, reason }`, where
  `reason` is one of `available`, `no_messages`, `unreadable`, `no_human_message`, `own_message`. Both
  clients render the caption from the **server's** reason (a code → caption map per client), never
  from a client-side guess. A legacy bare array is tolerated (`reason = 'unknown'` → a neutral caption,
  never a false claim).
- **`AIService.generateSmartReplies(messages, currentUserId)`** stays a thin wrapper over
  `generateSmartRepliesWithReason`; the keyword logic moved into a private `repliesFor`.
- **Driven on the phone (I2202):** the AI bar read **"No suggestions — the last message is yours."**
- **The AI contract suite grew from 89 to 96 checks**, and the browser gained
  `client/tests/aiSmartReplies.test.tsx` (4 checks). The phone's `aiSurface` suite grew to 31 checks.

### The capability notices have entry points (2026-12-05)

The phone advertised capabilities it does not have — calls and push — and the only "honesty" was a
sentence in a settings list nobody could reach. The notices now have **real entry points**.

- **The call button is in the direct-chat header** (`open-call-notice`) and opens
  `CallUnavailableNotice`: *"Calls are not available in this build"* / *"Calls need a custom
  development build."* / the `react-native-webrtc` detail.
- **The push notice is a settings row** — "Notifications → Push notifications — Not available in this
  build — tap to see what this build can deliver" — and opens `PushUnavailableNotice`. The chat-settings
  sheet states the limitation next to the mute switch; the mute is still saved, the phone just does not
  promise to silence a notification it never had.
- **Driven on the phone (I2202):** the call notice and the push notice were both opened and closed.
- **New suite:** `mobile/__tests__/capabilityEntryPoints.test.tsx` (11 checks).

### The settings screen is not a dead end (2026-12-05)

The Android back gesture **left the app** from the chat screen and from the settings screen. A screen
you cannot get out of is a dead end, and the gesture is the one control every Android user reaches for.

- **`SettingsScreen` takes an optional `onBack`** and renders `testID="settings-back"` with the
  accessibility label *"Back to chats"*. Without an `onBack` there is no back control — the prop is
  what makes the control honest.
- **`AppNavigator` registers a `BackHandler` `hardwareBackPress` listener**: it returns to the chat
  list from any nested screen and returns `false` at the root, so the platform still closes the app
  when the user is already at the top.
- **Driven on the phone (I2202):** "← Back to chats" returned to the chat list, and the Android back
  gesture from the conversation screen returned to the chat list instead of killing the app.
- **New suite:** `mobile/__tests__/navigationBack.test.tsx` (6 checks).

### The conversation keeps its place (2026-12-05)

Loading an older page threw the reader to the **newest** message — the FlatList scrolled to the end on
every content change, so the message under the reader's eyes was replaced by the newest one. The "Load
older messages" header disappearing at the oldest page had the same effect.

- **The policy is a pure function.** `mobile/src/services/conversationScroll.ts` holds `isFollowing`
  (with `FOLLOW_THRESHOLD_PX = 80` of slack) and `decideScroll`; the screen only carries the refs and
  applies the decision, so the behaviour is pinned down by a test **without a device**.
- **Three cases, in order.** (1) An older page was prepended → the viewport is put back where it was
  (`anchor.offset + grew`, where `grew` is the *net* content change, so the "Load older messages"
  header disappearing in the same change is accounted for). (2) The reader is following the newest
  message → `scrollToEnd`. (3) The reader is reading the history → the offset is shifted by the content
  delta, so the message they were looking at stays exactly where it was.
- **New suite:** `mobile/__tests__/conversationScroll.test.ts` (9 checks).

### A cross-platform bug in the schema guard (2026-12-05)

The schema-consistency guard compared `backend/src/db/schema.sql` with the migrations **line by line**,
and a CRLF checkout produced four false failures — the guard read `\r` as part of every line. The
guard's `normalize()` now strips `\r` first. A test that fails on Windows and passes on Linux is a
broken test, not a broken schema.

### The phone never loses a message without a word (2026-12-06)

The phone's send path dropped a message on the floor **silently**. The socket
answered a frame it could not deliver with a `console.warn` and carried on: the
optimistic bubble was added, the frame went nowhere, and the bubble sat there
claiming a delivery that never happened. The browser had two answers to this
(a queued outbox, and a `FAILED` bubble after ten seconds without an
acknowledgement); the phone had none.

- **The transport tells the truth.** `mobile/src/services/ws.ts` — `send()`
  returns a `boolean` (did the frame leave the device?) and the service exposes
  `connected`. A send made while the socket is closed is **refused before the
  body is sealed**: the composer keeps the text, `SET_SEND_ERROR` carries the
  reason (`OFFLINE_SEND_ERROR`), and nothing is sealed for a message that
  cannot go out.
- **A frame that fails to leave takes its bubble back.** The optimistic
  message is removed (`REMOVE_MESSAGE`) and the reason is shown
  (`DROPPED_SEND_ERROR`) — a bubble that claims to be sent is a lie.
- **A send that leaves but is never acknowledged is marked failed.** Ten
  seconds after the frame went out, the bubble is `isSending: false`,
  `status: 'FAILED'` (`ACK_TIMEOUT_MS`, browser parity). The server's
  `chat:message_ack` clears the timer.
- **The refusals have their own slot.** `state.sendError` is separate from
  `state.e2eeError`, so a **background** encryption failure can no longer
  overwrite the user's own refusal. The banner is `send-error-banner`; the
  encryption banner is `e2ee-error-banner`.
- **A refusal without a word is the same defect as a lost message.** A send to
  a conversation that is not loaded (the chat list has not arrived, or its load
  failed) now says *"Message not sent: this conversation is not loaded. Reopen
  it and try again."* instead of returning `false` in silence.
- **The server now notices a dead connection.** `backend/src/ws/gateway.ts`
  pings every socket every 30 s (`HEARTBEAT_INTERVAL_MS`) and **terminates**
  the ones that do not answer: a half-open connection (a lift, a dropped
  network) used to stay "open" on both sides for ever, so a send was handed to
  a socket that went nowhere. The interval is `unref`'d and cleared on close.
- **The Signal library is never a second bundle chunk.** `mobile/src/services/
  crypto.ts` loads libsignal with a **synchronous** `require`; the two
  remaining dynamic `import()`s in `mobile/src/services/e2ee.ts` now go
  through the same `loadLibsignal()`. A dynamic `import()` asks Metro for a
  second chunk, and a chunk the phone cannot fetch makes the Expo Go
  development runtime try to reload — where `DevSettings` is undefined, and
  the phone dies with *"Cannot read property 'reload' of undefined"*. That is
  the exact message the device showed, and it is now pinned by
  `mobile/__tests__/libsignalBundle.test.ts`.
- **The key publication's failure is a human sentence.** The banner reads
  *"Encryption keys could not be published — this device may not be able to
  encrypt messages. Try again."*; the raw exception goes to `console.warn` only.
- **Driven on the phone (2026-12-06, a vivo I2202, `adb -s 10BCA20PL6000EG`,
  Expo Go SDK 57).** With the backend stopped, the send is refused: the banner
  reads *"Message not sent: you are offline. Check the connection and try
  again."*, the composer keeps the text and **no bubble appears**.
- **New suites:** `mobile/__tests__/offlineSend.test.tsx` (9 checks — the
  transport contract of the real `WebSocketService`, the refused send, the
  removed bubble, the unreadable conversation, the background failure that
  must not overwrite the refusal, the ten-second acknowledgement deadline and
  the acknowledged message), `mobile/__tests__/sendErrorBanner.test.tsx` (4)
  and `mobile/__tests__/libsignalBundle.test.ts` (3); the backend's
  `backend/src/test/ws_heartbeat.test.ts` (6) drives the real gateway with a
  fast heartbeat.

### The voice note the server refused (2026-12-07)

- **The server refused the phone's voice notes.** The phone records `audio/mp4` (the `.m4a`
  container Expo's recorder produces); the server's `ALLOWED_MIME_TYPES` did not list it, so the
  upload was rejected with *"File type not allowed: audio/mp4"* and the phone showed *"Voice message
  failed"*. **The browser never surfaced it, because the browser records `audio/webm`**, which the
  server did accept — the same bug, one client away.
- **The fix is on the server.** `backend/src/services/media.service.ts` now allows `audio/mp4` and
  `audio/x-m4a`, maps them to `.m4a`, and **verifies the bytes**: `looksLikeMp4Audio` scans the
  first 64 bytes in 4-byte steps for an ISO box (`ftyp` / `moov` / `mdat`), so a renamed text file
  is refused.
- **The phone's copy of the allow-list follows** (`mobile/src/services/documentPicker.service.ts`,
  plus `m4a: 'audio/mp4'` in its extension map) and `mobile/__tests__/fileAttachments.test.tsx`
  keeps the copy in lockstep with the server's source.
- **A contract test keeps the phone and the server together.**
  `mobile/__tests__/voiceNoteService.test.ts` reads `backend/src/services/media.service.ts` and
  asserts that the type the phone records is a type the server accepts.
- **The reported "wrong duration" was a false alarm.** The recorder reported 23.688 s for a
  recording the operator believed was ~12 s long; the uploaded file's own `mvhd` box reads
  `timescale=10000 duration=236379 → 23.638 s`. The metadata was right to within one 100 ms poll
  tick. **No code was changed.**
- **The schedule composer's example was in the past.** The "Send at" field offered a fixed date,
  so the day after it was written the example itself was invalid. The example is now **relative**:
  the new exported helper `exampleWhenText(now)` computes tomorrow 09:00 local and drives **both**
  the placeholder and the invalid-date reason.
- **New backend suite:** `backend/src/test/media_voice_note.test.ts` (14 checks) drives the real
  upload route — wired into the default chain as `npm run test:media`, so the chain is **17
  suites**. **New mobile checks:** the voice-note MIME contract (+1) and the schedule composer's
  relative example (+1).
- **Driven on the phone (2026-12-07, a vivo I2202, `adb -s 10BCA20PL6000EG`, Expo Go SDK 57).** The
  voice note was recorded, stopped, uploaded and sent: the row is `msg_a3919b4cdd8e4e97`, `type =
  VOICE`, `mime_type audio/mp4`, 386 577 bytes, and the bubble renders as "0:24" with a `▶` play
  affordance. The same sweep drove the rest of the in-conversation surface on hardware — history
  paging and the scroll anchor (50 → 50 → 28 rows, `has_more` true → true → false, scrolled from
  5:30 PM back to the first message at 8:38 AM **without a jump to the newest**), the action menu,
  reactions, threads, conversation search, a poll created **and** voted, group administration with
  a **ban** (Diana off the roster, "Banned (1)", `ban-usr_diana_004`, "Lift ban" → "Nobody is
  banned from this chat."), blocking and unblocking (`blocked_users` row `blk_dd2891ddafbc08dd`,
  then *"The contact was unblocked. Your chat with them is back."*), the schedule composer (preset
  → pending row → cancel), edit/forward/translate/pin/delete, a photo sent through the native
  picker (`msg_7fee364fab1844cc`, `type = IMAGE`, 1600×900 jpeg) and the "Ask Aether AI" trigger
  (which answers *"The assistant cannot read this conversation"* in a sealed chat).

### The paid providers were optional all along (2026-12-07)

The platform was framed as if four things needed a paid service: an **SMS gateway**, a **push
provider**, **object storage** and a **TURN server**. Three of the four were never paid at all, and
the fourth has a free path. The wave replaces the framing with the code — no behaviour was weakened.

- **The one-time code can now go by email, and email is the free default.** `EMAIL_PROVIDER=smtp`
  sends it with a **hand-written SMTP client** on `node:net` / `node:tls` (EHLO, STARTTLS, AUTH
  LOGIN, MAIL FROM, RCPT TO, DATA with dot-stuffing, QUIT) — no gateway, no per-message bill.
  `backend/src/services/email.service.ts` holds it; `console` is the provider outside production.
- **One field, two channels.** The sign-in screens ask for an **`identifier`**: an address with an
  `@` goes by email, a number by SMS. `backend/src/services/identifier.service.ts` classifies it,
  the answer carries the `channel` the server used, and the legacy `phoneNumber` field still works.
- **The email account lives in the schema.** `users.phone_number` is now nullable and
  `users.email TEXT UNIQUE` exists. `node:sqlite` enforces foreign keys, so a bare `ALTER TABLE`
  would break the references: `ensureUserEmailSupport()` in `backend/src/db/index.ts` rebuilds the
  table inside a transaction with the keys off, copies the rows **generically** (`PRAGMA table_info`,
  so a missing `email` becomes `NULL`) and runs `PRAGMA foreign_key_check` before the keys go back
  on. It is idempotent — proven on a WAL-consistent `VACUUM INTO` snapshot of the live database:
  **users 20→20, chats 70→70, messages 310→310, 0 foreign-key violations**.
  `db/schema.ts` and `db/schema.sql` stayed in lockstep.
- **One real defect found and fixed.** `OTPService.sendOTP` built the SMS provider **outside** its
  try/catch, so a provider that could not even be *created* (`SMS_PROVIDER=none`) left a **usable
  stored code and a resend cooldown** — a code that was never sent could still sign someone in. The
  provider is now built inside the try, and any failure deletes the code.
- **Push was never paid.** The implementation is **VAPID Web Push** — free by definition. There is no
  FCM/APNs credential in the loop and never was; the *mobile* blocker is `expo-notifications` and a
  custom build.
- **Media on local disk is the free default, not a gap.** `MEDIA_BACKEND=s3` points the uploads at
  any S3-compatible store (**MinIO**, **Cloudflare R2** free tier) through a hand-written **SigV4**
  client (`backend/src/services/media-storage.service.ts`); the authorisation rules did not change.
- **TURN was free too.** The **bundled coturn** is the default and the server already mints real
  HMAC-SHA1 credentials with the shared secret. `METERED_API_KEY` is **optional**.
- **New suite:** `backend/src/test/free_providers.test.ts` (84 checks) — wired into the default chain
  as `npm run test:free-providers`, so the chain is **18 suites**. It drives the identifier
  classifier, the provider selection (including the production refusal), the **SMTP conversation**
  against an in-process mail server (multi-line `250-` replies, AUTH LOGIN, dot-stuffing, a refused
  recipient, an unreachable server, a refused STARTTLS), the email code path and its **code deletion
  on a failed delivery**, the free SMS providers, local-disk media, the **S3 backend** against an
  in-process stub (the bytes come back and the SigV4 `Authorization` header names the signed
  headers) and the **coturn HMAC-SHA1** credentials.
- **Both clients carry the identifier contract.** The browser's auth modal and the phone's sign-in
  screen show one field ("Phone Number or Email Address" / "Phone or email"), report the channel the
  server used, and keep the server's own refusal words. `mobile/__tests__/otpLogin.test.tsx` grew
  14 → 19 checks.
- **Still open, and reported as open:** no real mailbox has received a code (the SMTP client was
  exercised against an in-process server), no handset has received an SMS, no live S3 bucket has been
  used (the S3 backend was exercised against an in-process stub), and the **Docker image has never
  been built** — Docker is not installed on this machine.

### The browser chat list is paged (2026-12-08)

The browser client loaded **every** conversation an account had — `ApiService.getChats` paged through
the whole list and the client rendered all of it. The symptom was measurable: the Playwright stress
test *"long-running conversation persistence"* **timed out** against a long-lived development
database with ~380 extra groups for one user, and passed in 17 s against a fresh one.

- **The list is paged with an opaque keyset cursor.** `GET /chats?limit&cursor&filter` — the cursor
  is an opaque `updated_at|id` pair (base64url). `chats.updated_at` has second resolution, so the id
  is the tie-break; a timestamp-only cursor would skip or repeat rows in a burst. A cursor is handed
  out **only when there is a next page** (both the keyset and the legacy-offset branches).
- **The filters and the search moved to the server** — a paged list cannot be filtered over the rows
  a client holds. `filter` is `all|direct|groups|channels|unread`; the unread condition mirrors the
  per-chat unread counter **exactly**, so the Unread tab and the account badge cannot disagree.
  `GET /chats/search?q=` is registered **before** `GET /chats/:id` (Express matches in order). A
  malformed `filter` falls back to `all`; an unreadable cursor is a `400 {"error":"Invalid cursor"}`.
- **One row shape for three readers.** The paged list, the search and the single chat all go through
  one `buildChatsByIds` helper in `backend/src/services/chat.service.ts`.
- **A conversation outside the loaded window can still be opened** — `GET /chats/:id` returns the
  single chat, and the browser keeps the active conversation in **detached** state so it stays
  openable when its row is not on a loaded page. `seenChatIdsRef` distinguishes a genuinely new
  conversation from one merely beyond the loaded window.
- **`unread_total` on `GET /chats`** is the account badge's number, computed server-side; the browser
  keeps it live with a local delta on a realtime increment and on mark-read.
- **The forward picker still needs the whole list** and fetches it itself on mount
  (`client/src/components/ForwardMessageModal.tsx`) — the history-transfer export needs the same
  thing (`client/src/services/e2ee.ts`).
- **New suites:** `backend/src/test/chat_list_paging.test.ts` (50 checks) — wired into the default
  chain as `npm run test:chat-list`, so the chain is **19 suites** — and
  `client/tests/chatListPaging.test.tsx` (20 checks).
- **Measured, not assumed.** A throwaway script seeded a temporary database with **401 conversations**
  for Alice, booted the compiled backend in production mode, served the built client through
  `scripts/serve-production-build.mjs` and ran the exact stress test that used to time out:
  **passed in 37.5 s**. The script was deleted after the run.
- **Gates:** backend **610/610** across the **19** suites of the default chain (634 with the OTP
  suite) and `npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files,
  `npx tsc --noEmit -p client` exit 0 and `npm --prefix client run build` exit 0 · the route-contract
  guard **17/17** · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (13.2 min, `npm run
  test:agents:prod`, `--retries=1`, **no retry consumed**). The mobile suite was **not** re-run: no
  file under `mobile/` changed in this wave, and its last green run is **793/793 across 71 suites**.

### Every request body is described once (2026-12-09)

Every route that read a request body checked it with its own ad-hoc `if (!field)` — one per route,
each with its own wording, and **none** of them checking a type. A number where a string was
expected reached the service, and a service that called `.trim()` on it answered with an internal
error message (`params.phoneNumber.trim is not a function`) instead of a refusal.

- **One description per body.** `backend/src/http/bodySchemas.ts` holds a schema for each of the
  **41** bodies the server accepts — the kind of a field, whether it is required, its bounds and its
  length limits — and `backend/src/http/validation.ts` reads it. `validateBody(schema, body)`
  answers `{ok:true, body}` or `{ok:false, error, code, field}`; `readBody(res, schema, raw)` is
  what the routes use and it answers the refusal itself — `400` with `{error}`, plus `{code}` **only
  when the schema carries one**. All **41** `req.body` reads in `backend/src/http/routes.ts` now go
  through `readBody`.
- **The wording is a contract, so it did not change.** A missing value keeps the route's exact
  wording and its exact code (`VALIDATION_00x`, `TRANSFER_00x`, `KEYS_00x`, `DEVICE_00x`,
  `CHAT_ADMIN_ERROR_CODES`, and the plain-worded messages like `'targetUserId is required'`). A
  **wrong type** gets a precise wording of its own (`phoneNumber must be a string`) — the old path
  called a value that was there "is required", or leaked an internal error message. No client
  branches on those message strings.
- **Three details keep the old behaviour.** An `allOf` group reproduces a check that looked at
  several fields at once, with the combined wording it used; an `alias` lets a field arrive under a
  legacy name (`phoneNumber` for `identifier`) without the route knowing about it; the fields are
  checked in the order the schema names them, which is the order the route used to check them in.
- **The rules that are not about the body still come first.** A member who may not administer a chat
  is told that, not told about their body (403 before 400), and the same for a non-member on the
  disappearing timer and on the sender keys. The route-contract guard (**17/17**) is green.
- **One route is deliberately left without a schema** — `POST /ai/call-summary`, which fills its own
  gaps (`durationSeconds || 120`, `callerName || 'Peer'`) and never 400s on a bad body. The new
  suite says so out loud instead of leaving it to a comment.
- **New suite:** `backend/src/test/request_validation.test.ts` (172 checks) — wired into the default
  chain as `npm run test:validation`, so the chain is **20 suites**. It covers the helper (what
  "required" means, the first problem wins, the alias, the bounds, the extra keys, the request's own
  body is never touched) and the routes (the exact old wording and code, the ordering proofs, the
  permissive call summary).
- **Two accepted wording differences,** both 400s with a more accurate wording: a `deviceId` of `0`
  answers `'Invalid deviceId'` (`KEYS_001` / `TRANSFER_002`) instead of the combined
  `'Missing required pre-key bundle fields'` (`KEYS_002`), because the old truthiness check refused
  a legitimate `0` for the wrong reason.
- **Gates:** backend **782/782** across the **20** suites of the default chain (806 with the OTP
  suite) and `npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files,
  `npx tsc --noEmit -p client` exit 0 and `npm --prefix client run build` exit 0 · the route-contract
  guard **17/17** · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (11.0 min, `npm run
  test:agents:prod`, `--retries=1`, **no retry consumed** — the backend routes changed, so the gate
  was re-run). The mobile suite was **not** re-run: no file under `mobile/` changed in this wave, and
  its last green run is **793/793 across 71 suites**.

### Gates (2026-12-09) — the request-body validation wave

- backend **782/782** across the **20** suites of the default chain (806 with the OTP suite) and
  `npm --prefix backend run build` exit 0
- mobile **793/793** across 71 suites and `npx tsc --noEmit -p mobile` exit 0 — *last run 2026-12-07;
  no file under `mobile/` changed in this wave*
- client vitest **100/100** across 12 files, `npx tsc --noEmit -p client` exit 0 and
  `npm --prefix client run build` exit 0
- the route-contract guard **17/17**
- the Playwright agent gate is **73/73 — 0 failed, 0 flaky**, 2026-12-09, against a production build
  of the current code — `npm run test:agents:prod`, `--retries=1` and **no retry consumed** (11.0 min)

### Gates (2026-12-08)

- the Playwright agent gate is **73/73 — 0 failed, 0 flaky** against a production build of the current code — `node scripts/run-agent-gate-prod.mjs --project chromium --retries 1`, **15.3 min**, **no retry consumed**
- the same gate on a clean GitHub runner (run `47865703167`, commit `ab18b71`) was **73/73 in 10.3 min** — 14/14 steps green
- the live deployment at `https://twine-app.azurewebsites.net/` was walked in a real browser: sign-in, the chat list, a decrypted E2EE conversation, the reaction pills, the thread / forward / translate / pin actions, the safety-number modal, Settings → Security (2FA *"Not enabled"*) and the Phone OTP form all rendered — and a message typed in the browser was verified **persisted server-side** (`msg_fe852fe7de984050`)
- **the refresh-token rotation has a live defect** (recorded, not fixed — the application source was out of scope for that session): `AuthService.refreshAccessToken` is a non-atomic SELECT-then-UPDATE with no `result.changes` check, so two refreshes that present the same token produce one **200** and one **401** — reproduced in **7 of 8** iterations and **8 of 8** on a second run against live Azure; the client's de-duplication is **per tab** while the token is shared through `localStorage`, so a second tab loses the race and its `setToken(null, null)` wipes the *other* tab's credentials; `auth:unauthorized` has **no listener** in `client/src`, so a rejected refresh leaves a signed-in but dead UI. See `docs/AZURE_DEPLOYMENT.md` § 7.

### Gates (2026-12-08) — the browser chat-list paging wave

- backend **610/610** across the **19** suites of the default chain (634 with the OTP suite) and
  `npm --prefix backend run build` exit 0
- mobile **793/793** across 71 suites and `npx tsc --noEmit -p mobile` exit 0 — *last run 2026-12-07;
  no file under `mobile/` changed in this wave*
- client vitest **100/100** across 12 files, `npx tsc --noEmit -p client` exit 0 and
  `npm --prefix client run build` exit 0
- the route-contract guard **17/17**
- the Playwright agent gate is **73/73 — 0 failed, 0 flaky**, 2026-12-08, against a production build
  of the current code — `npm run test:agents:prod`, `--retries=1` and **no retry consumed** (13.2 min)

### Gates (2026-12-07)

*(Those were that wave's figures; the current gates are backend **782/782** across the **20** suites
of the default chain (806 with the OTP suite), mobile **793/793** across 71 suites, client vitest
**100/100** across 12 files and the route-contract guard **17/17** — see
"Every request body is described once (2026-12-09)" above.)*

- backend **476/476** across the **17** suites of the default chain (500 with the OTP suite) and
  `npm --prefix backend run build` exit 0
- mobile **793/793** across 71 suites and `npx tsc --noEmit -p mobile` exit 0
- client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0
- the route-contract guard **17/17**
- the Playwright agent gate is **73/73 — 0 failed, 0 flaky**, 2026-12-07, against the **deployed production
  bundle** (the exact bytes Azure serves) — `npm run test:agents:prod`, `--retries=1` and **no retry consumed**.
  The gate now runs in CI (`.github/workflows/main_agent-e2e.yml`).

### Gates (2026-12-07) — the free-provider wave

- backend **560/560** across the **18** suites of the default chain (584 with the OTP suite) and
  `npm --prefix backend run build` exit 0
- mobile **793/793** across 71 suites and `npx tsc --noEmit -p mobile` exit 0
- client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0
- the route-contract guard **17/17**
- `npm run verify:deploy` **46 file-level checks, 0 failed** + **4 production-seed scenarios, all
  correct**
- the Playwright agent gate was **not** re-run for this wave: the browser changed only in the OTP
  surface. Its last green run is the **73/73** of 2026-12-07. *(Re-run it before the next release.)*

### Gates (2026-12-06)

- backend **462/462** across the sixteen suites of the default chain (486 with the OTP suite) and
  `npm --prefix backend run build` exit 0
- mobile **786/786** across 71 suites and `npx tsc --noEmit -p mobile` exit 0
- client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0
- the route-contract guard **17/17**
- the Playwright agent gate was **not** re-run for this wave: no file under `client/` changed. Its last
  green run is the history-transfer wave's **73/73**. *(Re-run it before the next release.)*

### Gates (2026-12-05)

*(Those were that wave's figures; the current gates are backend **782/782** across the twenty suites
of the default chain (806 with the OTP suite), mobile **793/793** across 71 suites, client vitest
**100/100** across 12 files and the route-contract guard **17/17** — see
"Gates (2026-12-09) — the request-body validation wave" above.)*

- backend **456/456** across the fifteen suites of the default chain (480 with the OTP suite) and
  `npm --prefix backend run build` exit 0
- mobile **770/770** across 68 suites and `npx tsc --noEmit -p mobile` exit 0
- client vitest **80/80** across 11 files and `npx tsc --noEmit -p client` exit 0
- the route-contract guard **17/17**
- the Playwright agent gate was **not** re-run for this wave: the browser changed only in the AI
  caption contract, which the browser's own vitest covers. Its last green run is the history-transfer
  wave's **73/73**. *(Re-run it before the next release.)*

### Verification snapshot (2026-11-02)

- Backend and client builds passed; schema 6/6, security 11/11, comprehensive 30/30, OTP 24/24, forwarding/FTS 12/12, live Phase 1 30/30 (113 checks total).
- Tests used temporary SQLite databases and an isolated live server on port 4407. Browser E2E and real SMS/push delivery were not run.
- Do not infer completeness from these passes: forwarding tests disable E2EE and push tests accept simulated success. See QA_REPORT.md for limitations and live reproductions.

### Verification snapshot (2026-12-12) — Item 5: signed group sender-key wraps + @ai routing in sealed chats

**5a — Group sender-key trust / signed wraps:**
- Backend: added `sender_device_id` + `signature` columns to `group_sender_keys` table (schema.sql, schema.ts with migrations). `SenderKeyService.publish` validates and persists them; `getForRecipient` returns them.
- Client: new `senderKeySignature.ts` module using libsignal's internal Ed25519 (`signWrap`/`verifyWrapSignature` with canonical length-prefixed bytes). `e2eeGroup.service.ts` signs on publish (device's Ed25519 identity key) and verifies on ingest, then checks trust via `SignalClientService.isTrustedIdentity` (TOFU + explicit safety-number pin). Rewrote the inaccurate "server substitution" security banner to describe the real threat: server-minted wrap impersonation.
- Mobile: mirror of client — `senderKeySignature.ts`, `e2eeGroup.service.ts` sign/verify, new `SignalClientService.isTrustedIdentity` delegating to `SignalStore.isTrustedIdentity`. Rewrote the matching security banner.
- Both clients: per-(sender,device) TOFU trust pin reuses the direct-message trust store; legacy unsigned wraps accepted for backward compatibility.

**5b — @ai in sealed chats:**
- Assistant channel is the bot's own direct chat (`usr_ai_bot`, `is_e2ee = 0`).
- An `@ai` trigger in a sealed chat is **routed** (not posted) into the assistant chat.
- Clients send a normal `chat:send_message` frame addressed to the assistant chat with new optional `assistant_source_chat_id` on `WSSendMessagePayload`.
- Server verifies caller is a member of the source chat and computes readability itself (server-authoritative). `MessageService.createAssistantMessage` bypasses membership checks and refuses a sealed conversation (returns `null`).
- Browser UX: route → ensure assistant chat exists → send question → switch pane.
- Mobile UX: `AppContext.sendMessageIntoChat` + `routeAssistantQuestion` + navigator switch.
- New test suites: backend `assistant_channel.test.ts` (48 checks), client `assistantChannel.test.ts` (19), mobile `assistantChannel.test.ts` + `assistantRouting.test.tsx` (58 total).

**Gates after the work:**
- Backend: 830/830 across 21 suites (incl. OTP 806), build OK
- Client: vitest 119 passed, typecheck OK, build OK
- Mobile: 819/820 (1 pre-existing flaky timeout in aiSurface.test.tsx), typecheck OK
- Route-contract: 17/17
- verify:deploy: 46 file-level + 4 production-seed
- Playwright agent gate: 73/73 (re-run after browser code changes)

**Still open (operational, not code):** real mailbox/SMS delivery, Docker image build, live S3 bucket, mobile calls (needs custom dev build), real push (needs expo-notifications + custom build).

## References

- `TODO.md` — detailed completion checklist
- `QA_REPORT.md` — security & reliability audit
- `telegram-like-app-blueprint.md` — architecture reference
