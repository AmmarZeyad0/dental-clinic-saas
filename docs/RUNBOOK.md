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

## Backups and restore

- RDS keeps automated backups for `db_backup_retention_days` (point-in-time restore).
- **Restore drill (do this before go-live, then quarterly):** RDS console, Automated backups, Restore to point in time, new instance name. Connect from a migrate task or bastion, count patients and invoices per clinic, compare with production, then delete the test instance.
- Real restore: restore to a new instance, point `DB_HOST` at it (update `aws_db_instance` via Terraform import or change the identifier), redeploy.
- Uploaded files: S3 versioning keeps deleted or overwritten files for 90 days.

## Incidents

1. Check the alarm and CloudWatch logs (`/ecs/clinic-prod/api`, `/worker`).
2. API down: check ECS service events and target health; roll back if it started after a deploy.
3. Suspected data exposure: revoke sessions (`delete from sessions` as the owner role), rotate the app DB password (`terraform apply -replace=random_password.app_db`, rerun migrations, redeploy), preserve logs, follow your breach plan in SECURITY.md.
