# Legal documents: drafts for your lawyer

**These are drafts, not legal advice.** They exist so a Jordanian lawyer can correct
them instead of writing from scratch, which is faster and cheaper. Nothing here should be
signed or published until the lawyer has reviewed it. In Jordan the Arabic text should
be the one that governs; the lawyer should produce or approve the Arabic version.

## Who is who

| Role (PDPL term) | Who | Means |
| --- | --- | --- |
| Data controller | Each clinic | Decides why patient data is collected and used. Owns the relationship with the patient. |
| Data processor | You (the software company) | Stores and processes the data only on the clinic's instructions, to run the software. |
| Sub-processors | Your hosting provider, SMS provider, (and the tax department, by law, for invoices) | Companies you rely on that touch the data. |

## The three documents

| File | Between | Purpose |
| --- | --- | --- |
| [data-processing-agreement.md](data-processing-agreement.md) | You and each clinic | What you may and may not do with their patients' data. Signed with the subscription. |
| [terms-of-service-outline.md](terms-of-service-outline.md) | You and each clinic | The commercial contract: subscription, payment, uptime, liability, ending the contract. |
| [patient-privacy-notice.md](patient-privacy-notice.md) | The clinic and its patients | What the patient is told and agrees to at registration. The clinic shows it; you provide the template. |

## Questions to put to the lawyer

1. Hosting: may patient health data be stored outside Jordan (AWS UAE)? Under which conditions? (See ../HOSTING.md.)
2. Does each clinic need its own Data Protection Officer, or can a small clinic designate the owner? Do you, as processor, need one?
3. Is the consent text in the app (`patients.consent` in `apps/web/src/locales/ar.ts`) enough, or must the patient sign (paper or tablet)?
4. Medical record retention: how many years must a clinic keep records after the last visit? This decides what happens to data when a clinic leaves.
5. WhatsApp: may the clinic message patients on WhatsApp (Meta, outside Jordan) with appointment times and balances, and what must the consent say?
6. JoFotara: e-invoices carry procedure names and, for receivable invoices, the patient's name. Is this covered by the legal obligation to invoice, or does the privacy notice need to mention it?
7. Breach notification: deadline and form for notifying the regulator and patients; does the processor notify the regulator directly or only the clinic?
8. Liability cap: is limiting your liability to 12 months of fees enforceable for a health-data processor?
