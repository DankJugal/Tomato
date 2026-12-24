#!/usr/bin/env bash
# Makes one order that no rider can take, so it shows up in the admin delay report after 2 minutes.
# Usage: BASE_URL=https://... ./late-order.sh
set -euo pipefail
BASE=${BASE_URL:-http://localhost:8000}
SECRET=whsec_aiopen_r2_test
step() { echo; echo "== $*"; }
field() { node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))$1"; }
post() { curl -sS -X POST "$BASE$1" -H "authorization: Bearer $2" -H 'content-type: application/json' "${@:4}" -d "$3"; echo; }

# far from every test rider
A=$(post /api/eval/actors none '{"restaurants":1,"customers":1,"near":{"lat":20.5,"lng":80.5}}')
REST=$(echo "$A" | field .restaurants[0].id); ST=$(echo "$A" | field .restaurants[0].token)
CT=$(echo "$A" | field .customers[0].token)

ORDER=$(post /api/orders "$CT" "{\"restaurant_id\":\"$REST\",\"total\":250}" -H "idempotency-key: late-$RANDOM-$RANDOM" | field .id)
BODY="{\"id\":\"evt_$ORDER\",\"type\":\"payment.succeeded\",\"data\":{\"order_id\":\"$ORDER\",\"amount\":250}}"
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)
post /api/payments/webhook none "$BODY" -H "x-signature: t=$T,v1=$SIG" >/dev/null
post /api/orders/$ORDER/status "$ST" '{"status":"ACCEPTED"}' >/dev/null
post /api/orders/$ORDER/status "$ST" '{"status":"READY"}' >/dev/null

echo "Order $ORDER is READY with no rider nearby. Waiting 130 seconds..."
sleep 130
step "the customer asks why"
post /api/support/ask "$CT" '{"question":"why is my order late?"}'
echo
echo "Now run ./admin-check.sh: the report should list this order as NO_RIDER."
