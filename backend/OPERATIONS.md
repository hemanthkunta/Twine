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

The default deployment uses one active server for local socket delivery.
The sync suite simulates devices over loopback and checks signaling only.

## Optional chat relay on a single host

Set TWINE_CHAT_RELAY to a unique deployment name on every participating
backend to enable Redis Pub/Sub. Leave it unset for local delivery only.
Use the same Redis host, port, shared application settings, local SQLite
database file and uploads directory across processes. Use a separate Redis
instance for deployments with different trust boundaries. Redis database
numbers do not isolate Pub/Sub. Do not place SQLite on a network filesystem.

The relay carries new messages, edits, deletions, reactions and receipts.
A remote recipient can produce a DELIVERED receipt after the original SENT
acknowledgment. Presence changes propagate immediately. Each gateway also
announces its locally connected users every 10 seconds. Peers expire on the
first check after 30 seconds without a snapshot. This means a crashed gateway
can leave stale presence for up to about 40 seconds. Online counts combine
devices across gateways. Offline push decisions use this combined presence.

WebRTC signaling includes offers, answers, ICE candidates, renegotiation and
hangup. A remote gateway must confirm forwarding an offer to a socket within
1.5 seconds or the caller receives an offline response. This confirms a socket
send, not user acceptance or media connectivity. Redis carries no media.
Typing starts and stops reach chat peers across gateways. The relay excludes
the sender's installations. Like other live events, typing is ephemeral. Storage replication and failover are separate
deployment concerns. Upgrade every participating gateway before relying on
the expanded relay.

With the relay enabled, /api/ready returns 503 during Redis disconnection.
The metrics endpoint exports aerogram_relay_ready and cumulative publish and
delivery error counts only when the relay is configured. The alert rules cover
sustained disconnection and event errors. Monitor process availability separately.
### New message recovery

All gateways must run the same relay version before use. Upgrade them together.
With the relay enabled, a send writes a journal entry in the same SQLite
transaction as its message. The entry stores the message ID, namespace,
origin and membership IDs. Message bodies remain in the messages table.
Redis wakes other gateways. Each gateway also polls every second while ready,
so a lost wakeup does not leave a connected recipient waiting indefinitely.

A running gateway catches up in sequence in pages of 64 after Redis reconnects.
Recovery skips deleted, expired and cleared messages and checks membership again.
The recovery window is one hour. Cleanup removes up to 5,000 old rows per
minute per gateway. Monitor disk usage, especially for large groups.
The metrics aerogram_relay_journal_errors_total and
aerogram_relay_journal_delivered_total count failures and events delivered
to at least one local socket.

The cursor lives in the gateway process. A restarted gateway starts at the
latest sequence because its previous sockets have closed. Reconnecting clients
still need history sync. Edits, deletes, reactions, receipts, calls and typing
events are live only. Refresh history after an outage. Socket delivery does
not guarantee client acknowledgment or exactly-once processing.

Run the integration test from backend/ using a disposable local Redis server.
Set REDIS_PORT to its mapped loopback port and run npm run test:relay.
The test creates a temporary database, starts two local servers, and simulates
loss and restoration of their Redis connections through a local TCP proxy.
It also stops one test process abruptly, waits for stale presence to expire,
starts a replacement and explicitly reconnects the test client. Allow about
a minute. Production still requires a supervisor and client reconnection.

## Automated snapshots

The optional Compose profile runs one backup process separately from the API.
From the repository root, run `docker compose --profile backups up -d --build database-backup`
with the deployment environment configured. The worker reads a read-only mount of
the live data volume. Keep the application running so SQLite WAL sidecars exist.
It writes to the separate twine_backups volume, which still shares the host's
failure domain. Replicate verified backups off-host and store uploaded media separately.

The worker starts immediately, then waits BACKUP_INTERVAL_MINUTES after each
success (default 1440). It retries failures within five minutes. BACKUP_KEEP
defaults to 7. After a verified snapshot, it removes older automatically named
copies beyond that count. Reserve the directory and twine-auto- prefix for this
one database. Manual snapshots should use other names. Budget room for one more
copy during rotation. Monitor completion timestamps and free space.

For a standalone worker run `npm run db:backup-worker` in backend/ with DB_PATH
and BACKUP_DIR set to absolute paths. Terminate with SIGTERM to finish a running
copy. Recovery uses the snapshot command above with a new destination file.

## Local chat load test

Run `npm run test:load-chat` from backend/. The test uses a temporary SQLite
database and loopback HTTP with Redis fallback and no WebSocket subscribers.
It seeds eight chats with 500 messages each. Each pair of concurrent read-all
requests must count 500 messages in one response and zero in the other. Each
chat also requests ten pages of recent history. The 96 timed requests exclude
fixture creation and a warmup. Results describe this workload only.

Use `npm run test:load-chat -- --large` for 32 chats, 64,000 messages and 384 timed requests.

The load test issues two simultaneous read-all requests per chat from one
HTTP process. The Redis integration test additionally races read-all requests
on separate backend processes and checks that one message produces a single
view and a receipt on both sockets. Use both tests when changing receipt
storage. The load test alone does not measure the cost of broadcasting to
connected devices. Compare at least three runs on the same host and report
the median of the per-run p95 values.
