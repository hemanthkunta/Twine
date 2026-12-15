# Restore and rehearse a Twine laptop backup

Run from the checkout in Windows PowerShell under the Windows account that created the repository. The wrapper only backs up `backend/messaging.db` and `backend/uploads`. Its source is independent of the Azure Files share. Never switch production to a database restored from this repository.

For a new repository only, set `TWINE_RESTIC` to the trusted Restic executable and run `.\scripts\local-sqlite.ps1 Init`. This creates the first encrypted snapshot and protects the key with Windows DPAPI. Losing the Windows profile or laptop can make all these snapshots inaccessible.

For an existing repository, use the following commands individually.

```powershell
.\scripts\local-sqlite.ps1 Backup
.\scripts\local-sqlite.ps1 Verify
.\scripts\local-sqlite.ps1 Rehearse
```

Verify and Rehearse require a snapshot less than 24 hours old. Rehearse requires the dependencies in `tools/postgres-rehearsal` and the backend build. It restores into temporary storage, checks SQLite and local media, imports the database into local PostgreSQL, and compares restored data. A successful rehearsal removes temporary plaintext copies. If shutdown fails, check the reported failure and confirm the temporary server is stopped before cleaning up any retained files.

For manual recovery, supply the full snapshot identifier printed by Backup and a new private destination directory to `.\scripts\local-sqlite.ps1 Restore -Snapshot $id -Destination $newDirectory`. The restored files are plaintext. Existing directories are refused.
