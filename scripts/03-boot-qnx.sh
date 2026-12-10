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
SSH_PORT="${SSH_PORT:-2222}"

for a in "$@"; do
  case "$a" in
    --snapshot) SNAPSHOT=1 ;;
    -h|--help) echo "usage: $0 [--snapshot]"; echo "  --snapshot  discard all guest changes on exit"; exit 0 ;;
  esac
done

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

cat <<MSG

Booting QNX 8.0. Once you see a login prompt:
  user: qnxuser   password: qnxuser

From another terminal:  ./scripts/04-gate-check.sh
Or by hand:             ssh -p $SSH_PORT qnxuser@127.0.0.1
Quit QEMU:              Ctrl-a then x

Boot-time messages about /dev/screen or missing USB devices are expected.

MSG

# -smp 2 -m 1G match what the image was built for (OPT_CPU, OPT_RAM).
exec qemu-system-x86_64 \
  "${accel[@]}" \
  -smp 2 -m 1G \
  "${snap[@]}" \
  -kernel "$IMG/ifs.bin" \
  -drive file="$DISK",format="$DISKFMT",if=ide \
  -netdev user,id=net0,hostfwd=tcp:127.0.0.1:"$SSH_PORT"-:22 \
  -device virtio-net-pci,netdev=net0 \
  -display none \
  -serial mon:stdio
