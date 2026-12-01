# Security and Jordan's PDPL

Not legal advice. Have a Jordanian lawyer review this before any real patient data goes in.

Jordan's Personal Data Protection Law (Law No. 24 of 2023) has applied since 17 March 2024. Health data is *sensitive* personal data. In practice that means explicit consent, a Data Protection Officer, limits on sending data outside Jordan, and breach notification.

## Roles

- **The clinic** is the data controller. It decides why patient data is collected.
- **You (the SaaS operator)** are the processor. You need a written data processing agreement with every clinic.

## What the code already does

| Requirement | How |
| --- | --- |
| Explicit consent | Patients cannot be created without the consent checkbox; the time and staff member are stored (`consent_given_at`, `consent_by`). CSV imports require the clinic to confirm it holds consent. |
| Access control | Role-based permissions; clinical notes hidden from reception. |
| Isolation between clinics | Row-Level Security plus composite foreign keys (see ARCHITECTURE.md), tested. |
| Accountability | Append-only audit log of logins, every patient view, chart/notes views, file downloads and all changes. Owners can read it in Settings. |
| Encryption in transit | HTTPS only (TLS 1.2+ at the ALB, HTTP redirects), `rds.force_ssl=1`, S3 denies non-TLS requests, API verifies the RDS certificate. |
| Encryption at rest | RDS, S3, Secrets Manager and Performance Insights all use a customer-managed KMS key with rotation. Each clinic's JoFotara Secret Key is additionally encrypted in the database (AES-256-GCM) with `DATA_ENCRYPTION_KEY`, kept in Secrets Manager, and is never returned by the API. Off-site backups are encrypted with a passphrase held outside the hosting account. |
| Data minimisation | No national ID or insurance numbers collected in v1. Logs never include request bodies or query strings; Postgres does not log statements. |
| Authentication | scrypt hashes, lockout, rate limits, optional MFA, session revocation. |
| Backups | RDS automated backups (14 days), final snapshot on deletion, deletion protection, versioned S3 bucket. |
| SMS opt-out | Per patient. |
| E-invoicing minimisation | Cash e-invoices identify the buyer anonymously; the patient's name goes to JoFotara only on receivable invoices (or above 10,000 JOD), where the tax rules require it. |
| No accidental tax records | JoFotara has no test system. Only a server with `JOFOTARA_ALLOW_LIVE=true` (production) can send to it; tests and staging use a simulator. |

## What you still have to do before go-live

1. **Hosting location.** AWS has no region in Jordan, so hosting on AWS is a cross-border transfer. Get legal confirmation for your chosen region, or host with a Jordanian provider.
2. **DPO.** Appoint a Data Protection Officer (required when processing sensitive data).
3. **Agreements.** A data processing agreement with each clinic, plus Terms of Service and a Privacy Policy, in Arabic.
4. **Consent wording.** Have the lawyer approve the consent text in `apps/web/src/locales/ar.ts` (`patients.consent`) and, ideally, a paper or tablet form the patient signs. If the clinic uses the WhatsApp buttons, the consent should say the clinic may contact the patient on WhatsApp: the message (first name, appointment time or balance) passes through Meta's servers outside Jordan. The buttons only open WhatsApp on the receptionist's device; nothing is sent from our servers and nothing about the message is stored.
5. **Enforce MFA for owners.** It is optional in v1. Turn it on for every owner account at minimum.
6. **Restore drill.** Restore an RDS snapshot to a new instance and check the data before the pilot starts (RUNBOOK.md).
7. **Breach plan.** Who you call, how you notify clinics and the regulator, how you revoke access. Write it down.
8. **Penetration test.** At least a basic external test before onboarding a second clinic.
9. **Retention policy.** Jordanian medical record retention rules may require keeping records for years. v1 archives patients but never hard-deletes clinical data. Decide the policy with the lawyer before adding deletion.

## Known limitations in v1

- No field-level encryption: anyone with database admin access can read records. Restrict who holds the RDS master secret.
- No WAF in front of the ALB. Add AWS WAF managed rules once you have more than one clinic.
- No automatic idle logout in the browser (sessions last 12 hours). Shared reception PCs should lock their screens.
- SMS messages contain the patient's first name and appointment time, which the SMS provider can see. Keep message templates free of clinical details.
