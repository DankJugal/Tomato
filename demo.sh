#!/usr/bin/env bash
# Takes one order from creation to delivery. Needs the API and the worker running.
set -euo pipefail
BASE=${BASE_URL:-http://localhost:8000}
SECRET=whsec_aiopen_r2_test
step() { echo; echo "== $*"; }
field() { node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))$1"; }
post() { curl -sS -X POST "$BASE$1" -H "authorization: Bearer $2" -H 'content-type: application/json' "${@:4}" -d "$3"; echo; }

step "1. create a rider, a restaurant and a customer"
A=$(post /api/eval/actors none '{"riders":1,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946}}')
RIDER=$(echo "$A" | field .riders[0].id);  RT=$(echo "$A" | field .riders[0].token)
REST=$(echo "$A" | field .restaurants[0].id); ST=$(echo "$A" | field .restaurants[0].token)
CT=$(echo "$A" | field .customers[0].token)
echo "rider $RIDER"

step "2. rider sends their location"
post /api/riders/$RIDER/location "$RT" '{"lat":12.9720,"lng":77.5950}'

step "3. customer creates an order"
O=$(post /api/orders "$CT" "{\"restaurant_id\":\"$REST\",\"total\":250}" -H "idempotency-key: demo-$RANDOM-$RANDOM")
echo "$O"; ORDER=$(echo "$O" | field .id)

step "4. restaurant tries to accept before payment (should fail)"
post /api/orders/$ORDER/status "$ST" '{"status":"ACCEPTED"}'

step "5. signed payment webhook"
BODY="{\"id\":\"evt_$ORDER\",\"type\":\"payment.succeeded\",\"data\":{\"order_id\":\"$ORDER\",\"amount\":250}}"
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)
post /api/payments/webhook none "$BODY" -H "x-signature: t=$T,v1=$SIG"
echo "same event again:"
post /api/payments/webhook none "$BODY" -H "x-signature: t=$T,v1=$SIG"

step "6. restaurant: ACCEPTED, then READY"
post /api/orders/$ORDER/status "$ST" '{"status":"ACCEPTED"}'
post /api/orders/$ORDER/status "$ST" '{"status":"READY"}'

step "7. wait for the worker to offer the order to the rider"
sleep 2
OFFERS=$(curl -sS "$BASE/api/riders/$RIDER/offers" -H "authorization: Bearer $RT"); echo "$OFFERS"
OFFER=$(echo "$OFFERS" | field '.offers[0]?.offer_id ?? ""')
[ -n "$OFFER" ] || { echo "No offer. Is the worker running (npm run worker)?"; exit 1; }

step "8. rider accepts"
post /api/riders/$RIDER/offers/$OFFER/accept "$RT" '{}'

step "9. customer asks support"
post /api/support/ask "$CT" '{"question":"where is my order?"}'

step "10. rider picks up and delivers"
post /api/orders/$ORDER/status "$RT" '{"status":"PICKED_UP"}'
post /api/orders/$ORDER/status "$RT" '{"status":"DELIVERED"}'
