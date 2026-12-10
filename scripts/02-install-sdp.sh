#!/usr/bin/env bash
# Installs QNX Software Center headlessly, activates the licence, then installs SDP 8.0.
#
# The QEMU target image is NOT installed here - it is big enough to need its own disk
# check. Run ./scripts/02b-get-image.sh afterwards for that.
#
# Flags and installer arguments below come from QNX's own unattended-installation note:
#   https://www.qnx.com/developers/docs/qsc/com.qnx.doc.qsc.inst_larg_org/topic/create_headless_installation_linux_macos.html
#   https://www.qnx.com/developers/docs/qsc/com.qnx.doc.qsc.user_guide/topic/commandline_qsc.html
set -euo pipefail

# Install onto whichever volume actually has room. In a GitHub Codespace that is
# /workspaces (persists across stop/start); elsewhere it is your home directory.
SDP_ROOT="${SDP_ROOT:-$( [ -d /workspaces ] && echo /workspaces || echo "$HOME" )}"
QNX_HOME="${QNX_HOME:-$SDP_ROOT/.qnx}"       # Software Center install dir
SDP_DEST="${SDP_DEST:-$SDP_ROOT/.qnx800}"    # SDP 8.0 install dir
QSC_CLT="$QNX_HOME/qnxsoftwarecenter/qnxsoftwarecenter_clt"

echo "== QNX SDP 8.0 install =="
echo "Software Center -> $QNX_HOME"
echo "SDP 8.0         -> $SDP_DEST"

# --- 1. Locate the installer -------------------------------------------------
installer=$(ls -1 ./qnx-setup-*-linux.run "$HOME"/qnx-setup-*-linux.run \
                  /workspaces/*/qnx-setup-*-linux.run /workspaces/qnx-setup-*-linux.run \
                  2>/dev/null | head -1 || true)
if [ -z "$installer" ]; then
  cat <<'MSG'
Software Center installer not found.

Get it from: https://www.qnx.com/download/group.html?programid=29178
  - find "QNX Software Center 2.0.4 ... - Linux Hosts"
  - the button is labelled "Register", NOT "Download"
  - if it asks for a Product Serial Number and Password, your licence is not deployed
    yet: open https://www.qnx.com/account/dashboard/ and deploy it to your own email

Expected file: qnx-setup-2.0.4-202501021438-linux.run  (~99.85 MB)
Drop it into this folder, then run this script again.
MSG
  exit 1
fi
installer=$(cd "$(dirname "$installer")" && pwd)/$(basename "$installer")
echo "Installer: $installer"

if command -v md5sum >/dev/null; then
  got=$(md5sum "$installer" | cut -d" " -f1)
  echo "MD5: $got"
  [ "$got" = "bca161a97ab3e14189cf8e7c8227fb7d" ] \
    && echo "     matches the published hash for build 202501021438" \
    || echo "     NOTE: differs from build 202501021438's hash - fine if you have a different build"
fi

# --- 2. Credentials ----------------------------------------------------------
# Read interactively so nothing lands on disk or in your shell history.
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

# QNX's CLI reference warns that -myqnx.password on the command line is written to the
# log in cleartext (and is visible via `ps`). It documents an options file instead:
# one argument per line, passed as @file. We create it 0600 and shred it on exit.
opts=$(mktemp "${TMPDIR:-/tmp}/qnx-opts.XXXXXX")
chmod 600 "$opts"
cleanup() { rm -f "$opts"; }
trap cleanup EXIT INT TERM
printf -- '-myqnx.user=%s\n-myqnx.password=%s\n' "$MYQNX_USER" "$MYQNX_PASS" > "$opts"

# --- 3. Install Software Center (headless) -----------------------------------
# Positional arguments, in this order, per QNX's unattended-install note:
#   force-override         overwrite any previous install in that directory
#   disable-auto-start     do NOT launch the GUI afterwards (we have no display)
#   agree-to-license-terms accept the EULA non-interactively
#   <parent directory>     Software Center lands in <dir>/qnxsoftwarecenter/
if [ ! -x "$QSC_CLT" ]; then
  echo "Installing QNX Software Center (headless)..."
  chmod a+x "$installer"
  mkdir -p "$QNX_HOME"
  # Deliberately NOT under sudo: QNX's note says install as the user who will run it.
  "$installer" force-override disable-auto-start agree-to-license-terms "$QNX_HOME"
else
  echo "Software Center already installed."
fi

if [ ! -x "$QSC_CLT" ]; then
  echo "ERROR: $QSC_CLT not found after install. Searching for it:"
  find "$SDP_ROOT" "$HOME" -maxdepth 4 -name 'qnxsoftwarecenter_clt' 2>/dev/null
  exit 1
fi
echo "Found: $QSC_CLT"

# --- 4. Activate the licence -------------------------------------------------
echo "Activating licence..."
if "$QSC_CLT" -listLicenseKeys 2>/dev/null | grep -q "Activated"; then
  echo "A licence is already activated on this machine; skipping."
elif ! "$QSC_CLT" "@$opts" -syncLicenseKeys -addLicenseKey "$QNX_LICENSE_KEY" -listLicenseKeys; then
  echo
  echo "Licence activation failed. Flags this build actually accepts:"
  "$QSC_CLT" -help 2>&1 | head -80
  exit 1
fi

# --- 5. Install SDP 8.0 ------------------------------------------------------
# -mirrorBaseline IS required: without it -installBaseline fails with
#   "Cannot find anything in local repository, run with -mirrorBaseline first"
# The mirror is a local copy of the package repository. It lands under the user
# configuration directory (~/.qnx), NOT under -destination, so watch that volume.
echo
echo "Disk before mirroring:"
df -h "$HOME" "$SDP_ROOT" | sed 1d
echo
echo "Step 1 of 2: mirroring the qnx800 repository (the slow part, ~15-25 min)..."
"$QSC_CLT" "@$opts" -mirrorBaseline qnx800

echo
echo "Disk after mirroring:"
df -h "$HOME" "$SDP_ROOT" | sed 1d
echo
echo "Step 2 of 2: installing SDP 8.0 to $SDP_DEST..."
mkdir -p "$SDP_DEST"
"$QSC_CLT" "@$opts" -destination "$SDP_DEST" -installBaseline com.qnx.qnx800

# --- 6. Verify the toolchain -------------------------------------------------
if [ ! -f "$SDP_DEST/qnxsdp-env.sh" ]; then
  echo "ERROR: $SDP_DEST/qnxsdp-env.sh missing. Contents of $SDP_DEST:"
  ls -la "$SDP_DEST"
  exit 1
fi

# shellcheck source=/dev/null
source "$SDP_DEST/qnxsdp-env.sh"
echo
echo "Cross-compiler:"
qcc -V 2>&1 | head -20

echo
echo "SDP installed. Disk now:"
df -h "$SDP_ROOT" | tail -1

echo
echo "Done. Next: ./scripts/02b-get-image.sh"
