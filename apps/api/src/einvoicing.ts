import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { withTenant, withoutTenant, type Db } from './db.js';
import { audit } from './lib/audit.js';
import { decryptSecret } from './lib/crypto.js';
import { AppError } from './lib/errors.js';
import { JOFOTARA_PRODUCTION_URL, submit, type Outcome } from './lib/jofotara/client.js';
import {
  allocate, buildInvoiceXml, buildReturnXml, EinvoiceError, format6, micro,
  type DocumentInput, type TaxCategory,
} from './lib/jofotara/ubl.js';

/**
 * JoFotara e-invoicing.
 *
 * Flow: the invoice and its e-invoice row are written in ONE transaction
 * (status pending), then sent after commit. A crash can therefore never lose an
 * e-invoice or send one for an invoice that was rolled back. The worker sends
 * anything still pending and turns requests stuck "in flight" into unknown.
 *
 * JoFotara has no test environment: every accepted document is a real tax
 * record. Nothing is ever deleted; a voided invoice gets a return document.
 */

export const isLiveUrl = (url: string) => new URL(url).host === new URL(JOFOTARA_PRODUCTION_URL).host;

/** True when this server may send to the configured JoFotara address. */
export const sendingAllowed = () => config.jofotara.allowLive || !isLiveUrl(config.jofotara.url);

interface ClinicEinv {
  jofotara_enabled: boolean;
  jofotara_track: 'income' | 'sales';
  jofotara_terms: 'cash' | 'receivable';
  jofotara_tax_number: string | null;
  jofotara_seller_name: string | null;
  jofotara_income_source: string | null;
  jofotara_client_id: string | null;
  jofotara_secret_enc: string | null;
  timezone: string;
}

async function clinicSettings(db: Db): Promise<ClinicEinv> {
  const { rows } = await db.query<ClinicEinv>(
    `select jofotara_enabled, jofotara_track, jofotara_terms, jofotara_tax_number, jofotara_seller_name,
            jofotara_income_source, jofotara_client_id, jofotara_secret_enc, timezone
       from clinics`);
  return rows[0];
}

export function setupProblems(c: Pick<ClinicEinv, 'jofotara_tax_number' | 'jofotara_seller_name' | 'jofotara_income_source' | 'jofotara_client_id' | 'jofotara_secret_enc'>): string[] {
  const missing: string[] = [];
  if (!c.jofotara_tax_number || !/^\d{8,12}$/.test(c.jofotara_tax_number)) missing.push('taxNumber');
  if (!c.jofotara_seller_name?.trim()) missing.push('sellerName');
  if (!c.jofotara_income_source || !/^\d+$/.test(c.jofotara_income_source)) missing.push('incomeSource');
  if (!c.jofotara_client_id?.trim()) missing.push('clientId');
  if (!c.jofotara_secret_enc) missing.push('secretKey');
  return missing;
}

/** Reads an invoice back into the document JoFotara receives. */
async function documentFor(db: Db, invoiceId: string, c: ClinicEinv, id: string, uuid: string, icv: number): Promise<{ doc: DocumentInput; total: string }> {
  const { rows: [inv] } = await db.query(
    `select i.number, i.discount, i.total, to_char(i.issued_at at time zone $2, 'YYYY-MM-DD') as issue_date,
            p.first_name, p.last_name
       from invoices i join patients p on p.id = i.patient_id where i.id = $1`,
    [invoiceId, c.timezone]);
  const { rows: items } = await db.query(
    `select description, quantity, unit_price, line_total, tax_category, tax_rate
       from invoice_items where invoice_id = $1 order by line_no nulls last, id`, [invoiceId]);

  // JoFotara has no invoice-level discount: spread ours over the lines (p.17, p.38).
  const shares = allocate(micro(inv.discount), items.map((i) => micro(i.line_total)));
  const doc: DocumentInput = {
    id, uuid, icv,
    issueDate: inv.issue_date,
    track: c.jofotara_track,
    terms: c.jofotara_terms,
    seller: {
      taxNumber: c.jofotara_tax_number ?? '',
      name: c.jofotara_seller_name ?? '',
      incomeSourceSequence: c.jofotara_income_source ?? '',
    },
    buyerName: `${inv.first_name} ${inv.last_name}`,
    lines: items.map((it, i) => ({
      name: it.description,
      quantity: Number(it.quantity),
      unitPrice: it.unit_price,
      discount: format6(shares[i]),
      category: it.tax_category as TaxCategory,
      rate: Number(it.tax_rate),
    })),
  };
  return { doc, total: inv.total };
}

async function nextIcv(db: Db): Promise<number> {
  const { rows } = await db.query(
    'update clinics set jofotara_next_icv = jofotara_next_icv + 1 where id = app_clinic_id() returning jofotara_next_icv - 1 as n');
  return rows[0].n;
}

function asAppError(e: unknown): never {
  if (e instanceof EinvoiceError) throw new AppError(400, 'EINVOICE_INVALID', e.message, { rule: e.code });
  throw e;
}

/**
 * Inside the invoice's transaction: writes the e-invoice to send, if the
 * clinic uses JoFotara. Returns its id (send it after commit) or null.
 */
export async function queueInvoice(db: Db, invoiceId: string): Promise<string | null> {
  const c = await clinicSettings(db);
  if (!c.jofotara_enabled) return null;
  if (setupProblems(c).length) throw new AppError(409, 'EINVOICE_SETUP_INCOMPLETE', 'Finish the JoFotara settings first');
  const { rows: [inv] } = await db.query('select number from invoices where id = $1', [invoiceId]);
  const uuid = randomUUID();
  const icv = await nextIcv(db);
  const docId = `INV-${inv.number}`;
  const { doc, total } = await documentFor(db, invoiceId, c, docId, uuid, icv);
  let built;
  try {
    built = buildInvoiceXml(doc);
  } catch (e) {
    asAppError(e);
  }
  // The tax document must say exactly what our invoice says.
  if (built.payable !== micro(total)) {
    throw new AppError(500, 'EINVOICE_MISMATCH', `E-invoice total ${format6(built.payable)} differs from invoice total ${total}`);
  }
  const { rows } = await db.query(
    `insert into einvoices (clinic_id, invoice_id, kind, doc_id, doc_uuid, icv, xml, total)
     values (app_clinic_id(), $1, 'invoice', $2, $3, $4, $5, $6) returning id`,
    [invoiceId, docId, uuid, icv, built.xml, total]);
  return rows[0].id;
}

/**
 * Inside the void's transaction. An accepted e-invoice gets a return document;
 * one JoFotara never recorded is just cancelled. Refuses while the original's
 * fate is unclear, so we never return an invoice that does not exist there.
 */
export async function queueReturn(db: Db, invoiceId: string, reason: string): Promise<string | null> {
  const { rows: [orig] } = await db.query(
    `select * from einvoices where invoice_id = $1 and kind = 'invoice' for update`, [invoiceId]);
  if (!orig) return null;
  if (['pending', 'sending', 'unknown'].includes(orig.status)) {
    throw new AppError(409, 'EINVOICE_OPEN', 'JoFotara has not confirmed this invoice yet. Resolve it in Settings, E-invoicing, then void.');
  }
  if (orig.status === 'rejected') {
    await db.query(`update einvoices set status = 'cancelled' where id = $1`, [orig.id]);
    return null;
  }
  if (orig.status !== 'accepted') return null;

  const c = await clinicSettings(db);
  const { rows: [inv] } = await db.query('select number from invoices where id = $1', [invoiceId]);
  // The return mirrors the original exactly as it was sent (its seller, buyer and lines).
  const { doc } = await documentFor(db, invoiceId, c, orig.doc_id, orig.doc_uuid, orig.icv);
  const uuid = randomUUID();
  const icv = await nextIcv(db);
  const docId = `RET-${inv.number}`;
  let built;
  try {
    built = buildReturnXml({ id: docId, uuid, icv, issueDate: todayIn(c.timezone), reason, original: originalAsSent(doc, orig.xml) });
  } catch (e) {
    asAppError(e);
  }
  const { rows } = await db.query(
    `insert into einvoices (clinic_id, invoice_id, kind, doc_id, doc_uuid, icv, xml, total)
     values (app_clinic_id(), $1, 'return', $2, $3, $4, $5, $6) returning id`,
    [invoiceId, docId, uuid, icv, built.xml, format6(built.payable)]);
  return rows[0].id;
}

/**
 * Settings or the patient's name may have changed since the original was sent.
 * A return must repeat the original's seller, buyer, track and terms (p.25, p.47).
 */
function originalAsSent(doc: DocumentInput, xml: string): DocumentInput {
  const unesc = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e]!);
  const pick = (re: RegExp) => { const m = re.exec(xml)?.[1]; return m === undefined ? undefined : unesc(m); };
  const type = /<cbc:InvoiceTypeCode name="0(\d)(\d)"/.exec(xml);
  return {
    ...doc,
    terms: type?.[1] === '2' ? 'receivable' : 'cash',
    track: type?.[2] === '2' ? 'sales' : 'income',
    issueDate: pick(/<cbc:IssueDate>([^<]+)</) ?? doc.issueDate,
    buyerName: pick(/<cac:AccountingCustomerParty>[\s\S]*?<cbc:RegistrationName>([^<]+)</) ?? doc.buyerName,
    seller: {
      taxNumber: pick(/<cac:AccountingSupplierParty>[\s\S]*?<cbc:CompanyID>([^<]+)</) ?? doc.seller.taxNumber,
      name: pick(/<cac:AccountingSupplierParty>[\s\S]*?<cbc:RegistrationName>([^<]+)</) ?? doc.seller.name,
      incomeSourceSequence: pick(/<cac:SellerSupplierParty>[\s\S]*?<cbc:ID>([^<]+)</) ?? doc.seller.incomeSourceSequence,
    },
  };
}

function todayIn(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** Owner action: send again. Rejected documents are rebuilt from current settings (same number, UUID, ICV). */
export async function prepareRetry(db: Db, einvoiceId: string): Promise<void> {
  const { rows: [e] } = await db.query('select * from einvoices where id = $1 for update', [einvoiceId]);
  if (!e) throw new AppError(404, 'NOT_FOUND', 'E-invoice not found');
  if (e.status === 'unknown') {
    // Same XML: if JoFotara did record it, it answers "already submitted" instead of making a second record.
    await db.query(`update einvoices set status = 'pending', errors = null where id = $1`, [e.id]);
    return;
  }
  if (e.status !== 'rejected') throw new AppError(409, 'EINVOICE_NOT_RETRYABLE', 'Only rejected or unknown e-invoices can be sent again');
  const c = await clinicSettings(db);
  if (setupProblems(c).length) throw new AppError(409, 'EINVOICE_SETUP_INCOMPLETE', 'Finish the JoFotara settings first');
  let xml: string;
  try {
    if (e.kind === 'invoice') {
      xml = buildInvoiceXml((await documentFor(db, e.invoice_id, c, e.doc_id, e.doc_uuid, e.icv)).doc).xml;
    } else {
      const { rows: [orig] } = await db.query(`select * from einvoices where invoice_id = $1 and kind = 'invoice'`, [e.invoice_id]);
      const { rows: [inv] } = await db.query('select void_reason from invoices where id = $1', [e.invoice_id]);
      const { doc } = await documentFor(db, e.invoice_id, c, orig.doc_id, orig.doc_uuid, orig.icv);
      const issueDate = /<cbc:IssueDate>([^<]+)</.exec(e.xml)?.[1] ?? todayIn(c.timezone);
      xml = buildReturnXml({ id: e.doc_id, uuid: e.doc_uuid, icv: e.icv, issueDate, reason: inv.void_reason, original: originalAsSent(doc, orig.xml) }).xml;
    }
  } catch (err) {
    asAppError(err);
  }
  await db.query(`update einvoices set status = 'pending', xml = $2, errors = null where id = $1`, [e.id, xml]);
}

// ------------------------------------------------------------------ sending
async function record(clinicId: string, id: string, outcome: Outcome) {
  await withTenant(clinicId, null, async (db) => {
    switch (outcome.status) {
      case 'accepted':
        await db.query(
          `update einvoices set status = 'accepted', qr = $2, gov_uuid = $3, response = $4, errors = null, accepted_at = now()
            where id = $1`, [id, outcome.qr, outcome.govUuid ?? null, outcome.raw.slice(0, 20_000)]);
        break;
      case 'rejected':
        await db.query(`update einvoices set status = 'rejected', errors = $2, response = $3 where id = $1`,
          [id, JSON.stringify(outcome.errors), outcome.raw.slice(0, 20_000)]);
        break;
      case 'unknown':
        await db.query(`update einvoices set status = 'unknown', errors = $2, response = $3 where id = $1`,
          [id, JSON.stringify([outcome.message]), outcome.raw?.slice(0, 20_000) ?? null]);
        break;
      case 'not_sent':
        // Never reached JoFotara: back in the queue for the worker.
        await db.query(`update einvoices set status = 'pending', errors = $2 where id = $1`, [id, JSON.stringify([outcome.message])]);
        break;
    }
    await audit(db, null, `einvoice.${outcome.status}`, 'einvoice', id);
  });
}

/** Sends one pending e-invoice. Safe to call twice: only one caller can claim it. */
export async function sendEinvoice(clinicId: string, id: string): Promise<Outcome | null> {
  const claim = await withTenant(clinicId, null, async (db) => {
    const { rows: [e] } = await db.query(
      `update einvoices set status = 'sending', attempts = attempts + 1, last_attempt_at = now()
        where id = $1 and status = 'pending' returning xml`, [id]);
    if (!e) return null;
    const c = await clinicSettings(db);
    return { xml: e.xml as string, clientId: c.jofotara_client_id, secret: c.jofotara_secret_enc };
  });
  if (!claim) return null;

  let outcome: Outcome;
  if (!sendingAllowed()) {
    outcome = { status: 'not_sent', message: 'This server is not allowed to send to the real JoFotara (JOFOTARA_ALLOW_LIVE is off).' };
  } else if (!claim.clientId || !claim.secret) {
    outcome = { status: 'not_sent', message: 'JoFotara Client-Id or Secret-Key is missing.' };
  } else {
    outcome = await submit({
      baseUrl: config.jofotara.url, clientId: claim.clientId, secretKey: decryptSecret(claim.secret),
      xml: claim.xml, timeoutMs: config.jofotara.timeoutMs,
    });
  }
  await record(clinicId, id, outcome);
  return outcome;
}

/** After commit, without making the receptionist wait. The worker catches anything this misses. */
export function sendInBackground(clinicId: string, ids: (string | null | undefined)[]): void {
  for (const id of ids) {
    if (!id) continue;
    sendEinvoice(clinicId, id).catch((err) => {
      console.error(JSON.stringify({ level: 'error', msg: 'einvoice send failed', error: (err as Error).message }));
    });
  }
}

export interface QueueStats { clinics: number; sent: number; stuck: number }

/** Worker pass: send what is pending; requests in flight for over 5 minutes are unknown (the sender died). */
export async function runEinvoiceQueue(): Promise<QueueStats> {
  const stats: QueueStats = { clinics: 0, sent: 0, stuck: 0 };
  const clinics = await withoutTenant(async (db) => (await db.query('select id from worker_list_einvoice_clinics()')).rows);
  for (const { id: clinicId } of clinics) {
    stats.clinics++;
    try {
      const ids = await withTenant(clinicId, null, async (db) => {
        const stuck = await db.query(
          `update einvoices set status = 'unknown',
                  errors = '["Sending was interrupted. JoFotara may have recorded it: check the portal, then send again."]'
            where status = 'sending' and last_attempt_at < now() - interval '5 minutes' returning id`);
        stats.stuck += stuck.rowCount ?? 0;
        // Oldest first, and the invoice before its return.
        return (await db.query(
          `select id from einvoices where status = 'pending' order by kind = 'return', icv limit 50`)).rows.map((r) => r.id as string);
      });
      for (const id of ids) {
        if ((await sendEinvoice(clinicId, id))?.status === 'accepted') stats.sent++;
      }
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', msg: 'einvoice queue failed', clinic: clinicId, error: (err as Error).message }));
    }
  }
  return stats;
}
