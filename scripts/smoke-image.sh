#!/usr/bin/env bash
# Starts an image with Postgres and Redis and checks that the bundled server
# really runs: migrations, the web app, the licence list, and a signed
# webhook stored in the database. No GitHub access is needed. A secret comes
# from a mounted file, as with compose, read by the image's non-root user.
# Usage: scripts/smoke-image.sh [image]   (default aurora-hub:ci)
set -euo pipefail
cd "$(dirname "$0")/.."
image="${1:-aurora-hub:ci}"
id="hub-smoke-$$"
secret="smoke-webhook-secret"
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker logs "$id-hub" 2>&1 | tail -40 || true; fi
  docker rm -f "$id-hub" "$id-db" "$id-redis" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  [ -n "${secrets:-}" ] && rm -rf "$secrets"
  exit "$status"
}
trap cleanup EXIT

docker network create "$id" >/dev/null
docker run -d --name "$id-db" --network "$id" --network-alias postgres \
  -e POSTGRES_DB=hub -e POSTGRES_USER=hub -e POSTGRES_PASSWORD=smoke postgres:18 >/dev/null
docker run -d --name "$id-redis" --network "$id" --network-alias redis redis:8-alpine >/dev/null
# Over TCP: the image's first, socket-only init server answers too early.
for i in $(seq 60); do
  if docker exec "$id-db" pg_isready -h 127.0.0.1 -U hub -d hub >/dev/null 2>&1; then break; fi
  [ "$i" = 60 ] && { echo "postgres did not start"; exit 1; }
  sleep 1
done
secrets="$(mktemp -d)"
printf '%s' "$secret" > "$secrets/github_webhook_secret"
chmod 644 "$secrets/github_webhook_secret"

docker run -d --name "$id-hub" --network "$id" -p 127.0.0.1::8080 \
  -v "$PWD/hub.config.example.yaml:/config/hub.config.yaml:ro" \
  -e DATABASE_URL=postgres://hub:smoke@postgres:5432/hub -e REDIS_URL=redis://redis:6379 \
  -v "$secrets/github_webhook_secret:/run/secrets/github_webhook_secret:ro" \
  -e GITHUB_WEBHOOK_SECRET_FILE=/run/secrets/github_webhook_secret \
  -e SESSION_SECRET=smoke-session-secret-of-32-bytes-min \
  "$image" >/dev/null
port="$(docker port "$id-hub" 8080/tcp | head -1 | sed 's/.*://')"
url="http://127.0.0.1:$port"

for i in $(seq 60); do
  if curl -fsS "$url/healthz" >/dev/null 2>&1; then break; fi
  [ "$(docker inspect -f '{{.State.Running}}' "$id-hub")" = true ] || { echo "the hub exited"; exit 1; }
  [ "$i" = 60 ] && { echo "the hub did not answer /healthz"; exit 1; }
  sleep 1
done
check() { printf '%-34s' "$1"; shift; if "$@" >/dev/null; then echo ok; else echo FAILED; exit 1; fi; }
check "healthz (database and redis)" sh -c "curl -fsS '$url/healthz' | grep -q '\"db\":\"ok\".*\"redis\":\"ok\"'"
check "migrations applied" docker exec "$id-db" psql -U hub -d hub -tAc "select 1 from pull_requests limit 1"
# Sign-in needs the GitHub App: without it the route answers 503, by design.
check "sign-in route (off: 503)" sh -c "[ \"\$(curl -s -o /dev/null -w '%{http_code}' '$url/signin')\" = 503 ]"
check "web manifest" curl -fsS "$url/manifest.webmanifest"
licences="$(curl -fsS "$url/THIRD-PARTY-LICENSES.txt" || true)"
listed_without_versions() { grep -q '^fastify (MIT)' <<<"$licences" && ! grep -q '^fastify@' <<<"$licences"; }
check "licence list, without versions" listed_without_versions
body='{"zen":"smoke","hook_id":1}'
sig="sha256=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$secret" -r | cut -d' ' -f1)"
check "signed webhook accepted" curl -fsS -X POST "$url/api/github/webhook" \
  -H 'content-type: application/json' -H 'x-github-event: ping' -H "x-github-delivery: smoke-$$" \
  -H "x-hub-signature-256: $sig" --data "$body"
check "webhook stored" sh -c "[ \"\$(docker exec '$id-db' psql -U hub -d hub -tAc \"select event from webhook_deliveries where id = 'smoke-$$'\")\" = ping ]"
check "unsigned webhook refused" sh -c "[ \"\$(curl -s -o /dev/null -w '%{http_code}' -X POST '$url/api/github/webhook' -H 'x-github-event: ping' --data '{}')\" = 401 ]"
check "image runs as nonroot" sh -c "[ \"\$(docker inspect -f '{{.Config.User}}' '$image')\" = nonroot ] || [ \"\$(docker inspect -f '{{.Config.User}}' '$image')\" = 65532 ]"
check "health check command" docker exec "$id-hub" /nodejs/bin/node -e \
  "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
check "backfill entry point loads" sh -c "docker run --rm --network '$id' \
  -v '$PWD/hub.config.example.yaml:/config/hub.config.yaml:ro' \
  -e DATABASE_URL=postgres://hub:smoke@postgres:5432/hub -e GITHUB_WEBHOOK_SECRET=x \
  '$image' dist/backfill-cli.js 2>&1 | grep -q 'no GitHub access'"
echo "image $image works"
