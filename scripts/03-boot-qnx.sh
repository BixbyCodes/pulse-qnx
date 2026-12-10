#!/usr/bin/env bash
# Boots QNX 8.0 in QEMU with SSH forwarded to localhost:2222.
# Leave this running in one terminal; use 04-gate-check.sh from another.
#
# Quit QEMU with: Ctrl-a then x
set -euo pipefail

SDP_ROOT="${SDP_ROOT:-$( [ -d /workspaces ] && echo /workspaces || echo "$HOME" )}"
SDP_DEST="${SDP_DEST:-$SDP_ROOT/.qnx800}"
SNAPSHOT=0

# The image lives in one of two places depending on how 02b-get-image.sh got it:
#   mkqnximage build  -> $SDP_ROOT/qnx-vm/output
#   quickstart package -> $SDP_DEST/images/qemu/qemu/output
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
echo "Image: $IMG"

for a in "$@"; do
  case "$a" in
    --snapshot) SNAPSHOT=1 ;;
    -h|--help) echo "usage: $0 [--snapshot]"; echo "  --snapshot  discard all guest changes on exit"; exit 0 ;;
  esac
done

# The data disk is named differently by the two routes; find whichever is there.
DISK=""
for d in "$IMG"/disk-qemu.vmdk "$IMG"/disk*.vmdk "$IMG"/disk*.img "$IMG"/*.qcow2; do
  [ -f "$d" ] && { DISK="$d"; break; }
done
[ -n "$DISK" ] || { echo "No data disk found in $IMG. Contents:"; ls -la "$IMG"; exit 1; }
echo "Disk:  $DISK"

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
  -drive file="$DISK",if=ide \
  -netdev user,id=net0,hostfwd=tcp:127.0.0.1:2222-:22 \
  -device e1000,netdev=net0 \
  -display none \
  -serial mon:stdio
