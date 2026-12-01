# Clinic System: dental clinic SaaS

Multi-clinic SaaS for dental clinics. Each clinic signs up, gets its own isolated data, and runs its day from one place: appointments, patient records, dental chart, treatment plans, billing and SMS reminders. Arabic (RTL) and English.

> Status: v1, built for a pilot. Read [docs/SECURITY.md](docs/SECURITY.md) before storing real patient data.

## What's in v1

| Area | Features |
| --- | --- |
| Front desk | Today view with one-tap check-in flow (booked, arrived, in chair, completed), day calendar per dentist, double-booking blocked by the database, register a new caller from inside the booking form |
| Patients | Profiles, search by name/phone/file number, medical alerts (allergies, conditions, medications) shown everywhere, consent captured at registration, warning when a phone number is already registered (with "different person" for siblings), CSV import, archive |
| Clinical | FDI dental chart (permanent and primary teeth), treatments per tooth, treatment plans with prices that the patient accepts or declines, clinical notes, x-ray and document uploads |
| Billing | Invoices from completed treatments, discounts, installments, balances, CliQ/cash/card/transfer, printable bilingual invoice, voids with reasons (owner only) |
| E-invoicing | JoFotara (Jordan's national e-invoicing): every invoice sent automatically with the government QR code on the receipt, voids sent as returns, income or sales-tax track, per-procedure tax, retry screen for rejected or unclear documents. Tested against a simulator; see RUNBOOK before going live |
| Reminders | SMS reminder before each appointment, check-up recall after N months, opt-out per patient, editable templates. WhatsApp buttons (appointment reminder, balance reminder) open the receptionist's own WhatsApp with the message ready: no provider account, no cost |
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
npm run e2e          # End-to-end: real browser, production web build, real API and Postgres
npm run typecheck
```

`npm test` creates a throwaway `clinic_test` database. It covers tenant isolation (including a raw-SQL check that Row-Level Security hides other clinics), role permissions, auth and MFA, double booking, billing math, CSV import, reminders, duplicate phone detection, and regressions for fixed bugs (`test/regressions.test.ts`).

`npm run e2e` (Playwright, `e2e/`) creates a throwaway `clinic_e2e` database, builds the web app, starts the API and drives Chromium through what the clinic actually does:

- a receptionist's full visit: first sign-in, registering a new caller while booking, check-in, the dentist recording treatment, invoice, payment, printed receipt, end-of-day cash report
- duplicate phone warnings, siblings sharing a number, double-booking errors, WhatsApp links
- what each role can and cannot see, a lapsed subscription (read-only), sign-out, wrong password
- owner work: prices, adding a dentist, voiding with a reason, confirm before cancelling
- Arabic right-to-left, and no sideways scrolling on a reception PC, iPad (portrait and landscape) and phone

Set `E2E_PG_ADMIN_URL` if your Postgres superuser is not `postgres:postgres@localhost:5432`. CI runs both suites on every pull request, then a *release check*: it builds the production Docker images, starts them together (`docker-compose.ci.yml`) and runs the browser suite against them, so what ships is what was tested.

JoFotara has no test system, so e-invoicing is tested against a simulator (`apps/api/test/jofotara-mock.ts`) that checks the tax department's published rules independently of our builder: totals, tax, returns, duplicates, plus timeouts, outages and rejections.

## Which device

It is one web app, so the clinic does not have to choose. What works best:

- **Reception: a PC or laptop** (Chrome or Edge, "Install app" from the address bar so it opens like a desktop program). Reception types names and phone numbers all day, prints invoices and keeps the calendar open next to WhatsApp Web. A keyboard and a printer matter more here than a touch screen.
- **Dentist at the chair: an iPad** (Safari, Share, Add to Home Screen). The dental chart, treatments and notes are built for touch: 44px targets, no hover-only controls.
- **Owner: phone**, for the day's numbers and the calendar. Every screen fits a phone without sideways scrolling.

It needs an internet connection. A 4G backup router at reception is cheaper than building and supporting an offline mode.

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
- [Runbook](docs/RUNBOOK.md): first deploy, deploys, migrations, JoFotara go-live, backups and restore drills, operator CLI
- [Hosting](docs/HOSTING.md): AWS or a server in Jordan, costs, staging, go-live checklist
- [Legal drafts](docs/legal/README.md): data processing agreement, terms outline, patient privacy notice (for lawyer review)
