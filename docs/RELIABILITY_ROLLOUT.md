# Reliability and feature rollout

These notes describe the working tree. Verify the deployed revision before relying on a capability in production.

## Deployment

The Azure workflow requires the build and reusable production browser workflow to pass. The browser workflow uses a fresh database. Keep Azure at one worker while SQLite is on the network share. Rotation now compares the original refresh hash at update time. Browsers with Web Locks serialize renewals across tabs. Check logout, renewal and two-factor login with a staging account before rollout.

## Recovery

Run on the database host with a private encrypted destination outside the web root. Snapshots contain personal data.

```sh
node scripts/sqlite-snapshot.mjs test
node scripts/sqlite-snapshot.mjs backup /path/to/source.db /private/backups
node scripts/sqlite-snapshot.mjs restore /private/backups/selected.db /private/restore/new.db
```

The utility uses SQLite VACUUM INTO, then checks integrity and foreign keys. Restore requires a new filename. Point an isolated staging instance at the restored file with notifications disabled. Check accounts, chats and message counts before any cutover. Preserve the original. Media, device keys and settings require separate recovery plans.

Set DB_BACKUP_DIR on one designated host to take a snapshot on startup and every 24 hours while running. Monitor failures and free space. Configure retention outside the app. Backups on the original share cannot protect against loss of that share. No new Azure storage, database replica or backup policy has been provisioned.

## Optional services

* Set GATEWAY_CLUSTER_NAMESPACE to the same deployment-specific name on cooperating gateways using private Redis. Isolate test and production namespaces. Run the integration check with local Redis and `node backend/dist/test/gateway_cluster.test.js`. The adapter forwards targeted frames. Presence, group rooms, pending QR links and partial uploads remain local to one process.
* With MEDIA_BACKEND=s3, configure MEDIA_CLOUDFRONT_DOMAIN, MEDIA_CLOUDFRONT_KEY_ID and MEDIA_CLOUDFRONT_PRIVATE_KEY for signed redirects. Supply the private key through host secret management. Configure a private origin, trusted key group, matching paths and browser CORS. Verify unsigned requests are refused. Normal media permissions are checked before signing. Links last 60 seconds. Unset the domain to resume direct delivery.
* Resume browser uploads by reselecting the same file within 30 minutes on the same worker. One partial upload per account, 50 MB maximum.
* Browser group video supports four participants on one gateway. Join from the group header. Cross-network TURN delivery requires separate verification.

## Mobile and account linking

Confirm the default application identifier `app.twine.messaging` before signing a release. A custom native build includes WebRTC, Expo notifications and device authentication. An Android JavaScript export alone cannot verify these features.

Set EXPO_PUBLIC_EAS_PROJECT_ID to the linked project, configure Android and iOS delivery credentials in the build environment and enable alerts in Settings. Expo receives generic alerts without sender names, message bodies or conversation IDs. Check registration, background delivery, logout and revocation on a test device.

App lock uses device authentication after backgrounding. Browser device linking requires a signed-in browser to open the QR link and enter the separate confirmation number. Requests expire in 90 seconds. Existing two-factor requirements still apply.
