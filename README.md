# Twine — Telegram-Grade Real-Time Messaging Platform

A full-stack, cloud-first messaging platform architecture inspired by Telegram with end-to-end encryption foundations, real-time WebSocket protocol, multi-device sync, presence tracking, live typing indicators, delivery & read receipts, and WebRTC calling UI.

---

## 🌟 Features Implemented

### 1. Architecture & Protocol Layer
- **WebSocket Protocol Engine**: Monotonically sequenced JSON frame envelope (`seq`, `type`, `payload`, `correlation_id`, `timestamp`).
- **Connection Registry & Multi-Device Pooling**: Handles concurrent socket connections per user.
- **Heartbeat / Keepalive**: Automatic client ping and presence updates (`presence:heartbeat`).
- **Optimistic UI with Message ACKs**: Instant client rendering followed by server confirmation (`chat:message_ack`).

### 2. Real-Time Chat & Social Engine
- **Instant 1:1 Messaging**: Sub-millisecond fan-out to recipient sockets.
- **Live Typing Indicators**: Debounced `"typing..."` broadcast to chat peers with animated pulse waves.
- **Delivery & Read Receipts**:
  - $\checkmark$ **Sent** (Single grey tick)
  - $\checkmark\checkmark$ **Delivered** (Double grey ticks upon socket delivery)
  - $\checkmark\checkmark$ **Read** (Double cyan ticks upon recipient viewing chat)
- **Audio Feedback**: Subtle synthesized sound effects using the Web Audio API for message sent and received events.
- **E2EE Payload Model**: Database and protocol support for `ciphertext_payload` and prekey bundles. E2EE is **opt-in** — users must verify safety numbers for active MITM protection. See [E2EE Documentation](./client/src/services/e2ee.ts).

### 3. Core Features (All Working)
- **Groups & Channels**: Create groups and broadcast channels with member management and posting enforcement
- **Batched, Paged Chat List**: `GET /api/chats` resolves a whole page with set-based queries and one Redis `MGET` instead of a per-chat N+1, and is paged (`limit`/`offset`). A 142-chat account loads in ~20 ms instead of ~160 ms
- **Two-Factor Authentication**: TOTP authenticator enrollment, login challenge, and 10 single-use backup codes
- **Media Sharing**: Upload/download images with authenticated access control
- **Message Forwarding**: With attribution, hidden attribution, and cross-chat search
- **Full-Text Search**: FTS5-powered search across plaintext messages
- **Message Reactions**: Emoji reactions with toggle
- **Thread Replies**: Reply/quote with thread view
- **Polls**: Interactive single-choice voting
- **Disappearing Messages**: TTL-based auto-deletion
- **Scheduled Messages**: Send later with server-side dispatch
- **Presence & Status**: Online/offline/last-seen with live indicators

### 4. Security (All Tests Passing)
- **200/200 Backend Checks Passing in the default chain** (2026-11-29; 224 with the OTP suite): Schema, Security, Comprehensive, 2FA, Core, Forward/FTS, Analytics, Poll, Chat-admin, Route-contract
- **Playwright Agent E2E**: **67/67 — 0 failed, 0 flaky** across nine suites (auth, direct/group messaging, E2EE incl. incognito, presence/typing, WebRTC, multi-device sync, parallel agents), re-verified 2026-11-29 — see TEST_RESULTS.md
- **Per-installation Signal devices**: every browser profile / app install gets its own Signal device id, so linking a second device no longer invalidates the first one's sessions (see QA_REPORT.md)
- **Per-device-link trust**: the identity-key pin is scoped to the peer *device* (not the account), so two installations of one account no longer overwrite each other's pin and refuse each other's keys (see QA_REPORT.md)
- **Durable decrypted history**: the offline cache never lets a "could not decrypt" placeholder replace a body it already holds, the decrypt path always uses the device id the server confirmed for the installation, and the ratchet that spends a single-use message key is committed in the *same* transaction as the body it unlocked — so a reload can no longer strand a message (see QA_REPORT.md)
- **Security Audit**: SQL Injection, JWT tampering, IDOR, XSS, DoS — all 11 checks secure
- **E2EE Foundations**: Signal Protocol key exchange, prekey bundles, safety numbers
- **Web Push**: VAPID configured, service worker ready
- **JWT Security**: Fixed secret, signature verification, tamper rejection

### 5. User Experience & Testing
- **1-Click Multi-Account Tester**: Toggle between **Alice Walker**, **Bob Vance**, **Charlie Smith**, **Diana Prince** instantly
- **Interactive WebRTC Voice/Video Call Modal**: Mute, camera toggle, active timer
- **Telegram Glassmorphism Dark Theme**: Custom dark palette (`#0e1621`, `#17212b`, `#2b5278`, `#3fc5f0`), custom scrollbars, pulsing presence dots
- **E2EE Incognito Browser Tests**: 10 comprehensive tests with isolated browser contexts

---

## 📱 Free SMS / OTP Setup (No Paid Provider Required)

**Develop and test the complete phone OTP flow without any paid SMS account.**

| Mode | Command | Cost |
|------|---------|------|
| **Zero-config (default)** | `cd backend && npm run dev` | **Free** — OTP code echoed in UI with "Autofill" button |
| **Webhook inspection** | `npm run dev:webhook` + `SMS_PROVIDER=webhook` | **Free** — Full webhook payload logged to console |
| **Automated tests** | `npm run test:otp` | **Free** — 24 OTP regression checks |

**How it works:** In development (`NODE_ENV !== production`), the backend automatically uses a test provider that logs OTPs to console and returns them in the API response as `devCode`. The frontend shows a **"Dev code: 123456 [Autofill]"** banner — click to auto-fill and sign in instantly.

> **📖 Full documentation:** [docs/FREE_SMS_SETUP.md](./docs/FREE_SMS_SETUP.md) — includes webhook server setup, production provider configuration, troubleshooting, and security notes.

**Production only:** Twilio, Vonage, or a custom webhook endpoint are required when `NODE_ENV=production`. The app refuses to start without one.

---

## 📊 Completion Status: **CORE MVP COMPLETE — PRODUCTION VERIFICATION PENDING**

| Category | Progress | Details |
|----------|----------|---------|
| **Core Messaging MVP (Phase 1-2)** | **100% (code)** | All 200 default-chain backend checks pass; real SMS/push delivery unverified |
| **Production-Ready Security (Phase 3)** | **~60%** | 11/11 security checks; 2FA done; E2EE still opt-in |
| **E2EE & Encryption** | **Built, opt-in** | Signal Protocol foundations; safety-number verification; group sender-keys carry a documented server-substitution risk |
| **2FA** | **100%** | TOTP + 10 single-use backup codes, 31/31 checks; enrol/disable/backup codes now work **on the phone** too |
| **Sync & Multi-Device** | **100%** | 5/5 cross-platform sync tests (requires Redis) |
| **Free SMS/OTP** | **Adapters ready** | Webhook + devCode verified; real provider delivery unverified |
| **TURN/WebRTC Config** | **Configured** | coturn compose + credential endpoint ready; not load-tested |
| **Extensibility (Phase 4)** | **In Progress** | Bot API, AI, federation planned |
| **Mobile Platform** | **Feature parity reached** | Expo/React Native app, **528/528 checks** (jest-expo), **run on a real Android phone**, and now carrying the browser's feature set: 2FA, devices/sessions, blocking, profile editing, search, polls, threads, scheduled messages, forwarding, disappearing timers, clear history, mute, link previews, voice notes, reactions, edit/delete/pin, group & channel administration, channel creation |
| **Enterprise (Phase 5)** | **Planned** | Org controls, compliance, plugins |

**Test Results: 200/200 backend checks in the default chain** (224 with the OTP
suite) — verified 2026-11-29; Playwright agent E2E **67/67** the same day

| Test Suite | Passed | Total |
|------------|--------|-------|
| schema | 6 | 6 |
| security | 11 | 11 |
| comprehensive | 30 | 30 |
| 2fa | 31 | 31 |
| core | 28 | 28 |
| forward/fts | 12 | 12 |
| analytics | 17 | 17 |
| poll | 13 | 13 |
| chat-admin | 40 | 40 |
| route-contract | 12 | 12 |
| **Total (default chain)** | **200** | **200** |
| otp (not in the default chain) | 24 | 24 |

**Mobile client: 528/528 checks passing across 53 suites** (`npm run test:mobile`,
jest-expo, verified 2026-12-01) — the service layer, including a real Signal
round trip, plus the whole feature set above. No emulator or device is needed
for the suite. The app was additionally **run on a real Android phone**
(vivo I2202, Expo Go SDK 57): login → chat list → conversation → send → receive
→ restart → backend outage → token renewal, with **eleven** product defects
found and fixed on the way, plus **eight more** found by a code review of those
changes (see `QA_REPORT.md` § "Mobile on-device verification" and § "What a
code review of the committed changes found"). A **release** bundle was not
built — the device run used Expo Go. The features added after that run are
covered by the suite but were **not** re-driven on the phone.

**Known limits, stated plainly:** mobile file attachments need
`expo-document-picker`, mobile push needs `expo-notifications` and a custom
build (Expo Go delivers no remote push on Android), mobile calls need a custom
build with `react-native-webrtc`, and every AI endpoint is keyword/rule
matching rather than a model. See `docs/CAPABILITY_MATRIX.md` § "The honest
gaps".

---

## 📁 Project Structure

```
messagingproject/
├── backend/
│   ├── src/
│   │   ├── config/index.ts            # Server configuration
│   │   ├── db/
│   │   │   ├── schema.sql             # PostgreSQL reference schema
│   │   │   └── index.ts               # SQLite engine & demo seed data
│   │   ├── types/protocol.ts          # Shared WebSocket protocol & types
│   │   ├── services/
│   │   │   ├── auth.service.ts        # Auth & demo user management
│   │   │   ├── chat.service.ts        # Direct chats & membership
│   │   │   ├── message.service.ts     # Message persistence & receipts
│   │   │   ├── presence.service.ts    # Socket connection pooling & presence
│   │   │   ├── push.service.ts        # Web Push notifications
│   │   │   ├── signalProtocol.service.ts # E2EE Signal Protocol
│   │   │   └── otp.service.ts         # OTP/SMS providers
│   │   ├── ws/gateway.ts              # WebSocket server & event router
│   │   ├── http/routes.ts             # Express REST endpoints
│   │   ├── test/                      # 10 suites in the default chain (200 checks)
│   │   └── server.ts                  # Server entry point
│   ├── package.json
│   └── tsconfig.json
│
├── client/
│   ├── src/
│   │   ├── components/
│   │   │   ├── AuthModal.tsx          # Login & 1-Click demo selector
│   │   │   ├── ChatHeader.tsx         # Peer status, typing, call buttons
│   │   │   ├── ChatList.tsx           # Sidebar with live search & badges
│   │   │   ├── MessageArea.tsx        # Speech bubbles & checkmarks
│   │   │   ├── MessageInput.tsx       # Typing emitter & emoji picker
│   │   │   ├── UserAvatar.tsx         # Avatar with online indicator ring
│   │   │   ├── MessageStatus.tsx      # Message checkmark receipts
│   │   │   ├── UserStatusBadge.tsx    # Live presence status
│   │   │   ├── CallModal.tsx          # WebRTC voice/video call overlay
│   │   │   └── NewChatModal.tsx       # User directory search modal
│   │   ├── services/
│   │   │   ├── api.ts                 # REST API client
│   │   │   ├── ws.ts                  # Resilient WebSocket client
│   │   │   ├── signalClient.ts        # E2EE Signal Protocol client
│   │   │   └── sound.ts               # Web Audio API synthesizer
│   │   ├── types/index.ts             # TypeScript interfaces
│   │   ├── App.tsx                    # Root orchestrator
│   │   ├── index.css                  # Telegram Glassmorphism design
│   │   └── main.tsx                   # Client entry point
│   ├── tests/agents/                  # Playwright E2E tests
│   │   ├── e2ee-incognito.test.ts     # 10 E2EE incognito tests
│   │   └── ...                        # Auth, direct, group, WebRTC, sync tests
│   ├── vite.config.ts
│   └── package.json
│
├── mobile/
│   ├── src/
│   │   ├── services/
│   │   │   ├── signalClient.ts         # E2EE Signal Protocol client (parity with client/)
│   │   │   ├── signalStore.ts          # SecureStore-backed key material + trust pins
│   │   │   ├── device.ts               # Server-assigned Signal device id
│   │   │   ├── session.ts              # Session persistence (expo-secure-store)
│   │   │   ├── offlineStorage.ts       # Durable cache of decrypted message bodies
│   │   │   ├── textDecoderPolyfill.ts  # utf-16le TextDecoder for Expo's runtime
│   │   │   └── e2eeGroup.service.ts    # Sender keys for group chats
│   │   ├── components/                 # ChatListItem, MessageBubble, MessageInput, …
│   │   └── screens/                    # Login, ChatList, Chat, Settings
│   ├── __tests__/                      # jest-expo suite (528 checks)
│   ├── test/mocks/                     # In-memory expo-secure-store / expo-crypto / AsyncStorage
│   └── package.json
│
├── docs/
│   └── FREE_SMS_SETUP.md              # Complete free SMS documentation
│
├── docker-compose.coturn.yml            # Optional self-hosted TURN server (coturn)
├── docker-compose.yml
├── webhook-server.mjs                  # Free SMS webhook server
└── package.json                        # Root scripts (dev:webhook added)
```

---

## 🚀 Quick Start Guide

### 1. Start the Backend Server
```bash
cd backend
npm install
npm run dev
```
- REST API: `http://localhost:4000/api`
- WebSocket Server: `ws://localhost:4000/ws`
- Health Check: `http://localhost:4000/api/health`

### 2. Start Free SMS Webhook Server (Optional - for webhook mode)
```bash
# Terminal 3
node webhook-server.mjs
# Webhook available at http://localhost:8080/otp
```

### 3. Start the Web Client
```bash
cd client
npm install
npm run dev
```
- Open `http://localhost:3000` in your browser
- Open a second incognito or split window at `http://localhost:3000`
- Log in as **Alice** in Window 1 and **Bob** in Window 2 to test instant bidirectional messaging, live typing indicators, and real-time read receipts!

### 4. Run Automated Tests
```bash
# Backend tests — the default chain runs every suite (200 checks)
cd backend && npm test

# The OTP suite (24 more checks) is not in the default chain
cd backend && npm run test:otp

# Phase 1 integration (requires live backend)
cd backend && npm run dev          # Terminal 1
cd backend && npm run test:phase1  # Terminal 2

# Sync tests (requires Redis)
cd backend && npm run test:sync

# Mobile client suite (jest-expo — no emulator, no device needed)
npm run test:mobile

# E2EE incognito browser tests
$env:PW_BASE_URL="http://localhost:3002"
npx playwright test tests/agents/e2ee-incognito.test.ts --project=chromium --headed

# The full browser agent gate — 67 checks across nine suites
# Run it against a FRESH backend/messaging.db: a long-lived dev database
# accumulates hundreds of groups and the browser client loads the whole
# chat list, which makes the stress test time out. See QA_REPORT.md
# § "Playwright agent E2E — 2026-11-29".
npm run dev            # terminal 1
npx playwright test tests/agents --project=chromium
```

---

## 🔧 Optional: TURN Server for WebRTC (Production)

When Docker is available, run the coturn server for WebRTC behind NAT:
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
```

The server refuses to start in production mode without these three:

| Variable | Why |
|---|---|
| `JWT_SECRET` | ≥ 32 characters. It signs every access token; an ephemeral secret would invalidate every session on restart. |
| `TURN_SHARED_SECRET` | ≥ 16 characters, and it must match coturn's `static-auth-secret`. |
| `TURN_URLS` | e.g. `turn:turn.example.com:3478,turns:turn.example.com:5349`. Without it the app starts but calls cannot connect outside your LAN. |

Two more are **not** fatal but decide whether a feature works:

| Variable | Effect when it is missing |
|---|---|
| `SMS_PROVIDER` (`twilio` / `vonage` / `webhook`) + its credentials | The server starts, but **every OTP sign-in request fails**. See [FREE_SMS_SETUP.md](./docs/FREE_SMS_SETUP.md). |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Browser push is disabled and the app says so, instead of failing. Generate the pair once with the backend's `web-push.generateVAPIDKeys()`. |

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
| [FREE_SMS_SETUP.md](./docs/FREE_SMS_SETUP.md) | Complete free SMS/OTP setup guide |
| [TODO.md](./TODO.md) | Detailed completion checklist |
| [TEST_RESULTS.md](./TEST_RESULTS.md) | Latest test results & progress |
| [QA_REPORT.md](./QA_REPORT.md) | Security & reliability audit |
| [E2EE Implementation](./client/src/services/e2ee.ts) | E2EE orchestration, opt-in model, safety numbers |
| [Signal Client](./client/src/services/signalClient.ts) | Signal Protocol client, trust model, key management |
| [Group E2EE](./client/src/services/e2eeGroup.service.ts) | Sender keys, server-substitution risk (SECURITY WARNING) |

---

## 🔐 E2EE Trust Model (Critical Security Notice)

**E2EE is NOT enabled by default.** This is a deliberate design choice.

### Opt-In Model
- **Trust-On-First-Use (TOFU)**: First contact accepts server-provided identity key
- **Safety Number Verification**: Required for active MITM protection
- **Without verification**: Protected against passive eavesdropping only
- **With verification**: Protected against server substitution attacks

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
Group E2EE uses **sender keys** with a documented **server-substitution risk**:
- Server stores opaque wrapped sender keys (unsigned)
- Malicious server can substitute one member's wrap with another's
- See [`e2eeGroup.service.ts`](./client/src/services/e2eeGroup.service.ts) SECURITY WARNING banner

### Per-Message Encryption Status
The UI shows per-message encryption badges (encrypted vs. unencrypted) because:
- Messages to peers without published keys fall back to plaintext
- Non-E2EE chats (channels, saved messages) are always plaintext
- The UI must NOT blanket-claim encryption for every message

---

## 🌐 GitHub Repository

**Repository:** https://github.com/hemanthkunta/Twine

The latest work closes the app-gap audit, hardens the deployment for a public host and fixes three real browser/mobile defects found by the test gates: 200 passing backend checks in the default chain, a 528-check mobile suite with full feature parity, free SMS setup, 2FA, E2EE incognito tests, and TURN configuration. Real SMS/provider delivery is still pending.