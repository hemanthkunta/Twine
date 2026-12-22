# Twine production review · 17 December 2026

**Decision — hold release.** This branch starts at 228fc7d on main. It excludes changes unique to the mobile release branch. No merge, deployment, live provider sends or production database operations were performed. The findings refer to the PDF and CSV dated 17 December. The CI run attached to each specific commit is authoritative for that revision.

## Findings and remaining acceptance work

| ID | Priority | Disposition | Implementation and remaining proof |
|---|---|---|---|
| TW-001 | P0 | Local pass | releasePolicy and messageWrites require ownership or an eligible source message. core_audit covers unrelated users, owners, forwards and reads. Repeat on shared storage after revocation. |
| TW-002 | P0 | Local pass | Reject plain text, malformed envelopes and cleartext edits in marked sealed rooms. Sealed saved notes now use sender keys on both clients. Browser reload and mobile restart exercised. Review existing data and unmarked legacy rooms before rollout. Structure validation cannot authenticate ciphertext for a recipient. |
| TW-003 | P0 | Partial | Registration needs a single-use SMS code. Both registration and OTP flows canonicalize phone digits. Reconcile legacy duplicates and require ownership review of previously unverified accounts before rollout. |
| TW-004 | P0 | External gate | Branch and PR checks added. Deployment is restricted to main after successful jobs. Repository owners must enforce required checks and review, attest the artifact and compare staging and deployed hashes. |
| TW-005 | P0 | Local pass | Compatible lockfile upgrades. Production npm scans found zero high/critical entries across root, web, mobile and backend. Resolve remaining moderate findings or record owners and expiries. Verify CI SBOMs. Signal authentication repair needs independent review. |
| TW-006 | P1 | Local pass | Reject sessions aged 30 days or idle for seven days. Test rotation races, idle and absolute expiration. WebSocket sessions rechecked every 30 seconds. Redis multi-gateway revocation, outage and restart rehearsal passed locally. |
| TW-007 | P1 | Contained | Dashboard subscription removed from customer sockets. Anonymous and signed-in attempts denied. No new operator interface. |
| TW-008 | P1 | Partial | Production rejects console email and the bundled SMS simulator. Failed delivery invalidates the code. Verify a real mailbox and provider logs. |
| TW-009 | P1 | Contained | Sealed chats block attachments and voice uploads. Unsealed media and existing files remain server-readable. Implement client encryption, device key distribution, deletion and expiry before enabling encrypted attachments. |
| TW-010 | P1 | Local pass | Scheduling blocked in sealed rooms on clients and server. One SQLite schedule delivered once after restart, two concurrent dispatchers and one retry. Rehearse PostgreSQL failover. |
| TW-011 | P1 | Partial | Require signed batches from one publisher and reject competing replacement. This prevents overwrite but does not provide independent per-device sender chains. Test concurrent devices, membership changes, rekeying and revocation after protocol work. |
| TW-012 | P1 | Partial | Production OTP, QR requests and HTTP second-factor challenges use database expiry and conditional writes. Nonproduction OTP retains test helpers. Uploads persist in upload_parts for 30 minutes of inactivity. SQLite cross-process OTP and upload resume passed. PostgreSQL duplicate-part races passed locally. SQLite QR and second-factor handoff passed across worker shutdowns. Check interrupted final media writes and peak load before scaling. |
| TW-013 | P1 | Partial | Cap frames at 2 MiB and pre-auth messages at 16 KiB with a 15-second deadline. Proxy trust is explicit. Test NAT distribution, reconnect bursts and resource use at the actual edge. |
| TW-014 | P1 | Partial | Same-origin HTTPS web uses an HttpOnly, Secure, Strict refresh cookie, an in-memory bearer and a nonsecret session marker. Verify proxy host preservation, CSP, HSTS, framing, CSRF and browser behavior on staging. |
| TW-015 | P1 | Local pass | HTTPS previews dial the validated IPv4 address with TLS hostname verification, reject redirects and compression, cap streamed HTML at 512 KiB and enforce an eight-second deadline. Mocked DNS change, redirect, stalled, compressed and oversized response checks passed. |
| TW-016 | P1 | Partial | AES-GCM protects mobile history with a SecureStore key, record binding and sign-out cleanup. Legacy entries migrate when opened. Purge or migrate untouched caches and verify backups, deletion and expiry on physical devices. |
| TW-017 | P1 | Contained | Unsupported translation and transcription return HTTP 501. Message translation actions removed. Do not enable until multilingual and silence tests pass. |
| TW-018 | P1 | External gate | Real SMS, SMTP, Apple and Android notifications, Web Push and TURN require provider and physical-device evidence. Use dedicated test recipients, locked and killed app states, and two restricted networks. |
| TW-019 | P1 | Partial | Restic 0.18 restored isolated SQLite and media. PostgreSQL 17.12 managed fixture passed via verified loopback TLS. Check staging failover, restore a representative snapshot and verify sign-in, media and message history against the restored application. |
| TW-020 | P1 | Partial | Web and mobile suites and both Expo JS exports run locally. Fixed a small-screen header overlap, selected-chat contrast and missing member-count display. Check the final browser job. Require signed builds, screen-reader testing and physical Android/iOS calls, notifications and logout. |
| TW-021 | P1 | Partial | Verified requester-only history across workers for deletion, export and abuse tickets. The operator queue, verified fulfillment, retention, appeals and session revocation remain operational work. No automatic deletion. |
| TW-022 | P2 | Partial | Lazy modals and split libraries. CI limits individual chunks to 500 kB and initial script plus preload gzip to 310 kB. Measure real cold load, memory and input latency on a low-end device. |
| TW-023 | P2 | Partial | One frame count, single close cleanup, bounded HTTP metric labels and operator bearer protection. Configure and test alert routing and provider/queue thresholds. |
| TW-024 | P2 | Updated | README and capability matrix now distinguish historical results. Replace remaining historical cross-links as each platform is certified. |
| TW-025 | P2 | Implemented | Azure deployment depends on the mobile CI job, including type checks, tests, Android/iOS exports, SBOM, SHA and checksums. Mobile and build jobs passed on cda5ae9. Verify the final revision and enforce required checks in repository settings. |
| TW-026 | P2 | Local pass | Both upload paths map input errors to 400, 409, 413 or 415. Storage failures return a generic 503. Verify provider outage behavior in staging. |

## Safe rollout sequence

1. Back up data and uploads. Apply the account_requests, upload_parts and auth_challenges schema additions and indexes before PostgreSQL startup. Use a restricted runtime role. SQLite initializes them on startup. Clear transient challenges and partial uploads after a disaster restore. Restrict access to backups containing unsealed media fragments.
2. Review legacy accounts and chats. Confirm the OTP provider, consistent JWT secret and synchronized gateway clocks. Use one same-origin HTTPS service. Set TRUSTED_PROXY_IPS only for known direct peers that append the actual source address. Set a separate random METRICS_TOKEN of at least 32 characters or keep metrics disabled.
3. Install with npm ci in each package. Client and mobile postinstall enforce the reviewed Signal dependency digest and restore mandatory message authentication. Never skip install scripts for release builds. Replace the temporary repair with a reviewed maintained dependency before approval.
4. Run the backend default suite, npm --prefix backend run test:extended (disposable SQLite and local port 4000), web test:ci and build, mobile typecheck and Jest, Expo exports, scripts/web-budget.mjs, verify:deploy, test:recovery, scripts/managed-recovery.test.sh, browser replay and test:agents:prod. Keep test data isolated.
5. Require successful checks for the exact commit, independent review of protocol and account migration changes, device and provider evidence, and a staged rollback exercise. Never roll back to a server that silently accepts plaintext for sealed rooms. Use maintenance mode until a safe build is available.

## Reproducing the additional checks

Use Node 24, Bash and OpenSSL. Install each package with its lockfile. The extended command runs five scripts. It creates fresh databases and synthetic credentials and binds the fixture API to loopback. The direct-chat checks confirm new rooms are sealed. Plaintext transport and media checks use a separate, unsealed test group. The provider stub verifies Web Push handoff only. The browser upgrade test matches the composer on both the current and earlier builds.

For the Redis outage rehearsal, build the backend, install dependencies in tools/postgres-rehearsal and run npm run test:gateways from that directory with redis-server on PATH. It starts its own broker and exercises subscriber loss, broker restart, gateway failure, revocation and ordered replay. Use disposable infrastructure for these tests.
