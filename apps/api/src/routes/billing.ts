import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { fils, idParam, money, optionalText, page, uuid } from '../lib/http.js';
import { BILLING_WRITE, FRONT_DESK, requireRole } from '../middleware/auth.js';
import QRCode from 'qrcode';
import { prepareRetry, queueInvoice, queueReturn, sendInBackground } from '../einvoicing.js';

export const billingRouter = Router();

// Money is NUMERIC(12,3) in the database. Totals are computed in SQL and
// returned as strings so no floating-point rounding creeps in.

async function invoiceWithBalance(db: Db, id: string) {
  const { rows } = await db.query(
    `select i.*, p.first_name, p.last_name, p.file_no, p.phone,
            coalesce((select sum(amount) from payments y where y.invoice_id = i.id and y.voided_at is null), 0)::text as paid,
            (i.total - coalesce((select sum(amount) from payments y where y.invoice_id = i.id and y.voided_at is null), 0))::text as balance
       from invoices i join patients p on p.id = i.patient_id
      where i.id = $1`,
    [id],
  );
  return rows[0];
}

billingRouter.get('/invoices', requireRole(...FRONT_DESK), async (req, res) => {
  const q = z.object({
    patientId: uuid.optional(),
    status: z.enum(['issued', 'void']).optional(),
    unpaid: z.enum(['true', 'false']).optional(),
  }).parse(req.query);
  const { limit, offset } = page(req);
  const rows = await req.tx(async (db) => (await db.query(
    `select * from (
       select i.id, i.number, i.status, i.total, i.issued_at, i.patient_id, p.first_name, p.last_name, p.file_no,
              (i.total - coalesce((select sum(amount) from payments y where y.invoice_id = i.id and y.voided_at is null), 0)) as balance,
              (select e.status from einvoices e where e.invoice_id = i.id and e.kind = 'invoice') as einvoice_status
         from invoices i join patients p on p.id = i.patient_id
        where ($1::uuid is null or i.patient_id = $1) and ($2::text is null or i.status = $2)
     ) x
     where (not $3 or (x.status = 'issued' and x.balance > 0))
     order by x.issued_at desc limit $4 offset $5`,
    [q.patientId ?? null, q.status ?? null, q.unpaid === 'true', limit, offset],
  )).rows);
  res.json(rows.map((r) => ({ ...r, balance: Number(r.balance).toFixed(3) })));
});

billingRouter.get('/invoices/:id', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const data = await req.tx(async (db) => {
    const invoice = await invoiceWithBalance(db, id);
    if (!invoice) throw notFound('Invoice');
    const items = (await db.query('select * from invoice_items where invoice_id = $1 order by line_no nulls last, description', [id])).rows;
    const einvoices = (await db.query(
      `select id, kind, doc_id, status, qr, errors, accepted_at from einvoices where invoice_id = $1 order by kind`, [id])).rows;
    const payments = (await db.query(
      `select y.*, u.full_name as received_by_name from payments y left join users u on u.id = y.received_by
        where y.invoice_id = $1 order by y.received_at`, [id])).rows;
    const clinic = (await db.query('select name, phone, address, currency from clinics')).rows[0];
    await audit(db, req, 'invoice.view', 'invoice', id);
    return { ...invoice, items, payments, clinic, einvoices };
  });
  // The receipt carries JoFotara's QR code; render it here so the page needs no extra library.
  for (const e of data.einvoices) {
    e.qr_image = e.qr ? await QRCode.toDataURL(e.qr, { errorCorrectionLevel: 'M', margin: 1, width: 220 }) : null;
    delete e.qr;
  }
  res.json(data);
});

// Completed treatments not yet on an invoice.
billingRouter.get('/patients/:id/billable', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const rows = await req.tx(async (db) => (await db.query(
    `select t.id, t.description, t.tooth, t.price, t.discount, t.performed_at, u.full_name as dentist_name
       from treatments t left join users u on u.id = t.dentist_id
      where t.patient_id = $1 and t.status = 'completed' and t.invoice_id is null
      order by t.performed_at`, [id])).rows);
  res.json(rows);
});

billingRouter.post('/invoices', requireRole(...BILLING_WRITE), async (req, res) => {
  const b = z.object({
    patientId: uuid,
    treatmentIds: z.array(uuid).max(100).default([]),
    extraItems: z.array(z.object({
      description: z.string().trim().min(1).max(300),
      quantity: z.number().int().min(1).max(1000).default(1),
      unitPrice: money,
      // Sales-tax registered clinics only: S at a rate, Z exempt (default), O zero-rated.
      taxCategory: z.enum(['S', 'Z', 'O']).default('Z'),
      taxRate: z.number().default(0),
    }).refine((e) => (e.taxCategory === 'S' ? [1, 2, 3, 4, 5, 7, 8, 10, 16].includes(e.taxRate) : e.taxRate === 0),
      { message: 'Tax rate does not match the category', path: ['taxRate'] })).max(50).default([]),
    discount: money.default(0),
    notes: optionalText(1000),
  }).parse(req.body);
  if (!b.treatmentIds.length && !b.extraItems.length) throw badRequest('EMPTY_INVOICE', 'Add at least one item');

  const created = await req.tx(async (db) => {
    const { rows: treatments } = await db.query(
      `select t.id, t.description, t.tooth, t.price, t.discount,
              coalesce(pr.tax_category, 'Z') as tax_category, coalesce(pr.tax_rate, 0) as tax_rate
         from treatments t left join procedures pr on pr.id = t.procedure_id
        where t.id = any($1::uuid[]) and t.patient_id = $2 and t.status = 'completed' and t.invoice_id is null
        for update of t`,
      [b.treatmentIds, b.patientId],
    );
    if (treatments.length !== new Set(b.treatmentIds).size) {
      throw new AppError(409, 'TREATMENTS_UNAVAILABLE', 'Some treatments are not completed, belong to another patient, or are already invoiced');
    }
    const items = [
      ...treatments.map((t) => ({
        treatmentId: t.id as string,
        description: t.tooth ? `${t.description} (#${t.tooth})` : (t.description as string),
        quantity: 1,
        unitPrice: Number(t.price) - Number(t.discount),
        taxCategory: t.tax_category as string,
        taxRate: Number(t.tax_rate),
      })),
      ...b.extraItems.map((e) => ({ treatmentId: null, ...e })),
    ];
    const subtotal = items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
    if (b.discount > subtotal + 1e-9) throw badRequest('DISCOUNT_TOO_HIGH', 'Discount cannot exceed the subtotal');

    const { rows: [counter] } = await db.query(
      'update clinics set next_invoice_no = next_invoice_no + 1 where id = app_clinic_id() returning next_invoice_no - 1 as n');
    const { rows: [inv] } = await db.query(
      `insert into invoices (clinic_id, patient_id, number, subtotal, discount, total, notes, created_by)
       values (app_clinic_id(), $1, $2, $3::numeric, $4::numeric, $3::numeric - $4::numeric, $5, app_user_id()) returning id`,
      [b.patientId, counter.n, fils(subtotal), fils(b.discount), b.notes ?? null],
    );
    for (const [n, i] of items.entries()) {
      await db.query(
        `insert into invoice_items (clinic_id, invoice_id, treatment_id, description, quantity, unit_price, line_total,
                                    line_no, tax_category, tax_rate)
         values (app_clinic_id(), $1, $2, $3, $4::int, $5::numeric, $5::numeric * $4::int, $6, $7, $8)`,
        [inv.id, i.treatmentId, i.description, i.quantity, fils(i.unitPrice), n + 1, i.taxCategory, i.taxRate],
      );
    }
    if (treatments.length) {
      await db.query('update treatments set invoice_id = $1 where id = any($2::uuid[])', [inv.id, b.treatmentIds]);
    }
    await audit(db, req, 'invoice.create', 'invoice', inv.id, { number: counter.n, items: items.length });
    // Same transaction: if the invoice exists, so does its e-invoice, and vice versa.
    const einvoiceId = await queueInvoice(db, inv.id);
    return { id: inv.id as string, einvoiceId };
  });
  sendInBackground(req.auth.clinicId, [created.einvoiceId]);
  res.status(201).json({ id: created.id });
});

billingRouter.post('/invoices/:id/void', requireRole('owner'), async (req, res) => {
  const id = idParam(req);
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  const returnId = await req.tx(async (db) => {
    const { rows } = await db.query('select status from invoices where id = $1 for update', [id]);
    if (!rows[0]) throw notFound('Invoice');
    if (rows[0].status === 'void') throw new AppError(409, 'ALREADY_VOID', 'Invoice is already void');
    const { rows: [p] } = await db.query(
      'select count(*)::int as n from payments where invoice_id = $1 and voided_at is null', [id]);
    if (p.n > 0) throw new AppError(409, 'HAS_PAYMENTS', 'Void the payments on this invoice first');
    await db.query(`update invoices set status = 'void', voided_at = now(), void_reason = $2 where id = $1`, [id, reason]);
    await db.query('update treatments set invoice_id = null where invoice_id = $1', [id]);
    await audit(db, req, 'invoice.void', 'invoice', id);
    // An invoice JoFotara accepted cannot be deleted there: it gets an official return.
    return queueReturn(db, id, reason);
  });
  sendInBackground(req.auth.clinicId, [returnId]);
  res.json({ ok: true });
});

// Owner: send an e-invoice again after fixing the settings (rejected) or checking the portal (unknown).
billingRouter.post('/einvoices/:id/retry', requireRole('owner'), async (req, res) => {
  const id = idParam(req);
  await req.tx(async (db) => {
    await prepareRetry(db, id);
    await audit(db, req, 'einvoice.retry', 'einvoice', id);
  });
  sendInBackground(req.auth.clinicId, [id]);
  res.json({ ok: true });
});

// ----------------------------------------------------------------- payments
billingRouter.get('/patients/:id/payments', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const rows = await req.tx(async (db) => (await db.query(
    `select y.*, i.number as invoice_number, u.full_name as received_by_name
       from payments y left join invoices i on i.id = y.invoice_id left join users u on u.id = y.received_by
      where y.patient_id = $1 order by y.received_at desc`, [id])).rows);
  res.json(rows);
});

billingRouter.post('/payments', requireRole(...BILLING_WRITE), async (req, res) => {
  const b = z.object({
    patientId: uuid,
    invoiceId: uuid.optional().nullable(),
    amount: money.refine((v) => v > 0, 'Amount must be more than 0'),
    method: z.enum(['cash', 'card', 'bank_transfer', 'cliq', 'other']),
    reference: optionalText(100),
    notes: optionalText(500),
  }).parse(req.body);
  const paymentId = await req.tx(async (db) => {
    if (b.invoiceId) {
      const { rows } = await db.query('select id from invoices where id = $1 for update', [b.invoiceId]);
      if (!rows[0]) throw notFound('Invoice');
      const inv = await invoiceWithBalance(db, b.invoiceId);
      if (inv.patient_id !== b.patientId) throw badRequest('WRONG_PATIENT', 'Invoice belongs to another patient');
      if (inv.status !== 'issued') throw new AppError(409, 'INVOICE_VOID', 'Invoice is void');
      if (b.amount > Number(inv.balance) + 1e-9) {
        throw new AppError(409, 'OVERPAYMENT', `Amount is more than the remaining balance (${inv.balance})`);
      }
    }
    const { rows } = await db.query(
      `insert into payments (clinic_id, patient_id, invoice_id, amount, method, reference, notes, received_by)
       values (app_clinic_id(), $1, $2, $3, $4, $5, $6, app_user_id()) returning id`,
      [b.patientId, b.invoiceId ?? null, fils(b.amount), b.method, b.reference ?? null, b.notes ?? null],
    );
    await audit(db, req, 'payment.create', 'payment', rows[0].id, { invoice: b.invoiceId ?? null, method: b.method });
    return rows[0].id as string;
  });
  res.status(201).json({ id: paymentId });
});

billingRouter.post('/payments/:id/void', requireRole('owner'), async (req, res) => {
  const id = idParam(req);
  const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
  await req.tx(async (db) => {
    const { rowCount } = await db.query(
      'update payments set voided_at = now(), void_reason = $2 where id = $1 and voided_at is null', [id, reason]);
    if (!rowCount) throw notFound('Active payment');
    await audit(db, req, 'payment.void', 'payment', id);
  });
  res.json({ ok: true });
});

// ------------------------------------------------------------------ reports
const dateParam = z.string().date();

/** Each patient's balance: issued invoices minus every non-voided payment (including on account). */
const PATIENT_BALANCES = `
  select p.id, p.file_no, p.first_name, p.last_name, p.phone,
         coalesce((select sum(total) from invoices i where i.patient_id = p.id and i.status = 'issued'), 0)
         - coalesce((select sum(amount) from payments y where y.patient_id = p.id and y.voided_at is null), 0) as balance
    from patients p`;

billingRouter.get('/reports/daily', requireRole('owner', 'receptionist'), async (req, res) => {
  const { date } = z.object({ date: dateParam }).parse(req.query);
  const data = await req.tx(async (db) => {
    const { rows: [range] } = await db.query(
      `select ($1::date::timestamp at time zone timezone) as start,
              (($1::date + 1)::timestamp at time zone timezone) as end, currency from clinics`, [date]);
    const byMethod = (await db.query(
      `select method, sum(amount)::text as total, count(*)::int as count from payments
        where voided_at is null and received_at >= $1 and received_at < $2 group by method order by method`,
      [range.start, range.end])).rows;
    const payments = (await db.query(
      `select y.id, y.amount, y.method, y.reference, y.received_at, p.first_name, p.last_name, p.file_no,
              i.number as invoice_number, u.full_name as received_by_name
         from payments y join patients p on p.id = y.patient_id
         left join invoices i on i.id = y.invoice_id left join users u on u.id = y.received_by
        where y.voided_at is null and y.received_at >= $1 and y.received_at < $2 order by y.received_at`,
      [range.start, range.end])).rows;
    const { rows: [inv] } = await db.query(
      `select count(*)::int as count, coalesce(sum(total), 0)::text as total from invoices
        where status = 'issued' and issued_at >= $1 and issued_at < $2`, [range.start, range.end]);
    const appointments = (await db.query(
      `select status, count(*)::int as count from appointments
        where starts_at >= $1 and starts_at < $2 group by status`, [range.start, range.end])).rows;
    const collected = byMethod.reduce((s, m) => s + Number(m.total), 0);
    return { date, currency: range.currency, collected: fils(collected), byMethod, payments, invoices: inv, appointments };
  });
  res.json(data);
});

billingRouter.get('/reports/summary', requireRole('owner'), async (req, res) => {
  const q = z.object({ from: dateParam, to: dateParam }).parse(req.query);
  const data = await req.tx(async (db) => {
    const { rows: [range] } = await db.query(
      `select ($1::date::timestamp at time zone timezone) as start,
              (($2::date + 1)::timestamp at time zone timezone) as end, currency from clinics`, [q.from, q.to]);
    const byDentist = (await db.query(
      `select u.id, u.full_name, count(t.id)::int as treatments, coalesce(sum(t.price - t.discount), 0)::text as production
         from users u left join treatments t on t.dentist_id = u.id and t.status = 'completed'
              and t.performed_at >= $1 and t.performed_at < $2
        where u.role in ('dentist', 'owner')
        group by u.id order by sum(t.price - t.discount) desc nulls last`, [range.start, range.end])).rows;
    const { rows: [pay] } = await db.query(
      `select coalesce(sum(amount), 0)::text as collected from payments
        where voided_at is null and received_at >= $1 and received_at < $2`, [range.start, range.end]);
    const { rows: [appt] } = await db.query(
      `select count(*) filter (where status = 'completed')::int as completed,
              count(*) filter (where status = 'no_show')::int as no_show,
              count(*) filter (where status = 'cancelled')::int as cancelled,
              count(*)::int as total
         from appointments where starts_at >= $1 and starts_at < $2`, [range.start, range.end]);
    const { rows: [patients] } = await db.query(
      'select count(*)::int as new_patients from patients where created_at >= $1 and created_at < $2',
      [range.start, range.end]);
    // Same definition as /reports/outstanding: what patients owe right now,
    // counting payments taken on account; patients in credit count as zero.
    const { rows: [outstanding] } = await db.query(
      `select coalesce(sum(greatest(balance, 0)), 0) as total from (${PATIENT_BALANCES}) b`);
    return {
      ...q, currency: range.currency, byDentist, collected: pay.collected, appointments: appt,
      newPatients: patients.new_patients, outstanding: fils(Number(outstanding.total)),
    };
  });
  res.json(data);
});

billingRouter.get('/reports/outstanding', requireRole('owner', 'receptionist'), async (req, res) => {
  const rows = await req.tx(async (db) => (await db.query(
    `select * from (${PATIENT_BALANCES}) x where balance > 0 order by balance desc limit 500`)).rows);
  res.json(rows.map((r) => ({ ...r, balance: Number(r.balance).toFixed(3) })));
});
