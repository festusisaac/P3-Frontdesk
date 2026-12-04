#!/usr/bin/env bash
# Restore a backup into a database — use for the monthly restore test (§14).
#   bash infra/scripts/restore.sh daily/p3-2026-12-01T023000Z.sql.gz.gpg [target_db]
# Defaults to restoring into a scratch database "p3_restore_test" so production is untouched.
# Restoring over the live database is deliberately not automated.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE="$ROOT/infra/scripts/compose.sh"
set -a; source "$ROOT/.env"; set +a

KEY="${1:?usage: restore.sh <daily|weekly>/<file> [target_db]}"
TARGET="${2:-p3_restore_test}"
if [[ "$TARGET" == "$POSTGRES_DB" ]]; then
  echo "Refusing to restore over the live database ($POSTGRES_DB). Pick another name." >&2
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

docker run --rm -v "$WORK:/work" \
  -e AWS_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY" \
  -e AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-auto}" \
  amazon/aws-cli --endpoint-url "$BACKUP_S3_ENDPOINT" s3 cp "s3://$BACKUP_S3_BUCKET/$KEY" /work/backup.gpg --only-show-errors

"$COMPOSE" exec -T postgres psql -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS \"$TARGET\";" -c "CREATE DATABASE \"$TARGET\";"
gpg --batch --decrypt --passphrase "$BACKUP_ENCRYPTION_PASSPHRASE" "$WORK/backup.gpg" | gunzip \
  | "$COMPOSE" exec -T postgres psql -U "$POSTGRES_USER" -d "$TARGET" -v ON_ERROR_STOP=1 --quiet

echo "Restored into $TARGET. Spot-check, e.g.:"
echo "  infra/scripts/compose.sh exec postgres psql -U $POSTGRES_USER -d $TARGET -c 'select count(*) from bookings;'"
