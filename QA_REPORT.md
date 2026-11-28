# QA_REPORT — Twine / "Aether" Messaging Platform

**Status as of 2026-11-28:** all ten CORE-01…CORE-10 findings are closed in code and covered by `test:core` (28/28) plus the suites listed below. Two-factor authentication is implemented and verified (31/31 checks). The Playwright agent E2E suite is green: **67/67 across nine suites — 0 failed, 0 flaky** (full run with `--retries=1`, no retry consumed), after fixing the real product defects behind its earlier failures (see [Browser agent E2E remediation](#browser-agent-e2e-remediation--2026-11-18)). The **mobile client now has runtime verification** as well: a `jest-expo` suite of **40/40 checks** (see [Mobile client runtime verification](#mobile-client-runtime-verification--2026-11-28)) — it was typecheck-only until then — and the **"Mark as Verified" safety-number flow is ported** (MOBILE-01 closed, see [Mobile safety-number verification](#mobile-safety-number-verification--2026-11-28)). What remains unverified is external delivery (real SMS and push receipt) and the on-device behaviour of the mobile app. Read the 2026-11-02 section as the pre-fix baseline, not as current state.

**Latest targeted audit:** 2026-11-02 (Phases 1–2; see below). **Historical full-report verification:** 2026-09-15. Findings outside the latest audit's scope retain their earlier verification status.

> **This is a rewrite.** The previous revision was dated 2026-08-27 and had become actively
> misleading: its three P0 items were all fixed, several "broken test suite" findings no longer
> reproduced, and it cited line numbers that had moved. Findings from that revision that are
> **still open** are carried forward below with their original numbers; everything else was
> re-verified and has been either confirmed fixed (§3) or dropped.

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
checks**.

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

**Still open on mobile**

| Finding | Evidence | Requirement |
|---------|----------|-------------|
| MOBILE-01 | `mobile/src/services/signalStore.ts:602` (`isPeerVerified`), `mobile/src/services/signalClient.ts:148` (documents `setPeerVerified`) | The mobile client has **no "Mark as Verified" flow**. There is no safety-number UI, and nothing ever writes the `verified` flag, so `isPeerVerified()` always reports `false`. The browser client's safety-number verification is **not** mirrored. Implement the safety-number computation, the verification writer and the UI |
| MOBILE-02 | `mobile/jest.config.js` | No on-device or emulator run. The native module wiring under Hermes (`expo-secure-store`, `expo-crypto`) is exercised only through its stand-ins; a simulator run needs an Android system image and an AVD |
| MOBILE-03 | `mobile/__tests__/` (service layer + one component render) | No mobile **UI flow** is covered — login → chat list → conversation → send → receive is not exercised end to end |

MOBILE-01 is closed in the next section; MOBILE-02 and MOBILE-03 remain open.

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

**113 checks passed.** Service tests used a separate temporary SQLite database; live checks used another temporary database on port 4407 with `NODE_ENV=test` and `SMS_PROVIDER=test`. The temporary server was stopped after the audit. No application source changes were made.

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
- [ ] **#42 — no request-body schema validation** (ad-hoc `if (!field)` checks).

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
6. **#39/#41/#42** — product capability gaps.

*See `TODO.md` for the consolidated, deduplicated backlog. `TODO-NEW.md`, `TODO-CODING.md` and
`TODO-SECURITY.md` were collapsed into it and removed.*

**Current Project Completion Status (Summary):**
- Core Messaging MVP (Phase 1-2): ~65% complete
- Production-Ready Security & Trust (Phase 3): ~25% complete  
- Extensibility & Advanced Features (Phase 4): ~8% complete
- Mobile Platform Support: 0% (web-only)
- Enterprise/Advanced Features (Phase 5): ~3% complete

See [TODO.md](./TODO.md) for detailed completion checklist and triage priorities.
