#!/usr/bin/env bash
# The offline model beside the branded stack and two password accounts, as dozo/e2e/run.sh makes them.
set -euo pipefail
BASE=http://127.0.0.1:5173
API="$(docker ps -q --filter label=com.docker.compose.project=dozo --filter label=com.docker.compose.service=api | head -n1)"
PG="$(docker ps -q --filter label=com.docker.compose.project=dozo --filter label=com.docker.compose.service=postgres | head -n1)"
NETWORK="$(docker inspect "$API" --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' | awk '{print $1}')"
docker run -d --rm --name tour-model --network "$NETWORK" -e PORT=8787 -v "$PWD/dozo/e2e:/stub:ro" node:24.24-slim node /stub/model-stub.mjs
sleep 3
MODEL_IP="$(docker inspect tour-model --format "{{(index .NetworkSettings.Networks \"$NETWORK\").IPAddress}}")"
for _ in $(seq 1 20); do
  docker exec "$API" node -e "fetch('http://$MODEL_IP:8787/v1/models').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" && break
  sleep 1
done
docker exec "$PG" sh -c 'psql -qtA -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DELETE FROM \"rateLimit\""'
A_EMAIL="tour-a-$RANDOM@example.test"; B_EMAIL="tour-b-$RANDOM@example.test"
for who in "$A_EMAIL:Tour A" "$B_EMAIL:Tour B"; do
  code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' \
    -H "origin: $BASE" --data "{\"email\":\"${who%%:*}\",\"password\":\"$TOUR_PASSWORD\",\"name\":\"${who#*:}\"}")"
  echo "sign-up ${who#*:}: $code"
done
curl -s "$BASE/api/auth/capabilities"; echo
printf 'export MODEL_URL=http://%s:8787/v1 A_EMAIL=%s B_EMAIL=%s\n' "$MODEL_IP" "$A_EMAIL" "$B_EMAIL" > "$RUNNER_TEMP/tour.env"
cat "$RUNNER_TEMP/tour.env"
