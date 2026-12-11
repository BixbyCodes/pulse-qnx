#!/usr/bin/env bash
# Starts (or stops) the priority-inversion demo on the QNX target.
#
#   ./scripts/06-run-demo.sh            inversion: server's channel has
#                                       _NTO_CHF_FIXED_PRIORITY, so a priority-22
#                                       client waits on a priority-4 server that a
#                                       priority-10 hog keeps off the CPU
#   ./scripts/06-run-demo.sh --inherit  control: same three processes, inheritance
#                                       left on, server runs at 22 while serving
#   ./scripts/06-run-demo.sh --stop
#   ./scripts/06-run-demo.sh --status
set -euo pipefail

HOST_="${PULSE_TARGET_HOST:-127.0.0.1}"
PORT="${PULSE_TARGET_PORT:-2222}"
USER_="${PULSE_TARGET_USER:-root}"
KEY="${PULSE_TARGET_KEY:-$HOME/.ssh/id_ed25519}"
DEST="${DEST:-/data/home/root}"

ssh_opts=(-n -p "$PORT" -i "$KEY" -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR
          -o BatchMode=yes -o ConnectTimeout=10)
on_target() { ssh "${ssh_opts[@]}" "$USER_@$HOST_" "$@"; }

# Starting a background process over SSH needs all three of its standard streams
# detached from the session. Redirecting stdout and stderr is not enough: ssh
# waits for the channel to close, the backgrounded process still holds stdin, and
# the command hangs forever having apparently done nothing.
start_on_target() {
  on_target "cd $DEST && nohup $1 > $2 2>&1 < /dev/null & echo started"
}

MODE=inversion
for a in "$@"; do
  case "$a" in
    --inherit) MODE=control ;;
    --stop)
      on_target "slay -f pulse-client pulse-hog pulse-server 2>/dev/null; true"
      on_target "rm -f /tmp/pulse-inversion.ids"
      echo "Stopped."; exit 0 ;;
    --status)
      echo "Demo processes on the target:"
      on_target "pidin | grep -E 'pulse-(server|client|hog)' || echo '  none running'"
      exit 0 ;;
    *) echo "unknown option: $a"; exit 2 ;;
  esac
done

on_target "[ -x $DEST/pulse-server ]" || { echo "Demo not on the target. Run ./scripts/05-build-demo.sh"; exit 1; }

echo "Clearing any previous run..."
on_target "slay -f pulse-client pulse-hog pulse-server 2>/dev/null; rm -f /tmp/pulse-inversion.ids; true"

server_args=""
[ "$MODE" = control ] && server_args="--inherit"

echo "Starting server${server_args:+ $server_args} ..."
start_on_target "./pulse-server $server_args" server.log
sleep 2
echo "Starting hog ..."
start_on_target "./pulse-hog" hog.log
sleep 1
echo "Starting client ..."
start_on_target "./pulse-client" client.log
echo "Letting it run for 10s ..."
sleep 10

echo
echo "== Running =="
on_target "pidin | head -1; pidin | grep -E 'pulse-(server|client|hog)' || true"

echo
echo "== Server log =="
on_target "cat $DEST/server.log 2>/dev/null | tail -5" || true
echo "== Client log =="
on_target "cat $DEST/client.log 2>/dev/null | tail -5" || true

if [ "$MODE" = inversion ]; then
cat <<'MSG'

What to look for: pulse-client at priority 22 in REPLY state, blocked on
pulse-server's pid, while pulse-server sits at priority 4. A client waiting on a
server that is running below it is the inversion - QNX would normally have
raised the server to 22 for the duration of the call.

MSG
else
cat <<'MSG'

Control case: pulse-server should show priority 22 while it is serving, not 4.
QNX raised it to the client's priority for the duration of the message. Same
three processes, same load, one flag different.

MSG
fi

echo "Stop with: ./scripts/06-run-demo.sh --stop"
