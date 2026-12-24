# Local large rooms and gateway coordination

This branch contains untested development code. No public SFU or cloud account is used.

## Local browser pilot

Install the project dependencies and place a self-hosted LiveKit server executable named `livekit-server` on PATH. From the repository root run `npm run dev:large-room`. The launcher supplies an ephemeral key pair through the environment, an isolated temporary SQLite path, local upload storage and loopback ports 3000, 4000 and 7880–7882. Use synthetic accounts only. Temporary database files and uploads remain in the OS temporary folder after exit.

Open http://127.0.0.1:3000 in separate browser profiles, join the same group, choose the group video button and select the same room type. The regular room connects up to eight peers. The opt-in server room requests a limit of 32 participants and one participant identity per account. This is a configured ceiling, not a measured capacity. Audio and camera start off. The SFU can read the media. Do not use private content.

All participants must be on the same computer for the loopback pilot. Native clients still use the peer room. A group containing a blocked pair or over 5,000 members cannot use the server room. Changing membership invalidates the current room generation for everyone. The API requests cleanup on removal and blocking, and checks every five seconds. If the media server control API is unreachable, eviction can be delayed. Stop the local server to end all media. Access tokens last 30 seconds for admission. The server must disable automatic room creation.

## Multiple gateways

For separate development gateways use a shared PostgreSQL database, Redis instance and identical unique `GATEWAY_CLUSTER_NAMESPACE`. Use a dedicated LiveKit instance and identical `TWINE_SFU_KEY` and `TWINE_SFU_SECRET` (at least 32 characters for the secret). Set `TWINE_LOOPBACK_ONLY=1`, `TWINE_LOCAL_SFU=1` and the frontend development flag `VITE_TWINE_LOCAL_SFU=1`. Never prefix credentials with VITE. The starter command is for a single gateway.

Clustered QR approval uses a shared 90-second window and a 500-request limit. Password, OTP and QR login second-factor challenges use Redis with five attempts, a five-minute expiry and a 30-second verification lease. A crashed verifier can consume an attempt. Keep Redis private and trusted. Pending challenges cannot be moved between local and clustered modes. Switch all gateways together and restart pending logins.

Call invitations consult shared presence. Both push paths check remote presence before notifying offline users. Redis presence is lease-based, so stale presence and temporary missed alerts remain possible during outages. This does not replicate media storage or the existing peer room.

Stop the local launcher to return to ordinary development. Leave the SFU flags unset. No production rollout or load validation has been performed.

## Resuming uploads on another local gateway

For a single-host PostgreSQL cluster with a shared filesystem, set
`TWINE_SHARED_SPOOL=1` on every development worker. Set identical absolute
`TWINE_PARTS_DIR` and `UPLOADS_DIR` paths on all workers. Choose two separate,
private directories with no symlinks or junctions. Use a dedicated database
and local media storage. The flag requires loopback-only operation, a gateway
namespace and PostgreSQL. An ordinary server must not share those directories.

The ordinary part endpoint reloads committed offsets from disk on each
request. The large endpoint keeps its existing 4 MiB parts and final digest.
PostgreSQL grants one transaction lock per upload class for cooperating
workers. A conflict returns HTTP 503 with Retry-After. Reselect the original
file to resume. A worker crash releases its lock when the database connection
closes. Stop all workers before changing volumes, switching databases or
disabling this feature. A lost database connection during a filesystem write
does not fence the old writer. This pilot is unsuitable for failover across
hosts, network partitions or object storage.

## Local gateway monitor

For loopback development gateways only, set the same dedicated random
`TWINE_LOCAL_MONITOR_KEY` of at least 32 characters on each gateway and
the monitor. Set `TWINE_LOCAL_PORTS` to a comma-separated list of trusted
Twine API ports, for example `4000,4001`. The monitor sends the key to
each chosen port on 127.0.0.1. Never point it at unrelated services.

`npm run monitor:local` prints a JSON sample per gateway every 15 seconds
and labels alert and recovery transitions. It reports aggregate outbox
counts, notification age, Redis availability, database query latency and
the encrypted recovery worker's most recent result. The monitor flags
five-minute notification backlogs, exhausted attempts, database queries
taking at least two seconds and overdue or failed backup checks. A sample
has a five-second deadline. No customer identifiers or content are needed.

Recovery timestamps reset with the process. A missing verified restore
timestamp means no new restore has been observed on that worker. A
successful duplicate-suppression check does not count as a new restore.
An explicitly disabled backup worker is reported as disabled. This tool
does not configure live alert delivery or assess independent backup storage.
