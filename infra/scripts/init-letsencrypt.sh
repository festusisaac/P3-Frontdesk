#!/usr/bin/env bash
# First-time TLS: issues one Let's Encrypt certificate (name "p3") for APP_DOMAIN and API_DOMAIN.
# Run once on the VPS before the first `compose.sh up -d`, with DNS already pointing at the server.
# Renewals are then handled by the certbot service (webroot) and nginx reloads every 6h.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE="$ROOT/infra/scripts/compose.sh"

set -a; source "$ROOT/.env"; set +a
: "${APP_DOMAIN:?set APP_DOMAIN in .env}"
: "${API_DOMAIN:?set API_DOMAIN in .env}"
: "${LETSENCRYPT_EMAIL:?set LETSENCRYPT_EMAIL in .env}"

STAGING_FLAG=""
if [[ "${1:-}" == "--staging" ]]; then STAGING_FLAG="--staging"; fi

echo "Stopping nginx (if running) so certbot can bind port 80…"
"$COMPOSE" stop nginx 2>/dev/null || true

"$COMPOSE" run --rm -p 80:80 --entrypoint certbot certbot certonly \
  --standalone --non-interactive --agree-tos $STAGING_FLAG \
  --email "$LETSENCRYPT_EMAIL" \
  --cert-name p3 -d "$APP_DOMAIN" -d "$API_DOMAIN"

# Renewals: the certbot service runs `certbot renew --webroot -w /var/www/certbot`, which
# overrides the standalone authenticator used here, so they work while nginx holds port 80.

echo "Certificate issued. Start the stack with: infra/scripts/compose.sh up -d"
