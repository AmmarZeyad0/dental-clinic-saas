# Hosting: where the system runs

Status: **undecided**. The app is built so the choice can wait: everything runs in
Docker, so the same images run on AWS or on a server in Jordan.

## What "hosting" means here

Four things have to live somewhere, all the time:

| Piece | What it is | Why it matters |
| --- | --- | --- |
| Web app | The screens (static files behind nginx) | Light; can run almost anywhere |
| API + worker | The program that checks permissions, saves data, sends SMS and JoFotara invoices | Must run 24/7 |
| Database (Postgres) | Every patient, appointment, invoice | **The asset.** Must be backed up, encrypted, never lost |
| File storage | X-rays, photos, PDFs | Large, sensitive, must be backed up too |

## The decision that comes first: is cross-border hosting allowed?

Patient health data is *sensitive data* under Jordan's Personal Data Protection Law
(No. 24 of 2023). The law limits sending personal data outside Jordan, with stricter
conditions for health data. AWS has no region in Jordan, so AWS hosting means the data
sits in the UAE or Bahrain.

**Ask the lawyer, in writing:** "May a Jordanian clinic's patient records, including
health data, be stored by its software provider in the UAE (AWS me-central-1)? If yes,
under which conditions (consent wording, contract clauses, records of transfer)?"

- If the answer is **no or unclear**: host in Jordan (option B).
- If the answer is **yes, with conditions**: either works; option A is less work to run.

"Your patients' data never leaves Jordan" is also a selling point with doctors.

## Option A: AWS (already built)

`infra/terraform` creates the whole production setup in AWS me-central-1 (UAE):
private network, load balancer with HTTPS, containers (ECS Fargate), managed Postgres
(RDS) with automatic backups, encrypted S3 for files, encryption keys (KMS), secrets,
alarms. Deploys run from GitHub Actions with manual approval.

Rough monthly cost for the pilot size in `example.tfvars` (estimate; check the AWS
Pricing Calculator for me-central-1 before committing):

| Item | Approx. USD / month |
| --- | --- |
| Load balancer | 20-30 |
| NAT gateway (outbound internet for SMS, JoFotara) | 40-50 |
| Database db.t4g.small, single zone, 20 GB | 35-50 |
| Containers: 2 API + worker + web | 50-70 |
| Logs, keys, secrets, S3, backups | 10-25 |
| **Total** | **about 160-230** |

Turning on `db_multi_az` (a standby database in a second zone, recommended once real
clinics depend on it) adds roughly the database cost again.

**Good:** managed database with point-in-time restore, automatic failover option,
patching handled by AWS, scales to many clinics without a rebuild.
**Bad:** data outside Jordan; cost is mostly fixed even with one clinic.

## Option B: a server in Jordan

Local providers with Amman data centres (for example Zain's and Orange's business cloud
offers) rent virtual servers. The same Docker images run there with docker compose.

Typical shape: one server for the app (2 vCPU, 4 GB), one for the database (2 vCPU,
4-8 GB, SSD), plus storage for files. Ask providers for written quotes; also ask:

1. Is the data centre in Jordan, and which certifications does it hold (ISO 27001)?
2. Are disk snapshots available, and are they stored in a second site?
3. Is there a firewall/private network between the two servers?
4. What is the uptime commitment and the support response time at night?

**Good:** data stays in Jordan (simplest legally, good for sales); often cheaper.
**Bad:** you run more yourself: operating system updates, TLS certificates, monitoring,
backups (use `infra/scripts/backup-db.sh` to a second location), and the database has
no automatic failover. Before going live this needs a production compose file with TLS
(Caddy or nginx + Let's Encrypt) and log shipping; that is about a day of work.

## Staging: "test before production"

Production is never the first place new code runs:

1. **Every pull request (CI, automatic):** API tests, browser tests, then the
   *release check*: the exact Docker images a deploy would ship are started together
   (`docker-compose.ci.yml`) and the whole browser suite runs against them.
2. **Staging (before each release):** a small copy of production with fake data:
   same images, its own database, `JOFOTARA_ALLOW_LIVE=false` (JoFotara has no test
   system, so staging must never send real tax documents), SMS on the console driver.
   Cheapest form: one small server running docker compose (about 20-40 USD/month).
   On AWS: the same Terraform with `environment = "staging"` and smaller sizes.
3. **Production:** deployed only from a commit that passed 1 and 2, with manual approval.

Never copy real patient data into staging.

## Checklist before the first real clinic

- [ ] Lawyer's written answer on cross-border hosting; option chosen
- [ ] Production and staging created; `jofotara_allow_live = true` on production only
- [ ] HTTPS working; HTTP redirects to HTTPS
- [ ] Off-site backup running nightly (`backup-db.sh`), passphrase stored outside the hosting account
- [ ] One restore drill done (`restore-check.sh`) and the numbers matched
- [ ] Alarms reach your phone (database CPU, API errors, failed e-invoices)
- [ ] MFA on every owner account and on the hosting account itself
