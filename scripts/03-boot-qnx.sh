#!/usr/bin/env bash
# Boots the QNX 8.0 QEMU image built by 02b-get-image.sh, with SSH forwarded to
# localhost:2222. Leave this running in one terminal; use 04-gate-check.sh from another.
#
# Quit QEMU with: Ctrl-a then x
#
# The QEMU devices below are not guesses - they are read off the image mkqnximage
# actually built:
#   output/build/start_net.sh  brings up "vtnet0"   -> virtio-net, NOT e1000
#   output/build/startup.sh    runs "devb-eide"     -> IDE, not virtio-blk or AHCI
#   output/options             OPT_CPU=2, OPT_RAM=1G, OPT_TCG=no
# Getting the NIC wrong boots a healthy system with no network, which looks like a
# hang in a tool that connects over SSH.
set -euo pipefail

SDP_ROOT="${SDP_ROOT:-$( [ -d /workspaces ] && echo /workspaces || echo "$HOME" )}"
SDP_DEST="${SDP_DEST:-$SDP_ROOT/.qnx800}"
SNAPSHOT=0
BACKGROUND=0
SSH_PORT="${SSH_PORT:-2222}"
RUNDIR="${RUNDIR:-$SDP_ROOT/qnx-vm}"
PIDFILE="$RUNDIR/qemu.pid"
CONSOLE_LOG="$RUNDIR/console.log"

for a in "$@"; do
  case "$a" in
    --snapshot)   SNAPSHOT=1 ;;
    --background) BACKGROUND=1 ;;
    --stop)
      if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
        kill "$(cat "$PIDFILE")" && rm -f "$PIDFILE"
        echo "Stopped."
      else
        echo "Not running."
        rm -f "$PIDFILE"
      fi
      exit 0 ;;
    --status)
      if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
        echo "Running (pid $(cat "$PIDFILE")), SSH on port $SSH_PORT"
        echo "Console log: $CONSOLE_LOG"
      else
        echo "Not running."
      fi
      exit 0 ;;
    -h|--help)
      cat <<'USAGE'
usage: 03-boot-qnx.sh [--background] [--snapshot] [--stop] [--status]

  --background  run QNX detached, so it survives this terminal closing or the
                browser disconnecting. Console goes to a log file instead.
  --snapshot    discard all guest changes on exit
  --stop        stop a backgrounded QNX
  --status      is a backgrounded QNX running?

In the foreground, quit QEMU with: Ctrl-a then x
USAGE
      exit 0 ;;
  esac
done

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "QNX is already running in the background (pid $(cat "$PIDFILE")), SSH port $SSH_PORT."
  echo "Stop it with: $0 --stop"
  exit 0
fi
rm -f "$PIDFILE"

# Where 02b-get-image.sh put it, then the prebuilt-package layout as a fallback.
IMG=""
for cand in "${QNX_IMG:-}" "$SDP_ROOT/qnx-vm/output" "$SDP_DEST/images/qemu/qemu/output"; do
  [ -n "$cand" ] && [ -f "$cand/ifs.bin" ] && { IMG="$cand"; break; }
done
if [ -z "$IMG" ]; then
  echo "No bootable image found. Looked in:"
  echo "  $SDP_ROOT/qnx-vm/output"
  echo "  $SDP_DEST/images/qemu/qemu/output"
  echo "Run ./scripts/02b-get-image.sh first, or set QNX_IMG to the directory holding ifs.bin."
  exit 1
fi

# Prefer the raw flat file. disk-qemu.vmdk is only a ~170-byte descriptor pointing at
# it ("monolithicFlat"), and handing QEMU the raw file skips a layer that can only
# break - extent paths in the descriptor are relative to the descriptor's directory.
DISK=""; DISKFMT="raw"
if   [ -f "$IMG/disk-qemu" ];      then DISK="$IMG/disk-qemu"
elif [ -f "$IMG/disk-qemu.vmdk" ]; then DISK="$IMG/disk-qemu.vmdk"; DISKFMT="vmdk"
else
  for d in "$IMG"/disk*.img "$IMG"/disk*.vmdk "$IMG"/*.qcow2; do
    [ -f "$d" ] && { DISK="$d"; case "$d" in *.vmdk) DISKFMT=vmdk;; *.qcow2) DISKFMT=qcow2;; esac; break; }
  done
fi
[ -n "$DISK" ] || { echo "No data disk found in $IMG. Contents:"; ls -la "$IMG"; exit 1; }

echo "Image: $IMG/ifs.bin"
echo "Disk:  $DISK ($DISKFMT)"

# Hardware acceleration if the host allows it, software emulation if not.
if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then
  accel=(-accel kvm -cpu host)
  echo "Acceleration: KVM (fast)"
else
  # The image was built with OPT_TCG=no, i.e. expecting KVM. Overriding it here is
  # fine - it only changes how the host executes guest instructions.
  accel=(-accel tcg,thread=multi -cpu max)
  echo "Acceleration: TCG software emulation (slow - boot may take a minute or more)"
  echo "  Note: under TCG the guest stalls for tens of milliseconds at a time."
  echo "  Real-time timing measurements taken in here are not trustworthy."
fi

snap=()
if [ "$SNAPSHOT" -eq 1 ]; then
  snap=(-snapshot)
  echo "Snapshot mode: ON - everything you change in the guest is lost at next boot."
fi

# -smp 2 -m 1G match what the image was built for (OPT_CPU, OPT_RAM).
qemu_args=(
  "${accel[@]}"
  -smp 2 -m 1G
  "${snap[@]}"
  -kernel "$IMG/ifs.bin"
  -drive file="$DISK",format="$DISKFMT",if=ide
  -netdev user,id=net0,hostfwd=tcp:127.0.0.1:"$SSH_PORT"-:22
  -device virtio-net-pci,netdev=net0
  -display none
)

if [ "$BACKGROUND" -eq 1 ]; then
  mkdir -p "$RUNDIR"
  : > "$CONSOLE_LOG"
  echo
  echo "Starting QNX detached. It will keep running if this terminal closes."
  # -daemonize forks before the guest starts, so the console cannot go to stdio.
  qemu-system-x86_64 "${qemu_args[@]}" \
    -serial "file:$CONSOLE_LOG" \
    -pidfile "$PIDFILE" \
    -daemonize

  echo "Console log: $CONSOLE_LOG"

  # Wait for an SSH BANNER, not merely for the port to accept.
  #
  # QEMU's hostfwd listens from the moment QEMU starts and only then dials the
  # guest, so a successful TCP connect says nothing about whether QNX has
  # finished booting - it succeeds on the first attempt, every time. The first
  # version of this loop returned instantly and the next script then failed with
  # "Connection timed out during banner exchange", which reads like a broken
  # target rather than one that simply is not up yet.
  #
  # A real sshd announces itself with a line beginning "SSH-". That is the
  # earliest honest signal that the guest is ready.
  ssh_banner_ready() {
    local line=""
    exec 3<>/dev/tcp/127.0.0.1/"$SSH_PORT" 2>/dev/null || return 1
    read -t 4 -r line <&3 2>/dev/null || true
    exec 3>&- 2>/dev/null || true
    case "$line" in SSH-*) return 0 ;; *) return 1 ;; esac
  }

  printf 'Waiting for sshd on port %s ' "$SSH_PORT"
  for _ in $(seq 1 90); do
    if ssh_banner_ready; then
      echo
      echo
      echo "QNX is up. sshd is answering on port $SSH_PORT."
      echo "  next:   ./scripts/04-gate-check.sh"
      echo "  stop:   $0 --stop"
      echo "  status: $0 --status"
      exit 0
    fi
    printf '.'
    sleep 2
  done
  echo
  echo "sshd never answered. Last 30 lines of the console log:"
  tail -30 "$CONSOLE_LOG"
  exit 1
fi

cat <<MSG

Booting QNX 8.0. Once you see a login prompt:
  user: qnxuser   password: qnxuser

From another terminal:  ./scripts/04-gate-check.sh
Or by hand:             ssh -p $SSH_PORT qnxuser@127.0.0.1
Quit QEMU:              Ctrl-a then x

Boot-time messages about /dev/screen or missing USB devices are expected.

MSG

exec qemu-system-x86_64 "${qemu_args[@]}" -serial mon:stdio
