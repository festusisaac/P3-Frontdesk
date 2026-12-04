#!/usr/bin/env bash
# Nightly Postgres backup (§14): pg_dump → gzip → gpg (AES256) → S3-compatible storage
# (Backblaze B2, Cloudflare R2, …). Keeps 14 daily and 8 weekly (Sunday) copies.
# Installed as a cron job by provision-vps.sh. Needs BACKUP_* vars in .env.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE="$ROOT/infra/scripts/compose.sh"
set -a; source "$ROOT/.env"; set +a

: "${BACKUP_S3_ENDPOINT:?}" "${BACKUP_S3_BUCKET:?}" "${BACKUP_S3_ACCESS_KEY_ID:?}" "${BACKUP_S3_SECRET_ACCESS_KEY:?}"
: "${BACKUP_ENCRYPTION_PASSPHRASE:?}"

KEEP_DAILY=14
KEEP_WEEKLY=8
STAMP="$(date -u +%Y-%m-%dT%H%M%SZ)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FILE="$WORK/p3-$STAMP.sql.gz.gpg"

echo "[$(date -u)] Dumping database…"
"$COMPOSE" exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=plain --no-owner \
  | gzip -9 \
  | gpg --batch --yes --symmetric --cipher-algo AES256 --passphrase "$BACKUP_ENCRYPTION_PASSPHRASE" -o "$FILE"

aws_s3() {
  docker run --rm -v "$WORK:/work" \
    -e AWS_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY" \
    -e AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-auto}" \
    amazon/aws-cli --endpoint-url "$BACKUP_S3_ENDPOINT" s3 "$@"
}

upload() { aws_s3 cp "/work/$(basename "$FILE")" "s3://$BACKUP_S3_BUCKET/$1/$(basename "$FILE")" --only-show-errors; }

prune() {
  local prefix=$1 keep=$2
  aws_s3 ls "s3://$BACKUP_S3_BUCKET/$prefix/" | awk '{print $4}' | grep '^p3-' | sort | head -n "-$keep" | while read -r old; do
    [[ -n "$old" ]] && aws_s3 rm "s3://$BACKUP_S3_BUCKET/$prefix/$old" --only-show-errors && echo "  pruned $prefix/$old"
  done
}

echo "Uploading $(du -h "$FILE" | cut -f1)…"
upload daily
prune daily "$KEEP_DAILY"
if [[ "$(date -u +%u)" == "7" ]]; then
  upload weekly
  prune weekly "$KEEP_WEEKLY"
fi
echo "[$(date -u)] Backup complete: $(basename "$FILE")"
