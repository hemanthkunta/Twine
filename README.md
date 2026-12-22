# Twine

Messaging clients for the web, Android and iOS, with a Node.js backend.

**Release hold · 17 December 2026.** See the [26-item developer handoff](docs/RELEASE_REMEDIATION.md) for new restrictions, configuration changes, tests and remaining work. No production deployment was performed for this candidate.

## 🌟 Features Implemented

### 1. Architecture & Protocol Layer
- **WebSocket Protocol Engine**: Monotonically sequenced JSON frame envelope (`seq`, `type`, `payload`, `correlation_id`, `timestamp`).
- **Connection Registry & Multi-Device Pooling**: Handles concurrent socket connections per user.
- **Heartbeat / Keepalive**: Automatic client ping and presence updates (`presence:heartbeat`).
- **Optimistic UI with Message ACKs**: Instant client rendering followed by server confirmation (`chat:message_ack`).

### 2. Real-Time Chat & Social Engine
- **Instant 1:1 Messaging**: the server fans an outgoing message out to the recipient's live sockets immediately
- **Live Typing Indicators**: Debounced `"typing..."` broadcast to chat peers with animated pulse waves.
- **Delivery & Read Receipts**:
  - $\checkmark$ **Sent** (Single grey tick)
  - $\checkmark\checkmark$ **Delivered** (Double grey ticks upon socket delivery)
  - $\checkmark\checkmark$ **Read** (Double cyan ticks upon recipient viewing chat)
- **Audio Feedback**: Subtle synthesized sound effects using the Web Audio API for message sent and received events.
- **E2EE Payload Model**: Database and protocol support for `ciphertext_payload` and prekey bundles. **Direct chats are sealed automatically** — the server stores only public key halves and never sees a body. What is *opt-in* is the active MITM protection: comparing safety numbers to pin a peer's identity key. See [E2EE Documentation](./client/src/services/e2ee.ts).

### 3. Core features
- **Groups & Channels**: Create groups and broadcast channels with member management and posting enforcement
- **Member Administration**: add, promote, demote, remove and leave — from the browser **and** the phone, against one rule set (the owner or an admin may act; only the owner hands the ownership over; the owner cannot be removed or leave)
- **Group & Channel Moderation**: **ban** a member (a removal with a consequence: the person cannot be added back until the ban is lifted), list and lift the bans, and **remove somebody else's message** as the owner or an admin — from the browser **and** the phone. The rules live in one place, the server's, and a refusal is shown with the server's own words
- **Batched, Paged Chat List**: `GET /api/chats` resolves a whole page with set-based queries and one Redis `MGET` instead of a per-chat N+1, and is paged (`limit`/`offset`). A 142-chat account loads in ~20 ms instead of ~160 ms
- **Two-Factor Authentication**: TOTP authenticator enrollment, login challenge, and 10 single-use backup codes
- **Media Sharing**: Upload/download images with authenticated access control
- **Message Forwarding**: With attribution, hidden attribution, and cross-chat search — a forwarded message is re-sealed **fresh** for every destination, never copied
- **Full-Text Search**: FTS5-powered search across plaintext messages
- **Message Reactions**: Emoji reactions with toggle
- **Thread Replies**: Reply/quote with thread view
- **Polls**: Interactive single-choice voting, with an optional correct-answer key
- **Disappearing Messages**: TTL-based auto-deletion
- **Scheduled Messages**: Send later with server-side dispatch
- **Presence & Status**: Online/offline/last-seen with live indicators
- **Blocking**: Symmetric block list — the conversation is hidden and the send is refused *before* anything is sealed
- **Device & Session Management**: List and revoke your own devices and signed-in sessions
- **Profile Editing**: Display name, bio and username, validated server-side
- **Voice Notes, Link Previews & Channel Analytics**: recorded audio with a waveform, fetched page previews, and a channel dashboard that computes **real** numbers — a figure that does not exist is shown as `—`, never invented

### 4. Security and release gates

Phone and password registration requires an SMS code. The HTTPS web client uses memory for access tokens and an HttpOnly refresh cookie on the same origin. Sealed rooms accept encrypted text. Uploads, voice notes, scheduling and polls require an unsealed room. Translation and voice transcription are unavailable. Account requests require manual review.

### 5. User Experience & Testing
- **1-Click Multi-Account Tester**: Toggle between **Alice Walker**, **Bob Vance**, **Charlie Smith**, **Diana Prince** instantly
- **Interactive WebRTC Voice/Video Call Modal**: Mute, camera toggle, active timer
- **Telegram Glassmorphism Dark Theme**: Custom dark palette (`#0e1621`, `#17212b`, `#2b5278`, `#3fc5f0`), custom scrollbars, pulsing presence dots
- **E2EE Incognito Browser Tests**: 10 comprehensive tests with isolated browser contexts

---

## 📱 Free OTP Setup — Email, SMS Relay or Dev Code (No Paid Provider Required)

**Develop and test the complete sign-in flow — **phone or email** — without any paid account.**

| Mode | Command | Cost |
|------|---------|------|
| **Zero-config (default)** | `cd backend && npm run dev` | **Free** — OTP code echoed in UI with "Autofill" button |
| **Real email (SMTP)** | `EMAIL_PROVIDER=smtp EMAIL_SMTP_HOST=… EMAIL_SMTP_FROM=…` | **Free** — the server speaks SMTP itself; no gateway, no per-message bill |
| **Webhook inspection** | `npm run dev:webhook` + `SMS_PROVIDER=webhook` | **Free** — Full webhook payload logged to console |
| **Automated tests** | `npm --prefix backend run test:otp` | **Free** — 24 OTP regression checks |

**How it works:** In development (`NODE_ENV !== production`), the backend automatically uses a test provider that logs OTPs to console and returns them in the API response as `devCode`. The frontend shows a **"Dev code: 123456 [Autofill]"** banner — click to auto-fill and sign in instantly.

**One field, two channels.** The sign-in screen asks for an **identifier**: an address with an `@`
goes **by email**, a number goes **by SMS**. The server classifies it
(`backend/src/services/identifier.service.ts`), answers with the `channel` it used, and stores an
email account in `users.email` (`users.phone_number` is nullable) — the account is created on the
first verified code.

> **📖 Full documentation:** [docs/FREE_SMS_SETUP.md](./docs/FREE_SMS_SETUP.md) — includes webhook server setup, production provider configuration, troubleshooting, and security notes.

Production email requires SMTP. Phone registration and SMS login require a real SMS provider. The development relay is a simulator and refuses to run on Azure or in production.

> **The OTP screen exists on both clients.** The browser has it in the auth modal; the **phone**
> has its own code mode on the sign-in screen (`mobile/src/screens/LoginScreen.tsx`) — identifier,
> code, and the 2FA challenge the server may answer. Real delivery still needs live provider
> credentials (an SMTP account for email, a gateway for SMS). See `docs/CAPABILITY_MATRIX.md`
> § "The honest gaps".

---

## Release evidence

Current results and limitations are in [the release checklist](docs/RELEASE_REMEDIATION.md). Earlier test counts and Azure observations apply only to their original revisions.

## 📁 Project Structure

```
messagingproject/
├── backend/
│   ├── src/
│   │   ├── config/index.ts            # Server configuration
│   │   ├── db/
│   │   │   ├── schema.ts              # Authoritative SQLite schema (node:sqlite)
│   │   │   ├── schema.sql             # Readable snapshot of the same schema (diffed by a test)
│   │   │   └── index.ts               # SQLite engine, migrations & demo seed
│   │   ├── types/protocol.ts          # Shared WebSocket protocol & types
│   │   ├── http/routes.ts             # Express REST endpoints (92 routes)
│   │   ├── services/
│   │   │   ├── auth.service.ts        # Auth & demo user management
│   │   │   ├── chat.service.ts        # Direct chats & membership
│   │   │   ├── chatAdmin.service.ts   # Member add/remove/re-role/leave
│   │   │   ├── message.service.ts     # Message persistence & receipts
│   │   │   ├── presence.service.ts    # Socket connection pooling & presence
│   │   │   ├── push.service.ts        # Web Push notifications
│   │   │   ├── signalProtocol.service.ts # E2EE Signal Protocol
│   │   │   ├── senderKey.service.ts   # Group sender-key wraps (unsigned — see SECURITY WARNING)
│   │   │   ├── analytics.service.ts   # Channel dashboard (real numbers only)
│   │   │   ├── otp.service.ts         # OTP over SMS or email (free providers first)
│   │   │   ├── email.service.ts      # SMTP client for the email OTP channel (no gateway)
│   │   │   ├── identifier.service.ts # Phone-vs-email classification of one identifier
│   │   │   ├── media-storage.service.ts # Local-disk (default) or S3-compatible media storage
│   │   │   └── turn.service.ts        # TURN credential minting (bundled coturn)
│   │   ├── ws/
│   │   │   ├── gateway.ts             # WebSocket server & event router
│   │   │   ├── rateLimiter.ts         # Per-connection frame rate limiting
│   │   │   └── handlers/              # auth, message, presence, typing, edit, delete,
│   │   │                              #   pin, reaction, read-receipt, keyExchange,
│   │   │                              #   webrtc, dashboard
│   │   ├── test/                      # 32 files; the 20 default-chain suites run 782 checks
│   │   └── server.ts                  # Server entry point
│   ├── test/                          # E2EE encryption & signal integration suites
│   ├── package.json
│   └── tsconfig.json
│
├── client/
│   ├── src/
│   │   ├── components/
│   │   │   ├── AuthModal.tsx          # Login, OTP & 1-Click demo selector
│   │   │   ├── ChatHeader.tsx         # Peer status, typing, call buttons
│   │   │   ├── ChatList.tsx           # Sidebar with live search & badges
│   │   │   ├── MessageArea.tsx        # Speech bubbles & checkmarks
│   │   │   ├── MessageInput.tsx       # Auto-growing textarea & emoji picker
│   │   │   ├── SafetyNumberModal.tsx  # Trust-on-first-use verification
│   │   │   ├── TwoFactorModal.tsx     # TOTP enrolment, backup codes
│   │   │   ├── SettingsModal.tsx      # Profile, devices, sessions, block list
│   │   │   ├── CallModal.tsx          # WebRTC voice/video call overlay
│   │   │   ├── PollCard.tsx           # Interactive voting
│   │   │   ├── GlobalSearchModal.tsx  # FTS search & AI smart replies
│   │   │   ├── HistoryTransferModal.tsx # Device-to-device history transfer (paste a code)
│   │   │   └── ...                    # 37 components in total
│   │   ├── services/                  # 19 services
│   │   │   ├── api.ts                 # REST API client
│   │   │   ├── ws.ts                  # Resilient WebSocket client
│   │   │   ├── e2ee.ts                # E2EE orchestration & sealing rules
│   │   │   ├── signalClient.ts        # E2EE Signal Protocol client
│   │   │   ├── signalStore.ts         # IndexedDB key material & trust pins
│   │   │   ├── historyTransferCrypto.ts # Ephemeral X25519 + HKDF + AES-GCM for a transfer
│   │   │   ├── openRetry.ts           # Bounded retry for a message that beats its session
│   │   │   ├── storage.ts             # Offline cache, outbox & IndexedDB transactions
│   │   │   ├── device.ts              # Server-assigned Signal device id
│   │   │   ├── e2eeGroup.service.ts   # Sender keys for group chats
│   │   │   └── sound.ts               # Web Audio API synthesizer
│   │   ├── types/index.ts             # TypeScript interfaces
│   │   ├── App.tsx                    # Root orchestrator
│   │   ├── index.css                  # Telegram Glassmorphism design
│   │   └── main.tsx                   # Client entry point
│   ├── tests/                         # Vitest unit suite (11 test files, 80 checks)
│   ├── vite.config.ts
│   └── package.json
│
├── mobile/
│   ├── src/
│   │   ├── services/
│   │   │   ├── api.ts                 # REST client with single-flight token renewal
│   │   │   ├── ws.ts                  # WebSocket with browser-parity backoff
│   │   │   ├── signalClient.ts        # E2EE Signal Protocol client (parity with client/)
│   │   │   ├── signalStore.ts         # SecureStore-backed key material + trust pins
│   │   │   ├── openRetry.ts           # Bounded retry for a message that beats its session
│   │   │   ├── device.ts              # Server-assigned Signal device id
│   │   │   ├── session.ts             # Session persistence (expo-secure-store)
│   │   │   ├── offlineStorage.ts      # Durable cache of decrypted message bodies
│   │   │   ├── textDecoderPolyfill.ts # utf-16le TextDecoder for Expo's runtime
│   │   │   ├── e2eeGroup.service.ts   # Sender keys for group chats
│   │   │   ├── historyTransfer.service.ts # Device-to-device history transfer
│   │   │   ├── historyTransferCrypto.ts   # Ephemeral X25519 + HKDF + AES-GCM for a transfer
│   │   │   └── ...                    # 39 services: 2FA, devices, sessions, block,
│   │   │                              #   search, polls, threads, scheduled, forwarding,
│   │   │                              #   chat settings, profile, voice notes, link previews
│   │   ├── components/                # 39 components: MessageBubble, MessageInput,
│   │   │                              #   SafetyNumberModal, DeviceManagementSheet,
│   │   │                              #   HistoryTransferSheet, …
│   │   ├── context/AppContext.tsx     # App state, session & chat orchestration
│   │   ├── navigation/AppNavigator.tsx
│   │   ├── screens/                   # Login, ChatList, Chat, Settings
│   │   └── types/index.ts
│   ├── __tests__/                     # jest-expo suite (71 files, 793 checks)
│   ├── test/                          # In-memory mocks & the utf-8-only TextDecoder stand-in
│   └── package.json
│
├── tests/agents/                      # Playwright E2E — ten suites, 73 checks
│   ├── base.ts                        # Shared agent harness (bounded teardown, diagnostics)
│   ├── auth.test.ts
│   ├── direct-messaging.test.ts
│   ├── group-messaging.test.ts
│   ├── e2ee-messaging.test.ts
│   ├── e2ee-incognito.test.ts         # 10 E2EE incognito tests
│   ├── multi-device-sync.test.ts
│   ├── parallel-runner.test.ts
│   ├── presence-typing.test.ts
│   └── webrtc-calling.test.ts
│
├── docs/
│   ├── APP_GAP_PLAN.md                # The app-gap plan (Phases 0–6)
│   ├── CAPABILITY_MATRIX.md           # Backend vs browser vs mobile — verified state
│   └── FREE_SMS_SETUP.md              # Complete free SMS documentation
│
├── scripts/
│   ├── verify-deploy-config.mjs       # Deployment gate: 46 file-level checks
│   ├── verify-production-seed.mjs     # Deployment gate: 4 production-seed scenarios
│   └── sync.mjs
│
├── Dockerfile                         # Multi-stage: client build → backend build → runtime
├── docker-compose.yml                 # App + Redis + named volumes
├── docker-compose.coturn.yml          # The self-hosted TURN server (never auto-loaded)
├── .env.example                       # Every variable the server reads
├── playwright.config.ts
├── run-agent-tests.js                 # Per-suite runner for the browser agent gate
├── webhook-server.mjs                 # Free SMS webhook server
└── package.json                       # Root scripts (dev, build, test:*, verify:deploy)
```

---

## 🚀 Quick Start Guide

### 1. Start the Backend and the Web Client Together
```bash
# From the repository root — backend on :4000, web client on :3000
npm install
npm --prefix backend install
npm --prefix client install
npm run dev
```
- Web client: `http://localhost:3000`
- REST API: `http://localhost:4000/api`
- WebSocket Server: `ws://localhost:4000/ws`
- Health Check: `http://localhost:4000/api/health`

To run them separately instead, use `npm run dev:backend` and
`npm run dev:client` in two terminals.

### 2. Start Free SMS Webhook Server (Optional - for webhook mode)
```bash
# Terminal 3
npm run dev:webhook
# Webhook available at http://localhost:8080/otp
```

> **You do not need this for the email channel.** `EMAIL_PROVIDER=smtp` sends
> the code over SMTP with no extra process; the webhook server is only the
> bridge for the SMS channel.

### 3. Open the App
- Open `http://localhost:3000` in your browser
- Open a second incognito or split window at `http://localhost:3000`
- Log in as **Alice** in Window 1 and **Bob** in Window 2 to test instant bidirectional messaging, live typing indicators, and real-time read receipts!

### 4. Run Automated Tests
```bash
# Backend tests — the default chain runs every suite (782 checks across 20 suites)
cd backend && npm test

# The OTP suite (24 more checks) is not in the default chain
cd backend && npm run test:otp

# Phase 1 integration (requires live backend)
cd backend && npm run dev          # Terminal 1
cd backend && npm run test:phase1  # Terminal 2

# Sync tests (requires Redis)
cd backend && npm run test:sync

# Browser unit tests (vitest) + both typechecks
npm --prefix client run test:ci

# Mobile client suite (jest-expo — no emulator, no device needed)
npm run test:mobile

# The deployment-configuration gate (no Docker needed)
npm run verify:deploy

# E2EE incognito browser tests
npx playwright test tests/agents/e2ee-incognito.test.ts --project=chromium --headed

# The full browser agent gate — 73 checks across ten suites
# Run it against a FRESH backend/messaging.db: a long-lived dev database
# accumulates hundreds of groups. The browser's chat list is paged now, so
# that no longer times the stress test out, but a fresh database still
# keeps the run deterministic. See QA_REPORT.md
# § "Playwright agent E2E — 2026-11-29".
npm run dev            # terminal 1
npx playwright test tests/agents --project=chromium
```

> **Run the mobile suite on its own.** Jest's 5-second per-test timeout is
> tight enough that a concurrent client vitest run pushes three
> component-render suites over it; those failures vanish when the suite runs
> alone. The count must never shrink — see `TEST_RESULTS.md` §
> [count-monotonicity rule](./TEST_RESULTS.md).

---

## 🔧 TURN Server for WebRTC (Production) — the bundled coturn is free

When Docker is available, run the coturn server for WebRTC behind NAT. **This
is the default, and it costs nothing**: the server mints real HMAC-SHA1
credentials with `TURN_SHARED_SECRET`, which is the same secret coturn
verifies. A managed provider (`METERED_API_KEY`) is supported but **optional** —
it is not required, and nothing in the stack depends on it.
```bash
docker compose -f docker-compose.yml -f docker-compose.coturn.yml up -d
```

The file is named `docker-compose.coturn.yml` and **not**
`docker-compose.override.yml` on purpose: Compose auto-loads an override file,
so an override that pinned a development TURN secret would silently leak into
a production stack. Include it explicitly instead. It reads the same
`TURN_SHARED_SECRET` as the backend, so the credentials the server generates
are the ones coturn accepts; `TURN_REALM` sets the realm and
`TURN_COTURN_EXTRA_ARGS` can enable TLS.

> **`TURN_URLS` must name an address the *browser* can reach.** The server
> hands it to the browser, so `turn:coturn:3478` (a Docker-internal hostname)
> would never work. Point a DNS name at the host and set
> `TURN_URLS=turn:turn.example.com:3478` in `.env`. The coturn file does not
> override it.

The backend will automatically serve TURN credentials to clients via `/api/turn-credentials`.

---

## 🚀 Deploying to a server

The repository ships a production image: the `Dockerfile` builds the browser
client and the backend, runs the server as the unprivileged `node` user and
answers `/api/health`. `docker-compose.yml` adds Redis and three named volumes
(the SQLite database, the uploaded media, the Redis append-only file).

```bash
# 1. Copy the example environment file and edit it
cp .env.example .env

# 2. Bring the stack up
docker compose up -d --build

# 2b. ...with the bundled TURN server as well (calls work behind NAT)
docker compose -f docker-compose.yml -f docker-compose.coturn.yml up -d --build
```

Before you start the stack, check the configuration itself — this needs no
Docker and no running server:

```bash
npm run verify:deploy
```

It runs **46 file-level checks** over the compose files, the Dockerfile and the
ignore rules, plus **4 production-seed scenarios** in a child process (demo
accounts, the AI bot's password, and the seed log). Both halves are
mutation-checked: a deliberate defect in either one fails the gate.

The server refuses to start in production mode without these three:

| Variable | Why |
|---|---|
| `JWT_SECRET` | ≥ 32 characters. It signs every access token; an ephemeral secret would invalidate every session on restart. |
| `TURN_SHARED_SECRET` | ≥ 16 characters, and it must match coturn's `static-auth-secret`. |
| `TURN_URLS` | e.g. `turn:turn.example.com:3478,turns:turn.example.com:5349`. Without it the app starts but calls cannot connect outside your LAN. |

Two more are **not** fatal but decide whether a feature works:

| Variable | Effect when it is missing |
|---|---|
| `EMAIL_PROVIDER` (`smtp` / `console`) + `EMAIL_SMTP_*` | The server starts, but **every OTP sign-in request fails** in production (the provider is mandatory there). Outside production it falls back to `console` and echoes the code as `devCode`. |
| `SMS_PROVIDER` (`webhook` / `test` — free; `twilio` / `vonage` — paid, optional) + its credentials | Only needed if the code should go to a **handset**. The **email** channel is the free default and works without it. If `SMS_PROVIDER` is unset and the identifier is a phone number, that sign-in fails. See [FREE_SMS_SETUP.md](./docs/FREE_SMS_SETUP.md). |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Browser push is disabled and the app says so, instead of failing. Generate the pair once with the backend's `web-push.generateVAPIDKeys()`. **Web Push is free** — there is no paid push provider in the loop. |

`CORS_ORIGIN` must name the origin the browser client is served from, and
`DB_PATH` / `UPLOADS_DIR` must point at the mounted volumes (the compose file
already sets them to `/app/data` and `/app/uploads`).

> **The development database is not a production database.** It holds five seeded
> accounts — Alice, Bob, Charlie and Diana (password `password123`) plus the
> built-in "Aether AI Assistant". Change those passwords or delete the accounts
> before exposing the server.

**In a production deployment those demo accounts are not created at all.** The
server seeds them only when it is not in production mode, or when
`SEED_DEMO_USERS=true` is set explicitly (for a deliberate public demo). The
built-in AI bot is always seeded, but in production it has **no password** and
cannot be signed into. Register the first real account with
`POST /api/auth/register`.

**Local `.env` files never reach the image.** The build context excludes
`.env` at every depth (`.dockerignore` has `**/.env`), so a `client/.env` with
a local `VITE_WS_URL` or a `backend/.env` with real credentials cannot be baked
into the image. The browser client falls back to the origin it was served from,
so the production bundle talks to the same host that serves it.

> **The client and the API are served from one host.** The image serves the
> built browser client and `/api` from the same Express process, so put a
> reverse proxy (nginx, Caddy, Traefik) in front of port 4000 and terminate
> TLS there. The WebSocket endpoint is `/ws` on the same host.

---

## 📖 Documentation

| Document | Description |
|----------|-------------|
| [CAPABILITY_MATRIX.md](./docs/CAPABILITY_MATRIX.md) | What the backend, the browser and the phone can *actually* do — every row read out of the code, with § "The honest gaps" |
| [APP_GAP_PLAN.md](./docs/APP_GAP_PLAN.md) | The app-gap plan (Phases 0–6) and what each phase landed |
| [FREE_SMS_SETUP.md](./docs/FREE_SMS_SETUP.md) | Complete free SMS/OTP setup guide |
| [TODO.md](./TODO.md) | Detailed completion checklist |
| [TEST_RESULTS.md](./TEST_RESULTS.md) | Latest test results & progress |
| [QA_REPORT.md](./QA_REPORT.md) | Security & reliability audit |
| [AGENTS.md](./AGENTS.md) | Architecture notes, gotchas and the verification snapshots |
| [E2EE Implementation](./client/src/services/e2ee.ts) | E2EE orchestration, sealing rules, safety numbers |
| [Signal Client](./client/src/services/signalClient.ts) | Signal Protocol client, trust model, key management |
| [Group E2EE](./client/src/services/e2eeGroup.service.ts) | Sender keys, server-substitution risk (SECURITY WARNING) |

---

## 🔐 E2EE Trust Model (Critical Security Notice)

**Direct chats are encrypted automatically.** The server stores only public key
halves (`identity_keys`, `signed_prekeys`, `one_time_prekeys`); it cannot read a
sealed body. What is **opt-in** is the *active MITM protection* — the safety
number comparison that pins a peer's identity key. A direct chat is sealed
whether or not you have ever tapped "Mark as Verified".

### What You Get Without Any Verification
- **Trust-On-First-Use (TOFU)**: first contact accepts the server-provided identity key
- **Passive protection**: an eavesdropper on the wire, or a server that only reads
  stored rows, sees ciphertext
- **No active MITM protection**: a server that substitutes the peer's key on the
  first contact is not detected, because nobody compares the fingerprint

### What Verification Adds
- **With verification**: a substituted key is detected, the client refuses it, and
  the only way past it is a deliberate "Mark as Verified" by the user

### Verify Safety Number Flow
1. Open a **direct** chat → tap the shield in the header ("Verify Safety Number")
2. Compare the 60-digit safety number (12 groups of 5 digits) via manual comparison
3. Tap "Mark as Verified" (both users)
4. Client records the explicit trust decision **for that device link** and adopts the key the number was derived from; future key changes are refused until the user verifies again

The same flow is available in the browser client and in the Expo mobile client
(`mobile/src/components/SafetyNumberModal.tsx`). Both derive the *same* number
from the same two identity keys, so a phone user and a browser user can compare
it with each other.

### Group Chat Limitation
Group E2EE uses **sender keys**. The server stores wrapped sender keys **signed by the sending device's Ed25519 identity key**. The recipient verifies the signature against the key the directory publishes for that device **before** accepting the chain, and pins the key (TOFU + explicit safety-number verification). A wrap the server minted cannot carry a valid signature for a device the recipient already trusts, so a forged wrap is refused instead of opened.

What this does **not** cover:
- A **brand-new** device link is trusted on first use (TOFU), exactly as a direct message is. A server that invents a new device id can mint a wrap for it. Comparing safety numbers out of band is what catches that.
- Group sender chains remain account-scoped. A second device cannot replace the active publisher. Concurrent sending from two devices remains unsupported.

### Per-Message Encryption Status
The UI shows per-message encryption badges (encrypted vs. unencrypted) because:
- Groups and channels are not sealed — they use sender keys, and the browser's
  edit and schedule paths carry plaintext, so the client refuses them there
- Saved messages are never sealed
- The UI must NOT blanket-claim encryption for every message

---

## 🌐 GitHub Repository

**Repository:** https://github.com/hemanthkunta/Twine

The latest work implements **signed group sender-key wraps** and **`@ai` routing in sealed chats** (Item 5). Group wraps are now signed by the sending device's Ed25519 identity key; the recipient verifies the signature and pins the key (TOFU + explicit safety-number verification), closing the server-minted-wrap impersonation hole. An `@ai` trigger in a sealed chat is **routed** into the assistant's direct chat (`usr_ai_bot`, plaintext) so no plaintext ever enters the sealed conversation. The assistant answers honestly that it cannot read a sealed conversation.

Previous work replaced the **paid** providers with **free** ones, without weakening a single behaviour: the one-time code goes **by email over SMTP** (a hand-written SMTP client — no gateway, no per-message bill) or by the existing free SMS webhook, one `identifier` field carries either a phone number or an address, media lives on **local disk** by default with an **S3-compatible** backend (MinIO, Cloudflare R2 — both free tiers) when you want one, TURN is the **bundled coturn** with the managed Metered key optional, and the **Web Push** path was already free (VAPID) — the old "FCM/APNs are paid and blocking us" framing was wrong; the mobile push blocker is a custom build, not a fee. The email accounts live in a new nullable `users.email` column, migrated in place with a foreign-key-safe table rebuild. The browser's **chat list is now paged** — an account with hundreds of conversations no longer downloads all of them (the filters and the search moved to the server, and a conversation outside the loaded window can still be opened). **Every request body is now described once** — all 41 bodies the server accepts used to be checked one by one with an ad-hoc `if (!field)` and none of them checked a type; each has a schema now, and a missing value keeps the route's exact wording and its exact code. The app also **ships on Azure** — `https://twine-app.azurewebsites.net/` — and the whole Playwright agent gate was re-run against the **artifact Azure serves** rather than the development server (**73/73, 0 failed, 0 retries consumed**, in one command). Everything is committed and pushed to `main`: 830 backend checks in the default chain (806 with OTP), an 819-check mobile suite with full feature parity, a 119-check browser unit gate, a 73-check browser agent gate, a deployment gate (`npm run verify:deploy` — 46 file-level checks + 4 production-seed scenarios), free OTP setup, 2FA, E2EE incognito tests and TURN configuration. Real SMS/email delivery to a handset or a mailbox, the Docker image build and a live S3 bucket are still pending.
