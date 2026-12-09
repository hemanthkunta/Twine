# Test Results & Progress Tracking

**Last Updated:** 2026-12-09
**Project:** Twine/Aether Messaging Platform

---

## 📊 Test Suite Results Summary

**Backend — `npm --prefix backend run test` (the default chain, 20 suites): 782 checks, all green**
*All twenty suites were re-run on 2026-12-09 with the request-body validation wave; the
separate OTP suite was last run on 2026-12-09 as well. The numbers below are what those runs reported.*

| Test Suite | Status | Passed | Failed | Last Run |
|------------|--------|--------|--------|----------|
| `npm run test:schema` | ✅ PASS | 6 | 0 | 2026-12-09 |
| `npm run test:security` | ✅ SECURE | 11 | 0 | 2026-12-09 |
| `npm run test:comprehensive` | ✅ PASS | 30 | 0 | 2026-12-09 |
| `npm run test:2fa` | ✅ PASS | 31 | 0 | 2026-12-09 |
| `npm run test:core` | ✅ PASS | 28 | 0 | 2026-12-09 |
| `npm run test:forward` | ✅ PASS | 12 | 0 | 2026-12-09 |
| `npm run test:analytics` | ✅ PASS | 19 | 0 | 2026-12-09 |
| `npm run test:poll` | ✅ PASS | 13 | 0 | 2026-12-09 |
| `npm run test:chat-admin` | ✅ PASS | 40 | 0 | 2026-12-09 |
| `npm run test:chat-removed` | ✅ PASS | 20 | 0 | 2026-12-09 |
| `npm run test:paging` | ✅ PASS | 19 | 0 | 2026-12-09 |
| `npm run test:chat-list` | ✅ PASS | 50 | 0 | 2026-12-09 |
| `npm run test:moderation` | ✅ PASS | 50 | 0 | 2026-12-09 |
| `npm run test:route-contract` | ✅ PASS | 17 | 0 | 2026-12-09 |
| `npm run test:ai` | ✅ PASS | 96 | 0 | 2026-12-09 |
| `npm run test:history-transfer` | ✅ PASS | 64 | 0 | 2026-12-09 |
| `npm run test:ws-heartbeat` | ✅ PASS | 6 | 0 | 2026-12-09 |
| `npm run test:media` | ✅ PASS | 14 | 0 | 2026-12-09 |
| `npm run test:free-providers` | ✅ PASS | 84 | 0 | 2026-12-09 |
| `npm run test:validation` | ✅ PASS | 172 | 0 | 2026-12-09 |
| **Default chain total** | ✅ PASS | **782** | **0** | 2026-12-09 |
| `npm run test:otp` — *not in the default chain* | ✅ PASS | 24 | 0 | 2026-12-09 |
| `npm run test:e2ee` — *not in the default chain* | ⚪ **not run in this session** | 8 | 0 | 2026-11-26 (last green) |
| `npm run test:phase1` — *not in the default chain, needs a live backend* | ⚪ **not run in this session** | 30 | 0 | 2026-11-26 (last green) |
| `npm run test:sync` — *not in the default chain, needs Redis* | ⚪ **not run in this session** | 5 | 0 | 2026-11-26 (last green) |
| `npm --prefix mobile run test` (jest-expo, 71 suites) | ✅ PASS | 793 | 0 | 2026-12-07 |
| `npm --prefix client run test:ci` (vitest, 12 files) | ✅ PASS | 100 | 0 | 2026-12-09 |
| `npm run test:agents:prod` (the agent gate against the **deployed production bundle**) | ✅ PASS | 73 | 0 | 2026-12-09 |
| `npm run verify:deploy` (deployment configuration, no Docker) | ✅ PASS | 46 + 4 scenarios | 0 | 2026-12-07 |
| Mobile on-device run (real phone, Expo Go SDK 57) | ✅ PASS | 1 flow | 0 | 2026-12-07 |

> The three **not run in this session** rows keep their last observed green figures and dates; they
> were deliberately left out of this session's runs — `test:phase1` needs a live backend and
> `test:sync` needs Redis. The deploy gate's **46** are file-level checks; it also runs
> **4 production-seed scenarios** in a child process, all correct. (The gate grew from 32 to 46 with
> the free-provider wave: the new `EMAIL_*` / `MEDIA_*` variables are forwarded to the container,
> and two checks pin the free defaults — the code travels by email, and media lives on local disk.)
>
> The **Playwright agent gate was re-run on 2026-12-09 against a production build of the current
> code** (the backend routes changed in the request-body wave), and on 2026-12-08 against the
> **deployed production bundle** — the exact bytes Azure serves — not against the Vite dev server.
> See [Browser Agent E2E](#browser-agent-e2e-playwright-73-tests).

**Total backend automated checks (default chain):** **782 passing** across twenty suites.
**With the OTP suite:** **806 passing** across twenty-one suites — `npm run test:otp` is a
separate command and is deliberately not part of the default chain, so the two
figures are never conflated.

**Mobile client checks:** 793/793 across 71 suites (see
[Mobile client runtime verification](#-mobile-client-runtime-verification-jest-expo-793-checks-across-71-suites)
below. The mobile client was typecheck-only until this suite was added — the
parity fixes it mirrors were never executed, only compiled. The app was also
run on a **real Android phone** on 2026-11-28 — see
[Mobile on-device verification](#-mobile-on-device-verification-real-android-phone).
The features added by the 2026-11-29 app-gap wave (2FA, devices, sessions,
blocking, profile editing, search, polls, threads, scheduled messages,
forwarding, chat settings, link previews, voice notes, message actions, group
and channel administration) are covered by the suite but were **not** driven on
the phone in that wave. The phone's **AI surface** (added 2026-12-04 — quick
replies, summary, moderation, translation, semantic search, group topics and the
`@ai` trigger) was driven on the phone. The **phone-code sign-in**
(2026-12-03) is covered by the suite but was **not** driven on the real phone —
the device was not connected for that wave. The **channel analytics dashboard**
and the **federation bridge status** (both 2026-12-04) were driven on the
phone: the dashboard was opened in a channel created *from* the phone, and the
bridge sheet was opened in a group. The **history transfer** (added 2026-12-05)
**was** driven on a real phone — the second device, a **V2146**
(`adb -s 1378543485000NN`, Expo Go SDK 57), in all three directions: the phone
as the source, the phone as the destination against another account, and a
same-account run that proved a recovered body is **visible** in the chat list
and in the message bubble. See
[Driven on a real phone](#-driven-on-a-real-phone-2026-12-05). The **file
attachments** were driven on the phone too (2026-12-05, a vivo I2202): the native
picker dialog was opened, a real `content://` document was picked, uploaded and
sent, and the server row carried the file's name, type and size. The **silent
message loss** fix was driven on the phone on 2026-12-06 (the same I2202): with
the backend stopped, the send is refused with a reason, the composer keeps the
text and no bubble appears — see
[The phone never loses a message without a word](#-the-phone-never-loses-a-message-without-a-word-2026-12-06).
The **last device sweep** (2026-12-07, the same I2202) drove the whole in-conversation surface —
history paging and the scroll anchor on hardware, the action menu, reactions, threads, conversation
search, a poll created **and** voted, group administration with a **ban**, blocking and unblocking,
the schedule composer (preset → pending row → cancel), edit/forward/translate/pin/delete, a photo
sent through the native picker and a **voice note** that the server had refused until the
`audio/mp4` fix — see
[The voice note the server refused](#-the-voice-note-the-server-refused--2026-12-07).

**Browser vitest:** 100/100 across 12 files (`npm --prefix client run test:ci`). The
harness itself was red before the app-gap wave — Node ≥22 ships an experimental
`localStorage` global that shadows jsdom's, so the module import threw. Fixed in
`552080f` (plan item P0.3); no product code was touched. The fifth file is
`client/tests/groupMembers.test.tsx` — the browser's group member management
(10 checks: the roster, the roles, who may act on whom, and every route the
modal calls). It was added on 2026-12-02 with the feature it covers. Two more
files joined on 2026-12-03 with the history paging and the roster/removal
frames: `client/tests/historyPaging.test.tsx` (4 checks) and
`client/tests/chatFrames.test.ts` (7 checks, driven through the production
hook). The eighth file is `client/tests/moderation.test.tsx` (7 checks) — the
browser's ban and moderator-delete UI, added on 2026-12-03 with the feature it
covers. Two more files joined on 2026-12-05 with the history transfer:
`client/tests/historyTransferCrypto.test.ts` (21 checks — the cryptography,
pinned to a fixed interop vector) and `client/tests/historyTransferFlow.test.ts`
(17 checks — the source and destination halves against a stand-in server). The
eleventh file is `client/tests/aiSmartReplies.test.tsx` (4 checks) — the browser
half of the server's "why there are no suggestions" contract. The twelfth file is
`client/tests/chatListPaging.test.tsx` (20 checks) — the browser's paged chat
list, the load-more control and the unread badge, added on 2026-12-08 with the
feature it covers.

**Playwright agent E2E:** 73/73 green across all ten suites (see
[Browser Agent E2E](#browser-agent-e2e-playwright-73-tests) below). **Re-run on 2026-12-08 against
the production bundle** — the exact bytes Azure serves — in **one command**, with
`--retries=1` and **no retry consumed** (13.2 min); it had also been re-run on 2026-12-07 (10.4
min). The earlier
"failing" status was caused by real product defects, which are now fixed — not by
test flakiness. The two group-E2EE flakes (a message stuck on "[Encrypted
message — key unavailable]" although the sender's chain *was* published) were
fixed by re-reading the published chains when a group decryption fails; the two
suites now pass **3× in a row (45/45, zero retries used)**. The reload flake
(the same ciphertext opened twice concurrently, so the loser rendered as
"[Unable to decrypt this message]") was fixed by sharing one in-flight open
across every caller. The **last** flake — an opaque `OperationError` on
Alice→Bob messages — was the deeper defect #26 below: every browser profile of
an account shared one Signal device id, so linking a second installation
invalidated the first one's sessions. The Signal device id is now per
installation. The browser's behaviour was **not** changed by the 2026-11-29 wave
(only dead code, labels, fallbacks and backend analytics), so 67/67 stood as the
last verified figure — now re-verified on 2026-11-29 against a **fresh**
database. The wave's *first* run that day failed one stress test, and the cause
was the accumulated development database (451 chats), not the wave: see
[Browser Agent E2E](#browser-agent-e2e-playwright-73-tests).

The gate grew on **2026-12-02**, when the browser's group member management
landed: two checks were added to `tests/agents/group-messaging.test.ts` — the
owner promotes, removes and adds a member against the live server, and a roster
change reaches another member's header without a reload. 67 + 2 = **69**, and
the whole gate is green again on a fresh database. The gate was **re-run on
2026-12-03** after the history paging and the roster/removal frames landed in
`client/` — still **69/69 — 0 failed, 0 flaky**. It grew again the same day
with the moderation suite (`tests/agents/moderation.test.ts`, 4 checks: the owner
bans a member, the banned member loses the chat without a reload, the owner
removes a message another member sent, and a plain member is offered no
moderation button): 69 + 4 = **73**, re-verified on a fresh database with
`--retries=1` and **no retry consumed**.

The **last** flake of 2026-12-01 was a different defect: *"connection resilience —
rapid reconnect simulation"* failed once in three runs with an opaque
`OperationError`, and the message was never opened. A plain Signal message can
reach the cipher before the pre-key message that establishes the session, because
the socket dispatches a frame to its handler without waiting for it. The open is
now retried on a bounded schedule (200/400/800/1000/1000 ms) with the wait
outside the session queue, and `ensureSession` takes its turn in that same queue
(the X3DH handshake rewrites the whole session record). The isolated reproduction
is **39/39 with `--retries=0`** and the full gate is green with no retry
consumed. See `QA_REPORT.md` §
[Encrypted-message open race — 2026-12-01](#encrypted-message-open-race--2026-12-01).

*Sync test passes with Redis running on 6379

---

## ▶️ How to run everything

```bash
# Backend: the default chain — 782 checks across twenty suites
npm --prefix backend run test

# Backend: the OTP suite on top of the chain — 24 more checks (806 across twenty-one suites)
npm --prefix backend run test:otp

# Backend build
npm --prefix backend run build

# Mobile: 793 checks across 71 suites — no device, no emulator
npm --prefix mobile run test
npx tsc --noEmit -p mobile

# Browser: vitest (100 checks across 12 files) plus both typechecks
# (test:ci = typecheck && typecheck:tests && test:realtime)
npm --prefix client run test:ci
npx tsc --noEmit -p client

# Browser: the Playwright agent gate — 73 checks across ten suites.
# One command, and it boots and tears down its own stack: the compiled
# backend in production mode against a fresh database, plus the production
# client bundle served by scripts/serve-production-build.mjs.
npm run build
npm run test:agents:prod

# Or against a server you started yourself:
#   PW_BASE_URL=http://localhost:3001 PW_API_URL=http://127.0.0.1:4177 \
#     npx playwright test tests/agents --project=chromium
#
# IMPORTANT: run it against a FRESH backend/messaging.db — a long-lived dev
# database accumulates hundreds of groups and the browser client loads the
# whole chat list, which makes the stress test time out. See
# QA_REPORT.md § "Playwright agent E2E — 2026-11-29".
# (Re-run 2026-12-07 against the deployed production bundle: 73/73, 0 retries.)

# Deployment configuration — no Docker needed.
#   46 file-level checks (Compose files, Dockerfile, .dockerignore, the
#   forwarded provider variables and the free defaults) plus
#   4 runtime checks (what the server actually seeds into a production
#   database). See QA_REPORT.md § "Cloud-deployment audit — 2026-12-01".
npm run verify:deploy
```

---

## ☁️ Deployment configuration gate

`npm run verify:deploy` runs two scripts that need **no Docker** — Docker is not
installed on the development machine, so the facts that decide whether a cloud
deployment is safe are checked without starting a container.

| Script | What it checks | Result (2026-12-07) |
|---|---|---|
| `scripts/verify-deploy-config.mjs` | Parses `docker-compose.yml` and `docker-compose.coturn.yml` and reads the `Dockerfile` / `.dockerignore`: no auto-loaded `docker-compose.override.yml`, the three required variables (`JWT_SECRET`, `TURN_SHARED_SECRET`, `TURN_URLS`), the optional ones forwarded, one shared TURN secret, no literal secret anywhere, `**/.env` excluded from the build context, the image runs as `node` and has a health check | **46 checks, 0 failed** |
| `scripts/verify-production-seed.mjs` | Starts the real backend against four throwaway databases and inspects the rows: production without the opt-in (no demo accounts, no chat, bot without a password), production with `SEED_DEMO_USERS=true` (demo accounts present), a production database that already holds them (a named warning), and development (unchanged — the demo accounts and the demo chat) | **4 scenarios, all correct** |

> **Why the file-level count is 46 and not 32.** The gate grew from **32** to **46** with the
> email one-time-code provider and the S3 media backend:
> twelve optional environment variables are now forwarded to the container (`EMAIL_PROVIDER`,
> `EMAIL_SMTP_HOST`, `EMAIL_SMTP_PORT`, `EMAIL_SMTP_USER`, `EMAIL_SMTP_PASSWORD`, `EMAIL_SMTP_FROM`,
> `MEDIA_BACKEND`, `MEDIA_S3_ENDPOINT`, `MEDIA_S3_BUCKET`, `MEDIA_S3_ACCESS_KEY_ID`,
> `MEDIA_S3_SECRET_ACCESS_KEY`, `MEDIA_PUBLIC_BASE_URL`) and two new checks pin the free defaults
> (the code is delivered by email by default; the media lives on local disk by default).

Both scripts are mutation-checked: renaming the coturn file back to
`docker-compose.override.yml` makes the first one fail, and the second one
reports the pre-existing demo accounts by name.

> **The Compose stack itself was never started.** The image build, the container
> start-up and the Redis wiring are unverified on this machine — Docker is not
> installed here. Run `docker compose up -d --build` on the host and check
> `/api/health` before pointing a domain at it.

---

## 📐 Count-monotonicity rule

Two numbers in this file are floors, not observations:

- **The mobile suite must never shrink below 709 checks.** It was 102 checks across
  16 test files before the 2026-11-29 app-gap wave and is 793 checks across 71
  test files now (the history-transfer wave made it 709/63; the file-attachment
  wave added 18 checks in one suite; the 2026-12-05 device pass added the
  AI-caption contract (+4), the honest failure states (+13), the capability
  entry points (+11), the back navigation (+6) and the scroll-anchoring policy
  (+9); the 2026-12-06 silent-message-loss wave added the offline send contract
  (+9), the refusal banner (+4) and the bundle guard (+3); the uncommitted
  email-identifier work on the phone added the email one-time-code contract
  (+5 net in `mobile/__tests__/otpLogin.test.tsx`, 14 → 19 checks)). (The root `AGENTS.md` says "102/102 across
  32 suites" for the
  earlier figure — the file count does not support it: at the last commit before
  the wave (`f046868`) `mobile/__tests__/` held 16 test files and 102 checks; the
  number 32 is the count of `describe` blocks in a mid-wave tree. The check count
  was never in doubt.) A change that drops checks has to be argued in this file
  and in `QA_REPORT.md` — a suite that loses checks quietly is a regression that
  reads like a green run.
- **The backend default chain must never drop a suite.**
  `npm --prefix backend run test` runs all twenty suites (782 checks). Before the
  wave it ran four of them (78 checks), so a suite could be green and still never
  execute. The chain is now:
  `test:schema && test:security && test:comprehensive && test:2fa && test:core &&
  test:forward && test:analytics && test:poll && test:chat-admin && test:chat-removed &&
  test:paging && test:chat-list && test:moderation && test:route-contract && test:ai &&
  test:history-transfer && test:ws-heartbeat && test:media && test:free-providers &&
  test:validation`
  (`backend/package.json`). The OTP suite (24 checks) stays a separate command on
  purpose; it is reported separately everywhere so the two totals are never
  added up by accident.

---

## 🏗️ Infrastructure Running

*Observed on 2026-12-07 while this document was re-verified — not a permanent claim; check the
ports yourself before relying on any of it.*

| Service | Port | Status (2026-12-07) |
|---------|------|--------|
| Backend API (tsx watch) | 4000 | ✅ Listening |
| Frontend (Vite) | 3000 | ❌ Not listening |
| Webhook SMS Receiver | 8080 | ❌ Not listening |
| Redis | 6379 | ✅ Listening |

---

## 🔧 Free OTP Configuration (No Twilio / Vonage)

The **email** channel is the free default — the server speaks SMTP itself, so
there is no gateway and no per-message bill:

```env
# .env & backend/.env
EMAIL_PROVIDER=smtp
EMAIL_SMTP_HOST=smtp.example.com
EMAIL_SMTP_PORT=587
EMAIL_SMTP_STARTTLS=true
EMAIL_SMTP_USER=
EMAIL_SMTP_PASSWORD=
EMAIL_SMTP_FROM=no-reply@example.com
```

The **SMS** channel stays free too — the webhook posts the code to your own
receiver (it is only needed when the code must reach a handset):

```env
SMS_PROVIDER=webhook
SMS_WEBHOOK_URL=http://localhost:8080/otp
SMS_WEBHOOK_HMAC_SECRET=dev-secret-change-me

# VAPID Keys for Web Push (free — Web Push is not a paid service)
VAPID_PUBLIC_KEY=BNQgXlfmN0rvw7bVOOo2Iqemnb2bWnMrNXlTU2mDTJIF3uoKR-8mIDBGbEkUvoFhEnBQVMBIttTuC6vIkQfX96o
VAPID_PRIVATE_KEY=INGVD8bg0O-9rNhLtNWCIFuWk7QM4N4ncVaELr70PsA
VAPID_SUBJECT=mailto:admin@example.com
```

**Flow:** Request OTP with one `identifier` (an address with an `@` goes by
email, a number by SMS) → the code is delivered → Verify OTP → JWT tokens
issued. Outside production the code is also echoed as `devCode`.

---

## ✅ Core Features Verified (Backend Tests)

### Authentication & OTP
- [x] Phone OTP request with 5-min expiry, 30s resend cooldown
- [x] OTP replay protection (one-time use)
- [x] Brute-force lockout after 5 wrong attempts
- [x] Dev mode auto-echo (`devCode` in response)
- [x] User registration with bcrypt password hashing
- [x] JWT access + refresh token issuance
- [x] Session management (view/revoke)

### Two-Factor Authentication
- [x] TOTP enrollment with pending-secret activation (2FA not active until a code is confirmed)
- [x] Login challenge for password and OTP logins
- [x] Single-use challenges with five-attempt lockout
- [x] 10 single-use backup codes (regenerate with a valid TOTP)
- [x] Disable flow requires a valid TOTP or backup code
- [x] `test:2fa` — 31/31 checks (run entirely in-process)

### Real-time Messaging
- [x] 1:1 direct chat creation
- [x] WebSocket auth handshake + ack
- [x] Message send → ack → peer delivery
- [x] Delivery/read receipts
- [x] Typing indicators (with disconnect cleanup)
- [x] Presence tracking

### Media Handling
- [x] Base64 image upload → `/uploads/` URL
- [x] Authenticated download (membership check)
- [x] Anonymous download refused (403)
- [x] Non-member download refused (403)
- [x] Byte-identical retrieval

### Forwarding & Search
- [x] Forward with attribution (preserves source)
- [x] Hidden attribution option
- [x] Channel subscriber forward blocked
- [x] FTS5 full-text search (plaintext only)
- [x] Multi-token OR queries
- [x] FTS mirror updates on edit

### Encryption (E2EE Foundations)
- [x] Key directory (identity keys, signed prekeys, one-time prekeys)
- [x] X25519 key agreement + HKDF-SHA256 → AES-256-GCM
- [x] Safety numbers computed from real public keys
- [x] Client-side encrypt/decrypt
- [x] Group sender keys (simulated)

### Security
- [x] SQL injection prevention (prepared statements)
- [x] JWT "none" algorithm rejection
- [x] JWT payload tampering rejection
- [x] IDOR protection
- [x] Stored XSS prevention
- [x] 50k char DoS limit

---

## 📱 Mobile client runtime verification (jest-expo, 793 checks across 71 suites)

**Last run: 2026-12-07 — 793 passed / 0 failed** (`npm --prefix mobile run test`).

> **The first run of the day reported 792/793.** The one failure was
> `mobile/__tests__/aiSurface.test.tsx` — *"Exceeded timeout of 5000 ms"* — the known
> CPU-contention symptom described below. It was **re-run in isolation** (**31/31 passed**)
> and the **full suite was re-run** (**793/793 across 71 suites**). **No product code and no
> assertion was changed**, and the documented discipline — re-run a failing test in isolation
> before you touch product code — was followed.

> **The suite is pinned to two Jest workers** (`mobile/jest.config.js` →
> `maxWorkers: 2`). The component-render suites (`historyPaging`,
> `deviceManagementSheet`, `scheduledMessagesSheet`, `moderation`, …) each render
> a full React tree; with Jest's default (`cpus - 1` workers) they competed for
> the CPU, blew the 5-second per-test timeout and failed on *different* suites on
> *different* runs — a flake that hides real regressions and that no amount of
> "run it alone" fixes, because the contention is inside Jest itself. Two
> workers make the gate deterministic (793/793, ~70 s). No assertion and no
> timeout was changed. The same discipline still applies: re-run a failing test
> in isolation before you touch product code.

> **The suite's discovery must not depend on the checkout's path.**
> `mobile/jest.config.js` matches `**/__tests__/**/*.test.ts?(x)` — a
> location-independent glob. A `<rootDir>`-anchored pattern is expanded with
> the root's own path, and a checkout under a dot-directory
> (`~/.local/share/opencode/worktree/…`) makes the expansion ask for a literal
> backslash before the dot, so the pattern matches **nothing** and Jest reports
> "No tests found". This was found and fixed on 2026-12-05, when the
> file-attachment work was developed in a worktree under such a path.

**History of this suite.** It was added on 2026-11-28 and passed **102 checks
across 16 test files**, three consecutive runs, zero retries (~8 s per run). The
2026-11-29 app-gap wave grew it to **525 checks across 52 test files**: 36 new
files with 419 checks, plus four more checks in `offlineStorage.test.ts`
(17 → 21, for the disappearing-timer rule). The 2026-12-01 work grew it again to
**528 checks across 53 files**: `earlyPlainMessage.test.ts` (3 checks — the
plain-message-before-pre-key-message race, through the real Signal stack), and a
**date-dependent test** in `scheduledService.test.ts` that had begun failing on
the very day it was written (it named `2026-12-01T09:00:00`, and the service
refuses a time in the past — the timestamp is relative now). The 2026-12-03 work
grew it to **546 checks across 56 files**: `historyPaging.test.tsx` (3 checks —
the cursor contract and the "load older" affordance), `rosterFrames.test.tsx`
(6 checks — the roster and removal frames) and `moderation.test.tsx` (9 checks —
the ban and moderator-delete rules on the phone). The mobile OTP sign-in grew it
again to **560 checks across 57 files**: `otpLogin.test.tsx` (14 checks — the
phone-code sign-in: the service's contract and the screen's wiring). The
2026-12-04 AI-surface work grew it to **596 checks across 59 files**:
`aiSurface.test.tsx` (30 checks — the phone's AI service contract, the six AI
components, the composer's insert semantics and the chat screen's wiring) and
`attachMenu.test.tsx` (6 checks — the Android attach sheet, whose old `Alert`
silently dropped four entries). The same day's channel-dashboard work grew it
to **611 checks across 60 files**: `channelAnalytics.test.tsx` (15 checks — the
phone's channel dashboard: the service's contract, the sheet's rendering and
the chat header's entry point). The same day's federation work grew it to
**628 checks across 61 files**: `federationStatus.test.tsx` (17 checks — the
phone's federation bridge status: the service's contract, the sheet's
truthful rendering and the chat header's entry point). The 2026-12-05
history-transfer work grew it to **709 checks across 63 files**:
`historyTransfer.test.ts` (65 checks — the cryptography, pinned to the same fixed
interop vector the browser uses, the wire contract of all eleven routes, the
source and destination halves end to end, the export policy and the import) and
`historyTransferSheet.test.tsx` (16 checks — the sheet and the settings entry
point). The same day's file-attachment work grew it to **727 checks across 64
files**: `fileAttachments.test.tsx` (18 checks — the document picker, the
server's own limits before the upload, the upload itself, the `FILE` message
and the three conversation-level rules: a cancelled pick changes nothing, a
refused upload leaves no bubble, a sent file carries the right metadata). The
2026-12-05 device pass grew it to **770 checks across 68 files**: the
AI-caption contract (+4 in `aiSurface.test.tsx`, 30 → 31, and the picker
mechanics moved `fileAttachments.test.tsx` 18 → 21), the honest failure states
(`loadFailure.test.tsx`, 13 checks), the capability entry points
(`capabilityEntryPoints.test.tsx`, 11 checks), the back navigation
(`navigationBack.test.tsx`, 6 checks) and the scroll-anchoring policy
(`conversationScroll.test.ts`, 9 checks). The 2026-12-06 silent-message-loss
wave grew it to **788 checks across 71 files**: the offline send contract
(`offlineSend.test.tsx`, 9 checks — the transport contract of the real
`WebSocketService`, the refused send, the removed bubble, the unreadable
conversation, the background failure that must not overwrite the refusal, the
ten-second acknowledgement deadline and the acknowledged message), the refusal
banner (`sendErrorBanner.test.tsx`, 4 checks) and the bundle guard
(`libsignalBundle.test.ts`, 3 checks — the Signal library is never a second
Metro chunk). The 2026-12-07 free-provider wave grew it to **793 checks across
71 files** — no new test file: the phone's OTP suite grew by five. The
count must never shrink again — see the
[count-monotonicity rule](#-count-monotonicity-rule).

**The tree's figure is 793.** The extra five checks come from the
**2026-12-07 free-provider wave**: the phone's OTP suite
(`mobile/__tests__/otpLogin.test.tsx`) gained six `it()` blocks
and dropped one — **14 → 19 checks**, net **+5** — with no new test file, so the
suite count stays **71**. The wave re-ran the suite
**alone** (the documented discipline): **793/793 across 71 suites**.

The mobile client was typecheck-only until this suite: the parity fixes it
mirrors (per-installation device id, per-device-link trust, deferred ratchet
writes) had never been *executed*, only compiled.

**Why `jest-expo` and not Detox.** The SDK 57 unit-testing guide
(<https://docs.expo.dev/versions/v57.0.0/>) is the supported path for a suite
that needs no device. Detox would additionally need an Android emulator: this
machine has the Android SDK's `platform-tools`, `platforms/android-35` and
`build-tools/35.0.0`, but **no `emulator` binary, no system image and no AVD**,
so a Detox build could not be installed or run here. The suite therefore
exercises the platform-agnostic service layer, which is where every parity fix
lives.

**What is real and what is stubbed.** The Signal protocol
(`libsignal-protocol-typescript`), the mobile keystore semantics, the API
client and the components are the shipping code. Only the three native modules
are replaced, by stand-ins that keep their contracts:

| Module | Stand-in | Contract kept |
|--------|-----------|----------------|
| `expo-secure-store` | `mobile/test/mocks/expo-secure-store.ts` | string key → string value, no enumeration, "absent" ≠ "empty" |
| `expo-crypto` | `mobile/test/mocks/expo-crypto.ts` | `getRandomValues` from Node's CSPRNG (real randomness) |
| `@react-native-async-storage/async-storage` | `mobile/test/mocks/async-storage.ts` | string key → string value, bulk operations, "absent" ≠ "empty" |

The API client is exercised against a fake backend (`mobile/test/helpers/fakeServer.ts`)
that intercepts `fetch`, so request building, the `ApiError` mapping (status +
code) and response parsing are all real code paths.

**Suite inventory — 71 files, 793 checks.** The first 16 suites are the ones
added with the runtime-verification work on 2026-11-28 (102 checks then, 106
today — `offlineStorage.test.ts` gained four checks for the disappearing-timer
rule); 36 arrived with the 2026-11-29 app-gap wave (419 checks), one with the
2026-12-01 open-race work (3 checks), three with the 2026-12-03 paging,
roster-frame and moderation work (18 checks), one with the 2026-12-03 mobile
OTP sign-in work (14 checks — **19 today**, with the email-identifier work),
two with the 2026-12-04 AI-surface work
(36 checks), one with the same day's channel-dashboard work (15 checks), one
with the same day's federation work (17 checks), two with the 2026-12-05
history-transfer work (81 checks), one with the same day's file-attachment
work (18 checks, **21** today), four with the 2026-12-05 device pass (39
checks — the honest failure states, the capability entry points, the back
navigation and the scroll-anchoring policy) and three with the 2026-12-06
silent-message-loss wave (16 checks — the offline send contract, the refusal
banner and the bundle guard), and two more checks with the 2026-12-07 voice-note
wave (the schedule composer's relative example and the phone↔server MIME
contract).
No file is skipped or focused —
there is not one `.only` or `.skip` in `mobile/__tests__/`.

| Suite | File | Checks | Covers |
|-------|------|--------|--------|
| Signal store | `mobile/__tests__/signalStore.test.ts` | 11 | One identity per installation; one trust pin per device link (a rotated key on one device is refused while the account's other device keeps its own pin); trust on first use is not an explicit verification; the ratchet write is held back until the body has been taken and dropped when it could not be; a spent one-time pre-key survives a rollback; the base pre-key can never be removed as a one-time key; pre-key ids never repeat; the install id and the device record are per installation; the group sender-key state is per chat |
| Signal client | `mobile/__tests__/signalClient.test.ts` | 7 | Only genuine one-time pre-keys are published (the base pre-key is never served as an OPK); key material is reused, not regenerated; a real Alice → Bob encrypt → decrypt round trip; **the torn-write case** — a body that cannot be persisted leaves the message key unspent, so the same ciphertext can still be opened afterwards; the ratchet advances once the body is persisted; two installations of one account are trusted separately (the first phone's pin refuses the second phone's key); **the first message of a peer that had no session yet** opens (X3DH handshake, pre-key message) |
| Device registry | `mobile/__tests__/device.test.ts` | 3 | The **server-assigned** device id is used and cached; `409 DEVICE_CONFLICT` drops the stale id and re-registers under the *same* install id (the installation keeps its key material); `403 DEVICE_REVOKED` comes back as a **new installation** with a fresh install id |
| Group crypto | `mobile/__tests__/groupCrypto.test.ts` | 4 | The P-256 shared key agrees on both sides; a wrapped sender key opens only for the member it was wrapped for; the group message key ratchets (the next key does not open the previous envelope); a payload that is not a group envelope is rejected |
| Rendering | `mobile/__tests__/messageBubble.test.tsx` | 2 | The app renders under the Expo test preset: a text body is shown, a deleted message is marked |
| Safety number | `mobile/__tests__/safetyNumber.test.ts` | 12 | The 60-digit number is derived identically on both ends and matches an **independent** implementation (Node's SHA-256, not the app's `@noble/hashes`); it is twelve groups of five digits and changes when either key changes; the verification decision is recorded **per device link**; withdrawing it keeps the pinned key; a **rotated key stays refused** until the user re-verifies it, and the key it replaced is refused afterwards; re-pinning drops the Double Ratchet session bound to the old key; the peer identity is read **without spending a pre-key**; the live peer device is resolved (the newest one when the peer is offline) |
| Safety-number sheet | `mobile/__tests__/safetyNumberModal.test.tsx` | 2 | The sheet renders the number and the "Mark as Verified" action, and the tap **records** the trust decision; a peer that has not published an identity key is reported instead of silently showing nothing |
| Session renewal | `mobile/__tests__/apiSession.test.ts` | 9 | An expired access token is renewed and the call is retried; parallel failures share **one** renewal (the refresh token is rotated by the server, so it must not be rotated twice); a **refused** refresh token ends the session; a **network failure** and a broken server do **not** — a phone that is out of coverage keeps its session; a token that is still valid is not renewed; one that is about to expire is; the **rotated** pair is reported so the stored session can be rewritten |
| Session store | `mobile/__tests__/session.test.ts` | 3 | The session (`user`, access token, refresh token) is kept in the keystore under `session.v1`; it is cleared on sign-out; an unreadable stored session is ignored |
| `TextDecoder` polyfill | `mobile/__tests__/textDecoderPolyfill.test.ts` | 7 | `utf-16le` / `utf-16be` / `utf-16` work on a UTF-8-only decoder (the Expo Go runtime) and every other label still goes to the platform decoder; installing it twice changes nothing |
| Offline cache | `mobile/__tests__/offlineStorage.test.ts` | 21 | A decrypted body is found again; a **placeholder never overwrites** a body that is already known; a body cached under a temporary id is found under the server id; the accounts stay apart; a body survives a restart; a page of messages is written in one go; everything is forgotten on request; **concurrent readers of one chat share one read and one array**, so a body that one of them merged in is not lost; a **sign-out during a decrypt** refuses the write-back, and a chat that is opened again in the new session works; a **disappearing** message is dropped from the cache |
| Sealed history | `mobile/__tests__/offlineCache.test.ts` | 2 | A browser-shaped `multi_device` envelope is opened by the phone and the body is **still there after the app was restarted**; the same ciphertext **without** the cache is unreadable — which is the defect that was fixed |
| Session resume | `mobile/__tests__/appResume.test.tsx` | 3 | A launch that cannot reach the backend **keeps** the stored session and the signed-in user (the phone used to ask for a password); a launch whose refresh token the server **refuses** ends the session and forgets it; the **rotated** refresh token is written back to the keystore, so the *next* launch can resume too |
| Session lifecycle | `mobile/__tests__/sessionLifecycle.test.ts` | 7 | A renewal that finishes after a sign-out **does not restore** the session; a stale renewal **does not overwrite** the credentials of a new account; a refusal that belongs to an old session does not tear down the new one; a refused refresh token of the current session does; only **401 and 419** end a session (a 403 or a 404 do not); a sign-out **ends the session on the server**, and it does not renew on the way out |
| WebSocket backoff | `mobile/__tests__/wsBackoff.test.ts` | 8 | The backoff **grows** after a refused handshake (`4001`) and after a TCP failure, on the browser's schedule (`1000 * 1.5^attempts`, capped at 30 s); it is reset **only** on `auth:ack`; the close code and the reason are logged (and the token is not); a **sign-out during the token await cancels** the reconnect — no socket is opened and no session is reported as expired; a temporary failure keeps retrying |
| Endpoints | `mobile/__tests__/endpoints.test.ts` | 5 | The socket URL is derived from the API base URL (`http` → `ws`, `https` → `wss`, the `/api` suffix is dropped); an explicit `EXPO_PUBLIC_WS_URL` wins; the default is `ws://localhost:4000/ws` |
| **Subtotal — the 16 pre-wave suites** | **16 files** | **106** *(102 on 2026-11-28)* | |

**The 36 suites added by the 2026-11-29 app-gap wave (419 checks):**

| Suite | File | Checks | Covers |
|-------|------|--------|--------|
| Send gate | `mobile/__tests__/sendGate.test.tsx` | 4 | The mobile send gate follows the **browser's** sealability rule: a direct chat with a peer is **never** sent in the clear, the server's `is_e2ee` flag is **irrelevant** (a chat with `is_e2ee: false` still encrypts), a saved-messages chat cannot be sealed and is sent in the clear, and a group chat is never sent in the clear |
| Two-factor service | `mobile/__tests__/twoFactorService.test.ts` | 19 | Status, setup (secret + URI + QR), activation, disable, backup-code generation, the sign-in challenge and its expiry; a 200 without a status/secret/code set is **not** read as success; an unknown number of backup codes is not turned into zero; a rejected code is an answer, not a failure; the backup codes are laid out one per line |
| Two-factor sheets | `mobile/__tests__/twoFactorSheets.test.tsx` | 10 | The setup, the disable and the challenge sheets; a setup that was never confirmed is reported as **not active**; a rejected code activates nothing; new backup codes are shown once with the warning that they invalidate the old ones; a wrong challenge code shows the server's reason; the authenticator and a backup code can be swapped |
| Sign-in challenge | `mobile/__tests__/loginTwoFactor.test.tsx` | 3 | The sign-in form shows the challenge when the account has a second factor; the answered challenge hands the session to the shell; an abandoned challenge leaves the sign-in form usable |
| Devices service | `mobile/__tests__/devicesService.test.ts` | 10 | The linked devices are listed and the one this phone runs on is marked — but **never** when the phone cannot resolve its own id; this phone's own device cannot be revoked; another device can be; a revocation the server did not confirm is not reported as done; a malformed device id is refused before the request; a device is described without inventing fields the server did not send; the date is read out of the server timestamp rather than shifted |
| Sessions service | `mobile/__tests__/sessionsService.test.ts` | 7 | The active sessions are listed, a missing device name is called "unknown" rather than guessed, a session is revoked, and a revocation the server did not confirm is not reported as done; an empty session id is refused before the request |
| Device & session sheet | `mobile/__tests__/deviceManagementSheet.test.tsx` | 5 | The sheet lists the devices and marks the current one; a revocation asks first and re-reads the list afterwards; the sessions are listed and one is signed out after a confirmation; a server refusal and a load failure are both shown |
| Block service | `mobile/__tests__/blockService.test.ts` | 11 | The blocked contacts are listed (an empty list is an empty list, not a failure); a contact is blocked and unblocked; blocking yourself or an empty user id is refused before the request; a block the server did not confirm is not reported as done; the server's own message is surfaced; the membership question is answered from the blocked list |
| Block sheets | `mobile/__tests__/blockSheets.test.tsx` | 9 | The sheet says what blocking does and does not do, asks before it blocks and then blocks what the server confirmed, can be cancelled before anything is sent, refuses to block yourself, lists the blocked contacts and unblocks one, shows an unknown contact by its id rather than a made-up name, and shows an empty state and a load failure |
| Blocked contacts | `mobile/__tests__/blockedContacts.test.tsx` | 7 | A blocked contact **leaves the chat list** and a send to one is refused **before anything is sealed**; the conversation is still shown when the contact is not blocked; the list survives a blocked list that cannot be read; blocking and unblocking hides and restores the conversation; a refused block leaves the list alone |
| Profile service | `mobile/__tests__/profileService.test.ts` | 11 | Only the changed fields are sent; the username is lower-cased the way the server does it; an emptied bio is sent; an empty display name, a malformed username, an over-long bio and a save that changes nothing are refused before the request; an existing username that does not match the rule stays editable; the server's "taken" message is surfaced; a save the server did not confirm is not reported as done; every offending field is reported at once |
| Profile sheet | `mobile/__tests__/profileEditorSheet.test.tsx` | 5 | The sheet shows the profile it is editing, saves the three fields and hands the profile back, refuses a malformed username without asking the server, shows the server's message when the save is refused, and closes on cancel |
| Search service | `mobile/__tests__/searchService.test.ts` | 10 | The query is sent to the backend with only the filters the caller set; the server decides how many matches come back; a query that matched nothing is an empty list; a server error and a network failure are failures, not "nothing matched"; an **empty query is refused** instead of listing the newest messages; an answer without a message list is a failure |
| Search screen | `mobile/__tests__/searchScreen.test.tsx` | 7 | The matches are rendered, the screen **says out loud that encrypted messages are not searched**, and the empty, error and loading states are shown; the search is scoped to the chat it was given and can be retried |
| Poll service | `mobile/__tests__/pollService.test.ts` | 9 | A poll is created with the backend's contract and the optional fields are left out when the caller did not set them; a refusal is reported; a vote returns the poll with the new tally; a refused vote is a failure, not a poll without votes; the server's "closed poll" answer is recognised and not confused with an ordinary failure; a network failure is a failure, not an empty poll |
| Poll card & composer | `mobile/__tests__/pollCard.test.tsx` | 9 | The question, the **real** counts and their share of the total are rendered, the vote the user already cast is marked, a poll nobody voted on yet is rendered, a tap sends the vote, a closed poll offers no vote, a failed vote keeps the poll as it was, a 404 is read as a closed poll, and the composer refuses a poll that is missing a question or an option |
| Thread service | `mobile/__tests__/threadService.test.ts` | 11 | The parent and the replies are loaded from the **message** route, not from a chat; a sealed reply is opened with the conversation's decryption context; "Message not found" and "You are not a member of this chat" are surfaced; an unreachable server throws instead of returning an empty thread; a thread without a parent is refused; a 200 without a reply list or without a parent is not read as an empty thread; the backend's reply count is used; a reply body cannot be empty |
| Thread view | `mobile/__tests__/threadView.test.tsx` | 6 | The loading state, the parent and the replies, the server's reason when the thread could not be loaded, an empty state only when the server said there are no replies; the reply is handed to the caller that owns the socket, and the text is kept with the reason when the reply could not be sent |
| Scheduled service | `mobile/__tests__/scheduledService.test.ts` | 22 | A message is scheduled with the backend's contract, the optional fields are left out unless set, the text is trimmed and the time sent as a UTC timestamp; a time in the past, **an encrypted chat**, an empty message, a non-date and a time beyond the server's one-year horizon are refused before the request; the pending list, its cancel and the server's refusals are handled; a 2xx without a list or without a scheduled message is a failure; the bare timestamp is read as UTC and a full ISO timestamp as it is |
| Scheduled sheet | `mobile/__tests__/scheduledMessagesSheet.test.tsx` | 13 | The pending messages are rendered, with an empty state, the server's failure instead of an empty list and a loading state; a cancel drops the row, and a refused cancel keeps the row and says why; a message is queued with the text and the chosen time, a quick preset fills the time; the sheet **tells the user the body is stored in plaintext and sent by the sweep**, refuses to schedule into an encrypted chat, refuses a time in the past and an empty message, and keeps the sheet open on a refusal |
| Forward service | `mobile/__tests__/forwardService.test.ts` | 13 | A plaintext message is forwarded with the backend's contract; an encrypted message is **sealed again for every destination**; a copy that repeats the source ciphertext is refused and nothing is sent; a destination that cannot be sealed is refused; a message that could not be opened on this device and a placeholder body are refused; the source message is not changed; the server's refusal is reported; a 2xx without messages and a network failure are failures, not a forward; the attribution flag the user chose is sent; a forward without a destination is refused |
| Forward picker | `mobile/__tests__/forwardPickerModal.test.tsx` | 7 | The message is forwarded to the chats the user picked, the message that is going to be forwarded is shown, the server's error keeps the sheet open, a refusal made by the service sends nothing, **a destination that cannot receive an encrypted forward is marked and cannot be picked**, nothing is sent while no destination is selected, and the sender name is hidden when the user asks for it |
| Chat settings service | `mobile/__tests__/chatSettingsService.test.ts` | 22 | The disappearing timer is set with the backend's contract and the value the server confirmed is returned when it differs; a fractional, a negative and an over-long timer are refused before the request, and the longest one the server allows is accepted; a 2xx without a timer is not read as a timer that was set, and an unreachable server is a failure; the history is cleared, the chat is muted and unmuted with the backend's contract; a 2xx without the expected field is not read as success; the chat id is escaped in the path; the timer presets are labelled the way a person would say them and map back to exactly the seconds they came from |
| Chat settings sheet | `mobile/__tests__/chatSettingsSheet.test.tsx` | 10 | The timer the chat carries is shown, a new timer and a mute/unmute report the state the server confirmed; clearing the history asks first and only then calls the server, can be cancelled without touching the server, and says before the fact that it is for everybody; a refused mute, history or timer shows the server's message |
| Disappearing timer | `mobile/__tests__/messageExpiry.test.ts` | 11 | A plain SQLite stamp is read as **UTC**, a stamp that carries a zone is read as it is, an empty or unreadable stamp has no answer; a message without an expiry does not expire, one whose stamp has passed does, one still ahead is kept, one that cannot be read is kept, and the expiry happens exactly at the stamp; the expired ones are dropped and the order kept, including for an empty or missing list |
| Link preview service | `mobile/__tests__/linkPreviewService.test.ts` | 20 | The preview is requested with the backend's contract and only the fields the server sent are kept; a link that is not http(s), a malformed link and an empty link are refused before the request; a 404 and a 2xx without a preview are "no preview", not a failure; a server failure and an unreachable server are failures; a 400 becomes the client's own refusal; links are pulled out of a sentence (query kept, balanced parenthesis kept, duplicates removed in order, non-http(s) ignored), a body without a link yields none, the host is read out of a link, and the "no preview" answer is recognised |
| Link preview card | `mobile/__tests__/linkPreviewCard.test.tsx` | 9 | The title, description and site the server sent are rendered and no title is invented; the image is rendered; "no preview" is shown when the server cannot produce one; the server's message is shown when the request failed; a loading state is shown; the server is **not** asked when the caller already has the preview; the card is not pressable unless the shell gives it a handler |
| Voice note service | `mobile/__tests__/voiceNoteService.test.ts` | 19 | The duration is shown the way a phone shows it and no duration is shown rather than a wrong one; the recording gets an extension the player can decode and a name after the moment it was recorded; the waveform is drawn from the samples, no waveform for a recording without samples, the samples are folded into a fixed number of bars, a short loud spike is kept, a quiet recording stays quiet and a level past the scale is clamped; the recording is uploaded with the backend's contract, an absolute media URL the server already answered with is kept, an empty recording and an over-long one are refused, the server's refusal and a network failure are reported, a 2xx without a media URL is a failure; the message the browser sends is built and a voice note goes out without a text body |
| Voice-note components | `mobile/__tests__/voiceNoteComponents.test.tsx` | 14 | The recorder opens and closes, a recording is handed over, the captured waveform is drawn; a denied microphone permission and a recorder that could not start are reported, a recording that produced no file is reported and a cancelled recording is thrown away; the microphone is released when the recorder is closed mid-recording; the duration is shown; the file is fetched only when the note is tapped, a playing note can be paused, a note without a file says so |
| Message actions service | `mobile/__tests__/messageActionsService.test.ts` | 31 | The frames the client sends: `chat:react`, `chat:edit_message` (new text as `content_text`), `chat:delete_message`, `chat:pin_message` (with the next pinned state) and unpinning with `is_pinned: false`; a missing message id, chat id, emoji, an empty body and a pin without a state are refused before the frame is sent; the sender may edit and delete their own message, nobody else may, and nobody may edit or delete or pin a deleted message, while any member may pin; the server shape becomes the mobile shape; reactions are added, removed and dropped, the list is not mutated, and the reactions are summarised for a screen reader; a broadcast replaces the reactions of one message, an edited message and a deleted message, and sets or clears the pinned message of the chat |
| Message action components | `mobile/__tests__/messageActionComponents.test.tsx` | 23 | The reaction bar renders nothing without a reaction list, shows a chip per reaction with the number of users, does not show a reaction nobody used, marks only the account's own reaction, reports the tapped emoji and ignores a tap while it is disabled; the action menu renders nothing while closed, offers the documented emoji set, offers edit and delete to the sender and neither to anybody else, offers the pin to any member, refuses an edit without a body, throws a cancelled edit away, opens straight in the edit mode when asked, deletes only after a confirmation, and pins only after a confirmation and unpins a pinned message |
| Group administration service | `mobile/__tests__/groupAdminService.test.ts` | 15 | The member list is read and an empty list the server never sent is not reported as one; members are added (and adding nobody is refused), a member is removed, a role is changed (and a role that does not exist is refused); the chat can be left; a removal, a departure or a group the server did not return is not reported as done; the server's refusal and its code are kept; a group and a **channel** are both created, and a group without a name is refused |
| Group members sheet | `mobile/__tests__/groupMembersSheet.test.tsx` | 10 | The members are listed with their roles; the administration actions are offered to an owner and to an admin and to neither an ordinary member; leaving is not offered to the owner; a member can be promoted and removed; the server's refusal is shown; the sheet explains what a channel is and can leave the chat |
| New-chat sheet | `mobile/__tests__/newChatModal.test.ts` | 11 | A channel is offered next to the group and is described as broadcast-only (a group is not called a broadcast); a channel is created with type `CHANNEL` and a group the way it always was; the created chat is added to the list or handed to a caller that owns it; a channel without a name and a chat without a member are refused; the server's refusal is shown; a direct chat still opens |
| Push service | `mobile/__tests__/pushService.test.ts` | 10 | The server configuration is read and a server without a VAPID key is reported as "no key"; a device is subscribed and an incomplete subscription is refused; a subscription the server did not confirm is not reported as done; a subscription is removed and an empty endpoint is refused; the server's own message is surfaced; push is **not** promised in a build that cannot deliver it and is reported as available only when the build can |
| Capability notices | `mobile/__tests__/capabilityNotices.test.tsx` | 6 | The call notice says why calls cannot be placed and how to fix it, names the WebRTC frames the browser client uses, can be closed, and a call is refused in a build that cannot place one and allowed in a build that can; the push notice says why push cannot be delivered **without promising it** |
| **Subtotal — 2026-11-29 suites** | **36 files** | **419** | |
| **The suite added on 2026-12-01 (the open race):** | | | |
| Early plain message | `mobile/__tests__/earlyPlainMessage.test.ts` | 3 | The **real Signal stack** through the exact failing order: a plain message (type 1) that arrives **before** the pre-key message (type 3) fails once and **opens on the retry** — the same ciphertext, not a mock; a message whose key was already spent is **never** retried; and both sides can start a session at the same moment and still read each other |
| **The suites added on 2026-12-03 (paging, the roster frames and moderation):** | | | |
| History paging | `mobile/__tests__/historyPaging.test.tsx` | 3 | The cursor the server handed out is passed back **verbatim** (the phone must not build one — it encodes `created_at` *and* the `rowid` tie-break); the "load older" affordance is offered and asks for the older page when it is tapped; it is not offered when there is nothing older |
| Roster frames | `mobile/__tests__/rosterFrames.test.tsx` | 6 | The phone registers a handler for the roster frame; the member count follows the roster and the other conversations are untouched; the disappearing timer follows it too; an empty frame changes nothing; the conversation is dropped when the account is removed from it and when it leaves |
| Moderation | `mobile/__tests__/moderation.test.tsx` | 9 | The ban is offered to an owner and to an admin but not to a plain member; the ban route is called with the right arguments; a refused confirmation does not ban; the server's reason is shown verbatim; the ban list and the unban work; the moderator's delete button is there for a moderator and absent otherwise; `canDeleteMessage` answers for the sender, a moderator, a plain member and an already-deleted message |
| **The suite added on 2026-12-03 (the mobile OTP sign-in):** | | | |
| Phone-code sign-in | `mobile/__tests__/otpLogin.test.tsx` | 14 | The phone's OTP service asks for a code with the backend's contract and refuses an empty number before the request; a code is normalised (the whitespace a person types goes, a seven-digit number is **not** truncated into six); a code that is not six digits is refused before the request; the answer is told apart into a **session** and a **2FA challenge**, and a challenge is never handed to the session store; a 2xx answer with neither is a failure, not a session; the server's own refusal is surfaced; the screen offers the password and the phone-code mode; the code is sent and then verified; a 2FA challenge opens the same challenge sheet the password path uses; the answered challenge hands the session to the shell |
| **The suites added on 2026-12-04 (the phone's AI surface and the attach menu):** | | | |
| AI surface | `mobile/__tests__/aiSurface.test.tsx` | 31 | The AI service reads the quick replies from the **bare array** the server sends, treats an empty list as an honest answer and refuses an answer that is not a list; the **server's reason** is read when the server sends one and a legacy bare array is tolerated (`unknown` → a neutral caption, never a false claim); the caption is rendered from the **server's** reason (no messages / unreadable / no human message / your own last message) and never guessed on the client; the summary comes with all its parts; a blank translation is refused before it reaches the server; the semantic search asks for the account and the conversation; the classifier is asked with the chosen sensitivity; the topics are asked with the group's title; the components show exactly what the server sent, say when there is nothing to suggest, describe the three moderation sensitivities the way the server behaves, re-ask for another language, and hide the topic bar when there is no topic; the composer **replaces** with a whole message and **appends** a fragment; the chat screen puts a quick reply in the composer instead of sending it, replaces the half-written sentence with it, refuses the `@ai` trigger in an encrypted conversation, offers it in a readable one, and **asks again when a message arrives** so the suggestions answer it |
| Attach menu | `mobile/__tests__/attachMenu.test.tsx` | 6 | On **Android** every entry of the attach menu is reachable (the old `Alert` kept three and dropped the rest without a word); the chosen entry runs; cancelling does nothing; the "File" entry is absent when no picker is wired up and present when one is; iOS keeps the native action sheet with every entry in it |
| **The suite added on 2026-12-04 (the channel dashboard):** | | | |
| Channel analytics | `mobile/__tests__/channelAnalytics.test.tsx` | 15 | The dashboard reads the numbers from the channel route with the access token attached; a channel with no posts keeps its engagement rate **unknown** (`null`), never a rounded-down zero; an answer that is not the shape the route promises is **refused** (a string subscriber count, a string engagement rate, non-numeric hourly buckets); the server's own refusal is surfaced; the sheet shows the numbers it was given, shows a **dash** where the server had no engagement rate, lists the posts with their views and reactions, says when there are no views and when there are no posts, shows the failure **instead of** an empty dashboard, and fetches nothing while it is closed; the chat header offers the dashboard in a **channel** and does not offer it in a group |
| **The suite added on 2026-12-04 (the federation bridge status):** | | | |
| Federation status | `mobile/__tests__/federationStatus.test.tsx` | 17 | The service reads the bridge status from the federation route with the access token attached; an answer that is not the shape the route promises is **refused** (`FEDERATION_STATUS_RESPONSE_INVALID`), not read as an unconfigured bridge; the server's own refusal is surfaced; the sheet shows the **NOT CONFIGURED** badge while the bridge is off, reads a `null` as **"Not configured"** (never as a zero or an empty server), shows **"Never"** for a `null` last sync, shows the event count as it is, lists the protocols the server names, repeats the server's **note** verbatim, shows the warning, shows the failure instead of an unconfigured bridge, and fetches nothing while it is closed; the chat header offers the bridge in a **group-like** chat and not in a one-to-one conversation |
| **The suites added on 2026-12-05 (the history transfer):** | | | |
| History transfer service | `mobile/__tests__/historyTransfer.test.ts` | 65 | The cryptography against the **same fixed interop vector** the browser uses (the ephemeral X25519 agreement with the RFC 7748 clamp, the HKDF derivation, the AES-256-GCM envelope, the Ed25519 challenge signature); the wire contract of all **eleven** routes; the source and destination halves end to end with the real crypto in between — the source's signature is checked against the identity key the directory publishes, the destination refuses a status that names a **different** destination, the batch is imported and acknowledged; the export policy really filters and a body that could not be opened is **left out and counted**; the receive loop has a **deadline**; the imported chats are **marked read first**, so the local cache does not refuse the write and throw the recovered bodies away; the destination reports **which chats** it imported so the screen can reload them |
| History-transfer sheet | `mobile/__tests__/historyTransferSheet.test.tsx` | 16 | The sheet and the settings entry point: the two modes, the paste/copy affordance, the fingerprint, the progress line, the server's refusal shown verbatim, and the callback the sheet fires after a successful destination run |
| **The suite added on 2026-12-05 (the file attachments):** | | | |
| File attachments | `mobile/__tests__/fileAttachments.test.tsx` | 21 | A **cancelled** pick is a quiet no-op (nothing is uploaded) and a pick that produced no asset is one too; the system picker is asked for **one document with no cache copy** (the Android picker answers with a `content://` URI, and a cache copy of a document URI is what makes the unified `File` reader refuse it on some providers); the asset is read through the URI the picker returned; a picker that fails says why; a file that is **too big**, a file whose **type the server does not accept** and an **empty** file are refused **before** they leave the device, in the server's own words; the phone's copy of the server's limits is checked against the backend's source; the upload carries the file's name, type and size and answers an **absolute** URL; the server's own refusal is surfaced; a 2xx answer without a file is a failure; the message carries the browser's metadata and an **empty body** (an attachment has no text body to seal); the type is normalised the way the server normalises it and the extension is the fallback; a provider that names no type is read from the file system; and at the conversation level: the file is **shown and sent**, a cancelled pick **changes nothing**, and a **refused upload leaves no bubble** |
| **The suites added on 2026-12-05 (the device pass):** | | | |
| Honest failure states | `mobile/__tests__/loadFailure.test.tsx` | 13 | A request that never reached the server is a **typed** transport failure (`code = NETWORK_UNREACHABLE`, `status === undefined`) and only that code counts as one — a `5xx` or a refused request keeps its status; the body is serialized **before** the fetch, so a body that cannot be serialized is not reported as "could not reach the server"; a failed chat load **keeps** the conversations on screen and shows "Connection lost — this list may be out of date." with a **Retry**; a failed message load keeps the messages and says the history may be out of date; a successful load **clears** the failure; and the notice shows "Could not load" with a Retry for a failure that is not a transport failure |
| Capability entry points | `mobile/__tests__/capabilityEntryPoints.test.tsx` | 11 | The direct-chat header carries the **call** button and opens the call notice, which says why calls cannot be placed and how to fix it; the settings carry the **push** row and open the push notice, which says why push cannot be delivered **without promising it**; the chat-settings sheet states the push limitation next to the mute switch and the mute is still saved; a direct chat offers the call button and a group does not |
| Back navigation | `mobile/__tests__/navigationBack.test.tsx` | 6 | The settings screen renders a visible back control when the caller gives it one and renders **none** when it does not (the prop is what makes the control honest); the Android back gesture goes back **inside the app** from a nested screen and returns `false` at the root, so the platform still closes the app when the user is already at the top |
| Scroll anchoring | `mobile/__tests__/conversationScroll.test.ts` | 9 | The scroll policy is a **pure function**: the reader is "following" the newest message within 80 px of the end; an **older page was prepended** → the viewport is put back where it was, shifted by the **net** content change (so the "Load older messages" header disappearing in the same change is accounted for); the reader is following → `scrollToEnd`; the reader is reading the history → the offset is shifted by the content delta, so the message under their eyes stays exactly where it was |
| **The suites added on 2026-12-06 (the silent-message-loss wave):** | | | |
| Offline send | `mobile/__tests__/offlineSend.test.tsx` | 9 | The **real** `WebSocketService` says whether a frame left the device (it answers `false` with no socket and with a closed one, `true` with an open one); a send made while the socket is closed is **refused before the body is sealed** — nothing goes on the wire, no bubble appears, the composer keeps the text and the reason says "not sent" and "offline"; a frame that fails to leave **takes its bubble back**; a send to a conversation that is **not loaded** is refused with a reason instead of in silence; a background encryption failure **cannot overwrite** the user's own refusal and never leaks a raw JavaScript exception into the banner; a send that is never acknowledged is marked `FAILED` after ten seconds; an acknowledged message is left alone |
| Refusal banner | `mobile/__tests__/sendErrorBanner.test.tsx` | 4 | The refusal has its **own** banner (`send-error-banner`) and its own slot in the app state, so it cannot be overwritten by the encryption banner (`e2ee-error-banner`); the reason is shown and it can be dismissed |
| Bundle guard | `mobile/__tests__/libsignalBundle.test.ts` | 3 | No source file asks Metro for a **dynamic** libsignal import (a second chunk the phone cannot fetch makes the Expo Go runtime try to reload — where `DevSettings` is undefined, and the phone dies with "Cannot read property 'reload' of undefined"); the loader pulls the library in with a **synchronous** `require`; and the UTF-16 decoder is installed **before** the library is evaluated |
| **The two checks added on 2026-12-07 (the voice-note wave):** | | | |
| Voice-note MIME contract | `mobile/__tests__/voiceNoteService.test.ts` (+1) | 1 | The type the phone **records** (`audio/mp4`) is a type the **server accepts** — the check reads `backend/src/services/media.service.ts` and fails if the two drift apart. The bug this pins down was the server refusing the phone's voice notes while the browser's `audio/webm` sailed through |
| Schedule composer example | `mobile/__tests__/scheduledMessagesSheet.test.tsx` (+1) | 1 | The "Send at" example is **relative** — `exampleWhenText(now)` computes tomorrow 09:00 local, so the example the composer teaches can never be a time in the past |
| **Total** | **71 files** | **793** | |

**The suite is not vacuous.** A mutation check made `discardDeferredWrites()`
commit the held-back writes — the original defect, where the ratchet advanced
before the body was durable. **Three** checks failed, in the store and the
client suites; the mutation was reverted and the suite is green again. The
same was done for the fixes that came out of the code review: disabling the
session epoch fails **two** checks, turning `markChatRead()` into a no-op
fails **one**, and pinning the reconnect delay to a flat 1 s — the shape of
the refused-handshake defect — fails **four** — so the new checks really do
pin the behaviour down.

**Still unverified on mobile**

- **No release build.** The on-device run used **Expo Go** (SDK 57.0.9) with a
  Metro dev server, so the JavaScript bundle is unbundled and the dev overlay
  is live. A production bundle (`expo export` / EAS) was not built or
  installed.
- **Media, calls and group key provisioning were not driven on the phone.**
  The upload path, WebRTC, the group sender-key exchange and the safety-number
  sheet remain covered by the service-layer suite only. The **file attachments**
  (added 2026-12-05) are in the same category: the native document picker was
  never opened on a device — the service is covered by the suite through an
  in-memory stand-in (`mobile/test/mocks/expo-document-picker.ts`).
- **The 2026-11-29 app-gap features were not driven on the phone.** The
  on-device run predates them. The 2FA sheets, device and session management,
  blocking, profile editing, search, polls, threads, scheduled messages,
  forwarding, chat settings, link previews, voice notes, message actions
  (react/edit/delete/pin), group administration and channel creation are covered
  by the mobile Jest suite **only** — none of them was exercised on the real
  phone. See the "What was not done, and why" section of `QA_REPORT.md` §
  "App-gap audit and remediation — 2026-11-29".

---

## 📱 Mobile on-device verification (real Android phone)

**Last run: 2026-11-28 — PASS.** The app was run on a **real Android phone**
(vivo I2202, `10BCA20PL6000EG`) over adb with Expo Go SDK 57 and a Metro dev
server (`adb reverse tcp:4000` / `tcp:8081`), driven with `agent-device`.
Bob's **browser** client was the peer, so both ends of a sealed conversation
ran on different platforms and different key stores.

| Step | Result |
|------|--------|
| Login (demo quick-login as Alice) | ✅ the chat list rendered |
| Conversation (Bob Vance) | ✅ history rendered oldest → newest |
| Send ("Hello from the real device") | ✅ bubble + `✓` receipt, message in the backend |
| Receive ("Fresh reply for the real device") | ✅ rendered as **plain text** on the phone |
| Restart (force-stop + reload) | ✅ session resumed without a sign-in, the body was **still readable** |
| Chat-list preview | ✅ the sealed preview showed the decrypted body (it was empty before the fix) |
| Backend outage (`adb reverse --remove tcp:4000`) | ✅ the app **stayed signed in**, the socket kept retrying, and when the route came back the chat list was fetched again — every chat and the decrypted preview were there |
| Token renewal + restart | ✅ the rotated refresh token is stored, so the relaunch after a renewal resumes the session instead of asking for a password (before the fix: `Invalid or revoked refresh token`) |

**Ten product defects were found on the device and fixed** (details in
`QA_REPORT.md` § "Mobile on-device verification"):

1. **The app could not publish its keys at all** — `curve25519-ts` decodes a
   `utf-16le` table at module scope and Expo Go's `TextDecoder` is UTF-8-only
   → production-side polyfill (`mobile/src/services/textDecoderPolyfill.ts`).
2. **The access token was never renewed** (15 min TTL) → every call failed
   with `419`; fixed in `mobile/src/services/api.ts` (419 → one refresh → one
   retry, single-flight) and `mobile/src/services/ws.ts` (a valid token before
   every reconnect).
3. **The session was not persisted** — every launch started at the sign-in
   screen; fixed by `mobile/src/services/session.ts` (keystore, `session.v1`).
4. **A network failure signed the user out** and deleted the stored session;
   only a server *rejection* ends a session now (`isSessionGoneError`).
5. **The WebSocket reconnect backoff was in milliseconds** — it is in seconds
   now, and the counter survives an automatic reconnect.
6. **Every decrypted message was lost on restart** (a Signal message key is
   single-use and the server only holds the ciphertext) — fixed by
   `mobile/src/services/offlineStorage.ts`, a durable cache of the decrypted
   bodies in AsyncStorage, written *before* the ratchet that spends the key is
   committed.
7. **The chat list showed an empty preview for every sealed chat** — the
   preview is decrypted now with `provisionGroupKeys: false`.
8. **A launch that could not reach the backend signed the user out** — the
   resume path ended the session on *any* error; now only a server *rejection*
   does, so a phone that starts during an outage stays signed in.
9. **The app came back from an outage with an empty chat list** — the socket's
   connect handler now refetches the list and the open conversation (a
   reconnect misses the messages that arrived in between) and resolves the
   Signal device id the launch could not.
10. **The rotated refresh token was never stored** — the server revokes the
    refresh token it just replaced, so the stored session held a dead token
    and the *next* launch ended the session; the renewal now reports the
    rotated pair (`api.onSessionRenewed`) and the app rewrites the keystore.
11. **A refused WebSocket handshake was retried about once a second, forever**
    — the reconnect backoff was reset in `onopen`, as soon as the TCP
    connection was accepted, so a server that *refused* the handshake
    (`4001 Unauthorized`) restarted the delay at its shortest value on every
    attempt. The backend log during the device run showed a burst of
    `[WebSocket] CLOSED user=unauthenticated code=4001`. The backoff is now
    reset **only** on `auth:ack` (the browser's behaviour), the close code and
    reason are logged, and the socket URL is derived from the API base URL.
    **Proven on the device**: a stand-in server that refuses every handshake
    logged the gap between the attempts — 1.5 s, 2.2 s, 3.2 s, 4.2 s, 5.9 s,
    8.7 s, 11.3 s, 18.7 s, 27 s instead of the flat ~1 s of the defect.

Plus the **message history was reversed** on the phone (`res.messages.reverse()`
on a server response that is already oldest → newest).

A **code review** of the changes committed for the device run found **eight
more defects** that the device run cannot reach — each of them needs a
sign-out, a re-login or a restart to land (details in `QA_REPORT.md` § "What a
code review of the committed changes found"):

| # | Severity | Defect | Fix |
|---|----------|--------|-----|
| R1 | HIGH | A renewal that finished after a sign-out **restored the session** — the app went on using the previous account's credentials while the UI showed the new one | `ApiService` carries a **session epoch**: a renewal drops its answer when the session changed |
| R2 | HIGH | The WebSocket reconnect **could not be cancelled** — a reconnect awaiting a fresh token woke up after the sign-out and opened a live, authenticated socket nobody owns | `WebSocketService` carries a **generation counter**: `disconnect()` bumps it and a stale reconnect gives up |
| R3 | MEDIUM | The offline cache could **lose a decrypted body for good** — concurrent cold reads each replaced the cache entry, and a Signal message key is single-use | One **in-flight load per key**, so every caller shares one read and one array |
| R4 | MEDIUM | The WebSocket ended the session **without cleaning up** — the dead session stayed in the keystore, so the next launch restored a signed-in UI whose every request failed | One `endSession()` tears down the socket, the in-memory session and the keystore together |
| R5 | MEDIUM | A failed keystore write was **swallowed** — the server rotates the refresh token, so a failed write strands a revoked token | `SessionService.save()` reports whether the write succeeded |
| R6 | LOW | **Every 4xx ended the session** — a 403 ("not a member of this chat") or a 404 signed the user out *and deleted the stored refresh token* | `isSessionGoneError` counts only **401** and **419** — the statuses the backend uses for a credential rejection |
| R7 | LOW | A sign-out **never ended the session on the server** — the refresh token stayed valid until it expired | `api.logout()` is called on the way out, without a renewal |
| R8 | LOW | A sign-out **raced an in-flight decrypt** — a decrypt that was still running could write the body back after the cache was cleared | `OfflineStorageService` carries an **epoch**; `clearAll()` bumps it |

---

## 🌐 Browser Testing Progress

### Browser Agent E2E (Playwright, 73 tests)

All ten agent suites pass against the live backend and the **production client
bundle**, run serialized (`workers: 1`, `fullyParallel: false`) so one session
per user runs at a time and the assertions stay deterministic. Each browser
context is a separate *installation* and therefore a separate Signal device —
see defect 26 below.

**Last full run: 2026-12-07 — 73 passed / 0 failed / 0 flaky.** The run was
taken against the **exact bytes Azure serves** — the deployed `client/dist`
downloaded from `https://twine-app.azurewebsites.net/` — served by
`scripts/serve-production-build.mjs`, with `--retries=1` and **no retry
consumed**. It took **10.4 min**.

This is the first time the whole gate has run against the deployed artifact
rather than the Vite dev server. The two are **different programs**: the dev
server transpiles on the fly and injects an HMR client, while the deployed
bundle is the minified, hashed `vite build` output. A green run against the dev
server therefore says nothing about the artifact Azure serves.

The run is reproducible with one command, and it boots and tears down its own
stack:

```bash
npm run build                # backend/dist and client/dist
npm run test:agents:prod     # the whole gate against the production bundle
```

`scripts/run-agent-gate-prod.mjs` boots the compiled backend in **production**
mode against a **fresh** database, boots the static host over `client/dist`,
waits for the stack to answer, proves it is the production one
(`GET /api/auth/demo-users` must answer **403**, not 200 — a 200 would mean the
gate ran against the development backend and proved nothing), runs Playwright
with `PW_BASE_URL`/`PW_API_URL` pointed at it, and tears the stack down again.
The same script runs in GitHub Actions
(`.github/workflows/main_agent-e2e.yml`), so the gate is enforced on every push
and pull request rather than re-run by hand.

#### The 2026-12-07 run — what it took to get there

The first attempt failed with 23 errors, all of them
`page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:3001/`. That looked
exactly like a product regression and was not one: **the test host had died.**
Two separate causes, both in the *tooling*, not in the product:

1. **An unhandled socket reset.** The static host proxied a browser request to
   the backend; the browser hung up mid-request (`ECONNRESET`), and with no
   `error` handler on the socket Node turned that into an **uncaught
   exception** and the host exited. Every suite after that point saw
   `ERR_CONNECTION_REFUSED`. The host now handles the reset on the request, the
   response and both halves of the WebSocket, and a deliberate 12-round reset
   probe confirms it survives.
2. **The servers were children of a shell that got killed.** The first launcher
   used `Start-Process` inside a wrapper script, so the node processes inherited
   the wrapper's stdout pipe; the wrapper never exited, the harness timed it
   out and SIGTERM'd the whole tree — backend and host with it. The servers now
   are children of the gate script itself, which exits as soon as Playwright
   does.

With both fixed, all ten suites passed in one run: **73 passed, 0 failed, 0
retries consumed.**

The 2026-12-03 run (the previous full gate) was also green — 73 passed / 0
failed / 0 flaky, against a **fresh** database, with `--retries=1` and **no
retry consumed**. It re-verified the gate after the history paging, the
roster/removal frames and the group/channel moderation landed in `client/`. The
2026-12-02, 2026-12-01, 2026-11-29 (app-gap wave) and 2026-11-26 runs were also
green; the last three of them were 67/67, the 2026-12-02 run took 10.8 min, the
2026-12-01 run took 12.8 min and the 2026-11-29 run took 15.0 min.

The two extra checks (67 → 69) came with the **browser group member management**
on 2026-12-02 and live in `tests/agents/group-messaging.test.ts`: the owner
promotes, removes and adds a member against the live server, and a roster change
reaches another member's header without a reload. The four extra checks
(69 → 73) came with the **moderation** on 2026-12-03 and live in
`tests/agents/moderation.test.ts`: the owner bans a member, the banned member
loses the chat without a reload, the owner removes a message another member sent
and it is gone for everybody, and a plain member is offered no moderation button.

The 2026-12-01 runs were preceded by a full-day audit of the **send path**, because
the previous run had produced **66 passed / 1 flaky**: the stress test *"message
storm — all agents send to all"* timed out at 39.9 s on its first attempt and
passed on the retry. The cause was a **product defect**, not the harness — the
seal for a peer that had not published its pre-key bundle was parked in a queue
that nothing ever drained, so the promise never settled and the message was
**lost without a trace** (no bubble, no error, no report, and the composer's text
was already gone). The wait is now bounded (30 s, re-reading the peer's bundle
every 2 s) and always settles — with the envelope, or with a refusal the user can
act on. Four more findings were fixed in the same pass: an aborted IndexedDB
transaction never settled its promise, the composer gave up its text before the
send resolved, the session restore was chained onto a request that answers 403 in
production (so every reload looked like a sign-out), and the seed summary claimed
two accounts while creating four. See `QA_REPORT.md` §
[Browser send-path audit — 2026-12-01](#browser-send-path-audit--2026-12-01).

One test was still flaky after that pass — *"connection resilience — rapid reconnect
simulation"* failed once in three runs with an opaque `OperationError`, and the
message was never opened. The cause was a **race between two messages**: a plain
message (type 1) can reach the cipher before the pre-key message (type 3) that
establishes the session, because the socket dispatches a frame to its handler
without waiting for the handler. The open is now retried on a bounded schedule
(200/400/800/1000/1000 ms) with the wait outside the session queue, and
`ensureSession` takes its turn in that same queue (the X3DH handshake rewrites the
whole session record, so running it outside the queue lost an update). The
isolated reproduction is **39/39** with `--retries=0`
(`parallel-runner.test.ts --repeat-each=3 --retries=0`, 7.2 min), and the full
gate above is green with no retry consumed. See `QA_REPORT.md` §
[Encrypted-message open race — 2026-12-01](#encrypted-message-open-race--2026-12-01).

> **Run the agent gate against a fresh `backend/messaging.db`.** Stop the
> backend, delete the file, start it again (it re-seeds the demo users), then
> run the suite. The old file was backed up before it was replaced.

| Suite | File | Tests | Status |
|-------|------|-------|--------|
| Auth | `tests/agents/auth.test.ts` | 6 | ✅ PASS |
| Direct messaging | `tests/agents/direct-messaging.test.ts` | 5 | ✅ PASS |
| Group messaging | `tests/agents/group-messaging.test.ts` | 5 | ✅ PASS |
| E2EE messaging | `tests/agents/e2ee-messaging.test.ts` | 10 | ✅ PASS |
| E2EE incognito contexts | `tests/agents/e2ee-incognito.test.ts` | 10 | ✅ PASS |
| Presence & typing | `tests/agents/presence-typing.test.ts` | 6 | ✅ PASS |
| WebRTC calling | `tests/agents/webrtc-calling.test.ts` | 6 | ✅ PASS |
| Multi-device sync | `tests/agents/multi-device-sync.test.ts` | 6 | ✅ PASS |
| Parallel agents | `tests/agents/parallel-runner.test.ts` | 13 | ✅ PASS |

#### Product defects fixed to reach 0 failed / 0 flaky

| # | Defect | Fix |
|---|--------|-----|
| 1 | `chat:created` was never broadcast, so a newly created group did not appear in the other members' clients | Backend broadcasts `chat:created` to all members |
| 2 | `getChatMessages` returned the *oldest* page instead of the newest | Query orders/limits by newest page |
| 3 | History fetch replaced the local message list instead of merging it | Merge by id, preserving optimistic/queued messages |
| 4 | The message toolbar was unmounted while hovering another element, so it could not be clicked | Toolbar stays mounted |
| 5 | The forward modal ignored `Escape` | `Escape` closes the modal |
| 6 | `startDirectChat` matched user rows page-wide and could open the wrong chat | Scoped to the modal |
| 7 | `selectChat` waited indefinitely for a chat that never appears | Bounded to 8s with a clear error |
| 8 | Decrypting the same message twice threw (single-use message key) | Plaintext is cached in the `opened` map, making decryption idempotent |
| 9 | The client reused one one-time prekey for several messages; the server handed out the same prekey repeatedly | Server consumes one-time prekeys (`consumed_at`) and the client clears `pendingPreKey` after the prekey message |
| 10 | The client published 100 fresh prekeys on **every send** (100 curve25519 keypairs + 100 IndexedDB writes per message) | `ensureSession` publishes only the peer's bundle; publishing happens once at connect |
| 11 | `pendingPreKey` was keyed by the wrong address and never cleared, so the next send reused a spent prekey | Keyed by `remoteAddress.toString()`, cleared when the ciphertext is a prekey message |
| 12 | Concurrent sends to one peer raced on the session/prekey state | Per-address `pendingEncrypts` queue + single-flight `pendingSessions` |
| 13 | The WebSocket handshake completed before the prekey bundle was published, so a peer that sent immediately sealed to a stale key | The bundle is published *before* the handshake; readiness is exposed as `document.documentElement.dataset.wsReady` and `ws:ready` / `ws:not-ready` events |
| 14 | The chat list decrypted each chat's last message and, on failure, provisioned **full group keys** (member list + one key lookup per member + a wrap POST) for every group on every login/refresh — hundreds of requests that drained the API rate-limit bucket and made unrelated actions fail with `429 Too Many Requests` | Preview decryption opts out of group-key provisioning (`provisionGroupKeys: false`); the conversation pane still provisions. Group provisioning is single-flight per chat and member identity-key lookups are de-duplicated in-flight. A login + refresh now issues **15** API requests instead of hundreds |
| 15 | A failed send (e.g. sealing rejected) was invisible to the tests: the composer cleared, so the helper reported success | `sendMessage` waits for the message bubble and reports the app's `alert()` reason; `createGroup` reports the modal's inline API error |
| 16 | `schema.sql` did not carry the `one_time_prekeys.consumed_at` column added by the OTK fix, so the schema-consistency suite failed | Reference schema updated to match `SCHEMA_SQL` |
| 17 | `getOrCreateDirectChat` did a lookup-then-insert outside a transaction, so concurrent creates produced **9 duplicate Alice↔Bob DIRECT rows**. Each member opened a different row of what should have been one conversation, so messages were invisible to the peer | Deterministic chat id (`sha256` of the sorted user ids), lookup + insert in one `BEGIN IMMEDIATE` transaction with `INSERT OR IGNORE`, plus a startup repair (`consolidateDuplicateDirectChats`) that merges existing duplicate pairs into the busiest chat |
| 18 | The message composer was a single-line `<input>`, which silently discards line breaks — a multi-line message could not be composed at all and the `Shift+Enter` newline branch was dead code | The composer is an auto-growing `<textarea>` (`rows=1`, capped at 160px, `resize-none`); `Enter` sends and `Shift+Enter` inserts a line break. The mobile composer already used a `multiline` `TextInput` |
| 19 | `GET /api/chats` called `getChatById` once per chat (~10 queries each) and read the view counters one Redis `GET` at a time — over a thousand round trips for a 117-chat account | Set-based batched builder: one chat-metadata query, one peer query, one window-function query for the last message, one grouped query for the unread counts; the last/pinned messages are formatted in one batch with a single Redis `MGET` |
| 20 | `GET /api/chats` was unbounded — every client downloaded the whole chat list on every login and refresh | The route is paged (`limit`/`offset`, default 50, max 200) and returns `total` / `has_more`; the browser and mobile clients page through the result |
| 21 | The chat-list preview could show the **older** of two messages sent in the same second (`created_at` only has second resolution, so `ORDER BY created_at DESC LIMIT 1` returned an arbitrary row) | Both the per-chat and the batched path break the tie with `m.rowid DESC` — the insertion order — so the preview shows the message that was actually sent last |
| 22 | `ProtocolStore.getIdentityKeyPair()` generated the key pair with a check-then-act sequence, so concurrent callers each generated their own pair and the second replaced the first — the server's `safety_number` differed between two identical requests | The in-flight generation is shared, so the key pair is created once per user no matter how many callers race |
| 23 | A group message could be rendered as **"[Encrypted message — key unavailable]"** although the sender's chain *was* published. The receiver's provisioning run snapshotted the published chains when it started, so a chain published a moment later was missed; and the decrypt path's "fetch and retry" hit the single-flight guard, which handed back that same stale run | The ingest step is split out and exposed as `refreshPeerKeys` (re-reads the published chains, shared per chat). A failed group decryption provisions once and then retries with a bounded back-off, re-reading the chains each round. The sender side also waits briefly for a member's identity key to appear before giving up on sealing to it |
| 24 | Every composer input event re-announced "typing" — **including the event that empties the composer** — and the stop was only sent when the two-second idle timer expired. Clearing the composer therefore re-armed the peer's indicator for another two seconds, and for its full six-second expiry if the stop frame was lost, so the peer's "typing" badge could outlive the text | An emptied composer now announces the stop **immediately** and cancels the idle timer; only a non-empty composer announces typing. The mobile composer had the same defect (it never sent a stop at all) and now sends `is_typing: false` when the text is cleared or the message is sent |
| 25 | The in-flight open map was **split** by caller (`…:preview` vs `…:provision`), so the chat-list preview and the conversation pane opened the *same* ciphertext concurrently. Signal message keys are single-use, so the second open failed with `Message key not found. The counter was repeated` and the losing copy rendered as **"[Unable to decrypt this message]"**. This was the last flake in the full suite (the E2EE reload test, 64 passed / 1 flaky / 0 failed) | One shared in-flight map keyed by user + device + message id + payload covers **every** opener — chat-list preview, pane local cache, pane server history, realtime handler, forward picker. Group-key provisioning moved to its own single-flight map, `openMessage` never throws (a body that cannot be opened keeps its placeholder so it can be retried later), and successful plaintexts are cached in `opened`. The browser and mobile clients are at parity |
| 26 | **Every browser profile of an account shared one Signal device id** (hardcoded `1`). A second login republished device 1 with a fresh identity, withdrew the account's one-time prekey pool and overwrote the shared signed prekey, so a peer that had already handshaked derived a different X3DH root key and failed to decrypt with an opaque `OperationError` (empty message). It surfaced as the last flake in the full suite: Alice→Bob direct messages in `chat_alice_bob_101` timed out on Bob's side with 20 × `direct decrypt failed: … OperationError` | The Signal device id is now **per installation**: the server allocates it, the client recognises itself with a stable install id (`localStorage`), and key material (`signed_prekeys`, `one_time_prekeys`, the published identity) is scoped to `(user, device)` instead of `(user)`. The client publishes only genuine one-time prekeys with collision-free ids from a monotonic counter (the base prekey is no longer served as an OPK — the recipient deletes the prekey id it sees in the first prekey message, so every later handshake derived a different root key), reuses existing key material instead of regenerating 100 prekeys on every publish, and reads a peer's identity from a **non-consuming** endpoint (the bundle endpoint spent one of the peer's one-time prekeys on every identity read and drained the pool). The server marks a device as `connected` while it holds a live WebSocket, the client seals for the connected devices (falling back to the most recently seen one), and the account's devices are bounded by `MAX_DEVICES_PER_USER` with least-recently-seen eviction that never drops a live device. The browser and mobile clients are at parity |
| 27 | The safety-number path resolved the peer device by **hardcoding device `1`**, so a peer whose installations were allocated higher ids (the normal case since defect 26) was compared against the wrong identity key. The safety-number modal showed a number for a device the user was not talking to, and the verification decision was recorded against an installation that was never compared — two suites failed (`Safety numbers match on both Alice and Bob`, `E2EE Safety Number verification UI is accessible`) | The peer device is resolved before the comparison: connected installations first, otherwise the most recently seen one, read fresh from the device list (not from the 5 s cache). The safety number is computed from that device's identity key, the verification decision is recorded for that same device, and the history-transfer key uses the destination device's identity. The mobile client already addressed devices explicitly |
| 28 | The **trust record was pinned per account, not per device link**. Two installations of one account hold different identity keys, but both wrote to the same trust row, so the pins ping-ponged (`Peer identity rotated for usr_alice_001:53: 059b… -> 0542…`, then `:52: 0542… -> 059b…`). The next send then failed closed with `Identity key … does not match the pinned key … Refusing envelopes sealed under the old key` — surfacing as the generic **"Failed to encrypt message"**. libsignal makes this unavoidable from the outside: its trust callback receives only the peer's **name** (`isTrustedIdentity(remoteAddress.name, …)`), never the device id | Trust is now keyed by `(our user, our device, peer user, peer device)`. Because libsignal drops the device id on the way in, the store is handed to it as a **scoped view** (`withPeerDevice(peerDeviceId)`) at every call site that knows the remote address — session build, prekey processing, encrypt and decrypt. A pre-upgrade (user-scoped) record is still read as a *hint*, and its verification only carries over while it still describes the key at hand. The send path also skips one untrusted or unreachable device instead of aborting the whole fan-out, and still fails closed when no device remains. The browser and mobile clients are at parity |
| 29 | The **local cache let a placeholder overwrite a decrypted body**. The realtime handler and the history loader wrote whatever `content_text` a message carried, so a body that had already been opened was replaced by `"[No envelope for this device]"` or `"[Unable to decrypt this message]"` as soon as a second open failed. Signal message keys are single-use, so the body could not be recovered by opening the ciphertext again — after a reload the message stayed a placeholder forever | The cache refuses to let a placeholder replace a real body: the write keeps the known body when the incoming one is a placeholder, both for the same id and for a twin id that carries the same ciphertext. A body that *is* decrypted always wins. The browser and mobile clients are at parity (the mobile client has no IndexedDB message cache) |
| 30 | The decrypt path ran with a **fabricated device id**: `resolveDeviceId` fell back to `1` when the id could not be resolved, and the chat-open effect did not depend on the resolved id, so the history could be opened with the default id. The envelope of a sealed message is addressed to the installation's real device id, so the lookup failed with `"[No envelope for this device]"` — and, per defect 29, that placeholder could destroy the body the cache already held | There is no fallback id any more. The id the server confirmed is authoritative (`DeviceService.getResolvedDeviceId`), the decrypt path corrects a stale id before it looks up the envelope, and the chat-open effect depends on the resolved id so it re-runs once the id is known. The mobile client got the same correction |
| 31 | The seal path read the peer's device list from a **5-second cache**, so a snapshot could name a device that had just gone away while the device the recipient was actually using was missing from it. The message was then sealed for the wrong device and arrived with no envelope the recipient could open | The seal path reads the device list **fresh** (the list carries live presence) and seals for the connected devices *and* for the most recently seen one — the installation that is about to come online. The browser and mobile clients are at parity |
| 32 | The ratchet was advanced **before** the decrypted body was durable, so an interrupted decrypt lost the body permanently. libsignal spends a single-use message key by persisting the advanced ratchet (`session-cipher.js` → `storage.storeSession(...)`) and only *then* hands the plaintext back; a reload between the two writes left a ratchet that had moved past a message whose body was never stored. Every later attempt failed with `MessageCounterError: Message key not found. The counter was repeated or the key was not filled.` — this was the last 1-in-3 flake in the full suite (the E2EE reload test) | The ratchet and the body are now committed **atomically**: the store buffers the session/prekey writes, the body is persisted first, and one IndexedDB transaction (`signal_sessions` + `pre_keys` + `messages`, or `sender_keys` + `messages` for groups) makes both durable together. A failed commit discards the buffer, so the key stays unspent and the message can be opened again. Encrypt and decrypt are also serialised per peer device, because one session record holds both chains. The browser and mobile clients are at parity |
| 33 | **A message could be lost without a trace.** The seal for a peer that had not published its pre-key bundle was parked in a queue that nothing ever drained, so the promise never settled and the send path never learned that the seal had not happened. The server *had* received the message — the client had simply never sent it, and never said so | The wait is now **bounded**: 30 s, re-reading the peer's bundle every 2 s, and it always settles — with the envelope, or with a refusal the user can act on (*"The recipient has not published encryption keys yet — message not sent"*) |
| 34 | **An aborted IndexedDB transaction fired neither `complete` nor `error`**, so the promise around it never settled. All 16 transactions in the offline cache had the hole | Every transaction now settles on all three outcomes — `complete` (resolve), `error` (reject), `abort` (reject). The send path also treats a local-cache failure as what it is and sends the message anyway |
| 35 | **The composer emptied itself before the send had resolved**, so a refused send (moderation, a failed seal) took the text with it | The send path returns whether the message was handed over (`Promise<boolean>`); the composer keeps the text when it was not, so a failed message can be retried. The voice-note and attachment paths await the same result |
| 36 | **The session restore was chained onto the demo-directory request.** In production `GET /auth/demo-users` answers 403, so every reload skipped the signed-in path, burned the rotating refresh token and landed on the sign-in modal with a valid session. The silent token refresh had the same flaw: a network blip was treated like a rejected credential | The demo directory is fetched independently, and a **server rejection** (an HTTP status) is told apart from a **transport failure** (no status): a rejection ends the session, a transport failure keeps it and shows a *"Connection lost"* screen with a **Retry** button. The token refresh reports one of four outcomes — `refreshed`, `rejected`, `unreachable`, `no-token` |
| 37 | **The seed summary contradicted the database** — `Seeding complete: 2 accounts ready (Alice & Bob)` while four accounts were created | The summary names the accounts it created, and `scripts/verify-production-seed.mjs` fails if the log does not mention Alice, Bob, Charlie and Diana (mutation-checked) |
| 38 | **A plain message could reach the cipher before the pre-key message that establishes the session.** A Signal session is created by a *pre-key message* (type 3); a plain message (type 1) can only be opened afterwards. The two travel as separate frames, and neither client opens them in a guaranteed order — the socket hands a frame to its handler without waiting, and the identity lookup in front of the open is asynchronous. The cipher then reports an opaque error (`OperationError` in the browser, a padding error on the phone) for a message that opens perfectly well once the session exists | The open is now **retried while the failure says "not yet"** (`openWithRetry`, in both clients): a bounded schedule (200/400/800/1000/1000 ms) with the wait **outside** the session queue, so the pre-key message waiting behind it is still processed. A spent message key is never retried |
| 39 | **The X3DH handshake wrote the whole session record outside the queue that serialises the ratchet operations**, so a handshake and a ratchet operation for the same peer link could write the same record and one of the two writes was lost — a lost update, not a protocol bug | `ensureSession` now takes its turn in the same per-peer queue as the ratchet operations, in the browser and on the phone |
| 40 | **The mobile suite had a date-dependent test** — `scheduledService.test.ts` named `2026-12-01T09:00:00`, and the service refuses a time in the past, so the test began failing on that very day | The timestamp is relative now, so it cannot expire. A red suite with no product defect behind it is exactly what hides the next real one |

**Chat-list performance** — live development database, 142 chats for Alice:

| | Before | After |
|---|---|---|
| Whole-list load | 160 ms, 1 request, 120 KB | **18–26 ms**, 3 requests, 148 KB |
| SQL round trips | ~1,170 (10 per chat) | 8 per page |
| Redis round trips | 234 sequential `GET`s | 1 `MGET` per page |

The account had **21 % more chats** than when the baseline was taken, so this is a
~6× improvement rather than a wash. The batched builder was verified against the
per-chat path: all 374 chats across the four demo accounts are byte-identical,
and paging with `limit` ∈ {1, 7, 50, 200, 1000} returns the same chats in the
same order as the unpaged list.

#### Test-harness hardening (no assertions weakened)

- `sendMessage` serialises typing per agent: a page has one composer, so two
  concurrent `fill()` + `Enter()` pairs interleaved and the app sent the two texts
  concatenated as one message (the first was never sent). The storm test now
  queues typing per agent while the four agents still send concurrently.
- The bubble assertion is now exact — the rendered message body must equal the
  sent text after the renderer's normalisation — so a merged bubble can no longer
  pass as a successful send. A `data-testid="message-text"` hook separates the
  body from the bubble chrome. The normalisation is line-aware, so a multi-line
  message is compared line by line instead of being flattened.
- The harness captures each page's console output and attaches the `[E2EE]` lines
  to a `waitForMessage` timeout, so an E2EE failure reports the libsignal error
  behind it instead of a bare timeout. Diagnostics only — no assertion was
  relaxed.
- Context teardown is **bounded** (`TestAgent.close()`, 10 s deadline). A wedged
  renderer makes `context.close()` wait forever, and with a single worker that
  one stalled context blocks the rest of the run — observed once as a
  **32-minute stall inside a 90-second test**. The close is now raced against a
  deadline, so a browser that stops responding is reported instead of hanging
  the suite.

#### The 2026-12-08 run — the current code, CI, and the live deployment

Three things were verified on 2026-12-08, in this order.

**1. The current code, against a production build.** The working tree was
built (`npm --prefix client run build`, `npm --prefix backend run build`) and
the whole gate was run against that production bundle with the same one
command CI uses:

```bash
node scripts/run-agent-gate-prod.mjs --project chromium --retries 1
```

**73 passed / 0 failed / 0 flaky, 15.3 min, exit 0** — no retry consumed. An
earlier attempt of the same command hung at test 70/73 after 69 passes with
zero failures; that was a **harness** stall (the output was piped through
`Tee-Object` and the pipeline never closed), not a product failure — the same
suite passes in isolation, and the direct-to-file run is green.

**2. The same gate on a clean CI runner.** GitHub Actions run `47865703167`
("Playwright agent gate (production bundle)", commit `ab18b71`) finished with
**14/14 steps green** in **11 min 28 s**, and the job log records
`production mode confirmed: demo-users -> 403` and `73 passed (10.3m)`.

**3. The live deployment, driven in a real browser.** The deployed app at
`https://twine-app.azurewebsites.net/` was signed into as `alice` and walked
through: the chat list renders, a Bob Vance conversation opens with its
**E2EE message decrypted**, the reaction pills (👍 ❤️ 🔥) render, the
Reply-in-thread / Forward / Translate / Pin actions are present, the AI reply
pills appear, the **"Verify Safety Number & QR Code"** modal renders its
twelve five-digit groups, **Settings → Security** reports 2FA as *"Not
enabled"* with Enable / Disable / Regenerate Backup Codes, and the Phone OTP
form renders. The write path was verified **end to end on Azure**: a message
typed in the real browser was sent, the composer cleared, `wsReady` was
`"true"` with no error banner, and `GET /api/chats/<id>/messages` showed the
same body persisted server-side (`msg_fe852fe7de984050`).

#### The refresh-token rotation — a live defect found while testing the UI

The live write-path check is what surfaced this: the browser had signed
itself out while its session row was still alive and unrevoked.

- **`AuthService.refreshAccessToken` is a non-atomic SELECT-then-UPDATE.** It
  finds the session with `SELECT … WHERE refresh_token_hash = ?` and then
  writes with `UPDATE … WHERE id = ? AND user_id = ? AND is_revoked = 0`,
  **without checking `result.changes`**. Two refreshes that present the same
  token are therefore both accepted: one answers **200** with the new pair,
  the other answers **401**, and the loser can never recover because its token
  has been rotated away. Reproduced against the live Azure deployment in
  **7 of 8** iterations and **8 of 8** on a second run.
- **The client's guard is per tab, but the token is shared.**
  `ApiService.refreshPromise` is a module-level static, so it de-duplicates
  inside one tab — and the token itself lives in **`localStorage`**, which
  every tab of the origin shares. Opening a second tab structurally creates
  the race. It was reproduced in the live UI: the first tab's next refresh
  answered 401, and the rejection path (`setToken(null, null)`) wiped the
  **shared** `localStorage`, so the other tab's credentials died with it.
- **A rejected refresh leaves a zombie UI.** The client dispatches
  `auth:unauthorized`, and **nothing in `client/src` listens for it** — so the
  chat list stays on screen with no credentials at all and a dead WebSocket
  (`wsReady: "false"`). The user sees a signed-in app that cannot send.
- **The acknowledged write was not in the database.** For the two browser
  sessions the live `user_sessions` rows still held an **older** token hash
  than the one the server had just issued and acknowledged. That is *not*
  explained by the race alone: sequential rotations are durable **6/6**, the
  winner's write under a concurrent pair is durable **8/8** (both checked by
  downloading the live database and comparing the stored hash with the
  acknowledged one), and 8 × (rotate + 40 concurrent authenticated requests)
  produced **zero** failures. The remaining suspect is the **storage
  configuration** — SQLite in WAL mode on an **Azure Files SMB mount** with a
  three-byte `-shm` index — not the rotation logic itself.

**This is recorded, not fixed**: the task was to test the UI, and the
application source was out of scope for that session. The mitigations, in
order of value, are in `docs/AZURE_DEPLOYMENT.md` § 7 — an atomic single
statement rotation (`UPDATE … WHERE refresh_token_hash = ?` plus a
`result.changes` check), a real `auth:unauthorized` listener, per-tab token
isolation or a `BroadcastChannel` lock around the refresh, and moving the
database off the SMB mount.

### Manual Browser Tests Completed
| Feature | Status | Notes |
|---------|--------|-------|
| Phone OTP Login | ✅ PASS | Used webhook (devCode: 246521) |
| Direct Messaging | ✅ PASS | Sent "Hello Alice from browser test!" |
| New Conversation | ✅ PASS | Created E2EE chat with Alice Walker |
| Media Upload | ✅ PASS | Uploaded test-image.png → 📷 Photo |
| Chat Navigation | ✅ PASS | All/Direct/Groups/Channels tabs |
| Group Creation | ✅ PASS | Created group with Alice + Bob |

### E2EE Browser Test - Detailed Findings (Blocked)

**Blockers Identified:**
1. **Session Sharing Between Tabs** - Both tabs share localStorage/session; can't maintain Alice & Bob simultaneously
2. **Persistent Modal Dialogs** - Full-screen overlays (`div.fixed.inset-0.z-50`) block all clicks, reappear after removal
3. **Chat Navigation Broken** - `/chat/bob` shows "Twine Vault (Saved Notes)"; new DM button doesn't open user picker
4. **No E2EE UI Access** - Safety number verification, E2EE toggle only visible when Alice/Bob chat actually opens

**What Was Observed (When Chat Worked Briefly):**
- Chat header showed: "Verify Safety Number & QR Code" button
- "More options (Search, Block, Clear, E2EE)" menu with E2EE listed
- "Disappearing Messages Timer" button
- Chat heading: "Alice Walker" (not "Twine Vault")

**Required for Proper E2EE Testing:**
1. Two separate browser contexts (incognito/private mode)
2. Modal dialog handling/fix in app
3. Working chat navigation between demo users

**Demo Users (from AGENTS.md):**
- Alice/Bob/Charlie/Diana - password: `password123`

### Subagents Completed (Browser Automation)
| Subagent | Task | Session ID | Status |
|----------|------|------------|--------|
| Push Notifications | Test Web Push permission, service worker, subscription, delivery | `ses_e1b159206ffeOFcSHLAhyJb34f` | ❌ **FAILED** - HTTP 429 Too Many Requests |
| E2EE | Test E2EE toggle, safety numbers, encrypted send/receive, forward re-encryption | `ses_e1b157a21ffeiSTVkCWslBpVFD` | ❌ **BLOCKED** - Session sharing, modal dialogs, navigation issues |

---

## 🗂️ History paging and the roster/removal frames — 2026-12-03

Two gaps that the docs had recorded as "honest gaps" turned out to be closable
without any external dependency. Both are closed.

| Suite | Checks | Covers |
|-------|--------|--------|
| `backend/src/test/message_paging.test.ts` | 19 | The page shape (`{ messages, has_more, next_cursor }`); a walk over a chat whose messages share one second — **every message reached exactly once, none repeated, none skipped** (the cursor carries `created_at` *and* the `rowid` tie-break); a cursor that cannot be read is refused with a **400** rather than a silent fallback to the newest page; the legacy `before` parameter still works; a non-member is still refused |
| `backend/src/test/chat_removed_frame.test.ts` | 20 | Removing a member sends `chat:removed` to **that** member with the reason; the roster frame does **not** reach them (that is why the new frame exists); the remaining members still get their roster frame; leaving sends the same frame with the reason `left`; a refused removal sends nothing; the removed member is locked out of the history and the member list |
| `client/tests/historyPaging.test.tsx` | 4 | The cursor travels encoded and **untouched** (the browser must not build one); the affordance is there only when there is something older; two taps in the same tick fetch **one** page, not two |
| `client/tests/chatFrames.test.ts` | 7 | The roster frame updates the member count and the disappearing timer and leaves the other conversations alone; an empty roster frame changes nothing; the removal frame drops the conversation and clears the open one |
| `mobile/__tests__/historyPaging.test.tsx` | 3 | The same cursor contract on the phone |
| `mobile/__tests__/rosterFrames.test.tsx` | 6 | The phone registers a handler for the roster frame; the member count follows the roster; the timer follows it too; an empty frame changes nothing; the conversation is dropped on `removed` and on `left` |

**Gates:** backend **239/239** across the twelve suites of the default chain (263
with OTP) · mobile **537/537** across 55 suites · client vitest **31/31** across
7 files · the route-contract guard **12/12** · the Playwright agent gate
**69/69 — 0 failed, 0 flaky** against a fresh database (12.3 min, `--retries=1`,
no retry consumed) · all three typechecks and the backend build exit 0.

**The browser gate was re-run because `client/` changed.** The paging work adds a
fetch to the browser's message path and the removal frame changes what the
realtime layer does with a conversation it no longer has access to — both are
in the paths the agent suite exercises.

Full detail: `QA_REPORT.md` §
[History paging and the roster/removal frames — 2026-12-03](#history-paging-and-the-rosterremoval-frames--2026-12-03).

---

## 🛡️ Group and channel moderation — 2026-12-03

The backend could already ban a member and let an owner or an admin remove
somebody else's message; **neither client offered either**. The "ban" was also
not a ban: it was a removal anybody could undo with "add people" five seconds
later.

| Suite | Checks | Covers |
|-------|--------|--------|
| `backend/src/test/chat_moderation.test.ts` | 50 | The ban is recorded and the member is out of the chat; the banned account is told with `chat:removed` and the reason; the ban list is owner/admin-only; "add people" refuses a banned user with the server's own words; the owner cannot be banned; an admin cannot ban another admin; nobody can ban themselves; a person is not banned twice; lifting a ban does not add the person back; the moderator's delete goes through over the real WebSocket and a plain member's is refused with an error frame |
| `client/tests/moderation.test.tsx` | 7 | The ban is offered to an owner and to an admin but not to a plain member; the ban route is called with the right arguments; a refused confirmation does not ban; the server's reason is shown verbatim; the ban list and the unban work; the moderator's delete button is there for a moderator and absent otherwise |
| `mobile/__tests__/moderation.test.tsx` | 9 | The same rules on the phone, plus `canDeleteMessage` for the sender, a moderator, a plain member and an already-deleted message |
| `tests/agents/moderation.test.ts` | 4 | The owner bans a member and the banned member loses the chat without a reload; a banned member cannot be added back until the ban is lifted and can be added afterwards; the owner removes a message another member sent and it is gone for everybody; a plain member is offered no moderation button |

**Gates:** backend **289/289** across the thirteen suites of the default chain (313
with OTP) · mobile **546/546** across 56 suites · client vitest **38/38** across
8 files · the route-contract guard **12/12** · the Playwright agent gate
**73/73 — 0 failed, 0 flaky** against a fresh database (`--retries=1`, no retry
consumed) · all three typechecks and the backend build exit 0.

*Those are that wave's figures. The current counts are backend **385/385** (409
with OTP), mobile **628/628** across 61 suites and the route-contract guard
**17/17** — see the AI-surface wave below.*

**The browser gate was re-run because `client/` changed.** The moderation work
touches the member modal, the message toolbar and the realtime layer, all of
which the agent suite drives.

Full detail: `QA_REPORT.md` §
[Group and channel moderation — 2026-12-03](#group-and-channel-moderation--2026-12-03).

---

## 📱 Mobile OTP sign-in and the route-contract guard — 2026-12-03

The phone could not sign in with a phone code at all, and the guard that
checks the clients' routes against the backend's could not read most of the
phone's endpoints.

| Suite | Checks | Covers |
|-------|--------|--------|
| `mobile/__tests__/otpLogin.test.tsx` | 14 | The phone's OTP service asks for a code with the backend's contract and refuses an empty number before the request; a code is normalised (the whitespace a person types goes, a seven-digit number is **not** truncated into six); a code that is not six digits is refused before the request; the answer is told apart into a **session** and a **2FA challenge**, and a challenge is never handed to the session store; a 2xx answer with neither is a failure, not a session; the server's own refusal is surfaced; the screen offers the password and the phone-code mode; the code is sent and then verified; a 2FA challenge opens the same challenge sheet the password path uses; the answered challenge hands the session to the shell |
| `backend/src/test/route_contract.test.ts` (three new checks) | 3 | A path held in a **local constant** resolves and both spellings of a top-level ternary are checked; a path held in a **mutable** variable is deliberately not resolved; a name is not answered from **another scope** |

**Gates:** backend **294/294** across the thirteen suites of the default chain (318
with OTP) · mobile **560/560** across 57 suites · client vitest **38/38** across
8 files · the route-contract guard **17/17** (browser **84** endpoints scanned, the
phone's seam **22**, the phone's feature services **64**) · `npm --prefix backend
run build` exit 0 · `npx tsc --noEmit -p mobile` exit 0.

**The browser gate was not re-run, because no file under `client/` changed.** The
wave touches the phone and the backend's test helper; the last green Playwright
run is the moderation wave's **73/73**. The guard itself now checks **four more**
browser endpoints than before (the two paths that were held in a constant), so
the browser is covered more, not less.
**The OTP contract was checked against the real backend**, not only against the
fake one: a live server on port 4455 (a temporary database) answered
`{ phoneNumber, expiresInSeconds: 300, resendAfterSeconds: 30, devCode }` for
`POST /auth/request-otp`, a session for a correct `POST /auth/verify-otp`, and
`400 { error: 'Invalid or expired OTP' }` for a wrong code.

Full detail: `QA_REPORT.md` §
[Mobile OTP sign-in and the route-contract guard — 2026-12-03](#mobile-otp-sign-in-and-the-route-contract-guard--2026-12-03).

---

## 🤖 Mobile AI surface and an AI that stops over-claiming — 2026-12-04

The phone had **no AI surface at all**, the browser's quick-reply reader never
found the server's answer, the browser's group topics were a hard-coded list of
hashtags, and the backend's AI invented a summary, key points and topics for
conversations it could not read.

| Suite | Checks | Covers |
|-------|--------|--------|
| `backend/src/test/ai_contract.test.ts` (new suite, wired into the default chain as `test:ai`) | 89 | The smart-replies route answers 200 for an encrypted chat and **no** replies for it; the summarize route answers 200 with an **honest** summary and **empty** key points and action items; the suggest-topics route answers 200 with **no** topics; a non-member gets a 403 for all three; the classifier's three levels (LOW = phishing lures only, MEDIUM = + toxic language as a warning, STRICT = toxicity as a delete and every link flagged); "a won game is not a phishing lure"; and the **system-notice rules** — a group whose only readable message is its creation greeting gets no topics, no key points and no quick replies, and the greeting is not counted as a discussion |
| `mobile/__tests__/aiSurface.test.tsx` | 30 | The AI service contract, the six AI components, the composer's insert semantics (replace / append) and the chat screen's wiring — including that the quick replies are **fetched again when a message arrives** |
| `mobile/__tests__/attachMenu.test.tsx` | 6 | Every entry of the Android attach menu is reachable (the old `Alert` kept three), the chosen entry runs, cancelling does nothing, the file entry appears only with a picker, and iOS keeps the native action sheet |

**Gates:** backend **383/383** across the fourteen suites of the default chain (407
with OTP) — *that wave's figure; the current count is 385/385 (409 with OTP), see
[The dashboard showed a ciphertext blob](#the-dashboard-showed-a-ciphertext-blob--2026-12-04)*
· mobile **596/596** across 59 suites · client vitest **38/38** across
8 files · `npm --prefix backend run build` exit 0 · `npx tsc --noEmit -p mobile`
exit 0 · `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17**.

**The browser gate was re-run, because `client/` changed** — the smart-reply
reader, the group-topic default, the moderation labels, the AI bar's honest
empty reason and the new group typing indicator are all in the browser. The
**first** run of that gate was **red** (3 failures): the server's suggested topics
came from the group-creation greeting, so the browser's header rendered `#E2ee`
next to the group title "E2EE Test Group" and the locator `header >> text=E2EE`
matched two elements. The **fix** is in the product, not in the test: a system
notice is not a conversation, so the AI no longer derives topics, key points or
quick replies from it. The gate also exposed that the browser showed a typing
indicator for a **direct** chat only — a group showed nothing, while the phone
showed the names. Both are fixed; the typing locator now points at the
indicator itself rather than at any header text containing "typing", so the
check is stricter than it was.

The re-run is green: **73 passed / 0 failed / 0 flaky** (16.5 min, `--retries=1`,
no retry consumed) against a **fresh** database.

Full detail: `QA_REPORT.md` §
[Mobile AI surface and an AI that stops over-claiming — 2026-12-04](#mobile-ai-surface-and-an-ai-that-stops-over-claiming--2026-12-04).

---

## 📡 The phone gets the channel dashboard — 2026-12-04

The backend computed a channel's real numbers (subscribers, views, reactions,
posts, an hourly histogram) and the browser showed them. The phone had **no
dashboard at all** — the numbers existed, the route existed, and the phone could
not reach them.

| Suite | Checks | Covers |
|-------|--------|--------|
| `mobile/__tests__/channelAnalytics.test.tsx` | 15 | The service reads the numbers from the channel route with the token attached; a channel with no posts keeps its engagement rate **unknown**; an answer that is not the shape the route promises is **refused**; the server's refusal is surfaced; the sheet shows the numbers, a **dash** where the server had no rate, the posts with their views and reactions, "no views", "no posts" and the failure instead of an empty dashboard; it fetches nothing while closed; the header offers it in a **channel** and not in a group |

**Gates:** mobile **611/611** across 60 suites · `npx tsc --noEmit -p mobile`
exit 0 · the route-contract guard **17/17** (the phone's feature services grew to
**71** scanned endpoints).

**The backend, the browser and the Playwright agent gate were not re-run** —
no file under `backend/src` or `client/` changed in this wave. The last green
Playwright run is the AI wave's **73/73**. The guard was re-run because the
phone's new service is one of the endpoints it scans.

**The dashboard was not driven on the real phone** — the device was not
connected for this wave, so the sheet is covered by the suite only.

Full detail: `QA_REPORT.md` §
[The phone gets the channel dashboard — 2026-12-04](#the-phone-gets-the-channel-dashboard--2026-12-04).

---

## 🌐 The phone gets the federation bridge status — 2026-12-04

The backend reports the state of the bridge honestly: there is **no** Matrix
homeserver configured, no XMPP gateway is reachable and no event has ever been
relayed. The browser showed that answer; the phone had **no federation surface
at all**, so the honest answer was only visible on the desktop.

| Suite | Checks | Covers |
|-------|--------|--------|
| `mobile/__tests__/federationStatus.test.tsx` | 17 | The service reads the bridge status from the federation route with the access token attached; an answer that is not the shape the route promises is **refused** (`FEDERATION_STATUS_RESPONSE_INVALID`), not read as an unconfigured bridge; the server's own refusal is surfaced; the sheet shows the **NOT CONFIGURED** badge while the bridge is off, reads a `null` as **"Not configured"** (never as a zero or an empty server), shows **"Never"** for a `null` last sync, shows the event count as it is, lists the protocols the server names, repeats the server's **note** verbatim, shows the warning, shows the failure instead of an unconfigured bridge, and fetches nothing while it is closed; the chat header offers the bridge in a **group-like** chat and not in a one-to-one conversation |

**Gates:** mobile **628/628** across 61 suites · `npx tsc --noEmit -p mobile`
exit 0 · the route-contract guard **17/17** (the phone's feature services grew to
**72** scanned endpoints).

**The backend, the browser and the Playwright agent gate were not re-run** —
no file under `backend/src` or `client/` changed in this wave. The last green
Playwright run is the AI wave's **73/73**. The guard was re-run because the
phone's new service is one of the endpoints it scans.

**The sheet was driven on the real phone** (a vivo I2202, Expo Go SDK 57): the
bridge button was tapped in a group and the sheet rendered the badge, the
server's note, the three "Not configured" fields, "0 events", "Never" and the
planned protocols — exactly what the suite asserts.

Full detail: `QA_REPORT.md` §
[The phone gets the federation bridge status — 2026-12-04](#the-phone-gets-the-federation-bridge-status--2026-12-04).

---

## 📦 History transfer between devices — 2026-12-05

The backend had eight `history-transfer` routes and the browser had a modal, but
the flow **could not work**: the server threw the batch envelope away, the
server generated the source's ephemeral key pair (so the source held no private
half), the browser signed the challenge with ECDSA P-256 while the server
verified Ed25519, and the browser fed an Ed25519 identity private key into an
X25519 ECDH, which WebCrypto refuses outright. The phone did not implement the
feature at all, and the "export" policy was a set of placeholders.

| Suite | Checks | Covers |
|-------|--------|--------|
| `backend/src/test/history_transfer.test.ts` (new suite, wired into the default chain as `test:history-transfer`) | 64 | The challenge is issued by the server and the source signs it; the source's signature is stored (64 bytes) and read back; the destination's approval is checked against the source's ephemeral key and the challenge; the **envelope is kept** and comes back byte for byte; the source cannot read a batch (`TRANSFER_013`), the destination cannot send one (`TRANSFER_009`), the source cannot acknowledge one (`TRANSFER_010`); a closed transfer **refuses another batch** (`TRANSFER_006`) — the late batch did not reopen the acknowledged one and was not stored; the completion is idempotent for both participants; the authorization stays `approved` while the **session** reports `completed` |
| `client/tests/historyTransferCrypto.test.ts` | 21 | The ephemeral key agreement, the HKDF derivation, the AES-256-GCM envelope (`IV ‖ ciphertext ‖ tag`, AAD `transferId:batchSeq`), the tamper checks, the Ed25519 signature — pinned to a **fixed interop vector** so the browser and the phone are known to agree |
| `client/tests/historyTransferFlow.test.ts` | 17 | The source half and the destination half against a stand-in server: the code that is published, the private half that never leaves the device, the policy that really filters, a body that could not be opened is **left out and counted**, the import that lands in the local cache, the acknowledgement and the completion |
| `mobile/__tests__/historyTransfer.test.ts` | 65 | The same cryptography **against the same fixed vector**, the wire contract of all eleven routes, the source and destination halves end to end with the real crypto in between, the export policy and the placeholder skipping, the import and the acknowledgement, the **read mark before the write** (otherwise the local cache refuses the write and the recovered bodies are dropped), and the list of imported chats the screen reloads |
| `mobile/__tests__/historyTransferSheet.test.tsx` | 16 | The sheet and the settings entry point: the two modes, the paste/copy affordance, the fingerprint, the progress line, the server's refusal shown verbatim, and the callback after a successful destination run |

**Gates:** backend **449/449** across the fifteen suites of the default chain (473
with OTP) · mobile **709/709** across 63 suites · client vitest **76/76** across
10 files · `npm --prefix backend run build` exit 0 · `npx tsc --noEmit -p mobile`
exit 0 · `npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17**
(browser **87** endpoints scanned, the phone's seam **22**, the phone's feature
services **83**).
*(Those were that wave's figures; the current gates are backend **782/782** across
20 suites (806 with OTP), mobile **793/793** across 71 suites, client vitest
**100/100** across 12 files and the route-contract guard **17/17** — see
"Every request body is described once" below.)*

**The browser gate was re-run, because `client/` changed** — the transfer block
in `client/src/services/e2ee.ts`, the rewritten modal, the new crypto module and
the dead helpers in `signalClient.ts` are all in the browser. The run is green:
**73 passed / 0 failed / 0 flaky** (11.8 min, `--retries=1`, no retry consumed)
against a **fresh** `backend/messaging.db`.

**A live end-to-end run, not only the suites.** A temporary probe drove the
**browser's own crypto module** against the **running backend** — the join the
unit suites cannot make, because the backend suite drives the server's half and
the browser suites drive the client against a stand-in. It registered two real
devices with real libsignal Ed25519 identity keys, published their pre-key
bundles and ran the whole protocol: **27 checks, all green**, including "the
source's signature holds against the published identity key", "the two ends
agree on the transfer key", "the envelope came back unchanged" and "the source
cannot read a batch". The probe was deleted before the commit.

Full detail: `QA_REPORT.md` §
[History transfer between devices — 2026-12-05](#history-transfer-between-devices--2026-12-05).

---

## 📱 Driven on a real phone — 2026-12-05

The phone's half of the history transfer was driven on a **real Android device** —
the second one, a **V2146** (`adb -s 1378543485000NN`), with **Expo Go SDK 57**
and the backend and Metro reversed over adb (`adb reverse tcp:4000` / `tcp:8081`).
It was signed in as **Alice** and registered as **Alice device 56**, and both
device identities were published so the directory could serve the source's key for
the local verification.

| Transfer | Source → destination | What it proved |
|---|---|---|
| `e9242261-3624-4738-a774-bcadbdfe1786` | the **phone** → the script's Bob | The phone's own source half: it published the code, signed the server's challenge with its Ed25519 identity key, sealed **35 messages in one batch** and reported `completed — batch 1 of 1`, `35 messages transferred`, `109 messages could not be opened on this device and were left out` |
| `00527b40-bd5f-4d2e-8eb2-7491ac153752` | the script's Alice → the **phone** (Bob device 45) | The phone's destination half against another account: it authorized the transfer, the batch was `acknowledged` (1 message, 328 bytes) and the session reported `completed` |
| `63feda76-9c26-4783-ad27-a0f0f27147f1` | the script's Alice (device 55) → the **phone** (Alice device 56, same account) | The **visibility** of a recovered body — the same account on two installations is the only case where the server already has the chat rows for the destination account, so the cached body can replace the placeholder |

**The recovered body was visible on the device.** After the same-account run and an
**app restart**, the chat-list row read `Diana Prince, 8:51 AM, TRANSFERRED BODY —
recovered on this device by the history transfer (same-account run), 1, ✓✓`, and
opening `dm_e7663e34fbcdf4ef7f18828f` showed the bubble itself. The server row
`msg_e371cc6ed42a4207` is **ciphertext only** (`content_text` is empty), so the
body came from the **local cache**.

**Three product defects the device run found and closed:**

1. **"Bundle Splitting — Metro disconnected" crash.** The phone's crypto module
   reached libsignal through an **async** `import()`, which Metro splits into a
   second chunk. It now uses a **synchronous** `require` inside `getSignalCrypto()`,
   after `await loadLibsignal()`.
2. **The imported body was written and then silently dropped.** The local cache
   refuses a write to a chat read before the last sign-out, so
   `importHistoryMessages` now calls `markChatRead` for every imported chat first.
3. **The imported body was invisible even when it was cached.** The chat list and an
   open conversation are server-driven, so `HistoryTransferSummary` now carries
   `importedChatIds`, the sheet takes an optional `onImported`, and the settings
   screen reloads the list and the open conversation.

**Two things about the device that are not defects:** the **settings screen has no
back control** (the Android back gesture leaves the app), and Android `fill` of a
long JSON string can **fail its verification while the text still reaches the
field** — the destination never starts by itself, so the approval can only have
come from an explicit press of "Receive the history".

Full detail: `QA_REPORT.md` §
[Driven on a real phone](#driven-on-a-real-phone--2026-12-05).

---

## 📎 File attachments on the phone — 2026-12-05

The capability matrix called the phone's file attachments **absent** and the send path said so out
loud: *"File attachments are unavailable: expo-document-picker is not installed"*. The attach menu
did not even offer the entry. The phone now picks a document with the **system picker**, uploads it
and sends a `FILE` message — the same message the browser sends.

| Suite | Checks | Covers |
|-------|--------|--------|
| `mobile/__tests__/fileAttachments.test.tsx` (new suite) | 21 | A **cancelled** pick is a quiet no-op (nothing is uploaded) and a pick that produced no asset is one too; the system picker is asked for **one document with no cache copy** (the Android picker answers with a `content://` URI, and a cache copy of a document URI is what makes the unified `File` reader refuse it on some providers); the asset is read through the URI the picker returned; a picker that fails says why; a file that is **too big**, a file whose **type the server does not accept** and an **empty** file are refused **before** they leave the device, in the server's own words; the phone's copy of the server's limits is checked against the backend's source; the upload carries the file's name, type and size and answers an **absolute** URL; the server's own refusal is surfaced; a 2xx answer without a file is a failure; the message carries the browser's metadata and an **empty body** (an attachment has no text body to seal); the type is normalised the way the server normalises it and the extension is the fallback; a provider that names no type is read from the file system; and at the conversation level: the file is **shown and sent**, a cancelled pick **changes nothing**, and a **refused upload leaves no bubble** |

**Gates:** mobile **727/727** across 64 suites (was 709/63) · `npx tsc --noEmit -p mobile` exit 0 ·
the route-contract guard **17/17** (the phone's feature services grew from **83** to **84** scanned
endpoints — the new `/media/upload` call). The backend and the browser were **not** re-run: no file
under `backend/src` or `client/` changed. The Playwright agent gate was **not** re-run for the same
reason — its last green run is the history-transfer wave's **73/73**.
*(Those were that wave's figures; the current gates are backend **782/782** across 20 suites
(806 with OTP), mobile **793/793** across 71 suites, client vitest **100/100** across 12 files and the
route-contract guard **17/17** — see "Every request body is described once" below.)*

**Jest's discovery was fixed on the way.** The suite's `testMatch` was anchored at `<rootDir>`, and
Jest expands it with the checkout's own path — under a dot-directory (`~/.local/share/…`) the
expansion asks for a literal backslash before the dot and matches **nothing** ("No tests found").
`mobile/jest.config.js` now matches `**/__tests__/**/*.test.ts?(x)`, which is location-independent.

**Driven on the phone (2026-12-05, a vivo I2202, `adb -s 10BCA20PL6000EG`, Expo Go SDK 57).** The
native picker dialog was opened and a real `content://` document was picked, uploaded and sent: the
bubble read `📄 attachment-smoke-test.txt, 187 B` and the backend row carried `type = FILE`, a
`media_url` under `/uploads/` and `media_metadata {"file_name":"attachment-smoke-test.txt",
"mime_type":"text/plain","size":187}`. The `content://` URI was read through the unified `File`
reader — the legacy reader could not have read it. **The suite grew from 18 to 21 checks** when the
picker mechanics changed.

Full detail: `QA_REPORT.md` §
[The phone gets file attachments — 2026-12-05](#the-phone-gets-file-attachments--2026-12-05).

---

## 🆓 The paid providers were optional all along — 2026-12-07

The platform was framed as if four things needed a paid service: an **SMS gateway**, a **push
provider**, **object storage** and a **TURN server**. Three of the four were never paid at all,
and the fourth has a free path. The wave replaces the framing with the code.

| Paid thing | The truth | What changed |
|---|---|---|
| **SMS** | `twilio` / `vonage` are paid and optional; `webhook` (free) and `test` already existed | **Email is now the free default.** `EMAIL_PROVIDER=smtp` sends the code over SMTP with a **hand-written client** on `node:net` / `node:tls` — EHLO, STARTTLS, AUTH LOGIN, MAIL FROM, RCPT TO, DATA with dot-stuffing, QUIT — so there is no gateway and no per-message bill |
| **One field, two channels** | the sign-in screens asked for a phone number | one **`identifier`**: an address with an `@` goes **by email**, a number by **SMS**. The server classifies it (`identifier.service.ts`), answers with the `channel` it used, and stores an email account in the new nullable `users.email` (`users.phone_number` is nullable) — the account is created on the first verified code |
| **Push** | "real FCM/APNs delivery needs production credentials" | **Web Push (VAPID) is free** and is the real implementation. There is no paid push provider in the loop and no FCM/APNs credential is needed. The **mobile** blocker is `expo-notifications` and a custom build — a build question, not a bill |
| **Media** | "media lives on local disk — no S3/CDN yet" | local disk **is** the free default and stays the default. `MEDIA_BACKEND=s3` points the uploads at any S3-compatible store (**MinIO** self-hosted, **Cloudflare R2** free tier) through a hand-written **SigV4** client; the download route authorises exactly as before |
| **TURN** | "a managed provider (`METERED_API_KEY`) or coturn" | the **bundled coturn** is the free default and the server already mints real HMAC-SHA1 credentials with the shared secret. `METERED_API_KEY` is **optional** |

**The schema change is safe.** `users.phone_number` becomes nullable and `users.email TEXT UNIQUE`
is added — but `node:sqlite` enforces foreign keys, so a bare `ALTER TABLE` would break the
references. `ensureUserEmailSupport()` in `backend/src/db/index.ts` rebuilds the table inside a
transaction with the foreign keys off, copies the rows **generically** (`PRAGMA table_info`, so a
missing `email` becomes `NULL`), and then runs `PRAGMA foreign_key_check` before the keys go back
on. It is idempotent. The rebuild was proven on a WAL-consistent `VACUUM INTO` snapshot of the live
database: **users 20→20, chats 70→70, messages 310→310, 0 foreign-key violations**, and Alice's
233 messages intact. `schema.ts` and `schema.sql` stayed in lockstep — the schema-consistency suite
compares the evaluated statement sets *and* their order.

**One real defect found and fixed.** `OTPService.sendOTP` built the SMS provider **outside** its
try/catch, so a provider that could not even be *created* (`SMS_PROVIDER=none`) left a **usable
stored code and a resend cooldown** — the user could sign in with a code that was never sent. The
provider is now built inside the try, and any failure deletes the code.

**One honest limit.** The server is configured with `EMAIL_PROVIDER` in production: `smtp` for real
delivery, `console` for a console-only deployment. Outside production it falls back to `console`
and echoes the code as `devCode`. The refusal messages now **name the free options first**
(`webhook` / `test` / email) and list `twilio` / `vonage` as paid and optional.

| Suite | Checks | Covers |
|---|---|---|
| `backend/src/test/free_providers.test.ts` (new suite, wired into the default chain as `test:free-providers`) | 84 | The identifier classifier (email vs SMS, canonicalisation, the refusals); the provider selection (`console` outside production, `smtp`, the refusals, and the production refusal); the **SMTP conversation** against an in-process mail server (multi-line `250-` replies, AUTH LOGIN, dot-stuffing, a refused recipient, an unreachable server, a refused STARTTLS); the email code path through `requestOTP` / `verifyOTPAndSignIn` and the **code deletion** on a failed delivery; the free SMS providers and their refusals; local-disk media and the **S3 backend** against an in-process S3 stub (the bytes come back, the object is found, the SigV4 `Authorization` header names the signed headers it used); and the **coturn HMAC-SHA1** credentials |

**Gates:** backend **560/560** across the **18** suites of the default chain (584 with the OTP
suite) and `npm --prefix backend run build` exit 0 · mobile **793/793** across 71 suites and
`npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and
`npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17** ·
`npm run verify:deploy` **46 file-level checks + 4 production-seed scenarios, 0 failed**. The
Playwright agent gate was **not** re-run for this wave: the browser changed only in the OTP
surface, and its last green run is the **73/73** of 2026-12-07. *(Re-run it before the next
release.)*

**Still open, and reported as open:** no real mailbox has received a code (the SMTP client was
exercised against an in-process mail server), no handset has received an SMS, no live S3 bucket
has been used (the S3 backend was exercised against an in-process stub), and the **Docker image
has never been built** — Docker is not installed on this machine.

---

## 🎙️ The voice note the server refused — 2026-12-07

The last sweep of the operator checklist on the phone found **one product defect and one false
alarm**. The defect was the **server's**.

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

| New check | Checks | Covers |
|---|---|---|
| `backend/src/test/media_voice_note.test.ts` (new suite, wired into the default chain as `test:media`) | 14 | The real upload route accepts `audio/mp4` and `audio/x-m4a` and answers `.m4a`; the ISO-box signature check accepts a real `.m4a` and **refuses** a text file renamed `.m4a`; a type that is still not allowed is refused with the server's own words |
| `mobile/__tests__/voiceNoteService.test.ts` (+1) | 1 | The type the phone **records** is a type the **server accepts** — the check reads the backend's source |
| `mobile/__tests__/scheduledMessagesSheet.test.tsx` (+1) | 1 | The "Send at" example is **relative** and can never be a time in the past |

**Gates:** backend **476/476** across the **17** suites of the default chain (500 with the OTP suite)
and `npm --prefix backend run build` exit 0 · mobile **793/793** across 71 suites and
`npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and
`npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17**. The Playwright agent gate
was **not** re-run for this wave: no file under `client/` changed. Its last green run is the
**73/73 of 2026-12-07**, taken against the deployed production bundle.
*(Those were that wave's figures; the current gates are backend **782/782** across 20 suites
(806 with OTP), mobile **793/793** across 71 suites, client vitest **100/100** across 12 files and the
route-contract guard **17/17** — see "Every request body is described once" below.)*

**Driven on the phone (2026-12-07, a vivo I2202, `adb -s 10BCA20PL6000EG`, Expo Go SDK 57).** The
voice note was recorded, stopped, uploaded and sent: the row is `msg_a3919b4cdd8e4e97`, `type =
VOICE`, `mime_type audio/mp4`, 386 577 bytes, and the bubble renders as "0:24" with a `▶` play
affordance — the old *"File type not allowed: audio/mp4"* dialog is gone. The same sweep drove the
whole in-conversation surface (history paging and the scroll anchor on hardware, the action menu,
reactions, threads, conversation search, a poll created **and** voted, group administration with a
**ban**, blocking and unblocking, the schedule composer, edit/forward/translate/pin/delete, a photo
sent through the native picker and the "Ask Aether AI" trigger). Full detail:
`QA_REPORT.md` § [The voice note the server refused](#the-voice-note-the-server-refused--2026-12-07).

---

## 🚨 The phone never loses a message without a word — 2026-12-06

The phone's send path dropped a message on the floor **silently**. The socket answered a frame it
could not deliver with a `console.warn` and carried on: the optimistic bubble was added, the frame
went nowhere, and the bubble sat there claiming a delivery that never happened. The browser had two
answers to this — a queued outbox, and a `FAILED` bubble after ten seconds without an
acknowledgement — and the phone had none.

| Suite | Checks | Covers |
|-------|--------|--------|
| `mobile/__tests__/offlineSend.test.tsx` (new suite) | 9 | The **real** `WebSocketService` says whether a frame left the device (it answers `false` with no socket and with a closed one, `true` with an open one); a send made while the socket is closed is **refused before the body is sealed** — nothing goes on the wire, no bubble appears, the composer keeps the text and the reason says "not sent" and "offline"; a frame that fails to leave **takes its bubble back**; a send to a conversation that is **not loaded** is refused with a reason instead of in silence; a background encryption failure **cannot overwrite** the user's own refusal and never leaks a raw JavaScript exception into the banner; a send that is never acknowledged is marked `FAILED` after ten seconds; an acknowledged message is left alone |
| `mobile/__tests__/sendErrorBanner.test.tsx` (new suite) | 4 | The refusal has its **own** banner (`send-error-banner`) and its own slot in the app state, so it cannot be overwritten by the encryption banner (`e2ee-error-banner`); the reason is shown and it can be dismissed |
| `mobile/__tests__/libsignalBundle.test.ts` (new suite) | 3 | No source file asks Metro for a **dynamic** libsignal import (a second chunk the phone cannot fetch makes the Expo Go runtime try to reload — where `DevSettings` is undefined, and the phone dies with "Cannot read property 'reload' of undefined"); the loader pulls the library in with a **synchronous** `require`; and the UTF-16 decoder is installed **before** the library is evaluated |
| `backend/src/test/ws_heartbeat.test.ts` (new suite, wired into the default chain as `test:ws-heartbeat`) | 6 | The production heartbeat is 30 seconds; the server **pings** a live client and it **stays connected**; a client that never answers the ping is **terminated** by the server (a half-open connection used to stay "open" on both sides for ever, so a send was handed to a socket that went nowhere); the terminated client is closed; a closed client is not pinged again and the server shuts down cleanly |

**The server now notices a dead connection.** `backend/src/ws/gateway.ts` pings every socket every
30 s (`HEARTBEAT_INTERVAL_MS`) and **terminates** the ones that do not answer. The interval is
`unref`'d (it must not hold the process open) and cleared on close. The gateway takes an optional
`heartbeatIntervalMs` so the regression suite can drive it in milliseconds — the production default
is untouched.

**The Signal library is never a second bundle chunk.** `mobile/src/services/crypto.ts` loads
libsignal with a **synchronous** `require`; the two remaining dynamic `import()`s in
`mobile/src/services/e2ee.ts` now go through the same `loadLibsignal()`. A dynamic `import()` asks
Metro for a second chunk, and a chunk the phone cannot fetch makes the Expo Go development runtime
try to reload — where `DevSettings` is undefined. That is the exact message the device showed
("Cannot read property 'reload' of undefined"), and the bundle guard now fails the build if anyone
writes one again.

**Gates:** backend **462/462** across the sixteen suites of the default chain (486 with OTP) and
`npm --prefix backend run build` exit 0 · mobile **786/786** across 71 suites and
`npx tsc --noEmit -p mobile` exit 0 · client vitest **80/80** across 11 files and
`npx tsc --noEmit -p client` exit 0 · the route-contract guard **17/17**. The Playwright agent gate
was **not** re-run for this wave: no file under `client/` changed. Its last green run is the
**73/73 of 2026-12-07**, taken against the deployed production bundle.
*(Those were that wave's figures; the current gates are backend **782/782** across 20 suites
(806 with OTP), mobile **793/793** across 71 suites, client vitest **100/100** across 12 files and the
route-contract guard **17/17** — see "Every request body is described once" below.)*

**Driven on the phone (2026-12-06, a vivo I2202, `adb -s 10BCA20PL6000EG`, Expo Go SDK 57).** With
the backend stopped, the send is refused: the banner reads *"Message not sent: you are offline.
Check the connection and try again."*, the composer keeps the text and **no bubble appears**. Three
defects came out of the run and are fixed — keep them fixed: the Metro chunk split (the bundle
guard), the raw JavaScript exception in the key-publication banner (a human sentence now), and the
shared error slot (the user's own refusal could be overwritten by a background encryption failure).

Full detail: `QA_REPORT.md` §
[The phone never loses a message without a word](#the-phone-never-loses-a-message-without-a-word--2026-12-06).

---

## 📇 The browser chat list is paged — 2026-12-08

The browser client loaded **every** conversation an account had. `ApiService.getChats` paged through
the whole list (`limit`/`offset` until `has_more` was false) and the client rendered all of it. The
server side was already fast — the batched `ChatService.buildChats` answers a 142-chat page in ~20 ms
— but the **client** did the work, and every incoming message touched that list. The symptom was
measurable: the Playwright stress test *"long-running conversation persistence"* **timed out** against
a long-lived development database that had accumulated ~380 extra groups for one user, and passed in
17 s against a fresh one. A production account with hundreds of conversations felt the same.

**A paged list cannot be filtered over the rows a client holds**, so the filters and the search
moved to the server with it:

| What | Where | What it does |
|---|---|---|
| `GET /chats?limit&cursor&filter` | `backend/src/services/chat.service.ts` | A **keyset** page: the cursor is an opaque `updated_at\|id` pair (base64url). `chats.updated_at` has second resolution, so the id is the tie-break — a timestamp-only cursor would skip or repeat rows in a burst. `filter` is `all\|direct\|groups\|channels\|unread`; the unread condition mirrors the per-chat unread counter **exactly**, so the Unread tab and the account badge cannot disagree. A malformed `filter` falls back to `all`; an unreadable cursor is a `400 {"error":"Invalid cursor"}` |
| `GET /chats/search?q=` | `backend/src/services/chat.service.ts` | Server-side search over the account's conversations. An empty `q` is `{ chats: [] }`, not the whole list. Registered **before** `GET /chats/:id` — Express matches in order |
| `GET /chats/:id` | `backend/src/services/chat.service.ts` | The **single** chat, so a conversation outside the loaded window can still be opened. The backend funnels the paged list, the search and the single chat through one `buildChatsByIds` helper, so all three answer with the same row shape |
| `unread_total` on `GET /chats` | `backend/src/services/chat.service.ts` | The account badge's number, computed server-side. The browser keeps it live with a local delta on a realtime increment and on mark-read |
| `client/src/App.tsx` | the browser | Page 1 only, then **"load more"**. The active conversation is held in **detached** state — its row may not be on a loaded page, and it stays openable. `seenChatIdsRef` distinguishes a genuinely new conversation from one that is merely beyond the loaded window |
| `client/src/components/ForwardMessageModal.tsx` | the browser | The forward picker still needs the **whole** list, so it fetches it itself on mount — the history-transfer export needs the same thing (`client/src/services/e2ee.ts`) |
| `client/src/components/ChatList.tsx` | the browser | The tabs and the search box are controlled props driven by App; the load-more control carries `data-testid="load-more-chats"` |

**Two details that are easy to get wrong.** A cursor is handed out **only when there is a next
page** (in both the keyset and the legacy-offset branches) — a cursor that points at nothing is a
client that asks forever. And the **first** page keeps `limit` rows *in total* (the `SAVED` chat
included) while the later pages exclude `SAVED`, which is delivered on page 1 only.

| Suite | Checks | Covers |
|-------|--------|--------|
| `backend/src/test/chat_list_paging.test.ts` (new suite, wired into the default chain as `test:chat-list`) | 50 | The keyset page and its opaque cursor; the tie-break on same-second rows; the `all/direct/groups/channels/unread` filters; the unread filter agreeing with the per-chat counter; the server-side search (and the empty `q`); the single-chat route; the `unread_total` badge number; the malformed filter falling back to `all`; the unreadable cursor's `400`; the "no cursor when there is no next page" rule; the shared row shape across the three readers; the route order (search before `:id`) |
| `client/tests/chatListPaging.test.tsx` (new suite) | 20 | The browser's page-1 load and the **load more** control; the controlled tabs and the server-side search; the detached active conversation; the unread badge's live delta; and the client/contract agreement with the backend's response shape |

**Direct evidence, not an assumption.** A throwaway script seeded a temporary database with **401
conversations for Alice** (400 extra groups), booted the compiled backend in production mode, served
the built client through `scripts/serve-production-build.mjs` and ran the exact stress test that used
to time out: *"long-running conversation persistence" — **passed in 37.5 s** (39.1 s wall). The
script was deleted after the run; it is not part of the repository.

**Gates:** backend **610/610** across the **19** suites of the default chain (634 with the OTP suite)
and `npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files and
`npx tsc --noEmit -p client` exit 0 · `npm --prefix client run build` exit 0 · the route-contract
guard **17/17** · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (13.2 min, `npm run
test:agents:prod`, `--retries=1`, **no retry consumed**). The mobile suite was **not** re-run: no
file under `mobile/` changed in this wave, and its last green run is **793/793 across 71 suites**.

Full detail: `QA_REPORT.md` §
[The browser chat list is paged](#-the-browser-chat-list-is-paged--2026-12-08).

---

## 🧾 Every request body is described once — 2026-12-09

Every route that read a request body checked it with its own ad-hoc `if (!field)` — one per route,
each with its own wording, and **none** of them checking a type. A number where a string was
expected reached the service, and a service that called `.trim()` on it answered with an internal
error message (`params.phoneNumber.trim is not a function`) instead of a refusal.

| What | Where | What it does |
|---|---|---|
| `validateBody(schema, body)` | `backend/src/http/validation.ts` | Checks a body against a description and answers `{ok:true, body}` or `{ok:false, error, code, field}`. The **first** problem wins, and the fields are checked in the order the schema names them — the order the route used to check them in |
| `readBody(res, schema, raw)` | `backend/src/http/validation.ts` | What the routes use: it validates and answers the refusal itself — `400` with `{error}`, plus `{code}` **only when the schema carries one**. A route that never named a code does not gain one |
| 41 schemas | `backend/src/http/bodySchemas.ts` | One description per body: the kind of a field, whether it is required, its bounds, its length limits, the values it may take |

All **41** `req.body` reads in `backend/src/http/routes.ts` now go through `readBody`. **One** route is
deliberately left reading `req.body` directly: `POST /ai/call-summary`, which fills its own gaps
(`durationSeconds || 120`, `callerName || 'Peer'`) and never 400s on a bad body — the new suite
asserts that it still answers `200` with no body at all.

**The wording is a contract, so it did not change.** A missing value keeps the route's exact wording
and its exact code (`VALIDATION_00x`, `TRANSFER_00x`, `KEYS_00x`, `DEVICE_00x`,
`CHAT_ADMIN_ERROR_CODES`, and the plain-worded messages like `'targetUserId is required'`). A **wrong
type** gets a precise wording of its own (`phoneNumber must be a string`) — the old path called a
value that was there "is required", or leaked an internal error message. No client branches on those
message strings.

**Three details keep the old behaviour:** an `allOf` group reproduces a check that looked at several
fields at once, with the combined wording it used; an `alias` lets a field arrive under a legacy name
(`phoneNumber` for `identifier`) without the route knowing about it; the helper works on a copy, so
the request's own body is never touched. **The rules that are not about the body still come first** —
a member who may not administer a chat gets `403`, not a `400` about their body.

| Suite | Checks | Covers |
|-------|--------|--------|
| `backend/src/test/request_validation.test.ts` (new suite, wired into the default chain as `test:validation`) | 172 | The helper: what "required" means (`0` is sent, `''` is not, `null` is not), the first problem wins, the combined check before the single-field rules, the bounds, the enum, the array sizes, a nested member, the alias, the extra keys are left alone, the request's own body is never touched, a schema that names no code carries none. The routes, over HTTP against the real router: the exact old wording and code, a good body still works, the ordering proofs (the `403` before the `400`), the alias proof, and the permissive call summary |

**Gates:** backend **782/782** across the **20** suites of the default chain (806 with the OTP suite)
and `npm --prefix backend run build` exit 0 · client vitest **100/100** across 12 files and
`npx tsc --noEmit -p client` exit 0 · `npm --prefix client run build` exit 0 · the route-contract
guard **17/17** · the Playwright agent gate **73/73 — 0 failed, 0 flaky** (11.0 min, `npm run
test:agents:prod`, `--retries=1`, **no retry consumed** — the backend routes changed, so the gate was
re-run). The mobile suite was **not** re-run: no file under `mobile/` changed in this wave, and its
last green run is **793/793 across 71 suites**.

Full detail: `QA_REPORT.md` §
[Every request body is described once](#every-request-body-is-described-once--2026-12-09).

---

## 🚦 Gates (2026-12-09) — the request-body validation wave

| Gate | Result |
|---|---|
| `npm --prefix backend run test` (default chain, **20 suites**) | **782/782** — schema 6, security 11, comprehensive 30, 2FA 31, core 28, forward 12, analytics 19, poll 13, chat-admin 40, chat-removed 20, paging 19, chat-list 50, moderation 50, route-contract 17, ai 96, history-transfer 64, ws-heartbeat 6, media 14, free-providers 84, **validation 172** |
| `npm --prefix backend run test:otp` (not in the default chain) | **24/24** — 806 with it (run 2026-12-09) |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix mobile run test` (jest-expo, 71 suites) | **793/793** — *last run 2026-12-07; no file under `mobile/` changed in this wave* |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix client run test:ci` (vitest, 12 files) | **100/100** |
| `npx tsc --noEmit -p client` | exit 0 |
| `npm --prefix client run build` | exit 0 |
| The route-contract guard | **17/17** (part of the backend chain) |
| `npm run verify:deploy` (deployment configuration, no Docker) | **46 file-level checks, 0 failed** + **4 production-seed scenarios, all correct** — *last run 2026-12-07; no deployment file changed in this wave* |
| The Playwright agent gate | **73/73 — 0 failed, 0 flaky**, 2026-12-09, against a production build of the current code — `npm run test:agents:prod`, **11.0 min**, **no retry consumed**. The backend routes changed, so the gate was re-run. |

---

## 🚦 Gates (2026-12-08)

Every row below was **re-run in the 2026-12-08 browser chat-list paging session**, except the two
that say so.

| Gate | Result |
|---|---|
| `npm --prefix backend run test` (default chain, **19 suites**) | **610/610** — schema 6, security 11, comprehensive 30, 2FA 31, core 28, forward 12, analytics 19, poll 13, chat-admin 40, chat-removed 20, paging 19, **chat-list 50**, moderation 50, route-contract 17, ai 96, history-transfer 64, ws-heartbeat 6, media 14, free-providers 84 |
| `npm --prefix backend run test:otp` (not in the default chain) | **24/24** — 634 with it (last run 2026-12-07; no backend change since) |
| `npm --prefix backend run build` | exit 0 |
| `npm --prefix mobile run test` (jest-expo, 71 suites) | **793/793** — *last run 2026-12-07; no file under `mobile/` changed in this wave* |
| `npx tsc --noEmit -p mobile` | exit 0 |
| `npm --prefix client run test:ci` (vitest, 12 files) | **100/100** |
| `npx tsc --noEmit -p client` | exit 0 |
| The route-contract guard | **17/17** (part of the backend chain) |
| `npm run verify:deploy` (deployment configuration, no Docker) | **46 file-level checks, 0 failed** + **4 production-seed scenarios, all correct** — *last run 2026-12-07; no deployment file changed in this wave* |
| The Playwright agent gate | **73/73 — 0 failed, 0 flaky**, 2026-12-08, against a production build of the current code — `npm run test:agents:prod`, **13.2 min**, **no retry consumed**. The same gate on a clean GitHub runner (run `47865703167`) was **73/73 in 10.3 min**, 14/14 steps green. Enforced by `.github/workflows/main_agent-e2e.yml`. |
| `npm run test:e2ee`, `npm run test:phase1`, `npm run test:sync` | **not run in this session** — `test:phase1` needs a live backend and `test:sync` needs Redis. Their last green figures are 8, 30 and 5 (2026-11-26). |

---

## 📝 Steps Completed (Chronological)

### 1. Free SMS Setup (2026-11-16)
- [x] Created webhook.site endpoint for OTP delivery
- [x] Configured `SMS_PROVIDER=webhook` in .env files
- [x] Verified OTP POST received at local webhook server
- [x] All 24 OTP tests pass

### 2. Local Webhook Server
- [x] Created `webhook-server.mjs` (Express on port 8080)
- [x] Logs OTP payloads for manual verification
- [x] Updated .env to use `http://localhost:8080/otp`

### 3. Backend Test Suite Execution
- [x] `test:schema` - 6/6
- [x] `test:security` - 11/11
- [x] `test:comprehensive` - 30/30
- [x] `test:otp` - 24/24
- [x] `test:forward` - 12/12
- [x] `test:e2ee` - 8/8
- [x] `test:phase1` - 30/30 (requires live backend)

### 4. Browser Manual Testing
- [x] Login via Phone OTP (devCode auto-fill)
- [x] Send direct message
- [x] Create new conversation (E2EE)
- [x] Upload media (test-image.png)
- [x] Navigate chat tabs

### 5. Background Services
- [x] Backend: `npm run dev` (tsx watch on port 4000)
- [x] Frontend: `npm run dev` (Vite on port 3000)
- [x] Webhook: `node webhook-server.mjs` (port 8080)

### 6. Subagent Browser Testing
- [x] Push Notification subagent: **FAILED** (HTTP 429 - Too Many Requests)
- [x] E2EE Browser Test subagent: **BLOCKED** (Session sharing, modal dialogs, navigation)

### 7. Redis & JWT_SECRET Fix (2026-11-17)
- [x] Installed Redis on Windows (port 6379)
- [x] Fixed JWT_SECRET mismatch between test + backend processes
- [x] Added `JWT_SECRET=dev-jwt-secret-32-chars-minimum-length-fixed` to .env files
- [x] Sync test now passes: **5/5 cross-platform tests**
- [x] All backend tests passing: **157 total checks** (126 core + 31 2FA) — *the figure for that date; the default chain is now **782 checks across twenty suites** (806 with the OTP suite)*

### 8. 2FA Verification (2026-11-18)
- [x] Ran `npm --prefix backend run test:2fa` → **31/31 checks**
- [x] Confirmed enrollment, challenge, lockout, backup-code, and disable flows
- [x] Reconciled TODO / README / TEST_RESULTS / QA_REPORT totals (157 — *reconciled again on 2026-11-29 to the 200-check default chain, again on 2026-12-07 to **560 checks across eighteen suites**, 584 with the OTP suite, again on 2026-12-08 to **610 checks across nineteen suites**, 634 with the OTP suite, and again on 2026-12-09 to **782 checks across twenty suites**, 806 with the OTP suite*)
- [x] Fixed a test-harness hang: `security`, `comprehensive`, and `sync` only called `process.exit()` on *failure*, so an all-green run never returned. All three now exit explicitly (`npm test` completes with exit 0: 6+11+30+31 — *the chain of that date; the default chain now runs twenty suites, 782 checks*).
- [x] Fixed `testEventEmitter` to use `http` instead of `https` — the backend is cleartext, so every dashboard test event had been failing with EPROTO.

---

## ⚠️ Known Issues / Incomplete

| Issue | Status | Notes |
|-------|--------|-------|
| Redis unavailable | **FIXED** | Redis installed & running on 6379; sync test passes |
| Playwright E2E | **FIXED** | 73/73 agent tests green — the failures were product defects (rate-limit storm, prekey reuse, publish race, message-order bugs, shared Signal device slot), now listed above. **Re-run 2026-12-07 against the deployed production bundle: 73/73, 0 failed, 0 retries consumed.** The gate now runs in CI (`.github/workflows/main_agent-e2e.yml`). |
| Multi-server fan-out | Untested | Requires Redis cluster |
| Real SMS delivery | Not verified | Needs a live SMS gateway (the free `webhook` provider, or `twilio`/`vonage` — **paid, optional**) — the code path is real and exercised against a webhook/test provider, but a handset has never received a code. **Email is the free alternative** and is implemented (`EMAIL_PROVIDER=smtp`); a mailbox has not received a code from a real SMTP server either |
| Real email delivery | Not verified | The SMTP client is implemented and exercised against an in-process mail server (EHLO/STARTTLS/AUTH LOGIN/MAIL FROM/RCPT TO/DATA, dot-stuffing, a refused recipient, an unreachable server, a refused STARTTLS) — but no real mailbox has received a code |
| Real Web Push delivery | Not verified | The code path is the real **VAPID Web Push** path — **Web Push is free**; there is no paid push provider in the loop and no FCM/APNs credential is needed. What is unverified is that a live browser received a push |
| Mobile push | Not available | The phone has no `expo-notifications` and Expo Go delivers no remote push on Android — a **custom dev build** is the blocker, not a fee |
| Browser E2EE interop | **BLOCKED** | Session sharing between tabs, persistent modal dialogs, broken chat navigation |
| Push notification button | **FOUND** | In Settings → Notifications tab (not header) |
| Push notification browser test | **PARTIAL** | Button exists under Settings → Notifications; earlier automated attempt hit HTTP 429, so real device delivery is still unverified |
| E2EE incognito test | **COMPLETE** | 10 tests in tests/agents/e2ee-incognito.test.ts (incognito contexts) |
| Free SMS documentation | **COMPLETE** | docs/FREE_SMS_SETUP.md, README.md, .env.example, package.json |
| Free **email** OTP | **COMPLETE** | `EMAIL_PROVIDER=smtp` sends the code over SMTP with a hand-written client (no gateway, no per-message bill); one `identifier` field carries a phone number **or** an address, the server classifies it and answers with the `channel`; an email account lives in the new nullable `users.email` column — 84 backend checks in `backend/src/test/free_providers.test.ts` |
| TURN server | **CONFIGURED** | The **bundled coturn** is the free default (the server mints real HMAC-SHA1 credentials with the shared secret); Docker compose + config ready (coturn needs Docker to run). The managed Metered API is optional |
| Mobile file attachments | **COMPLETE (2026-12-05)** | `expo-document-picker` ~57.0.3 is a dependency; the phone picks a document with the system picker, reads it with `expo-file-system`, applies the server's own limits before the upload and sends a `FILE` message — 21 phone checks in `mobile/__tests__/fileAttachments.test.tsx`. **Driven on a real phone** on 2026-12-05 (a vivo I2202): the native picker dialog was opened, a real `content://` document was picked, uploaded and sent. The media itself travels unencrypted to a local-disk store (no S3/CDN) |
| Mobile push | **NOT BUILT** | `expo-notifications` is absent and Expo Go delivers no remote push on Android; the backend also needs VAPID keys |
| Mobile calls | **NEEDS A CUSTOM BUILD** | `react-native-webrtc` cannot run in Expo Go; the app shows an honest "not available in Expo Go" notice instead of a call screen |
| Mobile OTP sign-in | **COMPLETE (2026-12-03)** | The phone has its own code mode (`mobile/src/services/otp.service.ts` + `mobile/src/screens/LoginScreen.tsx`); **19** checks in `mobile/__tests__/otpLogin.test.tsx` (the identifier contract — a phone number **or** an email address), and the contract was checked against the **real** backend. Real delivery still needs live credentials (an SMTP account for email, a gateway for SMS), and the flow was not driven on the phone |
| Media on an S3-compatible store | **IMPLEMENTED, not driven** | `MEDIA_BACKEND=s3` points the uploads at any S3-compatible store (MinIO, Cloudflare R2 — both free tiers) through a hand-written SigV4 client; local disk remains the default and the authorisation rules are unchanged. **No live bucket has been used** — the suite drives an in-process S3 stub |
| Mobile features added 2026-11-29 on a real phone | **NOT VERIFIED ON DEVICE** | Covered by the mobile Jest suite only — the on-device run of 2026-11-28 predates the wave |
| Client-side search over encrypted bodies | **NOT BUILT** | By design: the server stores ciphertext, so FTS5 matches plaintext chats only |
| History paging past the newest 50 messages | **COMPLETE** | The server hands out an opaque cursor for the page before the one the client holds (`created_at` **and** the `rowid` tie-break); the browser and the phone fetch the older page, prepend it and anchor the viewport across the prepend — 19 backend checks, 4 browser checks, 3 phone checks |
| Browser group member management | **COMPLETE** | The browser drives the four administration routes from `client/src/components/GroupMembersModal.tsx`, the `chat:updated` roster keeps the member count live, and the rules are the backend's — 10 vitest checks plus 2 Playwright checks |
| A removed member's client keeps the chat | **COMPLETE** | The protocol has the other half now: `chat:removed` is sent to the account that lost the chat, on every device it has open; both clients drop the conversation, its messages and its paging state — 20 backend checks, 7 browser checks, 6 phone checks |
| The phone ignores `chat:updated` | **COMPLETE** | The phone applies the roster frame (member count and the disappearing timer) now — 6 phone checks |
| A "ban" that anybody could undo with "add people" | **COMPLETE** | The ban is a row in the new `chat_bans` table; "add people" refuses a banned user until the ban is lifted, and lifting the ban does not add the person back — 50 backend checks, 7 browser checks, 9 phone checks |
| A moderator could not remove somebody else's message | **COMPLETE** | The server admits the chat's `OWNER` or `ADMIN` on the existing `chat:delete_message` frame; the browser waits for the server and rolls back a refusal, the phone shows the refusal in a banner — 50 backend checks, 7 browser checks, 9 phone checks, 4 Playwright checks |
| The deleted message stayed readable in the chat-list preview | **COMPLETE** | Both clients refetch the chat list when the deleted message *was* the preview |

---

## 📋 Next Actions

### Immediate (Subagents Complete)
- [x] Push notification test results: **FAILED** (HTTP 429) | **BUTTON FOUND** in Settings → Notifications tab
- [x] E2EE browser test results: **BLOCKED** (Session sharing, modals, navigation)
- [x] Free SMS documentation: **COMPLETE** | docs/FREE_SMS_SETUP.md

### Short Term
- [x] Install Redis for multi-server testing
- [x] Fix Playwright E2E flakiness (rate-limit request storm, prekey reuse, publish/online race, message ordering)
- [x] Locate push notification UI element (Settings → Notifications tab)
- [x] Test WebRTC calls (1:1)

### Medium Term
- [ ] Real SMS delivery to a handset — **optional**: the free `webhook` provider works, and the free **email** channel is implemented. `twilio`/`vonage` remain supported but are **paid**
- [ ] Real **email** delivery — the SMTP client is implemented and exercised against an in-process mail server, but no live mailbox has received a code
- [~] Mobile client (Expo) testing — **service layer now covered** (**793/793 across 71 suites**, jest-expo), including the "Mark as Verified" safety-number flow, the 2026-11-29 app-gap features, and the app was **run on a real Android phone** (2026-11-28, and again on 2026-12-05, 2026-12-06 and 2026-12-07); WebRTC calls were not driven on the device, and neither were the features added after the 2026-11-28 run
- [ ] Group calls (SFU)
- [ ] Bot API platform

---

## 📁 Key Files

| File | Purpose |
|------|---------|
| `.env` | Root environment config |
| `backend/.env` | Backend-specific config |
| `webhook-server.mjs` | Local SMS webhook receiver |
| `backend/src/test/*.test.ts` | Backend test suites |
| `tests/agents/e2ee-incognito.test.ts` | E2EE incognito browser test |
| `tests/agents/group-messaging.test.ts` | Group messaging + the browser's member administration |
| `tests/agents/moderation.test.ts` | The browser's ban and moderator-delete flow (4 checks) |
| `client/src/components/GroupMembersModal.tsx` | The browser's group member administration, bans and the ban list |
| `client/tests/groupMembers.test.tsx` | The browser's member administration checks (10) |
| `client/tests/moderation.test.tsx` | The browser's moderation checks (7) |
| `docs/FREE_SMS_SETUP.md` | Free SMS/OTP documentation |
| `backend/src/services/email.service.ts` | The SMTP client for the email OTP channel (the free default) |
| `backend/src/services/identifier.service.ts` | Phone-vs-email classification of one identifier |
| `backend/src/services/media-storage.service.ts` | Local-disk (default) or S3-compatible media storage |
| `backend/src/test/free_providers.test.ts` | The free-provider suite (84 checks — email, SMS, media, TURN) |
| `docker-compose.coturn.yml` | The self-hosted TURN (coturn) service — included explicitly, never auto-loaded |
| `scripts/verify-deploy-config.mjs` | Deployment-configuration gate (46 checks, no Docker needed) |
| `scripts/verify-production-seed.mjs` | What the server seeds into a production database (4 scenarios) |
| `package.json` | Root scripts (dev:webhook added) |

---

## 🔗 Quick Commands

```bash
# Run all backend tests (the default chain — twenty suites, 782 checks)
npm --prefix backend run test

# The OTP suite on top of the chain (24 more checks — 806 across twenty-one suites)
npm --prefix backend run test:otp

# Phase 1 (requires live backend)
cd backend && npm run dev      # Terminal 1
cd backend && npm run test:phase1  # Terminal 2

# Mobile client suite (no device, no emulator — 793 checks across 71 suites)
npm run test:mobile

# Browser client suite (vitest — 100 checks across 12 files)
npm --prefix client run test:ci

# Browser agent E2E (73 checks across ten suites — needs the backend and Vite running;
# last green 2026-12-08 against the production bundle, not re-run in this session)
npm run dev            # Terminal 1
npx playwright test tests/agents --project=chromium

# Start services
cd backend && npm run dev      # Backend on :4000
cd client && npm run dev       # Frontend on :3000
node webhook-server.mjs        # Webhook on :8080

# View test results
cat TEST_RESULTS.md
```