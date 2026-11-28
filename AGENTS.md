# AGENTS.md

This file provides guidance to agents working with this Telegram-style real-time messaging platform.

## Quick Commands

### Backend (from `backend/`)
- `npm run dev` — tsx watch on `src/server.ts`
- `npm run build` — `tsc` (outputs to `dist/`)
- `npm run start` — `node dist/server.js`
- `npm run test` — runs schema + security + comprehensive suites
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
- `npm test` — jest-expo suite (40 checks) — no simulator, no device
- `npx tsc --noEmit` — typecheck (includes `__tests__/` and `test/`)

### Root
- `npm run dev` — concurrently runs backend + client (cyan/magenta labels)
- `npm run build` — builds both
- `npm run test:backend` — backend E2E test
- `npm run test:mobile` — mobile jest-expo suite
- `npm run test:e2e` — Playwright tests
- `npm run test:agents:<suite>` — agent test runner (`auth`, `direct`, `group`, `webrtc`, `presence`, `sync`, `parallel`, `all`)
- `npm run sync` — runs `scripts/sync.mjs`

## Architecture Gotchas

- **Backend entry**: `backend/src/server.ts` — sets up Express + WS on port 4000
- **Database**: SQLite (not PostgreSQL despite `schema.sql` name). `backend/src/db/index.ts` runs migrations + seeds demo users (Alice/Bob/Charlie/Diana, password `password123`)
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
- **Mobile tests** (`mobile/`, jest-expo) need no device — but Jest's CommonJS runtime cannot evaluate a native `import()`, and the app imports libsignal lazily. `mobile/test/babel/dynamicImportToRequire.js` rewrites `import()` into `require()` for the test build only (Metro, which builds the app, is untouched). The Expo runtime's `TextDecoder` only knows `utf-8`, so `mobile/jest.setup.js` restores Node's — `curve25519-ts` decodes a `utf-16le` table while its module body runs.
- **Demo users**: Alice/Bob/Charlie/Diana seeded on startup; use 1-click switcher in AuthModal
- **Two tabs required** for real-time testing (incognito or separate windows)

## Environment

- Copy `.env.example` → `.env` (adjust `DB_PATH`, `PORT`, `JWT_SECRET`, etc.)
- WebSocket: `ws://localhost:4000/ws`
- REST API: `http://localhost:4000/api`
- Client: `http://localhost:3000`
- Health: `http://localhost:4000/api/health`

## Recent Changes (Uncommitted)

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

## TypeScript Notes

- **Backend**: `module: NodeNext`, `lib: ["ES2022"]`, no DOM globals (prevents browser API leaks)
- **Client**: `moduleResolution: bundler`, `isolatedModules: true`, `noEmit: true`
- Run `npx tsc --noEmit` in each package to typecheck

## Known Issues

- **Phases 1–2 are incomplete** (audited 2026-11-02). See TODO.md CORE-01 through CORE-10 and the current audit at the top of QA_REPORT.md; older completion claims are superseded.
- Push delivery is a stub: fake client subscriptions, no provider dispatch, and no production offline-send integration (CORE-01).
- Channel subscribers can post through forwarding; reproduced over HTTP (CORE-02).
- Encrypted forwarding copies ciphertext without destination re-encryption; server FTS cannot search blank encrypted `content_text` (CORE-03/04).
- `/uploads` is authenticated: ordinary in-chat media access passed live tests. Avatar retrieval returns 404 after successful upload/save; forwarded-media authorization checks only one referencing chat (CORE-05/06).
- Inactive-chat receipt updates are ignored; group typing is not tracked per user and lacks receiver expiry (CORE-07/08).
- Phone OTP backend/UI and Twilio/Vonage/webhook adapters exist. Real provider delivery remains unverified; OTP regression uses the test provider (CORE-09). **2FA (TOTP + backup codes) is implemented and verified — `npm --prefix backend run test:2fa` passes 31/31.**
- E2EE integration is ongoing; encrypted browser interoperability and browser acceptance remain unverified in this audit (CORE-10).
- Groups/channels admin incomplete

### Latest verification (2026-11-24)

- 2FA suite added to the default `npm test` run: **31/31** checks pass in-process (`npm run test:2fa`). Combined with the suites below, the documented total is **157 checks**.
- README, TODO, TEST_RESULTS, and QA_REPORT totals were reconciled to 157.
- **Playwright agent E2E is green: 65/65** across nine suites (`npx playwright test tests/agents --project=chromium`). The earlier red status was caused by real product defects — chiefly a chat-list preview decrypt that provisioned group keys for every chat on every refresh and exhausted the API rate limit (hundreds of requests → `429` → aborted sends) — not by test flakiness. See the remediation table in `QA_REPORT.md`. (The suite has since grown to **67** tests: `multi-device-sync` was re-scoped from 4 to 6.)
- **Two group-E2EE flakes are gone** (`group-messaging` fan-out, `e2ee-incognito` group message): the receiver re-reads the published sender chains when a group decryption fails (`refreshPeerKeys` + `openGroupMessageWithRetry`). The two suites now pass **3× in a row (45/45, zero retries used)**.
- **The typing-indicator flake is gone** (`presence-typing`): an emptied composer used to re-announce "typing" and only stopped two seconds later, so the peer's badge outlived the text. The stop is now sent immediately; the suite passes **3× in a row (18/18, zero retries used)**.
- Agent suites run serialized (`fullyParallel: false`, `workers: 1`): each account has one E2EE device per browser context, so parallel contexts of one user would fight over key material and the assertions would stop being deterministic.
- `sendMessage` in `tests/agents/base.ts` waits for the message bubble (not just a cleared composer) and reports the app's `alert()` reason, so an aborted send can no longer pass as success.

### Latest verification (2026-11-25)

- **The last full-suite flake is gone** (`e2ee-incognito` → "E2EE persists after page reload"): the in-flight open map was split by caller (`…:preview` vs `…:provision`), so the chat-list preview and the conversation pane opened the same ciphertext at the same time. Signal message keys are single-use, so the second open failed with `Message key not found. The counter was repeated` and the losing copy rendered as "[Unable to decrypt this message]". One shared in-flight map (keyed by user + device + message id + payload) now covers every opener — preview, pane local cache, pane server history, realtime handler, forward picker — in `client/src/services/e2ee.ts` and `mobile/src/services/e2ee.ts`. The incognito suite passes **3× in a row (30/30, zero retries used)**.
- `waitForMessage` in `tests/agents/base.ts` now attaches the page's `[E2EE]` console output to its timeout, so a decrypt failure reports the libsignal error behind it instead of a bare timeout. Diagnostics only — no assertion was relaxed.
- Context teardown in `tests/agents/base.ts` is **bounded**: `TestAgent.close()` races `context.close()` against a 10 s deadline. A wedged renderer (a page stuck in a busy loop, or a browser that stopped answering CDP) otherwise pins the single Playwright worker for the rest of the run — observed once as a 32-minute stall inside a 90-second test. Use `agent.close()` in test teardown, not `agent['context'].close()`.

### Latest verification (2026-11-26)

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
- Backend: **157/157** (`npm --prefix backend run test` → schema 6/6, security 11/11, comprehensive 30/30, 2FA 31/31; plus otp 24/24, forward 12/12, e2ee 8/8, phase1 30/30, sync 5/5). `npm --prefix backend run build` exit 0; `npx tsc --noEmit -p client` and `-p mobile` exit 0.
- **Playwright agent E2E is green: 67/67 across all nine suites — 0 failed, 0 flaky** (`npx playwright test tests/agents --project=chromium --reporter=list --retries=1`, 16.7 min, `_allagents14.out`). The run was allowed one retry and **consumed none**.
- The reload repro (`tests/agents/debug_reload.spec.ts`, run with `_reload.config.ts` because `playwright.config.ts` ignores `debug_*.spec.ts`) passes: Bob decrypts the post-reload message.
- **Dev-server gotcha:** Vite's watcher does not always pick up a *newly created* source file (`client/src/services/device.ts` was added while the dev server was running). The served module was then stale and the app threw `DeviceService.getResolvedDeviceId is not a function` on every chat-list decrypt, which emptied the chat list and made every agent suite fail at the composer selector. Restart `npm run dev` after adding a new module; if a freshly-written method is "missing" in the browser, suspect a stale Vite module graph before hunting a product bug.

### Latest verification (2026-11-28)

- **The mobile client now has runtime verification.** `npm --prefix mobile run test` runs a `jest-expo` suite (the preset Expo ships for SDK 57) with **40/40 checks green** — no emulator, no device, no Detox build. The native modules are replaced by in-memory stand-ins that keep the real contracts (`expo-secure-store` → a Map, `expo-crypto` → Node's CSPRNG); the Signal protocol, the keystore semantics and the API client are the real code.
- What the suite pins down: the Signal store keeps **one identity per installation** and **one trust pin per device link** (a changed key on one device is refused while the account's other device keeps its own pin); `deferDurableWrites` holds the ratchet and the spent one-time pre-key back until the body has been taken, and `discardDeferredWrites` leaves the key unspent; the base pre-key can never be removed as a one-time key; pre-key ids never repeat; the device registry uses the **server-assigned** id, drops a stale id on `409 DEVICE_CONFLICT` without losing the installation's key material, and comes back as a **new installation** on `403 DEVICE_REVOKED`.
- The suite also runs a **real Signal round trip** (Alice → Bob, encrypt → decrypt) through `libsignal-protocol-typescript` against the mobile store, plus the torn-write case: a body that cannot be persisted leaves the message key unspent, so the same ciphertext can still be opened afterwards.
- A mutation check confirmed the suite is not vacuous: making `discardDeferredWrites()` commit the held-back writes (the original defect) fails **3** of the checks.
- The suite passes **3× in a row (40/40, zero retries)**. `npx tsc --noEmit -p mobile` exits 0 and covers `mobile/__tests__/` and `mobile/test/`.
- **Still unverified on mobile:** there is no on-device/simulator run, so the native module wiring itself (`expo-secure-store`, `expo-crypto`) is exercised only through its stand-ins, and no mobile UI flow (login → chat → send) is covered end to end.

### Mobile safety-number verification (2026-11-28)

- **MOBILE-01 is closed.** The phone has the browser's "Mark as Verified" flow: `computeSafetyNumber()` (SHA-256 over the two Ed25519 identity keys in lexicographic hex order → twelve groups of five digits, byte-identical to the browser's number), `setPeerVerified()` / `pinVerifiedIdentity()` in the store, `resolvePeerDeviceForLink()` / `computeSafetyNumber()` / `isPeerVerified()` / `setPeerVerified()` in `SignalClientService`, and a `SafetyNumberModal` sheet opened from the shield button of a **direct** chat (`mobile/src/screens/ChatScreen.tsx`).
- The mobile trust semantics were **not** loosened: the client still refuses *every* key change. A pin never moves on its own — a peer that rotates its key is refused, and the way back is the safety number: the user compares it out of band and taps "Mark as Verified", which adopts the directory's current key as the new pin (and then the *old* key is refused too). Re-pinning also drops the Double Ratchet session bound to the old key.
- The peer's key is read through the **non-consuming** identity endpoint — the pre-key bundle endpoint spends a one-time pre-key and may answer for a different device. A peer device is resolved before the number is computed (live installations first, else the most recently seen one); the device list is read fresh, since a cached snapshot can name a device that has already gone away.
- `expo-clipboard` (SDK 57) was added for "Copy Numbers". The suite checks the algorithm against an **independent** implementation (Node's SHA-256, not the app's `@noble/hashes`), the per-device-link recording, the refusal of a rotated key and the recovery through re-verification, the non-consuming read, the peer-device resolution, and the sheet itself (number on screen, tap recorded).

### Verification snapshot (2026-11-02)

- Backend and client builds passed; schema 6/6, security 11/11, comprehensive 30/30, OTP 24/24, forwarding/FTS 12/12, live Phase 1 30/30 (113 checks total).
- Tests used temporary SQLite databases and an isolated live server on port 4407. Browser E2E and real SMS/push delivery were not run.
- Do not infer completeness from these passes: forwarding tests disable E2EE and push tests accept simulated success. See QA_REPORT.md for limitations and live reproductions.

## References

- `TODO.md` — detailed completion checklist
- `QA_REPORT.md` — security & reliability audit
- `telegram-like-app-blueprint.md` — architecture reference
