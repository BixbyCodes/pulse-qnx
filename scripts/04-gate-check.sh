#!/usr/bin/env bash
# THE GATE. Run this with 03-boot-qnx.sh running in another terminal.
#
# Two jobs:
#   1. Prove QNX is up and reachable over SSH  -> clears the Dec 11 abort gate
#   2. Harvest real command output into fixtures/ -> so the dashboard can be built
#      on your Mac against real data, with no VM running
set -euo pipefail

# NOT QNX_HOST / QNX_TARGET: the SDP owns those. qnxsdp-env.sh sets QNX_HOST to the
# host toolchain directory, so anyone who has sourced it - which is everyone who uses
# the compiler - would have this script try to SSH to /path/to/host/linux/x86_64.
HOST="${PULSE_TARGET_HOST:-127.0.0.1}"
PORT="${PULSE_TARGET_PORT:-2222}"
# root, not qnxuser. pidin silently skips any /proc/<pid> it cannot open, so an
# unprivileged user sees only its own processes - 3 of 27 - with no error at all.
USER_="${PULSE_TARGET_USER:-root}"
OUT="${1:-fixtures}"

# base_opts carries no -i. ssh-copy-id takes its own -i for the PUBLIC key and
# rejects a second one, so the two option sets have to stay separate.
base_opts=(-p "$PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
           -o LogLevel=ERROR -o ConnectTimeout=10)
ssh_opts=("${base_opts[@]}")

echo "== QNX gate check =="
echo "Target: $USER_@$HOST:$PORT"
echo

# Key-based auth, set up once. There are 15 probes below and each is its own SSH
# session, so password auth would mean typing 'qnxuser' fifteen times - and Pulse
# itself needs non-interactive access anyway.
KEY="${PULSE_TARGET_KEY:-$HOME/.ssh/id_ed25519}"
if [ ! -f "$KEY" ]; then
  echo "No SSH key at $KEY — generating one..."
  ssh-keygen -t ed25519 -N '' -f "$KEY" -C "pulse-qnx" >/dev/null
fi
ssh_opts+=(-i "$KEY")

if ! ssh -o BatchMode=yes "${ssh_opts[@]}" "$USER_@$HOST" true 2>/dev/null; then
  echo "Installing your public key on the target for $USER_."
  echo "If asked for a password, qnxuser's is: qnxuser  (nothing appears as you type)"
  echo
  # Do NOT redirect this: ssh-copy-id's password prompt is the only sign it is
  # waiting for you, and a swallowed prompt looks exactly like a hung script.
  ssh-copy-id -i "$KEY.pub" "${base_opts[@]}" "$USER_@$HOST" || true
  echo
fi
ssh_opts+=(-o BatchMode=yes)

if ! ssh "${ssh_opts[@]}" "$USER_@$HOST" true 2>/dev/null; then
  cat <<'MSG'
✗ GATE NOT CLEARED — cannot reach QNX over SSH.

Check, in order:
  1. Is 03-boot-qnx.sh still running in another terminal?
  2. Did it reach a login prompt, or stall? Under TCG, give it 60s.
  3. Is sshd running on the target? At the QNX console: pidin | grep sshd
  4. Does the guest have an address? At the QNX console: ifconfig vtnet0
     It should show an inet address in the 10.0.2.x range (QEMU's user-mode DHCP).
  5. Did the key install fail? Try it by hand, password qnxuser:
       ssh -p PORT qnxuser@127.0.0.1

Per the plan: if this is still failing at the end of Dec 11, abort the hackathon and
put the time into Winter of Code (closes Dec 31) and CodeBuild 2.0 (closes Jan 3).
MSG
  exit 1
fi

echo "✓ SSH reachable — GATE CLEARED"
echo

mkdir -p "$OUT"

# Each of these feeds a specific panel of the dashboard.
declare -a probes=(
  "uname:uname -a"
  "sysinfo:pidin info"
  "procs:pidin"
  "sched:pidin sched"
  "channels:pidin ch"
  "fds:pidin fds"
  "mem:pidin mem"
  "args:pidin arg"
  "env:pidin env"
  "timers:pidin timers"
  "irqs:pidin irq"
  # QNX 8 rejected "hogs -n" with "Invalid option 'n'", so ask hogs what it takes
  # and keep a one-shot sample alongside it.
  "hogs_help:hogs -h 2>&1 | head -40"
  # One iteration reports MSEC as N/A: CPU time needs two samples to difference.
  "hogs:hogs -i 2 2>&1 | head -40"
  # There is no sloginfo in QNX 8 - the tool is slog2info. The old name is QNX 6 era.
  "slog:slog2info"
  "proc_dir:ls /proc"
  "pidin_help:pidin -h"
)

echo "Harvesting fixtures into $OUT/ ..."
for p in "${probes[@]}"; do
  name="${p%%:*}"; cmd="${p#*:}"
  if ssh "${ssh_opts[@]}" "$USER_@$HOST" "$cmd" > "$OUT/$name.txt" 2> "$OUT/$name.err"; then
    lines=$(wc -l < "$OUT/$name.txt")
    printf '  ✓ %-12s %5s lines  (%s)\n' "$name" "$lines" "$cmd"
    rm -f "$OUT/$name.err"
  else
    printf '  ✗ %-12s failed      (%s)\n' "$name" "$cmd"
  fi
done

cat > "$OUT/README.md" <<'MSG'
# Fixtures — real QNX 8.0 command output

Harvested from a live QNX target by `scripts/04-gate-check.sh`.

These exist so the dashboard parsers can be built and tested on a Mac with no QNX
running. Each file maps to a dashboard panel:

| File | Feeds |
|---|---|
| `procs.txt` | process + thread list |
| `sched.txt` | priorities, scheduling policy, thread states (READY/BLOCKED/REPLY-blocked…) |
| `channels.txt` | channels per process — **nodes** of the message-passing graph |
| `fds.txt` | fd/connection table — **edges** of the message-passing graph |
| `mem.txt` | per-process memory |
| `hogs.txt` | CPU usage over time |
| `sysinfo.txt` | system/CPU summary panel |
| `slog.txt` | system log stream (from `slog2info`, not `sloginfo`) |

`channels.txt` + `fds.txt` together are the centrepiece: connections map to channels,
which is how you reconstruct who is sending messages to whom.
MSG

echo
echo "Fixtures written to $OUT/. Commit them — they're the dashboard's test data."
echo
echo "Most important files to look at now:"
echo "  $OUT/channels.txt  and  $OUT/fds.txt   <- the message-passing graph lives here"
echo "  $OUT/sched.txt                          <- thread states and priorities"
