# Reliability and feature rollout

These notes describe the working tree. Verify the deployed revision before relying on a capability in production.

## Deployment

The candidate workflow stages the previous browser build alongside the current bundle to test encrypted edits during an upgrade. After deployment it runs `node deploy/scripts/check-rollout.mjs deploy/public` against Twine on Azure. The check requires healthy API and database responses, a 403 on the demo directory, and byte equality for the HTML and its entry scripts and stylesheets. A mismatch fails the job after bounded retries. This check runs after the site restarts and does not roll back a deployment. Retain the last known good package and check database compatibility before redeployment.

The Azure workflow requires the build and reusable production browser workflow to pass. The browser workflow uses a fresh database. Keep Azure at one worker while SQLite is on the network share. Rotation now compares the original refresh hash at update time. Browsers with Web Locks serialize renewals across tabs. Check logout, renewal and two-factor login with a staging account before rollout.

## Recovery

### Encrypted recovery drills

Azure still needs an independent private destination. The live database share and the primary storage account are a shared failure domain. Do not count a copy on either as independent recovery. The subscription owner has not confirmed an allowance for new billable services.

#### Enabling the optional SQLite worker

1. Use a dedicated, initialized Restic repository for this deployment. Keep the recovery password and storage access available separately for a restore after loss of the app host. Confirm the destination, data location, charges, retention policy and alert recipient before activation. The worker does not provision storage or prune history.
2. Install Restic on the database host, set `TWINE_RESTIC` to its absolute executable path if needed, and configure `RESTIC_REPOSITORY` and an absolute `RESTIC_PASSWORD_FILE` privately. Ensure `TWINE_BACKUP_WORK` is a private local directory with room for both the staged database and uploads and a second restored copy. The Azure build packages the worker scripts. It does not install Restic or supply repository access.
3. Confirm `DB_PATH` and `UPLOADS_DIR` point to the live files, with local media storage. Run the one-time backup command below, then verify from a separate recovery host. Record snapshot ID, measured restore time and user-visible validation, keeping sensitive details out of logs.
4. Set `TWINE_ENCRYPTED_BACKUPS=1` only on one SQLite host after deployment. At startup and hourly the worker checks for a completed snapshot less than 20 hours old. If one is due it backs up, restores that specific upload to temporary storage, checks the file manifest and SQLite integrity, and only then adds the completion tag. A failed run is retried at the next check. The 45-minute child process timeout requires a restore rehearsal at real data volumes. Check for abandoned temporary files after unexpected termination.
5. Independently schedule the verification command below and alert on a missed check, a stale backup or a nonzero exit. The app worker alone cannot report loss of its host. Disable the worker by removing the flag and restarting the service. This leaves existing snapshots in place.

Run `node scripts/backup-startup.test.mjs` after compiling the backend to exercise worker startup against an isolated local repository. This is a synthetic drill. The optional SQLite worker must be disabled before a PostgreSQL cutover. PostgreSQL requires its own operational backup and point-in-time recovery plan.

Use Node 26 and Restic on PATH, or set `TWINE_RESTIC` to the absolute executable path. Both drills create their own temporary local repository and random password, verify the entire repository with `restic check --read-data`, then remove test data. The PostgreSQL drill requires the Windows x64 rehearsal dependencies.

```sh
npm run test:recovery
npm --prefix tools/postgres-rehearsal run test:encrypted
```

For a designated SQLite backup host, use a separate, initialized Restic repository per environment. Set `RESTIC_REPOSITORY` to the approved backend or an absolute path. Set `RESTIC_PASSWORD_FILE` to an absolute path outside the repository and uploads. Keep an independently recoverable copy of the password. Use a private encrypted volume for `TWINE_BACKUP_WORK` with room for the database and all local uploads. The default is the system temporary directory. Staging files are plaintext. Check for abandoned staging directories after a host crash.

```sh
node scripts/recovery.mjs backup /private/messaging.db /private/uploads
node scripts/recovery.mjs fresh twine-sqlite 26
node scripts/recovery.mjs verify twine-sqlite 26
node scripts/recovery.mjs restore FULL_SNAPSHOT_ID /private/new-restore-directory
```

The backup command prints the full ID after a successful upload and completion tag. It checks SQLite integrity, foreign keys and local media ownership references. It hashes the upload tree before and after copying and rejects changes. Use a quiet window or pause media writes. This assumes local files and does not cover external object storage, client keys or configuration.

Run the age check independently of the backup job. The example allows 26 hours between completed snapshots. A nonzero exit requires investigation, including a missing, stale or inaccessible repository. Route failures to the on-call system before enabling a schedule. The CLI never prunes snapshots. Set retention separately. Restore only into a new private directory, then validate `data.db` and `uploads/` in isolation before any traffic switch.

Run `verify` on a separate recovery host with private scratch space for a complete plaintext restore. Use a repository dedicated to one deployment. The verifier selects the newest completed SQLite snapshot, checks its age, restores that exact ID with Restic verification, checks SQLite integrity and referenced uploads, and checks age again. It removes the temporary copy on completion. Budget for download traffic. A damaged newest snapshot fails the check even when an older snapshot remains readable.

Monitor the exit status and the time of the last successful run independently. Exit 0 reports JSON with `ok`, `ageSeconds` and `durationMs`. Alert on a nonzero exit, a timeout or a missed run. The example 26-hour limit is illustrative. No live schedule or notification destination is configured.

The PostgreSQL test encrypts a stopped cluster copy, verifies its restored files against the original manifest, starts the restored server and compares both databases. It does not copy a running PostgreSQL data directory. No production schedule, external storage, notifications or automated failover were enabled.

### SQLite-only snapshots

Run on the database host with a private encrypted destination outside the web root. Snapshots contain personal data.

```sh
node scripts/sqlite-snapshot.mjs test
node scripts/sqlite-snapshot.mjs backup /path/to/source.db /private/backups
node scripts/sqlite-snapshot.mjs restore /private/backups/selected.db /private/restore/new.db
```

The utility uses SQLite VACUUM INTO, then checks integrity and foreign keys. Restore requires a new filename. Point an isolated staging instance at the restored file with notifications disabled. Check accounts, chats and message counts before any cutover. Preserve the original. Media, device keys and settings require separate recovery plans.

Set DB_BACKUP_DIR on one designated host to take a snapshot on startup and every 24 hours while running. Monitor failures and free space. Configure retention outside the app. Backups on the original share cannot protect against loss of that share. No new Azure storage, database replica or backup policy has been provisioned.

### PostgreSQL offline recovery

For a managed database use the logical backup procedure below instead of copying cluster files.

Use this only for a dedicated self-contained cluster with local uploads. Stop application writes and uploads, shut PostgreSQL down cleanly and verify shutdown before copying. The command rejects a PID file and linked entries. It cannot prove a clean shutdown. It copies the entire cluster including all databases and roles. Use an independent private Restic repository and separately held password file. Allow space for staging and a full readback.

```sh
node scripts/recovery.mjs backup-cold /private/pgdata /private/uploads
node scripts/recovery.mjs fresh twine-postgres-cold 24
node scripts/recovery.mjs restore-cold <snapshot-id> /private/new-restore
```

Replace the snapshot placeholder with the full ID printed by the backup. Restore to a new directory. Check ownership, permissions and configuration paths before starting the restored `pgdata` with matching PostgreSQL binaries on an isolated host. Verify the sibling `uploads` directory, database rows and media references before routing traffic. Freshness checks only measure age. Repeat the isolated startup drill after changes. This offline procedure requires downtime and does not schedule backups or provide point-in-time recovery.

### Managed PostgreSQL recovery

#### Azure cutover prerequisites

The current Azure deployment stores SQLite and uploads on a custom Azure Files mount under `/home/data`. App Service automatic snapshots exclude this mount. Check the subscription's remaining free compute, storage, transaction and backup allowances before running any cloud operation. A student spending limit alone cannot guarantee zero additional usage.

Build the backend with `npm --prefix backend run build`. On Linux with PostgreSQL client/server tools, OpenSSL, Node and Restic, run `node tools/postgres-rehearsal/native.mjs --runtime` as a non-root user. This exercises a new local cluster, synthetic rows, a loopback production server and a disposable backup repository. Use an isolated checkout without live provider credentials.

Run `node tools/postgres-rehearsal/azure-import.mjs "$FROZEN_SQLITE"` for local input validation only. Use a consistent SQLite snapshot with writes paused and preserve a verified rollback copy and matching uploads. Resolve duplicate direct chats and any unsupported legacy rows before migration. Keep the PPL application and its configuration outside this operation.

Only after confirming costs and eligibility, configure a dedicated empty database, a migration login and a separate restricted login named by `TWINE_RUNTIME_ROLE`. Provide PGHOST (Azure PostgreSQL FQDN), PGUSER, PGPASSWORD, PGDATABASE and PGSSLMODE=verify-full through private environment settings. Set PGSSLROOTCERT if a custom trust bundle is needed. The explicit `--apply` argument imports to port 5432 in a new private schema and grants the runtime role access. It never creates an Azure server. Check the schema and counts after any lost connection before retrying.

Switch to runtime credentials and set `TWINE_DB_ENGINE=postgres` only for the isolated validation instance first. SQLite is the default. Leave DB_BACKUP_DIR unset. Set TWINE_ENCRYPTED_BACKUPS=1 only on one designated worker with Restic, pg_dump and pg_restore installed and a dedicated repository. The worker checks hourly, skips a verified backup younger than 20 hours, and requires a separate restore drill. Do not share a repository across environments. The default App Service deployment does not install these binaries.

Verify the restored database and every referenced upload, test client reconnects and confirm readiness before reopening writes. Roll back to the preserved SQLite source only before any new PostgreSQL writes. After writes resume, freeze both sides and reconcile changes before rollback.

Use a dedicated private schema named `twine` with all application objects in it. Exclude it from public APIs. Ensure the application role resolves this schema and the backup role can read all rows and sequences. Existing public-schema rehearsals require a fresh import into the dedicated schema. Cluster roles, grants on restore, provider configuration and external objects require separate provisioning.

Run on a trusted machine with PostgreSQL client tools matching the server major version, Node and Restic. Supply PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSFILE, PGSSLMODE=verify-full and PGSSLROOTCERT through private operator configuration. Use a direct or session connection. Configure RESTIC_REPOSITORY and RESTIC_PASSWORD_FILE separately. Keep the repository password recoverable outside the hosting account. The uploads directory must be local to the worker, authoritative and stable during the backup. Verify available storage and network quotas before enabling any recurring transfers.

```sh
node scripts/recovery.mjs backup-managed "$UPLOADS_DIR"
node scripts/recovery.mjs fresh twine-postgres-managed 24
node scripts/recovery.mjs restore-managed "$SNAPSHOT_ID" "$NEW_DIRECTORY"
pg_restore --single-transaction --no-owner --no-privileges --dbname="$EMPTY_ISOLATED_DATABASE" "$NEW_DIRECTORY/twine.dump"
```

Point the restore client at an isolated host first. Validate media references, schema grants, row comparisons and application access before any switch. The backup command verifies archive readability and file hashes. Only a successful restore drill confirms database recovery. Run `bash scripts/managed-recovery.test.sh` as a non-root user with local PostgreSQL server binaries and Restic to exercise this path with disposable fixtures. This command does not configure a hosted repository or a production schedule.

## Optional services

* Set GATEWAY_CLUSTER_NAMESPACE to the same deployment-specific name on cooperating gateways using private Redis. Isolate test and production namespaces. Run the integration check with local Redis and `node backend/dist/test/gateway_cluster.test.js`. The adapter forwards targeted frames. Presence, group rooms, pending QR links and partial uploads remain local to one process.
* With MEDIA_BACKEND=s3, configure MEDIA_CLOUDFRONT_DOMAIN, MEDIA_CLOUDFRONT_KEY_ID and MEDIA_CLOUDFRONT_PRIVATE_KEY for signed redirects. Supply the private key through host secret management. Configure a private origin, trusted key group, matching paths and browser CORS. Verify unsigned requests are refused. Normal media permissions are checked before signing. Links last 60 seconds. Unset the domain to resume direct delivery.
* Resume browser uploads by reselecting the same file within 30 minutes on the same worker. One partial upload per account, 50 MB maximum.
* Browser group video supports four participants on one gateway. Join from the group header. Cross-network TURN delivery requires separate verification.

## Mobile and account linking

Confirm the default application identifier `app.twine.messaging` before signing a release. A custom native build includes WebRTC, Expo notifications and device authentication. An Android JavaScript export alone cannot verify these features.

Set EXPO_PUBLIC_EAS_PROJECT_ID to the linked project, configure Android and iOS delivery credentials in the build environment and enable alerts in Settings. Expo receives generic alerts without sender names, message bodies or conversation IDs. Check registration, background delivery, logout and revocation on a test device.

App lock uses device authentication after backgrounding. Browser device linking requires a signed-in browser to open the QR link and enter the separate confirmation number. Requests expire in 90 seconds. Existing two-factor requirements still apply.
