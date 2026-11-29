# Clinic System: dental clinic SaaS

Multi-clinic SaaS for dental clinics. Each clinic signs up, gets its own isolated data, and runs its day from one place: appointments, patient records, dental chart, treatment plans, billing and SMS reminders. Arabic (RTL) and English.

> Status: v1, built for a pilot. Read [docs/SECURITY.md](docs/SECURITY.md) before storing real patient data.

## What's in v1

| Area | Features |
| --- | --- |
| Front desk | Today view with one-tap check-in flow (booked, arrived, in chair, completed), day calendar per dentist, double-booking blocked by the database |
| Patients | Profiles, search by name/phone/file number, medical alerts (allergies, conditions, medications) shown everywhere, consent captured at registration, CSV import, archive |
| Clinical | FDI dental chart (permanent and primary teeth), treatments per tooth, treatment plans with prices that the patient accepts or declines, clinical notes, x-ray and document uploads |
| Billing | Invoices from completed treatments, discounts, installments, balances, CliQ/cash/card/transfer, printable bilingual invoice, voids with reasons (owner only) |
| Reminders | SMS reminder before each appointment, check-up recall after N months, opt-out per patient, editable templates |
| Reports | Daily cash report by payment method, period summary (production per dentist, no-show rate, new patients, outstanding) |
| Admin | Staff and roles (owner, dentist, receptionist, assistant), procedure price list, authenticator-app MFA, audit log of every patient record view and change |
| SaaS | Self-signup with 30-day trial, read-only mode when a subscription lapses, operator CLI to manage clinics |

## Stack

- **API**: Node.js 22, Express 5, TypeScript, PostgreSQL 16 (`apps/api`)
- **Web**: React 19, Vite, TanStack Query, i18next (`apps/web`)
- **Infra**: Docker, Terraform for AWS (VPC, ECS Fargate, RDS, S3, ALB, KMS, Secrets Manager, CloudWatch), GitHub Actions (`infra/`, `.github/`)

## Run it locally

### Option A: Docker Compose

```bash
docker compose up --build
# open http://localhost:8080 and create a clinic account
```

### Option B: Node + a local Postgres

```bash
npm install

# One-time database setup (Postgres 16 running on localhost)
createdb clinic
APP_DB_USER=clinic_api APP_DB_PASSWORD=clinic_api npm run migrate

npm run dev:api      # http://localhost:4000
npm run dev:worker   # reminders, logs SMS to the console
npm run dev:web      # http://localhost:5173
```

## Tests

```bash
npm test             # API integration tests against a real Postgres
npm run typecheck
```

The suite creates a throwaway `clinic_test` database. It covers tenant isolation (including a raw-SQL check that Row-Level Security hides other clinics), role permissions, auth and MFA, double booking, billing math, CSV import and reminders.

## Project layout

```
apps/api/migrations     SQL schema with Row-Level Security
apps/api/src/routes     auth, settings, patients, appointments, clinical, billing
apps/api/src/reminders  SMS reminder and recall worker
apps/web/src/pages      screens
infra/terraform         AWS infrastructure
docs/                   architecture, security, runbook
```

## Docs

- [Architecture](docs/ARCHITECTURE.md): tenancy, auth, data model, design decisions
- [Security and PDPL](docs/SECURITY.md): what the code does, what you still have to do
- [Runbook](docs/RUNBOOK.md): first deploy, deploys, migrations, backups, restores, operator CLI
