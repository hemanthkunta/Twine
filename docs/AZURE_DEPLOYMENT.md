# Azure deployment — `twine-app`

How the Twine messenger is deployed to Azure App Service, what every setting
means, and how to verify a deploy. Written against the **live** configuration
on 2026-12-07 (subscription `92eeb974-97de-45b1-bef1-6b7a48e293aa`,
tenant `56397590-6128-4cb0-9b8d-1abfc8ab0af5`).

---

## 1. The shape of the deployment

**One Azure App Service runs the whole stack.** There is no separate API and
separate web host: the Express + WebSocket server also serves the built
browser client, so the browser talks to its own origin and there is no CORS
split and no second host to keep alive.

```
browser ──HTTPS──▶ twine-app.azurewebsites.net
                     ├── /                → the built SPA (client/dist → public/)
                     ├── /api/*           → the Express API
                     ├── /uploads/*       → uploaded media
                     └── /ws              → the WebSocket gateway
```

The deploy package is a **flattened app root** that mirrors the `Dockerfile`'s
runner stage:

```
deploy/
├── package.json      {"type":"module"}   ← without this, dist/*.js fails to load
├── dist/             ← backend/dist      (the compiled API + WebSocket server)
├── public/           ← client/dist       (the built SPA)
└── node_modules/     ← backend production dependencies only
```

The app starts with **`node dist/server.js`**. `backend/src/server.ts` serves
the SPA from `process.cwd()/public`, so `public/` must sit next to `dist/` at
the app root.

> **Why the flattening matters.** The repository has **no npm workspaces** — the
> root `package.json` is a thin task runner and `backend/` and `client/` each
> carry their own lockfile. A deploy of the repository root therefore contains
> no `node_modules` for the backend at all, and the process dies with
> `Cannot find module 'dotenv'` (or, if the source is deployed instead of the
> build, a wall of `TS2307 Cannot find module …`). The CI job installs each
> package on its own and assembles only the four entries above.

---

## 2. The App Service

| Property | Value |
|---|---|
| Name | `twine-app` |
| Resource group | `twine-rg` (Central India) |
| Plan | `twine-rg/twine-plan` — **B1 (Basic)**, 3 workers |
| Runtime | `NODE\|24-lts` (Linux) |
| Startup command | `node dist/server.js` |
| Always On | `true` (required — Basic is not a consumption plan) |
| WebSockets | enabled |
| HTTPS only | `true`, minimum TLS 1.2 |
| Deployment source | GitHub Actions (`scmType: GitHubAction`) |
| Storage | Azure Files share `data` (in storage account `twine66733`) mounted at `/home/data` |

### Why the plan is Basic and not Free

The site was created on an **F1 (Free)** plan and sat in
`state: QuotaExceeded`, which Azure serves as **HTTP 403 "Web App –
Unavailable"** on every path. Restarting it did not clear the state and a
`stop`/`start` cycle did not either. The plan was upgraded in place:

```bash
az appservice plan update -n twine-plan -g twine-rg --sku B1
```

The Basic plan in this subscription **does not carry a free offer**:
`twine-rg/twine-plan` reports `freeOfferExpirationTime: null`, so it **bills**
from the day the site is upgraded. The measured Basic rate for Central India
(Linux) is **1.6724 INR/hour** (retail price, ≈ **40 INR/day** for the plan).

> **Both** Basic plans in this subscription bill at the full rate. The
> `twine-india-rg/twine-plan` was believed to carry a free offer until
> **2027-02-27**, but re-reading the plan on 2026-12-08 returned
> `freeOfferExpirationTime: null`, and the consumption data agrees: 166
> metered hours at 1.6724 INR/hour is **277.61 INR** — the full rate, with
> nothing discounted. A free offer that does not appear on the plan and is
> not visible in the usage is not a free offer.

The plan also cannot be moved onto that other plan: Azure refused with
*"Cannot change the site twine-app to the App Service Plan twine-plan due to
hosting constraints"*. Upgrading the site’s own plan in place is the supported
route.

### Why the live plan stays Basic — F1 measured, not assumed

The Free tier was measured rather than ruled out by folklore:

- **F1 accepts the WebSocket upgrade.** `twine-app-19431` (F1) answered a
  `GET /ws` upgrade with **101**, so WebSockets are *not* the blocker.
- **Always On is the blocker.** Azure refuses `alwaysOn` on F1 outright
  (*"AlwaysOn cannot be set for this site as the plan does not allow it"*).
  Without it the site is stopped after a period of inactivity and every wake
  is a cold start — and the **OTP relay** would be asleep when the backend’s
  webhook `POST` arrives, which is exactly the delivery path that must not
  drop a code.
- F1 also caps CPU time (3 hours/day) and bandwidth (150 GB/month).

Moving the live app and the relay to F1 would save **≈ 21.84 INR/month** and
cost the Always On guarantee on both. The Basic plan stays.

### What it costs, measured

Actual pre-tax cost for the whole subscription, month-to-date, from the
CostManagement API (INR):

| Resource group | What | Pre-tax (month-to-date) |
|---|---|---|
| `twine-india-rg` | Basic plan (`twine-backend-11234`) | 277.61 INR |
| `ppl-auction-rg` | Basic plan (`ppl-season2-auction-live`) | 220.14 INR |
| `twine-rg` | Container Registry (`twineacr35314`) | 107.06 INR |
| `twine-rg` | Basic plan (`twine-app` + `twine-sms-relay`) | 21.84 INR |
| `twine-rg` | Storage (`twine66733`) | 0.77 INR |
| `twine-app-rg` | Free plan (`twine-app-19431`) | 0.00 INR |
| **Total** | | **627.43 INR** |

Measured 2026-12-08 from `Microsoft.Consumption/usageDetails` for
2026-12-01 → 2026-12-08, summing `properties.costInBillingCurrency`. The
CostManagement query endpoint rejects `grouping` for `ActualCost`, so the
per-resource-group breakdown comes from the Consumption API instead.

The Basic plan bills **≈ 1.6724 INR/hour** (≈ 40 INR/day). The `twine-rg`
line was near zero on 2026-12-07 because the plan had been upgraded only
that day; it is now the **live** app and the relay, and it has to stay Basic
(see above).

### What else is in the subscription’s bill

Four other resources carry cost or could. None of them is the live
deployment, and **nothing was deleted** — the operating rule is that this
deployment stays reversible: a resource is stopped or left alone, never
removed.

| Resource | What it is | Status |
|---|---|---|
| `twine-india-rg/twine-plan` → `twine-backend-11234` | a **stale predecessor** of this app | **stopped** 2026-12-08 |
| `twine-rg/twineacr35314` | an empty Container Registry | **left in place** — see below |
| `twine-app-rg/…_asp_7850` → `twine-app-19431` | a free-tier site whose `/` 404s | left running (free) |
| `ppl-auction-rg/ppl-auction-plan` → `ppl-season2-auction-live` | an **unrelated** app | untouched |

**`twine-backend-11234` — stopped, not deleted.** It was proven to be a
superseded deployment rather than a live one:

- it serves an **obsolete bundle** (`assets/index-DKtXmq4I.js`) where the live
  app serves `assets/index-L6EQ1cWz.js`;
- `GET /api/auth/demo-users` answers **200** there — it runs in **development**
  mode — while the live app answers **403** (production);
- it holds **only seed data** (2 chats / 1 message for Alice, against the live
  app’s 3 / 2);
- it has **no Azure Files mount**, so its SQLite database lives on the
  container’s ephemeral disk — there is nothing durable to lose;
- no workflow and no compose file references it.

It was the **single biggest Twine line** at 277.61 INR month-to-date, and it
was the only app on its plan, so stopping it stops that plan’s meter. It was
**stopped**, not deleted, so it comes back with:

```bash
az webapp start -n twine-backend-11234 -g twine-india-rg
```

**`twineacr35314` — idle, and it cannot be paused.** It has **zero
repositories**, zero tasks, **0 bytes** stored and **0 pushes / 0 pulls** over
its whole life, and nothing in the repository references it (the workflows
deploy a zip; the compose files use public Docker Hub images). A Basic ACR
bills a **fixed daily rate** whether or not it is used, and — unlike an App
Service — it has **no stopped state and no free tier, so deletion is the only
way to stop the charge.** It was left in place deliberately, so the 107.06
INR month-to-date continues. That is the price of the no-deletion rule, and it
is recorded here rather than quietly forgotten.

The subscription is **Azure for Students** and its
`subscriptionPolicies.spendingLimit` is **`On`**, so there is no overage
card: when the student credit runs out, Azure stops the resources rather than
charging a card. The exact remaining credit is not queryable with this CLI
(`az billing account` has no `balance`/`invoice` command in this build and the
`Microsoft.Subscription/benefits` endpoint answers 404).

### Application settings

```bash
az webapp config appsettings list -n twine-app -g twine-rg
```

| Setting | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | turns on the production guard rails |
| `PORT` / `WEBSITES_PORT` | `4000` | the server listens here |
| `JWT_SECRET` | 44-char secret | **≥32 chars or the process refuses to boot** |
| `TURN_SHARED_SECRET` | base64 secret | **≥16 chars or the process refuses to boot** |
| `TURN_URLS` | `stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478` | **non-empty or the process refuses to boot** |
| `CORS_ORIGIN` | `https://twine-app.azurewebsites.net` | the app’s own origin |
| `DB_PATH` | `/home/data/messaging.db` | on the Azure Files mount, survives a redeploy |
| `UPLOADS_DIR` | `/home/data/uploads` | uploaded media survives a redeploy |
| `SMS_PROVIDER` | `webhook` | `test` is **refused in production** |
| `SMS_WEBHOOK_URL` | the relay (see §6) | where the OTP is delivered |
| `SEED_DEMO_USERS` | `true` | opt-in for the public demo accounts |
| `STARTUP_COMMAND` | `node dist/server.js` | |
| `SCM_DO_BUILD_DURING_DEPLOYMENT` | `false` | the package is already built |

The three production guard rails are in `backend/src/config/index.ts`: a
missing/short `JWT_SECRET`, a missing/short `TURN_SHARED_SECRET` or an empty
`TURN_URLS` **aborts the boot** with a FATAL log line. That is why an empty
`TURN_URLS` was one of the reasons the site would not come up.

#### Changing the settings — read this first

Two facts about the Azure App Service settings API bite hard, and both cost
real time on 2026-12-07:

1. **A PUT to `…/config/appsettings` REPLACES the whole set.** It is not a
   merge and it is not a per-key update. A PUT that carries only one setting
   deletes every other setting — including `JWT_SECRET` and
   `TURN_SHARED_SECRET`, without which the next boot aborts. The read verb is
   `POST …/config/appsettings/list` (`GET` answers **405**). Always
   **read → merge → write**, and keep a backup of the merged result.
2. **A settings change is asynchronous, and B1 runs three workers.** The new
   environment reaches the workers over several seconds. A worker that was
   already running keeps the **old** environment until the app is restarted, so
   a change can look like it did nothing — or, worse, look half-applied. After
   **every** settings change, restart the app:

   ```bash
   az webapp restart -n twine-app -g twine-rg
   ```

   The same applies to `twine-sms-relay`.

> **The `az` CLI on Windows cannot write these settings.** Its `.cmd` shim
> strips the JSON quotes out of a `--settings` value, so
> `az webapp config appsettings set --settings KEY="a=b"` arrives as
> `KEY=a=b` (or worse). Write the settings through the **ARM REST API** with
> `az rest --method put --body @settings.json` instead.

### Site configuration

`alwaysOn`, `appCommandLine` and `webSocketsEnabled` live on the *config/web*
resource, not on the site resource:

```bash
az rest --method PATCH \
  --url "https://management.azure.com/subscriptions/<sub>/resourceGroups/twine-rg/providers/Microsoft.Web/sites/twine-app/config/web?api-version=2022-09-01" \
  --headers "Content-Type=application/json" \
  --body '{"properties":{"alwaysOn":true,"webSocketsEnabled":true,"appCommandLine":"node dist/server.js","minTlsVersion":"1.2"}}'
```

---

## 3. The CI pipeline

`.github/workflows/main_twine-app.yml` — two jobs, `build` then `deploy`.

### `build`

1. `actions/checkout@v4`
2. `actions/setup-node@v3` (Node 24, npm cache keyed on both lockfiles)
3. `npm ci --prefix backend` ← **per package**, see §1
4. `npm ci --prefix client`
5. `npm --prefix backend run build` → `backend/dist`
6. `npm --prefix client run build` → `client/dist`
7. `npm --prefix backend run test` — the 17-suite backend chain (476 checks)
8. `npm --prefix client run test:ci` — typecheck + vitest
9. **Assemble** `deploy/` (the flattened app root of §1)
10. `actions/upload-artifact@v4`

### `deploy`

1. `actions/download-artifact@v4` → `deploy/`
2. `azure/login@v2` — **OpenID Connect, no publish profile, no client secret**
3. `azure/webapps-deploy@v3` with
   ```yaml
   app-name: 'twine-app'
   resource-group-name: 'twine-rg'
   package: ./deploy
   startup-command: 'node dist/server.js'
   clean: true
   restart: true
   ```

`clean: true` wipes the previous deployment before unpacking, so a stale
`server.js` or an old `public/` can never survive a redeploy.

> `slot-name: 'Production'` was removed from the workflow. It was **not** the
> cause of any failure — `azure-actions-appservice-rest` lower-cases the value
> and maps `production` onto the production slot
> (`Arm/azure-app-service.js:22`), so it was a no-op. It is gone only because
> the action’s default (no slot) is the same thing.

---

## 4. The identity (OpenID Connect)

No publish profile and no client secret are stored anywhere.

| Object | Value |
|---|---|
| User-assigned identity | `gha-twine-app-929a5cc0` (`twine-rg`) |
| Client id | `9920bec1-defc-4892-ac50-63aa219e41c6` |
| Federated credential | `hemanthkunta-Twine-main` |
| Subject | `repo:hemanthkunta@53191677/Twine@1486760429:ref:refs/heads/main` |
| Issuer | `https://token.actions.githubusercontent.com` |
| Audience | `api://AzureADTokenExchange` |
| Role | **Website Contributor**, scoped to the `twine-app` **and** `twine-sms-relay` sites |

The federated credential is bound to the **`main` branch**, so a deploy from
any other branch is refused by Azure — that is deliberate.

> The reference implementation is `hemanthkunta/cricket-auction`, which uses the
> identical `azure/login@v2` + `azure/webapps-deploy@v3` pair with a
> site-scoped Website Contributor and has ten consecutive green runs.

---

## 5. Verifying a deploy

```bash
# 1. the site is up
curl -sS -o /dev/null -w '%{http_code}\n' https://twine-app.azurewebsites.net/api/health
# → 200

# 2. the API answers
curl -sS https://twine-app.azurewebsites.net/api/health
# → {"status":"ok","timestamp":"…","onlineUsersCount":0}

# 3. the SPA is served from the same origin
curl -sS -o /dev/null -w '%{http_code}\n' https://twine-app.azurewebsites.net/
# → 200 (text/html)

# 4. a deep link falls back to the SPA (client-side routing)
curl -sS -o /dev/null -w '%{http_code}\n' https://twine-app.azurewebsites.net/chats/abc
# → 200

# 5. login works
curl -sS -X POST https://twine-app.azurewebsites.net/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"identifier":"alice","password":"password123"}'
```

The GitHub Actions run can be inspected without the `gh` CLI:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  https://api.github.com/repos/hemanthkunta/Twine/actions/runs
curl -sSL -H "Authorization: Bearer $TOKEN" \
  https://api.github.com/repos/hemanthkunta/Twine/actions/runs/<run-id>/logs -o run.zip
```

### Reproducing the package locally

The exact CI assembly can be run on a workstation, which is how the layout was
verified before the first deploy:

```bash
rm -rf deploy && mkdir -p deploy
cp -R backend/dist deploy/dist
cp -R client/dist deploy/public
npm ci --omit=dev --prefix backend
cp -R backend/node_modules deploy/node_modules
printf '{"name":"twine-app","type":"module","main":"dist/server.js"}' > deploy/package.json

cd deploy
NODE_ENV=production PORT=4123 \
JWT_SECRET=… TURN_SHARED_SECRET=… TURN_URLS=stun:stun.l.google.com:19302 \
SMS_PROVIDER=webhook SMS_WEBHOOK_URL=… \
DB_PATH=./data/messaging.db UPLOADS_DIR=./data/uploads \
node dist/server.js
```

A booted instance answers `/api/health` with `200` and serves the SPA from
`/`. This was verified on 2026-12-07 with the production settings of §2.

### Testing the **deployed bundle**, not the dev server

The Vite dev server and the deployed bundle are **different programs**. The dev
server transpiles on the fly; the deployed bundle is the minified, hashed
artifact in `client/dist/assets/`. A green Playwright run against
`npm run dev` therefore says nothing about the artifact Azure actually serves.

`scripts/serve-production-build.mjs` closes that gap. It is a dependency-free
static host (node:http + node:fs) that:

- serves a `dist/` directory with **SPA fallback** to `index.html`,
- serves `/assets/*` with `Cache-Control: public, max-age=31536000, immutable`,
- proxies `/api/*` and `/uploads/*` to the API server over HTTP,
- proxies the `/ws` **WebSocket upgrade** to the backend,
- **blocks path traversal** (the resolved path must stay under the dist root).

```bash
node scripts/serve-production-build.mjs \
  --port 3001 --dist <path-to-dist> --api http://127.0.0.1:4177
```

Point the agent suites at it with `PW_BASE_URL` (the host) and `PW_API_URL`
(the API). Setting `PW_BASE_URL` also switches off the Playwright config's
`webServer` block, so nothing starts a second dev server:

```bash
PW_BASE_URL=http://localhost:3001 PW_API_URL=http://127.0.0.1:4177 \
  npx playwright test tests/agents --project=chromium
```

#### Running against the **exact bytes Azure serves**

The strongest check is to download the deployed bundle and serve *that*, so the
tested artifact is byte-identical to the live one:

```bash
curl -sS https://twine-app.azurewebsites.net/ -o dist/index.html
curl -sS https://twine-app.azurewebsites.net/assets/<hashed>.js -o dist/assets/<hashed>.js
```

The asset name is hashed and therefore differs per build. Read it out of the
deployed `index.html` rather than guessing it.

> **The local build is not byte-identical to the deployed one.** A clean
> `git worktree` build of the same commit produced a *different* asset hash
> than the live deployment. The difference was **CRLF vs LF line endings** in
> template literals — the Windows checkout's line endings end up inside the
> minified output, so the content is otherwise identical but the bytes (and
> therefore the hash) are not. The deployed bundle was built on Linux CI. This
> is why the download-the-deployed-bytes route above is the reliable one.

#### Three traps this exposed

- **The proxy must forward `Connection: Upgrade`.** A plain HTTP proxy strips
  `connection` (it is a hop-by-hop header), which leaves the backend with an
  ordinary GET it will never answer — and the browser waits forever instead of
  failing. The handshake needs both `Connection: Upgrade` and
  `Upgrade: websocket` preserved.
- **The proxy must survive a socket reset.** A client that hangs up mid-request
  (a browser closing a fetch, Playwright tearing a context down, the
  operating system reclaiming the socket) resets the connection. Without an
  `error` handler on the request, the response and the upstream socket, Node
  turns that reset into an **uncaught exception** and the host dies — which
  looks exactly like a product failure, because every remaining suite then
  dies with `net::ERR_CONNECTION_REFUSED`. The host now handles the reset on
  every socket, logs it and keeps serving; a deliberate 12-round reset probe
  confirmed it survives.
- **`GET /api/auth/demo-users` answers 403 in production** and 200 in
  development. A local run that returns 200 is running the **development**
  backend, not a production one — check `NODE_ENV` before believing the rest
  of the results.

#### What the gate has proved so far

| Run | Artifact | Result |
|---|---|---|
| 2026-12-07 | the **exact deployed bytes**, downloaded from Azure | **73 passed**, 0 failed, 0 flaky, 10.4 min |
| 2026-12-08 | a production build of the current code | **73 passed**, 0 failed, 0 flaky, 15.3 min |
| 2026-12-08, GitHub Actions run `47865703167` | the same gate on a clean runner | **73 passed**, 0 failed, 0 flaky, 10.3 min — 14/14 steps green |

The deployed site was also driven in a real browser on 2026-12-08: sign-in,
the chat list, a decrypted E2EE conversation, the reaction pills, the thread /
forward / translate / pin actions, the safety-number modal, Settings → Security
and the Phone OTP form all rendered, and a message typed in the browser was
verified **persisted server-side** (`msg_fe852fe7de984050`). The
**refresh-token** defect that surfaced during that walk is written up in § 7.

---

## 6. SMS (the free relay)

There is **no paid SMS provider**. `SMS_PROVIDER=webhook` posts
`{"to": "<number>", "message": "<otp>"}` to `SMS_WEBHOOK_URL`.

On Azure the relay has to be reachable from the internet, so it runs as its
own tiny App Service — **`twine-sms-relay`**, deployed by
`.github/workflows/main_sms-relay.yml` from `scripts/sms-relay.mjs`. The OTP is
written to that app's log stream, so it never leaves the Azure tenant and
never reaches a third-party request catcher.

> Do **not** point `SMS_WEBHOOK_URL` at a public echo service such as
> `httpbin.org/post`: that service sees the OTP in transit and in its logs.
> A delivery that silently succeeds without delivering anything is worse than
> an honest failure.

### The relay costs nothing extra

The relay is a **second app on the same Basic plan** (`twine-rg/twine-plan`).
App Service bills the **plan**, not the app, so a second app on that plan adds
**no additional money** — and it still gets Always On, which the Free tier
refuses outright.

| Property | Value |
|---|---|
| App | `twine-sms-relay` (`https://twine-sms-relay.azurewebsites.net`) |
| Plan | `twine-rg/twine-plan` — the **same** plan as `twine-app` |
| Runtime | `NODE\|24-lts` (Linux) |
| Startup command | `node scripts/sms-relay.mjs` |
| Always On | `true` |
| Dependencies | **none** — `node:http` and `node:crypto` only |
| `SMS_RELAY_TOKEN` | a 48-character secret; the bearer token on every request |
| `SMS_RELAY_HMAC_SECRET` | shared with the backend's `SMS_WEBHOOK_HMAC_SECRET` |

### Endpoints

| Route | Auth | Purpose |
|---|---|---|
| `POST /otp` | bearer token (+ HMAC) | receives `{to, message}` and records the code |
| `GET /otp/latest?phone=…` | bearer token | the last code recorded for a number |
| `GET /health` | none | liveness |

The relay authenticates **two** ways, both required:

- **Bearer token** — `Authorization: Bearer <SMS_RELAY_TOKEN>`, compared with
  `crypto.timingSafeEqual` so the comparison does not leak the token length
  through timing.
- **HMAC-SHA256** — the backend already supports signing its webhook body
  (`SMS_WEBHOOK_HMAC_SECRET` → `X-Signature: sha256=<hex>`). The relay
  verifies that signature over the **raw bytes**, before parsing, so a
  tampered body is refused even with a valid token.

The backend sends the header itself, so the relay's settings are:

```bash
# on twine-app
az webapp config appsettings set -n twine-app -g twine-rg --settings \
  SMS_PROVIDER=webhook \
  SMS_WEBHOOK_URL=https://twine-sms-relay.azurewebsites.net/otp \
  SMS_WEBHOOK_HEADERS='{"Authorization":"Bearer <token>"}' \
  SMS_WEBHOOK_HMAC_SECRET=<secret>
```

`SMS_WEBHOOK_HEADERS` is `JSON.parse`d by the backend's config, so it must be
valid JSON. The `Authorization` header is what the relay checks.

### What it does *not* do

The relay does **not** deliver SMS to a handset — there is no free, reliable
hosted SMS gateway. It records the code and writes it to the App Service log
stream, so an operator can read it and pass it to the person signing in. That
is the honest contract: a code that reaches the operator, not a code that
reaches a stranger's request log.

With no relay reachable, `SMS_PROVIDER=webhook` without a URL fails the OTP
request with *"Webhook config incomplete: SMS_WEBHOOK_URL required"* — the
server itself stays healthy, and the phone shows the server’s own words.

### Reading the code

Two operator paths read the same code, and they are **cross-checked against
each other**:

| Path | Command | What it shows |
|---|---|---|
| **Log stream** | `az webapp log tail -n twine-sms-relay -g twine-rg` | `[sms-relay] OTP for +919816557571: 231185` |
| **Latest-code endpoint** | `GET /otp/latest?phone=…` with the bearer token | `{"code":"231185", …}` |

Both were proven to return the **same code** for the same number on the live
deployment (2026-12-08), so neither path has to be trusted blindly.

> **Application logging has to be switched on first.** App Service ships with
> `applicationLogs.fileSystem.level = "Off"`, and `az webapp log tail` then
> prints the container banner and nothing else — the relay’s own `console.log`
> lines never reach the log stream. Both sites were switched to filesystem
> logging at `Verbose` on 2026-12-08:
>
> ```bash
> az webapp log config -n twine-sms-relay -g twine-rg \
>   --application-logging filesystem \
>   --docker-container-logging filesystem \
>   --web-server-logging filesystem \
>   --level verbose
> ```
>
> The same command on `twine-app` is what makes the **backend’s** own log
> lines visible — without it, a 503 from a missing `JWT_SECRET` is invisible
> too.

`az webapp log tail` prints the last ten existing log files and then streams
live, so it can be running before the code is requested. It also works when
the publishing credentials are unreadable, which is the case on this
subscription: the CLI uses its own SCM auth path, so no publish profile is
needed.

---

## 7. Known limits of this deployment

- **SQLite on Azure Files.** The database lives on an SMB share
  (`/home/data`). WAL mode on SMB is a locking caveat — concurrent writers can
  hit `database is locked`. The app uses a pool of five connections. A single
  Basic instance is the only writer, which keeps the exposure small.
- **The refresh-token rotation is not atomic.** `AuthService.refreshAccessToken`
  reads the session and then writes the rotated hash in two separate
  statements, without checking that the write changed a row. Two refreshes
  that present the same token are therefore both *accepted* — one answers
  **200** with the new pair, the other answers **401**, and the loser can never
  recover because its token has been rotated away. Reproduced against this
  deployment in **7 of 8** iterations and **8 of 8** on a second run. See the
  subsection below.
- **No Redis.** `REDIS_HOST` is unset, so the server falls back to its
  in-memory presence/poll store. Everything works; the counters reset on a
  restart and do not span instances.
- **TURN is STUN-only.** `TURN_URLS` holds public STUN URIs. The WebRTC client
  always includes six public STUN servers and only adds TURN when
  `/api/turn-credentials` returns credentials, so calls degrade to STUN-only
  rather than breaking. A real TURN relay needs the self-hosted coturn
  (`docker-compose.coturn.yml`) or a metered provider — neither is free.
- **The Basic plan bills.** `twine-rg/twine-plan` has
  `freeOfferExpirationTime: null` — there is no free offer on it, at **1.6724
  INR/hour** (≈ 40 INR/day). The free offer until 2027-02-27 belongs to
  `twine-india-rg/twine-plan`, a different plan hosting a different app (§2).
- **The app’s own hostname has no SSL certificate in the portal**
  (`sslState: Disabled` on the hostname entries). Azure’s platform terminates
  TLS with the `*.azurewebsites.net` certificate, so `https://` works; a custom
  domain would need a certificate.
- **Uploads are local to the App Service instance** except for the Azure Files
  mount, which is where `UPLOADS_DIR` points.

### The refresh-token rotation is not atomic

This is a **live defect**, found on 2026-12-08 while verifying the deployed
UI. It is recorded here rather than fixed, because the application source was
out of scope for that session — but it is a real production risk and the
mitigations matter.

**What the server does.** `AuthService.refreshAccessToken`
(`backend/src/services/auth.service.ts`) is a SELECT-then-UPDATE:

1. `SELECT … FROM user_sessions WHERE refresh_token_hash = ?` — the session is
   found by the hash of the presented refresh token.
2. A new token is generated, hashed, and written with
   `UPDATE user_sessions SET refresh_token_hash = ? … WHERE id = ? AND user_id = ? AND is_revoked = 0`.

Step 2 **never checks `result.changes`**. Two requests that present the same
token both pass step 1 before either has written, so both proceed to step 2:
the first answers **200** with the new pair, the second either answers **200**
as well and overwrites the first, or answers **401**. Either way one of the two
callers holds a token the server no longer accepts, and there is **no way
back** — the token it holds has been rotated away.

**Measured against this deployment:**

| Probe | Result |
|---|---|
| Two concurrent refreshes with the same token | **`[200, 401]` in 7/8 iterations and 8/8** on a second run; the loser never recovers |
| Six sequential rotations | **6/6 durable** — the acknowledged hash is the one in the database |
| Eight concurrent pairs, then reusing the winner's token | **8/8 durable** — the winner's acknowledged write survives |
| 8 × (rotate + 40 concurrent authenticated requests) | **zero** failures |
| The two browser sessions from the live incident | the database still holds an **older** hash than the one the server acknowledged |

The last row is the one that is not explained by the race alone. The
acknowledged write was simply not there, while every synthetic probe was
durable. The remaining suspect is the **storage configuration** — SQLite in
WAL mode on an **Azure Files SMB mount**, with a three-byte `-shm` WAL index
and `synchronous = NORMAL` — rather than the rotation logic.

**What the client does.** `client/src/services/api.ts` guards the refresh with
a module-level `refreshPromise`, which de-duplicates **within one tab** — and
the token itself is kept in **`localStorage`**, which **every tab of the origin
shares**. Opening a second tab therefore creates the race structurally. When
the loser is rejected, the client calls `setToken(null, null)`, which wipes
the **shared** `localStorage` and so kills the *other* tab's credentials too.
The client then dispatches `auth:unauthorized` — and **nothing in `client/src`
listens for it** — so the UI stays signed-in with no credentials and a dead
WebSocket. Reproduced live: the second tab's startup refresh answered 401,
the first tab's chat list stayed on screen, and `wsReady` went to `"false"`.

**Mitigations, in order of value:**

1. **Make the rotation atomic.** Replace the SELECT-then-UPDATE with a single
   statement — `UPDATE user_sessions SET refresh_token_hash = ?, last_active_at = datetime('now') WHERE refresh_token_hash = ? AND is_revoked = 0` — and **treat `result.changes === 0` as a rejection**. The second caller then loses the race cleanly instead of being accepted and then invalidated.
2. **Give the client a real `auth:unauthorized` listener.** Without one, a rejected refresh is invisible: the user sees a signed-in app that cannot send.
3. **Do not share one refresh token across tabs.** Either keep the token in `sessionStorage` (per tab) or serialise the refresh across tabs with a `BroadcastChannel` lock, so one tab performs the rotation and the others adopt the new pair.
4. **Move the database off the SMB mount.** SQLite in WAL mode is not supported on a network filesystem. A local disk with a backup, or a managed database, removes the storage half of the risk. Until then, keep the site at **one worker** (`numberOfWorkers: 1`) — it already is — so the pool's five connections are the only writers.

---

## 8. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| HTTP **403 "Web App – Unavailable"** | the plan is over quota (`state: QuotaExceeded`) | upgrade the plan (`--sku B1`); a stop/start does **not** clear it |
| HTTP **503** right after a config change | the app is booting, or it crashed on a guard rail | read the log stream; a missing `JWT_SECRET`/`TURN_SHARED_SECRET`/`TURN_URLS` aborts the boot |
| `Cannot find module 'dotenv'` | the deploy package has no backend `node_modules` | assemble the flattened app root (§1); never deploy the repository root |
| `Cannot use import statement outside a module` | the app root has no `{"type":"module"}` package.json | the CI job writes it |
| The SPA 404s but `/api/health` works | `public/` is not next to `dist/` | the server serves `process.cwd()/public` |
| The browser connects to `wss://localhost:4000` | `VITE_WS_URL` was baked into the build | `.dockerignore` excludes `**/.env`; verify with `grep -r "localhost:4000" client/dist` (must find nothing) |
| The build job fails with `TS2307`/`TS7016` | only the root `npm ci` ran | install `backend` and `client` separately (§3) |
| The log stream shows only the container banner | application logging is `Off` | `az webapp log config -n <app> -g twine-rg --application-logging filesystem --docker-container-logging filesystem --web-server-logging filesystem --level verbose` (§6) |
