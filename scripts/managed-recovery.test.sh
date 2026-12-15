#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export PATH="$(pg_config --bindir):$PATH"
work=$(mktemp -d)
trap 'pg_ctl -D "$work/db" -m fast -w stop >/dev/null 2>&1 || true; rm -rf -- "$work"' EXIT
for key in ${!PG@} ${!RESTIC_@}; do unset "$key"; done
export PGHOST="$work" PGUSER=fixture PGDATABASE=postgres TWINE_BACKUP_WORK="$work"
export RESTIC_REPOSITORY="$work/repo" RESTIC_PASSWORD_FILE="$work/key"
openssl rand -hex 32 > "$work/key"
initdb -D "$work/db" -U fixture --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$work/db" -o "-k $work -c listen_addresses=''" -l "$work/server.log" -w start
"${TWINE_RESTIC:-restic}" init >/dev/null
mkdir "$work/uploads"
openssl rand 128 > "$work/uploads/file.bin"
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA twine;
CREATE TABLE twine.users(id int PRIMARY KEY);
CREATE TABLE twine.chat_members(id int REFERENCES twine.users);
CREATE TABLE twine.messages(id bigint GENERATED ALWAYS AS IDENTITY, body bytea);
CREATE TABLE twine.media_upload_owners(media_url text);
INSERT INTO twine.users VALUES (1);
INSERT INTO twine.chat_members VALUES (1);
INSERT INTO twine.messages(body) VALUES (decode('00ff01','hex'));
INSERT INTO twine.media_upload_owners VALUES ('/uploads/file.bin');
CREATE TABLE public.unrelated(id int);
SQL
mkdir "$work/missing"
if node scripts/recovery.mjs backup-managed "$work/missing" 2>/dev/null; then exit 1; fi
if node scripts/recovery.mjs fresh twine-postgres-managed 1 2>/dev/null; then exit 1; fi
echo 'PASS missing referenced upload prevented backup publication'
id=$(node scripts/recovery.mjs backup-managed "$work/uploads")
node scripts/recovery.mjs fresh twine-postgres-managed 1
node scripts/recovery.mjs restore-managed "$id" "$work/copy"
cmp "$work/uploads/file.bin" "$work/copy/uploads/file.bin"
createdb restored
pg_restore -d restored --single-transaction --no-owner --no-privileges "$work/copy/twine.dump"
test "$(psql -XAt restored -c "select encode(body,'hex') from twine.messages")" = 00ff01
test "$(psql -XAt restored -c "select to_regclass('public.unrelated') is null")" = t
test "$(psql -XAtq restored -c "insert into twine.messages(body) values(null) returning id")" = 2
if PGHOST=localhost PGSSLMODE=disable node scripts/recovery.mjs backup-managed "$work/uploads" 2>/dev/null; then exit 1; fi
echo 'PASS live PostgreSQL dump, encrypted readback, media, binary rows, sequence, schema isolation and TLS guard'
