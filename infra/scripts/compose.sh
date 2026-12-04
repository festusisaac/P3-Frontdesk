#!/usr/bin/env bash
# Runs docker compose for the production stack with the repo-root .env used for
# both env_file and ${VAR} interpolation. Usage: infra/scripts/compose.sh <compose args...>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
exec docker compose --env-file "$ROOT/.env" -f "$ROOT/infra/docker-compose.yml" "$@"
