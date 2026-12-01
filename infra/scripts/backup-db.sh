#!/usr/bin/env bash
# Encrypted, off-site database backup. Works with any hosting (AWS RDS, a
# Jordanian VPS, docker-compose), because it only needs pg_dump and openssl.
#
# Why on top of RDS automated backups: those live in the same AWS account and
# region as the database. A deleted account, a stolen admin key or a regional
# outage takes them with it. This copy lives somewhere else.
#
#   BACKUP_DATABASE_URL   postgres://user:pass@host:5432/clinic  (a read-only role is enough)
#   BACKUP_PASSPHRASE     long random secret, stored OUTSIDE the hosting account
#                         (password manager + a sealed paper copy). Lose it and the backups are useless.
#   BACKUP_DIR            where to write (default ./backups)
#   BACKUP_UPLOAD_CMD     optional; run with the file path as $1, e.g.
#                         'aws s3 cp "$1" s3://other-account-bucket/clinic/ --profile offsite'
#                         'rclone copy "$1" offsite:clinic-backups/'
#
# Run nightly (cron, ECS scheduled task, GitHub Actions schedule). Then prove it
# works with infra/scripts/restore-check.sh every month.
set -euo pipefail

: "${BACKUP_DATABASE_URL:?set BACKUP_DATABASE_URL}"
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$DIR"
umask 077

STAMP=$(date -u +%Y-%m-%dT%H%M%SZ)
FILE="$DIR/clinic-$STAMP.dump.enc"

# Custom format: compressed, and pg_restore can restore one table if needed.
# The passphrase goes through the environment, never the command line (ps would show it).
pg_dump --format=custom --no-owner "$BACKUP_DATABASE_URL" \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$FILE"

# A dump that ends early is still a file; refuse to call it a backup.
SIZE=$(wc -c < "$FILE")
if [ "$SIZE" -lt 1024 ]; then
  echo "backup too small ($SIZE bytes): failing" >&2
  rm -f "$FILE"
  exit 1
fi
sha256sum "$FILE" > "$FILE.sha256"
echo "backup written: $FILE ($SIZE bytes)"

if [ -n "${BACKUP_UPLOAD_CMD:-}" ]; then
  bash -c "$BACKUP_UPLOAD_CMD" _ "$FILE"
  bash -c "$BACKUP_UPLOAD_CMD" _ "$FILE.sha256"
  echo "uploaded off-site"
fi

# Keep 14 local copies; the off-site store keeps its own, longer, history.
ls -1t "$DIR"/clinic-*.dump.enc 2>/dev/null | tail -n +15 | while read -r old; do rm -f "$old" "$old.sha256"; done
