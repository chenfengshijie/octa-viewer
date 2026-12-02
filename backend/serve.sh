#!/usr/bin/env bash
# Single-instance service control for the viewer backend.
# One port serves /api, /data and the built frontend (frontend/dist).
#
#   ./serve.sh start|stop|restart|status
#
# Env (all optional): PORT (default 8000), OCTA_DATA_DIR, OCTA_FRONTEND_DIST,
#                     OCTA_MODEL_ROOT, OCTA_INFER_DEVICE, PYTHON (default .venv/bin/python)
set -euo pipefail

BACKEND="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-8000}"
RUN_DIR="$BACKEND/var"
LOG_FILE="$RUN_DIR/serve-$PORT.log"
PID_FILE="$RUN_DIR/serve-$PORT.pid"
PYTHON="${PYTHON:-$BACKEND/.venv/bin/python}"

mkdir -p "$RUN_DIR"
log() { printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }
fail() { log "ERROR: $*" >&2; exit 1; }

running_pid() {
  if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
    cat "$PID_FILE"
  else
    pgrep -f "uvicorn app.main:app.*--port $PORT" | head -n 1 || true
  fi
}

start() {
  local pid
  if curl -fsS --max-time 3 "http://127.0.0.1:$PORT/api/tasks" >/dev/null 2>&1; then
    log "port $PORT already serving"
    return
  fi
  pid="$(running_pid)"
  [[ -z "$pid" ]] || fail "process $pid exists but is not answering; see $LOG_FILE"
  [[ -x "$PYTHON" ]] || fail "python not found: $PYTHON (set PYTHON=...)"
  [[ -f "$BACKEND/../frontend/dist/index.html" ]] || log "WARNING: frontend dist missing; API only"
  log "starting on port $PORT (data: ${OCTA_DATA_DIR:-$BACKEND/data})"
  ( cd "$BACKEND" && exec nohup "$PYTHON" -m uvicorn app.main:app --host 0.0.0.0 --port "$PORT" \
      >>"$LOG_FILE" 2>&1 < /dev/null ) &
  echo $! >"$PID_FILE"
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/tasks" >/dev/null 2>&1; then
      log "ready: http://127.0.0.1:$PORT (pid $(cat "$PID_FILE"))"
      return
    fi
    sleep 1
  done
  log "did not become ready; last log lines:"
  tail -n 20 "$LOG_FILE" 2>/dev/null || true
  exit 1
}

stop() {
  local pid
  pid="$(running_pid)"
  if [[ -z "$pid" ]]; then
    log "not running"
    rm -f "$PID_FILE"
    return
  fi
  log "stopping (pid $pid)"
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.5
  done
  kill -9 "$pid" 2>/dev/null || true
  rm -f "$PID_FILE"
}

status() {
  local pid
  pid="$(running_pid)"
  if [[ -n "$pid" ]] && curl -fsS --max-time 3 "http://127.0.0.1:$PORT/api/tasks" >/dev/null 2>&1; then
    log "running on port $PORT (pid $pid), samples: $(curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/samples" | "$PYTHON" -c 'import json,sys; print(len(json.load(sys.stdin).get("samples", [])))' 2>/dev/null || echo '?')"
  else
    log "port $PORT: not serving"
  fi
}

case "${1:-start}" in
  start)   start ;;
  stop)    stop ;;
  restart) stop; start ;;
  status)  status ;;
  *)       fail "usage: $0 {start|stop|restart|status}" ;;
esac
