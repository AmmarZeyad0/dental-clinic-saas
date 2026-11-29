# Architecture

## Overview

```
Browser ──HTTPS──> ALB ──/api/*──> API (ECS Fargate) ──> RDS Postgres (private)
                     └──/*──────> Web (nginx, static)        │
                                  Worker (ECS) ─────────────┘──> SMS provider
                                  API ──> S3 (x-rays, documents, KMS-encrypted)
```

One image runs three roles: `node dist/server.js` (API), `node dist/worker.js` (reminders) and `node dist/migrate.js` (one-off migrations).

## Multi-tenancy

Shared database, shared schema. Every tenant table has `clinic_id`.

Isolation has three layers:

1. **Application**: every query runs inside `withTenant(clinicId, userId, fn)`, which opens a transaction and sets `app.clinic_id`.
2. **Row-Level Security**: every tenant table has a policy `clinic_id = app_clinic_id()`. The API connects as `clinic_api`, a member of `clinic_app`, which owns nothing and cannot bypass RLS. A query with a forgotten `WHERE` still only sees one clinic. Without tenant context it sees nothing.
3. **Composite foreign keys**: child rows reference `(clinic_id, id)`, so a row in clinic A can never point at a patient, dentist or invoice in clinic B, even with a guessed UUID.

The only cross-tenant reads are a few `SECURITY DEFINER` functions (`auth_find_user`, `auth_find_session`, `auth_record_login`, `auth_email_taken`, `worker_list_clinics`) that return the minimum needed for login and the worker.

`test/isolation.test.ts` proves all three layers.

## Auth

- Passwords hashed with scrypt (N=2^15). Equal timing for unknown emails.
- Server-side sessions: random 256-bit token in an `httpOnly`, `SameSite=Lax` cookie (`Secure` in production); only its SHA-256 is stored. Sessions expire after 12 hours and are deleted on logout, password change, deactivation and password reset.
- Lockout for 15 minutes after 5 failed logins, plus rate limiting on auth routes.
- Optional TOTP MFA (Google/Microsoft Authenticator).
- CSRF: every non-GET request must carry `X-Requested-With: clinic-app`, which browsers cannot send cross-site without a CORS preflight that the API refuses.
- New staff get a temporary password and must change it on first login.

The plan doc mentioned a managed provider such as Cognito. v1 uses built-in auth instead, so the whole system runs and tests locally without AWS. Moving to Cognito later only touches `routes/auth.ts` and `middleware/auth.ts`.

## Roles

| | Owner | Dentist | Receptionist | Assistant |
| --- | --- | --- | --- | --- |
| Patients, appointments | ✓ | ✓ | ✓ | ✓ |
| Chart, clinical notes (read) | ✓ | ✓ | | ✓ |
| Chart, notes, treatments (write) | ✓ | ✓ | | |
| Invoices, payments | ✓ | read | ✓ | read |
| Void invoices/payments, delete files | ✓ | | | |
| Staff, prices, settings, audit log | ✓ | | | |

Enforced in the API (`requireRole`). The UI hides what the API would refuse.

## Data model

`clinics` → `users`, `sessions`, `patients`, `appointments`, `procedures`, `tooth_conditions`, `treatment_plans`, `treatments`, `invoices`, `invoice_items`, `payments`, `clinical_notes`, `files`, `messages`, `audit_log`.

Decisions worth knowing:

- **Money** is `NUMERIC(12,3)` (JOD has 3 decimals) and summed in SQL, never in floating point.
- **Double booking** is impossible: an exclusion constraint on `(clinic_id, dentist_id, tstzrange(starts_at, ends_at))` ignoring cancelled and no-show rows.
- **Invoices** are issued from completed treatments. A treatment can be on one invoice only. Invoices are never deleted; the owner voids them with a reason, and only after voiding their payments.
- **Balances** = issued invoice totals minus non-voided payments. Payments can be applied to an invoice or left on account.
- **Audit log** is append-only for the app role (`UPDATE`/`DELETE` revoked). It records ids and field names, never health details.
- **Times** are stored as `timestamptz`. The UI renders in the clinic's timezone, not the browser's.

## Reminders worker

Every 5 minutes, per active clinic, under a per-clinic advisory lock:

- Appointment reminders for `booked`/`confirmed` appointments inside the reminder window. A unique index allows one reminder per appointment, so re-runs and multiple workers never double-send. Rescheduling clears it.
- Recalls once a day between 10:00 and 18:00 clinic time, for patients whose last completed visit is older than the recall period and who have no upcoming appointment.
- Opted-out patients and invalid numbers are recorded as `skipped`.

SMS drivers: `console` (dev), `twilio`, `http` (generic JSON gateway, adjust `lib/sms.ts` for your local provider).

## Files

Uploaded through the API (15 MB limit, JPG/PNG/WEBP/PDF/DICOM), stored under `clinicId/patientId/fileId` in a private, KMS-encrypted, versioned S3 bucket. Downloads go through the API, which checks the clinic and writes to the audit log. There are no public or pre-signed URLs.

## SaaS controls

New clinics start a 30-day trial. When `subscription_status` is `past_due`/`cancelled`, or the trial ends, the clinic can still sign in and read but every write returns 402. Billing for subscriptions is manual in v1: `npm run admin -- set-status <clinicId> active`.
