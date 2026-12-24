#!/usr/bin/env bash
# Checks the admin role and the delay report.  Usage: BASE_URL=https://... ./admin-check.sh
# Reads ADMIN_EMAIL / ADMIN_PASSWORD from the environment, or asks for them. Never stores them.
set -euo pipefail
BASE=${BASE_URL:-http://localhost:8000}
if [ ! -t 0 ] && { [ -z "${ADMIN_EMAIL:-}" ] || [ -z "${ADMIN_PASSWORD:-}" ]; }; then
  echo "This script needs to ask for your admin login. Run it in a normal terminal." >&2
  exit 1
fi
[ -n "${ADMIN_EMAIL:-}" ] || read -rp "Admin email: " ADMIN_EMAIL
[ -n "${ADMIN_PASSWORD:-}" ] || { read -rsp "Admin password: " ADMIN_PASSWORD; echo; }
FAILED=0

check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "PASS  $1 ($3)"; else echo "FAIL  $1: expected $2, got $3"; FAILED=1; fi
}
status() { curl -s -m 90 -o /dev/null -w '%{http_code}' "$@"; }

echo "Testing $BASE"
check "server is healthy" 200 "$(status "$BASE/health")"

LOGIN=$(jq -n --arg e "$ADMIN_EMAIL" --arg p "$ADMIN_PASSWORD" '{email:$e,password:$p}' |
  curl -s -m 90 -X POST "$BASE/api/auth/login" -H 'content-type: application/json' -d @-)
TOKEN=$(echo "$LOGIN" | jq -r '.token // empty')
if [ -z "$TOKEN" ]; then
  echo "FAIL  admin login: $(echo "$LOGIN" | jq -r '.error.message // .')"
  exit 1
fi
check "logged in with the admin role" admin "$(echo "$LOGIN" | jq -r .role)"

check "delay report as admin" 200 "$(status "$BASE/api/admin/delays" -H "authorization: Bearer $TOKEN")"
check "delay report without a token" 401 "$(status "$BASE/api/admin/delays")"

CUSTOMER=$(curl -s -m 90 -X POST "$BASE/api/eval/actors" -H 'content-type: application/json' \
  -d '{"customers":1,"near":{"lat":12.97,"lng":77.59}}' | jq -r '.customers[0].token // empty')
check "delay report as a customer" 403 "$(status "$BASE/api/admin/delays" -H "authorization: Bearer $CUSTOMER")"

echo
echo "Delay report:"
curl -s -m 90 "$BASE/api/admin/delays" -H "authorization: Bearer $TOKEN" | jq
exit $FAILED
