#!/usr/bin/env bash
# Checks a myQNX username/password against QNX's own login endpoint in a few seconds,
# so you don't discover bad credentials 20 minutes into a mirror.
#
# The endpoint and form field names come from QNX's unattended-installation note:
#   https://www.qnx.com/developers/docs/qsc/com.qnx.doc.qsc.inst_larg_org/topic/create_headless_installation_linux_macos.html
#
# Nothing is written to disk or to your shell history. Run it as many times as you like
# with different spellings of the username.
#
# ⚠️ KNOWN LIMITATION: a REJECTED verdict is not conclusive. This posts the form cold,
#    without first fetching the login page, so it carries no session cookie and no CSRF
#    token. A site that requires either will answer "Invalid email address or password"
#    for every request, correct credentials included. Treat ACCEPTED as meaningful and
#    REJECTED as "inconclusive, test with the real mirror instead" - 02-install-sdp.sh
#    surfaces an authentication failure within about a minute, so it is a cheap test too.
set -euo pipefail

: "${MYQNX_USER:=}"
: "${MYQNX_PASS:=}"

[ -n "$MYQNX_USER" ] || read -r -p  "myQNX login to test: " MYQNX_USER
[ -n "$MYQNX_PASS" ] || { read -r -s -p "myQNX password: " MYQNX_PASS; echo; }

jar=$(mktemp); body=$(mktemp); hdr=$(mktemp)
trap 'rm -f "$jar" "$body" "$hdr"' EXIT INT TERM

echo "Testing..."
code=$(curl -sS -L -c "$jar" -D "$hdr" -o "$body" -w '%{http_code}' \
         --form-string "userlogin=$MYQNX_USER" \
         --form-string "password=$MYQNX_PASS" \
         https://www.qnx.com/account/login.html || echo 000)

echo
echo "HTTP status : $code"
echo "Page title  : $(grep -o -i '<title>[^<]*' "$body" | head -1 | sed 's/<title>//I')"
echo "Body size   : $(wc -c < "$body") bytes"

# A successful login sets a session cookie; a failed one re-serves the login form.
echo "Cookies set : $(grep -c -v '^#' "$jar" 2>/dev/null || echo 0)"
if grep -q -i -E 'incorrect|invalid|not recognized|try again|failed' "$body"; then
  echo "Verdict     : REJECTED - the page came back with an error message:"
  grep -o -i -E '[^<>]*(incorrect|invalid|not recognized|try again|failed)[^<>]*' "$body" \
    | head -3 | sed 's/^/              /'
elif grep -q -i -E 'name="password"|type="password"' "$body"; then
  echo "Verdict     : PROBABLY REJECTED - it served the login form again."
else
  echo "Verdict     : LOOKS ACCEPTED - no login form, no error text."
fi
echo
echo "If rejected, try a different spelling of the login: your email address, or the"
echo "Username shown at https://www.qnx.com/account/profile/ (not your display name)."
