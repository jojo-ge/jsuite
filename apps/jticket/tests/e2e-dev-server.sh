# Sourced by e2e-bundle-media.sh: a jTicket dev server of the script's own,
# safe beside another gate's on the same machine (tests/e2eDevServer.test.ts).
# The caller sets ROOT and TMP; start_server sets BASE to the server's URL.
set -m # background jobs get their own process group, so we can kill the whole server tree
SERVER_PID=''

stop_server() {
  if [[ -n $SERVER_PID ]]; then
    kill -- "-$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    SERVER_PID=''
  fi
}

# The port is never picked here: one found free may be another gate's by the
# time the server listens, and `nuxt dev` then moves to a different port without
# failing. The OS gives a port (--port 0), and only one that a process of our own
# group listens on is ever talked to.
start_server() { # $1 = data dir
  local port
  # Off from the live herdr sessions and the person's notifications, whoever runs the script.
  JTICKET_HERDR_BRIDGE=off JTICKET_NOTIFY=off JSUITE_DATA_DIR="$1" pnpm --dir "$ROOT/apps/jticket" dev --host 127.0.0.1 --port 0 >"$TMP/server.log" 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 120); do
    kill -0 "$SERVER_PID" 2>/dev/null || break
    for port in $(lsof -nP -a -g "$SERVER_PID" -iTCP -sTCP:LISTEN -Fn 2>/dev/null | sed -n 's/^n127\.0\.0\.1://p'); do
      BASE="http://127.0.0.1:$port"
      curl -sf --max-time 2 "$BASE/api/projects" >/dev/null 2>&1 && return 0
    done
    sleep 1
  done
  echo "FAIL: server did not come up"
  tail -50 "$TMP/server.log"
  exit 1
}
