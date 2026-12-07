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
| Storage | Azure Files share `twine-data` mounted at `/home/data` |

### Why the plan is Basic and not Free

The site was created on an **F1 (Free)** plan and sat in
`state: QuotaExceeded`, which Azure serves as **HTTP 403 "Web App –
Unavailable"** on every path. Restarting it did not clear the state and a
`stop`/`start` cycle did not either. The plan was upgraded in place:

```bash
az appservice plan update -n twine-plan -g twine-rg --sku B1
```

The Basic plan in this subscription carries a **free offer until
2027-02-27** (`freeOfferExpirationTime`), so the deployment is free until
then. **After that date the plan starts billing** — either apply a new free
offer, move to another plan, or take the site down.

> The site could **not** be moved onto the Basic plan in `twine-india-rg`
> (`twine-india-rg/twine-plan`): Azure refused with *"Cannot change the site
> twine-app to the App Service Plan twine-plan due to hosting constraints"*.
> Upgrading the site’s own plan in place is the supported route.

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
| Subject | `repo:hemanthkunta@53191677/Twine@1345900602:ref:refs/heads/main` |
| Issuer | `https://token.actions.githubusercontent.com` |
| Audience | `api://AzureADTokenExchange` |
| Role | **Website Contributor**, scoped to the `twine-app` site |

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

---

## 6. SMS (the free relay)

There is **no paid SMS provider**. `SMS_PROVIDER=webhook` posts
`{"to": "<number>", "message": "<otp>"}` to `SMS_WEBHOOK_URL`; the repository's
own relay (`webhook-server.mjs`, `npm run dev:webhook`) listens on port 8080,
prints the OTP to its console and answers `{"success":true}`.

On Azure the relay has to be reachable from the internet, so it runs as its
own tiny App Service (`twine-app-19431`, `node webhook-server.mjs`, port 8080).
The OTP is then read from that app’s log stream — it never leaves the Azure
tenant and never reaches a third-party request catcher.

> Do **not** point `SMS_WEBHOOK_URL` at a public echo service such as
> `httpbin.org/post`: that service sees the OTP in transit and in its logs.
> A delivery that silently succeeds without delivering anything is worse than
> an honest failure.

With no relay reachable, `SMS_PROVIDER=webhook` without a URL fails the OTP
request with *"Webhook config incomplete: SMS_WEBHOOK_URL required"* — the
server itself stays healthy, and the phone shows the server’s own words.

---

## 7. Known limits of this deployment

- **SQLite on Azure Files.** The database lives on an SMB share
  (`/home/data`). WAL mode on SMB is a locking caveat — concurrent writers can
  hit `database is locked`. The app uses a pool of five connections. A single
  Basic instance is the only writer, which keeps the exposure small.
- **No Redis.** `REDIS_HOST` is unset, so the server falls back to its
  in-memory presence/poll store. Everything works; the counters reset on a
  restart and do not span instances.
- **TURN is STUN-only.** `TURN_URLS` holds public STUN URIs. The WebRTC client
  always includes six public STUN servers and only adds TURN when
  `/api/turn-credentials` returns credentials, so calls degrade to STUN-only
  rather than breaking. A real TURN relay needs the self-hosted coturn
  (`docker-compose.coturn.yml`) or a metered provider — neither is free.
- **The Basic plan’s free offer ends 2027-02-27.**
- **The app’s own hostname has no SSL certificate in the portal**
  (`sslState: Disabled` on the hostname entries). Azure’s platform terminates
  TLS with the `*.azurewebsites.net` certificate, so `https://` works; a custom
  domain would need a certificate.
- **Uploads are local to the App Service instance** except for the Azure Files
  mount, which is where `UPLOADS_DIR` points.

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
