#!/usr/bin/env bash
# Gets a bootable QNX 8.0 QEMU image.
#
# Two possible routes, and we prefer the first:
#   1. mkqnximage - ships with the SDP, BUILDS a small image (hundreds of MB) to order.
#   2. the "quickstart" prebuilt QEMU image package - a large download that unpacks to
#      a preallocated disk. Only worth it if mkqnximage is missing.
#
# This script does not guess. It reports what is actually available on this install
# and tells you which route to take.
set -euo pipefail

SDP_ROOT="${SDP_ROOT:-$( [ -d /workspaces ] && echo /workspaces || echo "$HOME" )}"
QNX_HOME="${QNX_HOME:-$SDP_ROOT/.qnx}"
SDP_DEST="${SDP_DEST:-$SDP_ROOT/.qnx800}"
QSC_CLT="$QNX_HOME/qnxsoftwarecenter/qnxsoftwarecenter_clt"

[ -f "$SDP_DEST/qnxsdp-env.sh" ] || { echo "ERROR: SDP not installed at $SDP_DEST. Run ./scripts/02-install-sdp.sh first."; exit 1; }

# shellcheck source=/dev/null
source "$SDP_DEST/qnxsdp-env.sh"

echo "== Disk before =="
df -h "$SDP_ROOT" | tail -1
avail_gb=$(df -BG --output=avail "$SDP_ROOT" | tail -1 | tr -dc '0-9')
echo "Free on $SDP_ROOT: ${avail_gb} GB"
echo

# --- Route 1: mkqnximage -----------------------------------------------------
mk=""
command -v mkqnximage >/dev/null 2>&1 && mk=$(command -v mkqnximage)
[ -z "$mk" ] && [ -x "$QNX_HOST/usr/bin/mkqnximage" ] && mk="$QNX_HOST/usr/bin/mkqnximage"
if [ -z "$mk" ]; then
  found=$(find "$SDP_DEST" -maxdepth 6 -name 'mkqnximage' -type f 2>/dev/null | head -1 || true)
  [ -n "$found" ] && mk="$found"
fi

if [ -n "$mk" ]; then
  echo "== Route 1: mkqnximage found =="
  echo "  $mk"
  echo
  workdir="$SDP_ROOT/qnx-vm"
  mkdir -p "$workdir"
  cd "$workdir"

  # --secure-procfs=no is not optional for this project. With the default (yes),
  # permissions on /proc/<pid> are restricted to processes holding XPROCESS_QUERY
  # or XPROCESS_DEBUG, so `pidin` as qnxuser lists only its own processes - three
  # of the twenty-two on the system. Pulse draws a map of who messages whom; it
  # cannot do that through a keyhole.
  mk_opts=(--type=qemu --secure-procfs=no)

  # An identity file is what enables root SSH. Without one mkqnximage prints a
  # notice and disables it; 'none' silences the notice.
  if [ -f "$HOME/.ssh/id_ed25519.pub" ]; then
    mk_opts+=(--ssh-ident="$HOME/.ssh/id_ed25519.pub")
  else
    mk_opts+=(--ssh-ident=none)
  fi

  # Anything passed to this script goes to mkqnximage, e.g. --ram=2G.
  [ "$#" -gt 0 ] && mk_opts+=("$@")

  echo "Building a QEMU image in $workdir"
  echo "Options: ${mk_opts[*]}"
  echo "(takes a few minutes)"
  echo
  "$mk" "${mk_opts[@]}" --build
  echo
  echo "Built. Contents of $workdir/output:"
  ls -lh "$workdir/output" 2>/dev/null || ls -la "$workdir"
  echo
  echo "== Disk after =="
  df -h "$SDP_ROOT" | tail -1
  echo
  echo "Done. Next: ./scripts/03-boot-qnx.sh"
  exit 0
fi

# --- Route 2: report what the Software Center offers -------------------------
echo "mkqnximage is not in this SDP install."
echo "Looking for a prebuilt QEMU image package instead."
echo
echo "NOTE: a prebuilt image can unpack to tens of GB. You have ${avail_gb} GB free."
echo "      /tmp usually has much more room but is wiped when the Codespace restarts:"
df -h /tmp | tail -1
echo
echo "Available packages matching qemu/quickstart/image:"
"$QSC_CLT" -destination "$SDP_DEST" -listAvailablePackages 2>&1 \
  | grep -i -E 'qemu|quickstart|image' || {
    echo "  (-listAvailablePackages was not accepted; here are the real flags:)"
    "$QSC_CLT" -help 2>&1 | head -80
  }
echo
echo "Paste the above back to Claude - do not guess a package name."
