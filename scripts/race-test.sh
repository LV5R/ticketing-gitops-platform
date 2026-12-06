#!/usr/bin/env bash
# Fires N concurrent booking requests for the SAME seat.
# Correct behaviour: exactly one 201 (created) and N-1 409 (conflict). Never two 201s, never a 500.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
EVENT_ID="${EVENT_ID:-1}"
SEAT_ID="${SEAT_ID:-$(( RANDOM % 1000 + 1 ))}" # event 1 owns seat ids 1-1000
N="${N:-50}"

echo "Racing $N requests for event $EVENT_ID seat $SEAT_ID against $BASE_URL"

results=$(seq 1 "$N" | xargs -P "$N" -I{} curl -s -o /dev/null -w "%{http_code}\n" \
  -X POST "$BASE_URL/api/bookings" \
  -H 'content-type: application/json' \
  -d "{\"eventId\":$EVENT_ID,\"seatId\":$SEAT_ID,\"userId\":\"user-{}\"}")

echo "$results" | sort | uniq -c
created=$(echo "$results" | grep -c '^201$' || true)
conflicts=$(echo "$results" | grep -c '^409$' || true)

if [[ "$created" -eq 1 && "$conflicts" -eq $((N - 1)) ]]; then
  echo "PASS: exactly one booking, $conflicts conflicts"
elif [[ "$created" -eq 0 && "$conflicts" -eq "$N" ]]; then
  echo "SEAT ALREADY BOOKED: rerun (a new random seat is picked) or set SEAT_ID"
else
  echo "FAIL: created=$created conflicts=$conflicts"; exit 1
fi
