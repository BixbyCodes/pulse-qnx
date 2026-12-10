#!/usr/bin/env bash
# Installs QNX Software Center, activates the licence, then installs SDP 8.0 and the
# quickstart QEMU target image.
#
# ⚠️ UNTESTED. Written from the QNX docs, not run end to end — I have no x86_64 Ubuntu host.
#    The credential flag names for qnxsoftwarecenter_clt are the least certain part; this
#    script prints the tool's own -help if they're rejected, so you can correct them fast.
set -euo pipefail

# Install onto whichever volume actually has room. In a GitHub Codespace that is
# /workspaces (persists across stop/start); elsewhere it is your home directory.
SDP_ROOT="${SDP_ROOT:-$( [ -d /workspaces ] && echo /workspaces || echo "$HOME" )}"
QNX_HOME="${QNX_HOME:-$SDP_ROOT/.qnx}"       # Software Center install dir
SDP_DEST="${SDP_DEST:-$SDP_ROOT/.qnx800}"    # SDP 8.0 install dir
QSC_CLT="$QNX_HOME/qnxsoftwarecenter/qnxsoftwarecenter_clt"

echo "== QNX SDP 8.0 install =="

# --- 1. Locate the installer -------------------------------------------------
installer=$(ls -1 "$HOME"/qnx-setup-*-linux.run "$HOME"/qnx-setup-*-lin.run \
                  /workspaces/*/qnx-setup-*-linux.run /workspaces/qnx-setup-*-linux.run \
                  ./qnx-setup-*-linux.run 2>/dev/null | head -1 || true)
if [ -z "$installer" ]; then
  cat <<'MSG'
Software Center installer not found in your home directory.

Get it from: https://www.qnx.com/download/group.html?programid=29178
  - find "QNX Software Center 2.0.4 ... - Linux Hosts"
  - the button is labelled "Register", NOT "Download"
  - if it asks for a Product Serial Number and Password, your licence is not deployed
    yet: open https://www.qnx.com/account/dashboard/ and deploy it to your own email

Expected file: qnx-setup-2.0.4-202501021438-linux.run  (~99.85 MB)

Then upload it here. In Google Cloud's browser SSH window, use the gear icon (top right)
-> "Upload file". It lands in your home directory.
MSG
  exit 1
fi
echo "Installer: $installer"

# QNX's Linux install note asks for a checksum check before running it.
if command -v md5sum >/dev/null; then
  echo "MD5: $(md5sum "$installer" | cut -d" " -f1)"
  echo "     expected for 2.0.4 build 202501021438: bca161a97ab3e14189cf8e7c8227fb7d"
  echo "     (a different build number means a different hash - that is fine)"
fi

# --- 2. Credentials ----------------------------------------------------------
# Read interactively so nothing lands on disk or in your shell history.
# Note: QNX's CLI takes these as command-line arguments, which are visible to other users
# via `ps` on a shared machine. On your own VM that's fine.
: "${MYQNX_USER:=}"
: "${MYQNX_PASS:=}"
: "${QNX_LICENSE_KEY:=}"

[ -n "$MYQNX_USER" ]       || read -r -p  "myQNX username (no '@' in it): " MYQNX_USER
[ -n "$MYQNX_PASS" ]       || { read -r -s -p "myQNX password: " MYQNX_PASS; echo; }
[ -n "$QNX_LICENSE_KEY" ]  || read -r -p  "QNX licence key (from License Manager > Summary): " QNX_LICENSE_KEY

case "$MYQNX_USER" in
  *@*) echo "ERROR: your myQNX username contains '@'. QNX rejects these without a clear error."
       echo "       Use the username, not the email address."; exit 1 ;;
esac

# --- 3. Install Software Center ----------------------------------------------
if [ ! -x "$QSC_CLT" ]; then
  echo "Installing QNX Software Center to $QNX_HOME (accept the licence agreement when prompted)..."
  # QNX's install note: do NOT run this with sudo, and install as the same user who
  # will run the Software Center afterwards. Accept the default directory (~/qnx).
  chmod a+x "$installer"
  "$installer"
fi
[ -x "$QSC_CLT" ] || { echo "ERROR: $QSC_CLT not found after install. Check where the installer put it:"; find "$HOME" -name 'qnxsoftwarecenter_clt' 2>/dev/null; exit 1; }

# --- 4. Activate the licence -------------------------------------------------
# -syncLicenseKeys alone does NOT activate anything: it reports success and downloads
# are still refused. -addLicenseKey is the one that works.
echo "Activating licence..."
if ! "$QSC_CLT" -addLicenseKey "$QNX_LICENSE_KEY" \
      -myqnx.user "$MYQNX_USER" -myqnx.password "$MYQNX_PASS" 2>&1 | tee /tmp/qsc-licence.log; then
  echo
  echo "Licence activation failed. The credential flag names are the likely culprit."
  echo "Here are the flags this build of the tool actually accepts:"
  "$QSC_CLT" -help 2>&1 | head -60
  exit 1
fi

# --- 5. Install SDP 8.0 ------------------------------------------------------
echo "Mirroring the qnx800 baseline (this is the slow part — ~20 min of downloads)..."
"$QSC_CLT" -mirrorBaseline qnx800 -myqnx.user "$MYQNX_USER" -myqnx.password "$MYQNX_PASS"

echo "Installing SDP 8.0 to $SDP_DEST..."
"$QSC_CLT" -installBaseline com.qnx.qnx800 -destination "$SDP_DEST"

echo "Installing the quickstart QEMU target image (~2.4 GB, unpacks to ~47 GB)..."
"$QSC_CLT" -installPackage com.qnx.qnx800.quickstart.qemu -destination "$SDP_DEST"

# --- 6. Unpack the QEMU image ------------------------------------------------
echo "Unpacking the QEMU image..."
cd "$SDP_DEST/images/qemu"
sh unpack_qemu_image.sh

out="$SDP_DEST/images/qemu/qemu/output"
if [ -f "$out/ifs.bin" ] && [ -f "$out/disk-qemu.vmdk" ]; then
  echo
  echo "✓ Image ready:"
  ls -lh "$out/ifs.bin" "$out/disk-qemu.vmdk"
else
  echo "✗ Expected ifs.bin and disk-qemu.vmdk in $out — not found. Contents:"
  ls -la "$out" 2>/dev/null || echo "  (directory missing)"
  exit 1
fi

# --- 7. Verify the toolchain -------------------------------------------------
# shellcheck source=/dev/null
source "$SDP_DEST/qnxsdp-env.sh"
echo
echo "Compiler targets available:"
qcc -V 2>&1 | head -20

echo
echo "Done. Next: ./scripts/03-boot-qnx.sh"
