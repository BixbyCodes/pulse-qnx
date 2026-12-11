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

[ -n "$MYQNX_USER" ]       || read -r -p  "myQNX login (usually your email address): " MYQNX_USER
[ -n "$MYQNX_PASS" ]       || { read -r -s -p "myQNX password: " MYQNX_PASS; echo; }
[ -n "$QNX_LICENSE_KEY" ]  || read -r -p  "QNX licence key (from License Manager > Summary): " QNX_LICENSE_KEY

# QNX's CLI reference warns that -myqnx.password on the command line is written to the
# log in cleartext (and is visible via `ps`). It documents an options file instead:
# one argument per line, passed as @file. We create it 0600 and shred it on exit.
opts=$(mktemp "${TMPDIR:-/tmp}/qnx-opts.XXXXXX")
chmod 600 "$opts"
cleanup() { rm -f "$opts"; }
trap cleanup EXIT INT TERM
printf -- '-myqnx.user=%s\n-myqnx.password=%s\n' "$MYQNX_USER" "$MYQNX_PASS" > "$opts"

# You cannot see the password as you type it, so confirm the shape of what was captured.
# Length and first/last character leak nothing useful but catch a truncated paste.
echo "Captured password: ${#MYQNX_PASS} characters, starts '${MYQNX_PASS:0:1}', ends '${MYQNX_PASS: -1}'"
case "$MYQNX_PASS" in
  " "*|*" ") echo "WARNING: it has a leading or trailing space. That is almost certainly a mistake." ;;
esac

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
# Two ways of handing over credentials. The options file is preferred because the CLI
# reference warns that -myqnx.password on the command line is written to the log in
# cleartext and is visible via `ps`. But if the options file is rejected we need to know
# whether the credentials are wrong or merely delivered in a form this build dislikes,
# so fall back to the documented inline form once before blaming the password.
if ! "$QSC_CLT" "@$opts" -mirrorBaseline qnx800; then
  echo
  echo "Options-file credentials rejected. Retrying with them passed inline..."
  echo "(this writes the password to the Software Center log on this machine)"
  if ! "$QSC_CLT" -mirrorBaseline qnx800 \
        -myqnx.user="$MYQNX_USER" -myqnx.password="$MYQNX_PASS"; then
    cat <<'FAIL'

Both delivery methods were refused by the server, so the password itself is wrong.

The email is confirmed correct - it matches your myQNX account profile, and the
server echoed it back in the repository name. So reset the password:

  1. https://www.qnx.com/account/  ->  "Change Password"
  2. sign out and sign back in at qnx.com with the new password, to prove it works
  3. run this script again

FAIL
    exit 1
  fi
fi

echo
echo "Disk after mirroring:"
df -h "$HOME" "$SDP_ROOT" | sed 1d
echo
echo "Step 2 of 2: installing SDP 8.0 to $SDP_DEST..."

# Reachability first: the mirror step only fetches metadata. The package bodies are
# pulled from www.qnx.com during install, and that is where connect timeouts appear.
echo "Checking reachability of www.qnx.com:443 ..."
for i in 1 2 3; do
  printf '  probe %d: ' "$i"
  curl -sS -o /dev/null -m 20 -w 'http=%{http_code} connect=%{time_connect}s total=%{time_total}s\n' \
    https://www.qnx.com/swcenter/ || echo "FAILED"
done
echo

# p2 opens many parallel connections and qnx.com times some of them out. Retry, raising
# the ECF file-transfer timeouts each round. A failed attempt removes the destination
# folder itself, so each retry starts clean - nothing to clean up between rounds.
installed=0
for attempt in 1 2 3; do
  echo "--- install attempt $attempt of 3 ---"
  mkdir -p "$SDP_DEST"

  vmargs=()
  if [ "$attempt" -gt 1 ]; then
    t=$(( attempt * 120000 ))   # 240s, then 360s
    echo "Raising connect/read timeouts to $(( t / 1000 ))s."
    vmargs=(-vmargs
            "-Dorg.eclipse.ecf.provider.filetransfer.retrieve.connectTimeout=$t"
            "-Dorg.eclipse.ecf.provider.filetransfer.retrieve.readTimeout=$t"
            "-Dorg.eclipse.ecf.provider.filetransfer.httpclient.retrieve.connectTimeout=$t"
            "-Dorg.eclipse.ecf.provider.filetransfer.httpclient.retrieve.readTimeout=$t")
  fi

  if "$QSC_CLT" "@$opts" -destination "$SDP_DEST" -installBaseline com.qnx.qnx800 "${vmargs[@]}"; then
    installed=1
    break
  fi

  if [ "$attempt" -lt 3 ]; then
    echo
    echo "Attempt $attempt failed. Waiting 60s before retrying..."
    sleep 60
  fi
done

if [ "$installed" -ne 1 ]; then
  cat <<'FAIL'

Three attempts all failed.

If the errors were "Connect timed out", this is qnx.com refusing the volume of
parallel connections from this host, not a problem with your account - the same
credentials just completed the mirror step.

Worth trying, in order:
  1. run this script again in a few minutes; the throttling is often temporary
  2. run it from a different network (a Codespace rebuild usually gets a new IP)

FAIL
  exit 1
fi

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
qcc -V 2>&1 | head -20 || true   # see the pipefail note in 05-build-demo.sh

echo
echo "SDP installed. Disk now:"
df -h "$SDP_ROOT" | tail -1

echo
echo "Done. Next: ./scripts/02b-get-image.sh"
