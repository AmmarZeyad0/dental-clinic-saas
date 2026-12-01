# DRAFT: Data Processing Agreement

> **Draft for review by a Jordanian lawyer. Not legal advice. Do not sign as is.**
> Square brackets mark choices to make. The Arabic version, once approved, governs.

**Between**

- **[Clinic legal name]**, [registration number], [address] (the **Clinic**, data controller), and
- **[Your company legal name]**, [registration number], [address] (the **Provider**, data processor).

This Agreement is part of the Terms of Service for the clinic management software (the
**Service**). If they conflict on personal data, this Agreement prevails.

## 1. Definitions

Terms such as *personal data*, *sensitive data*, *processing*, *controller*, *processor*
and *data subject* have the meaning given in Jordan's Personal Data Protection Law No. 24
of 2023 and its regulations (the **Law**). **Patient Data** means personal data of the
Clinic's patients entered into the Service, including health data, which is sensitive data.

## 2. Subject and duration

2.1 The Provider processes Patient Data and the Clinic's staff data only to provide the
Service: appointments, patient files, dental charts, treatment plans, clinical notes,
files and images, invoices, payments, reminders and reports.

2.2 This Agreement lasts as long as the Clinic uses the Service, plus the return and
deletion period in section 11.

## 3. Instructions

3.1 The Provider processes Patient Data only on the Clinic's documented instructions. Using
the Service's features as designed counts as such an instruction.

3.2 The Provider does not use Patient Data for its own purposes: no advertising, no sale, no
profiling, no training of AI models, no sharing with third parties except as in section 7.

3.3 If the Provider believes an instruction breaks the Law, it tells the Clinic and may
refuse to follow it.

## 4. The Clinic's obligations

4.1 The Clinic is responsible for having a lawful basis for the data it enters, including
patients' explicit consent where the Law requires it, and for informing patients
(see the patient privacy notice template).

4.2 The Clinic decides who among its staff has access and with which role, keeps
passwords confidential, enables two-step verification for owner accounts, and removes
access for staff who leave.

## 5. Confidentiality

Everyone at the Provider who may access Patient Data is bound by a written duty of
confidentiality that survives the end of their work. Access is limited to what is needed
to run, support or repair the Service, and is logged.

## 6. Security

The Provider keeps at least these measures in place:

- each clinic's data separated from every other clinic's at the database level (row-level security);
- encryption in transit (HTTPS) and at rest (database, file storage, backups);
- role-based access inside each clinic; an audit log of every patient-record view and change, readable by the Clinic's owner;
- strong password storage, lockout after failed sign-ins, optional two-step verification;
- daily encrypted backups kept in a separate location, with restore tests at least [monthly];
- security updates applied within [14] days, critical ones within [72 hours];
- an independent security test before [launch / every 12 months].

The Provider may improve these measures but not reduce their overall level.

## 7. Sub-processors

7.1 The Clinic authorises these sub-processors:

| Sub-processor | Service | Location of data |
| --- | --- | --- |
| [Hosting provider] | Servers, database, file storage, backups | [Jordan / UAE] |
| [SMS provider], if the Clinic enables SMS reminders | Sending reminder messages (patient first name, phone number, appointment time) | [Location] |
| [Off-site backup provider] | Encrypted backup copies | [Location] |

7.2 Not sub-processors of the Provider, but recipients the Clinic itself uses through the Service:
the Income and Sales Tax Department (JoFotara e-invoices, a legal obligation of the Clinic),
and WhatsApp (messages the Clinic's staff send from their own WhatsApp).

7.3 The Provider gives the Clinic [30] days' notice before adding or replacing a
sub-processor. The Clinic may object on reasonable data-protection grounds; if no solution
is found, the Clinic may end the subscription without penalty.

7.4 The Provider binds each sub-processor to data-protection obligations no weaker than this Agreement.

## 8. Transfers outside Jordan

[Option A, hosting in Jordan:] Patient Data is stored and processed in Jordan. The Provider
does not transfer it outside Jordan without the Clinic's prior written approval.

[Option B, hosting abroad:] Patient Data is stored in [country]. The Provider has
assessed that [basis under the Law, to be confirmed by counsel] and keeps a record of the
transfer. The Provider will move the data to Jordan if the Law or the regulator requires it.

## 9. Data subjects' rights

The Service lets the Clinic view and correct a patient's data; the Provider supplies a copy of a patient's data on the Clinic's request. The Provider helps
the Clinic answer patients' requests (access, correction, objection, deletion where the
Law allows) within [5] working days of the Clinic's request. If a patient contacts the
Provider directly, the Provider forwards the request to the Clinic and does not answer
it itself.

## 10. Personal data breaches

10.1 The Provider notifies the Clinic **without undue delay and at the latest within [24]
hours** after becoming aware of a breach affecting the Clinic's data, with what is known:
what happened, which data and roughly how many patients, likely consequences, measures
taken and proposed, and a contact person. Further details follow as they are found.

10.2 The Provider helps the Clinic notify the regulator and patients where the Law
requires it, and keeps a record of every breach.

## 11. End of the contract

11.1 When the subscription ends, the Clinic keeps read-only access to its data for
[90] days. On request during that period, the Provider supplies a complete export in a
common format (CSV for records, original files for images) within [10] working days.

11.2 After that period the Provider deletes the Clinic's data from the live system within
[30] days, and from backups as they expire (at most [13] months), unless the Law requires
it to be kept longer. [Medical record retention: to be confirmed by counsel; if records
must be kept for N years and the Clinic cannot store them, agree here who keeps them.]

11.3 The Provider confirms deletion in writing on request.

## 12. Audits

The Provider makes available the information needed to show compliance with this
Agreement, including a summary of its latest security test. The Clinic may audit once a
year on [30] days' notice, at its own cost, without access to other clinics' data.

## 13. Liability

[Align with the Terms of Service; counsel to confirm what may be limited for sensitive data.]

## 14. Governing law

Jordanian law. Courts of [Amman].

**Signed for the Clinic:** __________________ Name, title, date

**Signed for the Provider:** __________________ Name, title, date
