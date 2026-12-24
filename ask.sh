#!/usr/bin/env bash
# Chat with the support endpoint about a fresh, unpaid order.
# Usage: BASE_URL=https://... ./ask.sh               (interactive, empty line to quit)
#        BASE_URL=https://... ./ask.sh "where is it?" (one question per argument)
set -euo pipefail
BASE=${BASE_URL:-http://localhost:8000}
SECRET=whsec_aiopen_r2_test
post() { curl -sS -m 90 -X POST "$BASE$1" -H "authorization: Bearer $2" -H 'content-type: application/json' "${@:4}" -d "$3"; }

echo "Testing $BASE"
A=$(post /api/eval/actors none '{"restaurants":1,"customers":1,"near":{"lat":12.97,"lng":77.59}}')
CT=$(echo "$A" | jq -r '.customers[0].token')
REST=$(echo "$A" | jq -r '.restaurants[0].id')
ST=$(echo "$A" | jq -r '.restaurants[0].token')
ORDER=$(post /api/orders "$CT" "{\"restaurant_id\":\"$REST\",\"total\":250}" -H "idempotency-key: ask-$RANDOM-$RANDOM" | jq -er .id)
echo "New order $ORDER (status PLACED, not paid)"
echo "Commands: /pay  /accept  /status  or type a question. Empty line quits."

handle() {
  case "$1" in
    /pay)
      local body t sig
      body="{\"id\":\"evt_$ORDER\",\"type\":\"payment.succeeded\",\"data\":{\"order_id\":\"$ORDER\",\"amount\":250}}"
      t=$(date +%s)
      sig=$(printf '%s.%s' "$t" "$body" | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)
      post /api/payments/webhook none "$body" -H "x-signature: t=$t,v1=$sig" | jq -c . ;;
    /accept)
      post /api/orders/$ORDER/status "$ST" '{"status":"ACCEPTED"}' | jq -c '.error // {status}' ;;
    /status)
      curl -sS -m 90 "$BASE/api/orders/$ORDER" -H "authorization: Bearer $CT" | jq -c '{status, payment_status, eta_seconds}' ;;
    *)
      post /api/support/ask "$CT" "$(jq -n --arg q "$1" --arg id "$ORDER" '{question:$q, order_id:$id}')" |
        jq 'if .error then .error else {answer, source, status, delay_reason, tool_calls} end' ;;
  esac
}

if [ $# -gt 0 ]; then
  for question in "$@"; do echo; echo "> $question"; handle "$question"; done
else
  while echo && read -rp "> " line && [ -n "$line" ]; do handle "$line"; done
fi
