#!/usr/bin/env bash
# Diagnostic clone of the canonical harness: only artifact identity selection differs.
# No retries, no production project, no changes to canonical CI.
set -euo pipefail
[[ "$#" -ge 2 && "$1" =~ ^[a-z0-9-]+$ ]]
SUITE="$1"
shift
[[ "${NODE_ENV:-}" == test && "${T10_FIRESTORE_EMULATOR:-}" == true ]]
[[ "${FIRESTORE_EMULATOR_HOST:-}" == 127.0.0.1:8089 && "${FIREBASE_PROJECT_ID:-}" == demo-atendevende-t10 ]]
[[ -z "${GOOGLE_APPLICATION_CREDENTIALS:-}" ]]
case "${DIAG_EMULATOR_VERSION:-}" in
  1.19.8) node scripts/t13FirestoreEmulatorIntegrity.mjs /tmp/firestore-emulator.jar ;;
  1.21.0)
    test -f /tmp/firestore-emulator.jar
    test ! -L /tmp/firestore-emulator.jar
    test "$(stat -c %s /tmp/firestore-emulator.jar)" = 138093843
    printf '%s  %s\n' 'c3d3680a89d946a90a027365ea14c26c6472a162bcf37f099bbb1ebd66d25e8e' /tmp/firestore-emulator.jar | sha256sum -c -
    ;;
  1.22.0)
    test -f /tmp/firestore-emulator.jar
    test ! -L /tmp/firestore-emulator.jar
    test "$(stat -c %s /tmp/firestore-emulator.jar)" = 136707194
    printf '%s  %s\n' '9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c' /tmp/firestore-emulator.jar | sha256sum -c -
    ;;
  *) echo 'UNAPPROVED_DIAGNOSTIC_ARTIFACT' >&2; exit 1 ;;
esac
if curl --silent --max-time 2 http://127.0.0.1:8089/ >/dev/null; then
  echo "FIRESTORE_EMULATOR_ALREADY_LISTENING:$SUITE" >&2
  exit 1
fi
LOG=$(mktemp)
java -jar /tmp/firestore-emulator.jar --host 127.0.0.1 --port 8089 --project_id demo-atendevende-t10 --rules deploy/t10-scheduling.firestore.rules > "$LOG" 2>&1 &
PID=$!
cleanup() {
  local status=$?
  trap - EXIT
  kill "$PID" >/dev/null 2>&1 || true
  wait "$PID" 2>/dev/null || true
  printf '\nFIRESTORE_SUITE_LOG_BEGIN:%s\n' "$SUITE"
  cat "$LOG"
  printf '\nFIRESTORE_SUITE_LOG_END:%s:exit=%s\n' "$SUITE" "$status"
  rm -f "$LOG"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
READY=0
for i in {1..60}; do
  kill -0 "$PID" 2>/dev/null || break
  if curl --silent --fail --max-time 2 http://127.0.0.1:8089/ >/dev/null; then
    READY=1
    break
  fi
  sleep 1
done
test "$READY" = 1
kill -0 "$PID"
printf 'FIRESTORE_SUITE_BEGIN:%s:pid=%s\n' "$SUITE" "$PID"
"$@"
kill -0 "$PID"
printf 'FIRESTORE_SUITE_PASS:%s\n' "$SUITE"
