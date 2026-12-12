# Twine backend operations

## Database snapshots and recovery

Use Node 24. Run commands in backend/ or /app inside a rebuilt runtime container.
Use absolute file names. Choose a private persistent backup directory on a volume
with room for a full copy. The destination must be new and support hard links.

```sh
npm run db:snapshot -- "$DB_PATH" "/backups/twine-$(date -u +%Y%m%dT%H%M%SZ).db"
```

The SQLite backup API includes committed WAL changes. The tool checks integrity,
foreign keys and core tables, then publishes a mode 0600 file without replacing
another file. Back up uploads separately. For an aligned database and media
snapshot, pause writes while capturing both. Keep copies off-host and monitor
the age of the last successful backup against your recovery objective.

1. Restore to a fresh path on a separate volume. Preserve the current database,
   WAL, shared memory and uploads together for rollback.
2. Run `npm run db:snapshot -- /backups/selected.db /recovery/restored.db`.
3. Review pending scheduled messages and retries before starting a restored server.
   A snapshot can predate actual deliveries. Reconcile overdue jobs first, since
   startup begins dispatch immediately. Test recovery in an isolated environment.
4. Stop the old writer. Point DB_PATH at the recovered copy and UPLOADS_DIR at the
   matching media. Start one instance. Check /api/ready, history and attachments
   before reopening writes. To roll back before new writes, stop the replacement
   and switch both paths back. Reconcile any intervening writes before rollback.

Run `npm run test:ops` in a development checkout for a temporary WAL restore drill,
index checks and worker tests. Run `npm run test:shutdown` for a compiled server
with a live socket. Allow more than 15 seconds for termination in the orchestrator.

## Monitoring

Scrape the existing authenticated /api/metrics endpoint every 30 seconds. Load
scripts/alerts.yml as a Prometheus rule file and configure a notification receiver.
Monitor scrape availability separately with the Prometheus up metric. Check
/api/ready for database availability. A successful dispatch sweep can include
individual failures, so check aerogram_dispatch_failures_total as well as job errors.
The tasks dispatch, expiry and connections count delivered messages, expired
messages and removed connections respectively. Investigate repeated failures in
the scheduled dispatch logs and check database storage before restarting workers.

The deployment still assumes one active server for local socket delivery.
The sync suite simulates devices over loopback and checks signaling only.
