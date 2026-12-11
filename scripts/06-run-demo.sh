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

# Starting a background process over SSH, the stubborn way.
#
# Detaching all three standard streams is necessary but, on this target, not
# sufficient: ssh still would not close the channel, so the script sat on
# "started" forever with the process running perfectly well behind it. Rather
# than keep guessing at what the remote shell is holding open, give the start
# command a deadline and treat a timeout as normal - then confirm the process
# exists by asking pidin, which is the only answer that was ever worth having.
start_on_target() {
  local cmd="$1" log="$2"
  timeout 20 ssh "${ssh_opts[@]}" "$USER_@$HOST_" \
    "cd $DEST && { $cmd > $log 2>&1 < /dev/null & } ; exit 0" >/dev/null 2>&1 || true
}

# Is a process with this name running on the target?
running_on_target() {
  on_target "pidin -F %n | grep -c '$1' || true" 2>/dev/null | tr -d '[:space:]'
}

# Start it, then prove it started. A silent failure here is the worst outcome:
# the demo would appear to run and show nothing.
start_and_verify() {
  local name="$1" cmd="$2" log="$3"
  start_on_target "$cmd" "$log"
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    [ "$(running_on_target "$name")" != "0" ] && { echo "  $name running"; return 0; }
    sleep 1
  done
  echo "  $name did NOT start. Its log says:"
  on_target "cat $DEST/$log 2>/dev/null | tail -20" | sed 's/^/    /' || true
  return 1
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
start_and_verify pulse-server "./pulse-server $server_args" server.log || exit 1
echo "Starting hog ..."
start_and_verify pulse-hog "./pulse-hog" hog.log || exit 1
echo "Starting client ..."
start_and_verify pulse-client "./pulse-client" client.log || exit 1

echo "Letting it run for 12s so the client completes a request or two ..."
sleep 12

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
