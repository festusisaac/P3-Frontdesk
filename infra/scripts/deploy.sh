#!/usr/bin/env bash
# Release on the VPS (§14):  bash infra/scripts/deploy.sh [image-tag]
# Pulls images, runs migrations, restarts, then checks /api/health.
# Roll back by re-running with the previous tag:  bash infra/scripts/deploy.sh <previous-sha>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE="$ROOT/infra/scripts/compose.sh"

export IMAGE_TAG="${1:-${IMAGE_TAG:-latest}}"
echo "Deploying tag: $IMAGE_TAG"

"$COMPOSE" pull api worker web
"$COMPOSE" up -d postgres redis
"$COMPOSE" run --rm --no-deps api npx prisma migrate deploy
"$COMPOSE" up -d --remove-orphans

echo "Waiting for /api/health…"
for _ in $(seq 1 30); do
  status=$("$COMPOSE" exec -T api node -e "fetch('http://localhost:3001/api/health').then(r=>r.text().then(t=>{console.log(r.status,t)}))" 2>/dev/null || true)
  if [[ "$status" == 200* ]]; then
    echo "Healthy: $status"
    echo "$IMAGE_TAG" > "$ROOT/.last-deployed-tag"
    exit 0
  fi
  sleep 3
done

echo "Health check failed: $status" >&2
echo "Roll back with: bash infra/scripts/deploy.sh $(cat "$ROOT/.last-deployed-tag" 2>/dev/null || echo '<previous-tag>')" >&2
exit 1
