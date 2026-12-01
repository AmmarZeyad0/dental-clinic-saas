# Runbook

## First deploy to AWS

Prerequisites: AWS account, a domain, Terraform 1.10+, Docker, AWS CLI, `jq`.

1. **State bucket.** Create an S3 bucket for Terraform state (versioning and encryption on). Copy `infra/terraform/backend.hcl.example` to `backend.hcl` and fill it in.
2. **Certificate.** In ACM (same region), request a certificate for your domain and validate it with DNS.
3. **Variables.** Copy `example.tfvars` to `prod.tfvars`. Set `certificate_arn`, `alarm_email` and `github_repository`.
4. **Create the registries first** (the services need images to exist):
   ```bash
   cd infra/terraform
   terraform init -backend-config=backend.hcl
   terraform apply -var-file=prod.tfvars -target=aws_ecr_repository.api -target=aws_ecr_repository.web
   ```
5. **Push the first images** with a tag, e.g. `v1`:
   ```bash
   REG=$(aws sts get-caller-identity --query Account --output text).dkr.ecr.<region>.amazonaws.com
   aws ecr get-login-password | docker login --username AWS --password-stdin $REG
   docker build -f apps/api/Dockerfile -t $REG/clinic-prod-api:v1 . && docker push $REG/clinic-prod-api:v1
   docker build -f apps/web/Dockerfile -t $REG/clinic-prod-web:v1 . && docker push $REG/clinic-prod-web:v1
   ```
6. **Everything else:**
   ```bash
   terraform apply -var-file=prod.tfvars -var api_image_tag=v1 -var web_image_tag=v1
   bash ../scripts/run-migrations.sh
   ```
7. **DNS.** Point your domain at the `alb_dns_name` output (CNAME, or a Route 53 alias).
8. **Alarms.** Confirm the SNS subscription email.
9. Open the site, create the pilot clinic's account, set prices in Settings, turn on MFA.

## Deploys

Use the **Deploy** workflow in GitHub Actions (manual). One-time setup in the repo:

- Environment `production` with required reviewers.
- Variables: `AWS_REGION`, `PROJECT_ENV` (e.g. `clinic-prod`).
- Secrets: `AWS_DEPLOY_ROLE_ARN` (Terraform output `github_deploy_role_arn`), `TF_BACKEND_HCL` (contents of `backend.hcl`), `TF_VARS` (contents of `prod.tfvars`).

The workflow builds and pushes images tagged with the commit SHA, runs migrations with the new image, then updates the services. ECS rolls back automatically if new tasks fail health checks.

### Rolling back

Re-run the Deploy workflow from the previous good commit. Migrations are forward-only, so write new migrations to be backward compatible (add columns, never rename or drop in the same release).

## Migrations

- Add a new numbered file in `apps/api/migrations/` (e.g. `002_add_x.sql`). Never edit an applied file.
- Every new tenant table needs `clinic_id`, RLS enabled with the `tenant_isolation` policy, composite foreign keys, and grants to `clinic_app`. Copy the pattern from `001_init.sql`.
- Add a test to `test/isolation.test.ts` for any new table that holds patient data.

## Operator CLI

Runs with the migration (owner) connection, so run it from a place that can reach the database (for AWS: an ECS exec session on a migrate task, or a bastion).

```bash
npm run admin -- clinics
npm run admin -- set-status <clinicId> active      # trialing | active | past_due | cancelled
npm run admin -- extend-trial <clinicId> 14
```

## SMS

1. Pick a provider that can deliver to Jordanian numbers with an approved sender ID.
2. Put credentials in the `<project>-<env>/app-config` secret in Secrets Manager.
3. Set `sms_driver` (`twilio` or `http`) in `prod.tfvars` and deploy.
4. For `http`, adjust the request body in `apps/api/src/lib/sms.ts` to your provider's API.

## JoFotara (national e-invoicing)

JoFotara has **no test environment**: every document it accepts is a real tax record.

- Tests and staging use the simulator (`apps/api/test/jofotara-mock.ts`). The API refuses
  to send to the real address unless `JOFOTARA_ALLOW_LIVE=true`, which only production sets
  (`jofotara_allow_live = true` in production tfvars).
- Each clinic enters its own credentials in Settings, E-invoicing (Client ID and Secret Key
  from the JoFotara portal: device linking, new link). The Secret Key is stored encrypted
  with `DATA_ENCRYPTION_KEY`; never rotate that key without re-entering every clinic's key.
- **First live use, with each new clinic:** issue one small real invoice, confirm it shows
  in the clinic's JoFotara portal and the receipt shows the QR code. If it is rejected,
  the reason is shown in Settings, E-invoicing; fix the settings and press "Send again".
- **"Unclear" status** (timeout, no clear answer): JoFotara may have recorded it. Look it up
  in the portal first. Only if it is not there, press "Send again": the same document is
  resent, so JoFotara answers "already submitted" instead of creating a second record.
- Voiding an accepted invoice sends a return (credit note) with the void reason.
- Before the first live clinic: capture one real JoFotara response (redact names) and add
  it to the tests; the response format is not fully documented by the tax department.

## Backups and restore

Rule of thumb (3-2-1): three copies of the data, on two kinds of storage, one of them
outside the hosting account. Losing a clinic's records is the one mistake this business
cannot recover from, so backups are tested, not assumed.

### What runs

| Layer | What | Kept | Protects against |
| --- | --- | --- | --- |
| 1. Automatic (AWS) | RDS automated backups, point-in-time restore | `db_backup_retention_days` (14) | Bad deploy, accidental delete: restore to any minute |
| 2. Off-site | `infra/scripts/backup-db.sh` nightly: encrypted dump copied to storage in **another account or provider** | 30 daily + 12 monthly | Lost or hacked AWS account, region outage, ransomware |
| 3. Files | S3 versioning (90 days) on x-rays and documents; replicate or `rclone sync` the bucket to the same off-site store weekly | as layer 2 | Deleted or overwritten files |

On a Jordanian server (see HOSTING.md) layer 1 is the provider's disk snapshots plus
`backup-db.sh` run every 6 hours instead of nightly.

### Setting up the off-site backup

1. Create the off-site store in a **different** account (a second AWS account, Backblaze B2,
   Wasabi, or a Jordanian provider's object storage). Give the backup job write-only access
   if the store supports it, so a compromised server cannot delete old backups.
2. Generate the passphrase: `openssl rand -base64 48`. Store it in your password manager
   and on paper in a safe. **Not** in the hosting account: if that account is lost, you
   still need to be able to open the backups.
3. Create a read-only database login for backups (`grant pg_read_all_data to backup_reader`).
4. Schedule it nightly at 02:00 Amman time (cron on a server, an ECS scheduled task, or a
   scheduled GitHub Actions workflow with the secrets above):
   ```bash
   BACKUP_DATABASE_URL=... BACKUP_PASSPHRASE=... \
   BACKUP_UPLOAD_CMD='rclone copy "$1" offsite:clinic-backups/' \
   infra/scripts/backup-db.sh
   ```
5. Alert yourself if a night is missed (a check that the newest off-site file is under
   26 hours old).

### Restore drill: before go-live, then monthly

```bash
BACKUP_PASSPHRASE=... RESTORE_ADMIN_URL=postgres://postgres:...@scratch-host:5432/postgres \
infra/scripts/restore-check.sh backups/clinic-<date>.dump.enc
```

It checks the file's checksum, decrypts it, restores it into a new scratch database and
prints counts of clinics, patients, appointments, invoices, payments and e-invoices.
Compare with production; write the date and result in your ops log. Run it on a scratch
server, never on production.

RDS drill (layer 1): RDS console, Automated backups, Restore to point in time, new
instance name; count patients and invoices per clinic; delete the test instance.

### A real restore

1. Stop the worker first (it sends SMS and JoFotara invoices; it must not resend from old data).
2. Restore to a **new** database (RDS point-in-time, or `restore-check.sh` with `KEEP_RESTORE=1`
   into the new server), never over the damaged one: you may need it for investigation.
3. Run migrations against it (`run-migrations.sh`): this recreates the app's login role.
4. Point `DB_HOST` at it, redeploy, check a few patients and the day's invoices.
5. JoFotara: invoices issued after the restore point exist at JoFotara but not in the
   restored database. Compare the JoFotara portal with Settings, E-invoicing before
   issuing new invoices, and record any gap with your accountant.
6. Tell affected clinics what happened and what, if anything, must be re-entered.

## Incidents

1. Check the alarm and CloudWatch logs (`/ecs/clinic-prod/api`, `/worker`).
2. API down: check ECS service events and target health; roll back if it started after a deploy.
3. Suspected data exposure: revoke sessions (`delete from sessions` as the owner role), rotate the app DB password (`terraform apply -replace=random_password.app_db`, rerun migrations, redeploy), preserve logs, follow your breach plan in SECURITY.md.
