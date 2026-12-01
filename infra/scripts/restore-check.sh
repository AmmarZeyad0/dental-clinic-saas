#!/usr/bin/env bash
# Proves a backup can actually be restored: decrypts it, restores it into a
# brand-new scratch database, and prints what is inside. A backup nobody has
# restored is a hope, not a backup. Run monthly, and before go-live.
#
#   infra/scripts/restore-check.sh backups/clinic-2026-12-01T020000Z.dump.enc
#
#   BACKUP_PASSPHRASE     the passphrase used by backup-db.sh
#   RESTORE_ADMIN_URL     a Postgres server where a scratch database may be created,
#                         e.g. postgres://postgres:pw@localhost:5432/postgres
#                         (NEVER the production server)
#   KEEP_RESTORE=1        keep the scratch database for inspection
set -euo pipefail

FILE="${1:?usage: restore-check.sh <backup.dump.enc>}"
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
: "${RESTORE_ADMIN_URL:?set RESTORE_ADMIN_URL}"

if [ -f "$FILE.sha256" ]; then
  sha256sum --check --status "$FILE.sha256" || { echo "checksum mismatch: the file is damaged" >&2; exit 1; }
  echo "checksum ok"
fi

DB="restore_check_$(date -u +%Y%m%d%H%M%S)"
SCRATCH_URL="${RESTORE_ADMIN_URL%/*}/$DB"
cleanup() {
  if [ "${KEEP_RESTORE:-}" != "1" ]; then
    psql "$RESTORE_ADMIN_URL" -qc "drop database if exists $DB with (force)" >/dev/null
  fi
}
trap cleanup EXIT

psql "$RESTORE_ADMIN_URL" -qc "create database $DB"
# The schema references the clinic_app role (grants, policies). Create it if this server lacks it.
psql "$RESTORE_ADMIN_URL" -qc "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'clinic_app') then create role clinic_app nologin; end if; end \$\$"

openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$FILE" \
  | pg_restore --no-owner --exit-on-error --dbname "$SCRATCH_URL"

echo "restored into $DB. Contents:"
psql "$SCRATCH_URL" -P pager=off -c "
  select (select count(*) from clinics) as clinics,
         (select count(*) from patients) as patients,
         (select count(*) from appointments) as appointments,
         (select count(*) from invoices) as invoices,
         (select count(*) from payments) as payments,
         (select count(*) from einvoices) as einvoices,
         (select max(created_at) from audit_log) as newest_activity"
echo "Compare these numbers with production. If they match, the backup is good."
