#!/bin/sh
# Runs ON THE SERVER (as root, via sudo). Loads a PTZ Vision Proxy image built on a PC, restarts the
# Dockge stack, smoke-tests it and rolls back automatically if the new image is not healthy.
#
#   remote-deploy.sh load <image-archive> <stack-dir> <image> <expected-version> [service] [data-archive]
#       Deploy an image uploaded by push-image-to-server.ps1. With a data archive (first move
#       from another machine), data/ and references/ are unpacked first — only into an empty stack.
#   remote-deploy.sh rollback <stack-dir> [service]
#       Swap back to the image that ran before the last deploy (run it again to undo).
#
# The live image keeps the tag compose.yml runs (PTZ_IMAGE in .env, default ptz-vision-proxy:latest);
# the one before it is tagged :previous. Before switching images the database is copied to
# data/backups/ (the last 10 are kept).
#
# Environment: SMOKE_ATTEMPTS (default 30, 2 s apart).
set -eu

usage() {
  sed -n '2,16p' "$0" >&2
  exit 64
}

MODE="${1:-}"
case "$MODE" in
  load|rollback) shift ;;
  *) usage ;;
esac

ARCHIVE=""
DATA_ARCHIVE=""
EXPECTED_VERSION=""
LIVE_IMAGE=""
if [ "$MODE" = "load" ]; then
  [ "$#" -ge 4 ] || usage
  ARCHIVE="$1"
  STACK_DIR="$2"
  LIVE_IMAGE="$3"
  EXPECTED_VERSION="$4"
  SERVICE="${5:-ptz-vision-proxy}"
  DATA_ARCHIVE="${6:-}"
else
  [ "$#" -ge 1 ] || usage
  STACK_DIR="$1"
  SERVICE="${2:-ptz-vision-proxy}"
fi

SMOKE_ATTEMPTS="${SMOKE_ATTEMPTS:-30}"
APP_UID=10001  # the user the image runs as (see Dockerfile)

log() {
  echo "$(date -u +%H:%M:%S) deploy: $*"
}

cleanup_uploads() {
  [ -n "$ARCHIVE" ] && rm -f "$ARCHIVE"
  [ -n "$DATA_ARCHIVE" ] && rm -f "$DATA_ARCHIVE"
  return 0
}

fail() {
  echo "$(date -u +%H:%M:%S) deploy: $*" >&2
  cleanup_uploads
  exit 1
}

cd "$STACK_DIR" 2>/dev/null || fail "stack folder $STACK_DIR not found. Create the stack in Dockge first (paste deploy/compose.yml and your .env), save it without deploying, then run this again."

COMPOSE_FILE=""
for name in compose.yaml compose.yml docker-compose.yaml docker-compose.yml; do
  if [ -f "$name" ]; then
    COMPOSE_FILE="$name"
    break
  fi
done
[ -n "$COMPOSE_FILE" ] || fail "no compose.yaml in $STACK_DIR. Paste deploy/compose.yml into the Dockge stack and save it."
[ -f .env ] || fail "no .env in $STACK_DIR. Paste your .env (see deploy/.env.example) into the Dockge stack and save it."

ENV_MODE="$(stat -c '%a' .env)"
case "$ENV_MODE" in
  600|400) ;;
  *)
    echo "Refusing to deploy: $STACK_DIR/.env holds secrets and must be chmod 600 (it is $ENV_MODE)." >&2
    echo "Fix it with: sudo chmod 600 $STACK_DIR/.env" >&2
    cleanup_uploads
    exit 1
    ;;
esac

# Reads one value from .env without executing it.
env_value() {
  grep -E "^$1=" .env | tail -n 1 | cut -d '=' -f 2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//"
}

if grep -Eq '^MASTER_ENCRYPTION_KEY=(replace-with-a-fernet-key)?$' .env; then
  fail "MASTER_ENCRYPTION_KEY in .env is not set. Moving from another machine? Copy it from there."
fi

# compose.yml runs PTZ_IMAGE; the uploaded archive carries LIVE_IMAGE (they match unless .env changes it).
UPLOADED_IMAGE="$LIVE_IMAGE"
STACK_IMAGE="$(env_value PTZ_IMAGE)"
if [ -n "$STACK_IMAGE" ]; then
  LIVE_IMAGE="$STACK_IMAGE"
elif [ -z "$LIVE_IMAGE" ]; then
  LIVE_IMAGE="ptz-vision-proxy:latest"
fi
PREVIOUS_IMAGE="${LIVE_IMAGE%:*}:previous"

record_history() {
  mkdir -p .deploy
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $1" >> .deploy/history
}

prepare_folders() {
  mkdir -p data references logs
  chown -R "$APP_UID:$APP_UID" data references logs
}

# With an expected version, also check the image serves the React app at /. Rollbacks pass no version,
# so they still accept older images that served the server-rendered pages.
smoke_test() {
  docker compose exec -T "$SERVICE" python -c "
import json, sys, urllib.request
body = json.load(urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=3))
ok = body.get('status') == 'ok' and (not sys.argv[1] or body.get('version') == sys.argv[1])
if ok and sys.argv[1]:
    ok = b'id=\"root\"' in urllib.request.urlopen('http://127.0.0.1:8080/', timeout=3).read()
sys.exit(0 if ok else 2)
" "$1" >/dev/null 2>&1
}

wait_until_healthy() {
  attempt=1
  while [ "$attempt" -le "$SMOKE_ATTEMPTS" ]; do
    if smoke_test "$1"; then
      return 0
    fi
    attempt=$((attempt + 1))
    sleep 2
  done
  return 1
}

start_stack() {
  docker compose up -d --remove-orphans --no-build
}

is_running() {
  [ -n "$(docker compose ps --status running -q "$SERVICE" 2>/dev/null)" ]
}

# Copies the SQLite database (consistently, through SQLite itself when the app is running).
backup_database() {
  [ -f data/ptzvision.db ] || return 0
  mkdir -p data/backups
  stamp="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
  target="data/backups/ptzvision-$stamp.db"
  if is_running; then
    docker compose exec -T "$SERVICE" python -c "
import sqlite3, sys
src = sqlite3.connect('/data/ptzvision.db'); dst = sqlite3.connect(sys.argv[1])
src.backup(dst); dst.close(); src.close()
" "/data/backups/ptzvision-$stamp.db" || fail "could not back up the database; nothing was changed"
  else
    cp -p data/ptzvision.db "$target"
  fi
  chown -R "$APP_UID:$APP_UID" data/backups
  # Keep the 10 newest.
  ls -1t data/backups/ptzvision-*.db 2>/dev/null | tail -n +11 | while read -r old; do rm -f "$old"; done
  log "database copied to $target"
}

if [ "$MODE" = "rollback" ]; then
  docker image inspect "$PREVIOUS_IMAGE" >/dev/null 2>&1 || fail "there is no $PREVIOUS_IMAGE to roll back to"
  log "swapping $LIVE_IMAGE and $PREVIOUS_IMAGE"
  SWAP_IMAGE="${LIVE_IMAGE%:*}:rollback-swap"
  if docker image inspect "$LIVE_IMAGE" >/dev/null 2>&1; then
    docker image tag "$LIVE_IMAGE" "$SWAP_IMAGE"
  fi
  docker image tag "$PREVIOUS_IMAGE" "$LIVE_IMAGE"
  if docker image inspect "$SWAP_IMAGE" >/dev/null 2>&1; then
    docker image tag "$SWAP_IMAGE" "$PREVIOUS_IMAGE"
    docker image rm "$SWAP_IMAGE" >/dev/null
  fi
  start_stack
  if wait_until_healthy ""; then
    record_history "rollback $LIVE_IMAGE"
    log "rolled back; /api/health is ok. Run rollback again to undo."
    exit 0
  fi
  docker compose logs --tail=80 "$SERVICE" >&2 || true
  fail "the rolled-back version is not healthy either; see the logs above"
fi

[ -f "$ARCHIVE" ] || fail "image archive $ARCHIVE not found"

if [ -n "$DATA_ARCHIVE" ]; then
  [ -f "$DATA_ARCHIVE" ] || fail "data archive $DATA_ARCHIVE not found"
  if [ -f data/ptzvision.db ]; then
    fail "$STACK_DIR/data already has a database; not overwriting it. Deploy without -CopyData, or move that data/ folder away first."
  fi
  if is_running; then
    log "stopping the stack to unpack the data"
    docker compose stop "$SERVICE"
  fi
  log "unpacking data/ and references/ from the other machine"
  tar -xzf "$DATA_ARCHIVE" -C .
  rm -f "$DATA_ARCHIVE"
fi

prepare_folders
backup_database

if docker image inspect "$LIVE_IMAGE" >/dev/null 2>&1; then
  log "keeping the current image as $PREVIOUS_IMAGE for rollback"
  docker image tag "$LIVE_IMAGE" "$PREVIOUS_IMAGE"
fi

log "loading the image archive"
docker load -i "$ARCHIVE"
rm -f "$ARCHIVE"
if [ "$UPLOADED_IMAGE" != "$LIVE_IMAGE" ]; then
  docker image tag "$UPLOADED_IMAGE" "$LIVE_IMAGE"
fi

log "restarting the stack"
start_stack

if wait_until_healthy "$EXPECTED_VERSION"; then
  record_history "$EXPECTED_VERSION $LIVE_IMAGE"
  log "smoke test passed: /api/health is ok and reports version $EXPECTED_VERSION"
  log "deployment finished"
  exit 0
fi

echo "Smoke test FAILED after $SMOKE_ATTEMPTS attempts. Recent logs:" >&2
docker compose logs --tail=80 "$SERVICE" >&2 || true

if docker image inspect "$PREVIOUS_IMAGE" >/dev/null 2>&1; then
  echo "Rolling back to the previous image..." >&2
  docker image tag "$PREVIOUS_IMAGE" "$LIVE_IMAGE"
  start_stack
  if wait_until_healthy ""; then
    record_history "auto-rollback after failed $EXPECTED_VERSION"
    echo "Rolled back: the previous version is running again." >&2
  else
    echo "Rolled back, but the previous version is not healthy either. Check: docker compose logs $SERVICE" >&2
  fi
else
  echo "No previous image to roll back to." >&2
fi

exit 1
