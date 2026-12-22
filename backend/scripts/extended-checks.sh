#!/usr/bin/env bash
# Run from the backend package after building. No production provider settings.
set -euo pipefail
umask 077
work=$(mktemp -d)
server=''
stop_server() {
  if [[ -n "$server" ]]; then
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
    server=''
  fi
}
trap 'stop_server; rm -rf -- "$work"' EXIT
for file in test/e2e_encryption.test.ts test/signal_integration.test.ts \
  src/test/cross_platform_sync_suite.ts src/test/phase1_mvp_suite.ts src/test/e2e_test.ts
do
  echo "Running $file"
  fixture=(env -i PATH="$PATH" HOME="$work" NODE_ENV=test SMS_PROVIDER=test
    JWT_SECRET="$(openssl rand -hex 32)" TURN_SHARED_SECRET="$(openssl rand -hex 32)"
    TURN_URLS=turn:relay.invalid SEED_DEMO_USERS=true REDIS_PORT=1 PORT=4000
    TWINE_LOOPBACK_ONLY=1 DB_PATH="$work/$(basename "$file").db" UPLOADS_DIR="$work/uploads")
  if [[ "$file" == src/* ]]; then
    "${fixture[@]}" node dist/server.js > "$work/server.log" 2>&1 &
    server=$!
    for attempt in {1..100}; do
      kill -0 "$server" 2>/dev/null || { tail -20 "$work/server.log"; exit 1; }
      if grep -q 'Server running on' "$work/server.log"; then break; fi
      sleep 0.1
    done
    grep -q 'Server running on' "$work/server.log" || { echo 'Test server failed to start'; exit 1; }
  fi
  "${fixture[@]}" node --import tsx "$file"
  stop_server
done
