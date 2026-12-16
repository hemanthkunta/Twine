# Local recovery checks

Use Node 26, installed backend and PostgreSQL rehearsal dependencies, a current backend build and restic. On Windows the runner checks the existing Twine LocalSQLite tool directory. Set TWINE_RESTIC to an absolute executable path to override discovery. On other systems install PostgreSQL tools including pg_config and run as a non-root user.

From the repository root run

    npm --prefix backend run build
    node scripts/local-recovery-check.mjs

The runner serially exercises the SQLite snapshot, encrypted SQLite restore, encrypted PostgreSQL restore and PostgreSQL standby promotion with temporary fixtures. It accepts no database or destination arguments. It prints a single JSON report to stdout. Exit code 1 means at least one drill failed. Alert on a missing report, an unexpected scope, a stale finishedAt timestamp or any result where ok is false. No scheduler or live alerts are installed.

Each result includes a duration in milliseconds and the child exit status. Run the failed command listed in the runner directly in its working directory for local diagnostics. On Windows set TWINE_RESTIC explicitly for direct runs if restic is absent from PATH. The runner omits child logs from reports. These checks do not measure the freshness or recoverability of production backups.

Run the fast runner tests without launching a database using

    node --test scripts/local-recovery-check.test.mjs
