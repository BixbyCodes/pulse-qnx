#!/usr/bin/env bash
# Cross-compiles the priority-inversion demo with qcc and copies it to the target.
#
# This is also the project's proof that it builds FOR QNX 8.0, not merely about it:
# qcc, the QNX headers, QNX-only APIs (ChannelCreate, MsgReceive, MsgReply,
# ConnectAttach, MsgSend, _NTO_CHF_FIXED_PRIORITY), running on a QNX target.
set -euo pipefail

SDP_ROOT="${SDP_ROOT:-$( [ -d /workspaces ] && echo /workspaces || echo "$HOME" )}"
SDP_DEST="${SDP_DEST:-$SDP_ROOT/.qnx800}"
ARCH="${ARCH:-x86_64}"

HOST_="${PULSE_TARGET_HOST:-127.0.0.1}"
PORT="${PULSE_TARGET_PORT:-2222}"
USER_="${PULSE_TARGET_USER:-root}"
KEY="${PULSE_TARGET_KEY:-$HOME/.ssh/id_ed25519}"
DEST="${DEST:-/data/home/root}"

ssh_opts=(-p "$PORT" -i "$KEY" -o StrictHostKeyChecking=no
          -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR
          -o BatchMode=yes -o ConnectTimeout=10)

[ -f "$SDP_DEST/qnxsdp-env.sh" ] || { echo "No SDP at $SDP_DEST. Run ./scripts/02-install-sdp.sh"; exit 1; }
# shellcheck source=/dev/null
source "$SDP_DEST/qnxsdp-env.sh" >/dev/null

echo "== Building for QNX 8.0 / $ARCH with qcc =="
# `| head` under `set -o pipefail` is a trap: head exits after its quota, the
# writer gets SIGPIPE, and the pipeline's non-zero status kills the script under
# `set -e`. qcc -V prints eight lines, so head -3 ended the build before it began.
qcc -V 2>&1 | head -3 || true
echo
make -C target/inversion ARCH="$ARCH" clean all

out="target/inversion/build/$ARCH"
echo
file "$out/pulse-inversion" 2>/dev/null || true
ls -lh "$out"/pulse-*

echo
echo "== Copying to $USER_@$HOST_:$DEST =="
# scp takes -P for the port where ssh takes -p.
scp -P "$PORT" -i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o LogLevel=ERROR -o BatchMode=yes \
    "$out"/pulse-server "$out"/pulse-client "$out"/pulse-hog \
    "$USER_@$HOST_:$DEST/"
ssh "${ssh_opts[@]}" "$USER_@$HOST_" "chmod +x $DEST/pulse-server $DEST/pulse-client $DEST/pulse-hog"

echo
echo "Copied. Verify it is a QNX binary that actually runs there:"
ssh "${ssh_opts[@]}" "$USER_@$HOST_" "uname -a; $DEST/pulse-server --help 2>&1 | head -4" || true

cat <<MSG

Next: ./scripts/06-run-demo.sh      starts server + hog + client on the target
      ./scripts/06-run-demo.sh --inherit   the control case, with no inversion
      ./scripts/06-run-demo.sh --stop      stops them
MSG
