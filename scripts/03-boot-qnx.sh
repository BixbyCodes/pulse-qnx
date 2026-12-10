#!/usr/bin/env bash
# Boots QNX 8.0 in QEMU with SSH forwarded to localhost:2222.
# Leave this running in one terminal; use 04-gate-check.sh from another.
#
# Quit QEMU with: Ctrl-a then x
set -euo pipefail

SDP_ROOT="${SDP_ROOT:-$( [ -d /workspaces ] && echo /workspaces || echo "$HOME" )}"
SDP_DEST="${SDP_DEST:-$SDP_ROOT/.qnx800}"
IMG="$SDP_DEST/images/qemu/qemu/output"
SNAPSHOT=0

for a in "$@"; do
  case "$a" in
    --snapshot) SNAPSHOT=1 ;;
    -h|--help) echo "usage: $0 [--snapshot]"; echo "  --snapshot  discard all guest changes on exit"; exit 0 ;;
  esac
done

[ -f "$IMG/ifs.bin" ]         || { echo "Missing $IMG/ifs.bin — run 02-install-sdp.sh first."; exit 1; }
[ -f "$IMG/disk-qemu.vmdk" ]  || { echo "Missing $IMG/disk-qemu.vmdk — run 02-install-sdp.sh first."; exit 1; }

# Hardware acceleration if the host allows it, software emulation if not.
if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then
  accel=(-accel kvm -cpu host)
  echo "Acceleration: KVM (fast)"
else
  accel=(-accel tcg,thread=multi -cpu max)
  echo "Acceleration: TCG software emulation (slow — boot may take 30s or more)"
  echo "  Note: under TCG the guest stalls for tens of milliseconds at a time."
  echo "  Real-time timing measurements taken in here are not trustworthy."
fi

snap=()
if [ "$SNAPSHOT" -eq 1 ]; then
  snap=(-snapshot)
  echo "Snapshot mode: ON — everything you copy into the guest is lost at next boot."
fi

cat <<'MSG'

Booting QNX 8.0. Once you see a login prompt:
  user: qnxuser   password: qnxuser   (sudo works without a password on this image)

From another terminal:  ./scripts/04-gate-check.sh
Quit QEMU:              Ctrl-a then x

Boot-time "/dev/screen" errors are expected and harmless.

MSG

exec qemu-system-x86_64 \
  "${accel[@]}" \
  -smp 4 -m 4G \
  "${snap[@]}" \
  -kernel "$IMG/ifs.bin" \
  -drive file="$IMG/disk-qemu.vmdk",if=ide \
  -netdev user,id=net0,hostfwd=tcp:127.0.0.1:2222-:22 \
  -device e1000,netdev=net0 \
  -display none \
  -serial mon:stdio
