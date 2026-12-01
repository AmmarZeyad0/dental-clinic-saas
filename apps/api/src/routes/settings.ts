import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { AppError, notFound } from '../lib/errors.js';
import { idParam, money, optionalText } from '../lib/http.js';
import { hashPassword, passwordRules } from '../lib/password.js';
import { requireRole } from '../middleware/auth.js';
import { config } from '../config.js';
import { encryptSecret } from '../lib/crypto.js';
import { isLiveUrl, sendingAllowed, setupProblems } from '../einvoicing.js';

export const settingsRouter = Router();

// ------------------------------------------------------------------ clinic
const time = z.string().regex(/^\d{2}:\d{2}$/);
const clinicSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    phone: optionalText(30),
    address: optionalText(300),
    timezone: z.string().max(60),
    currency: z.string().length(3),
    locale: z.enum(['ar', 'en']),
    dayStart: time,
    dayEnd: time,
    workingDays: z.array(z.number().int().min(0).max(6)).max(7),
    remindersEnabled: z.boolean(),
    reminderHoursBefore: z.number().int().min(1).max(72),
    recallEnabled: z.boolean(),
    recallMonths: z.number().int().min(1).max(24),
    reminderTemplate: optionalText(500),
    recallTemplate: optionalText(500),
  })
  .partial();

const clinicColumns: Record<string, string> = {
  name: 'name', phone: 'phone', address: 'address', timezone: 'timezone', currency: 'currency',
  locale: 'locale', dayStart: 'day_start', dayEnd: 'day_end', workingDays: 'working_days',
  remindersEnabled: 'reminders_enabled', reminderHoursBefore: 'reminder_hours_before',
  recallEnabled: 'recall_enabled', recallMonths: 'recall_months',
  reminderTemplate: 'reminder_template', recallTemplate: 'recall_template',
};

settingsRouter.get('/clinic', async (req, res) => {
  const clinic = await req.tx(async (db) => (await db.query(
    `select id, name, phone, address, timezone, currency, locale,
            to_char(day_start, 'HH24:MI') as day_start, to_char(day_end, 'HH24:MI') as day_end, working_days,
            plan, subscription_status, trial_ends_at, reminders_enabled, reminder_hours_before,
            recall_enabled, recall_months, reminder_template, recall_template
       from clinics`)).rows[0]);
  res.json(clinic);
});

settingsRouter.patch('/clinic', requireRole('owner'), async (req, res) => {
  const body = clinicSchema.parse(req.body);
  if (body.timezone) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: body.timezone });
    } catch {
      throw new AppError(400, 'INVALID_TIMEZONE', 'Unknown timezone');
    }
  }
  const entries = Object.entries(body).filter(([, v]) => v !== undefined);
  if (entries.length) {
    const sets = entries.map(([k], i) => `${clinicColumns[k]} = $${i + 1}`).join(', ');
    await req.tx(async (db) => {
      await db.query(`update clinics set ${sets} where id = app_clinic_id()`, entries.map(([, v]) => v));
      await audit(db, req, 'clinic.update', 'clinic', req.auth.clinicId, { fields: entries.map(([k]) => k) });
    });
  }
  res.json({ ok: true });
});

// ------------------------------------------------------------------- staff
const roleEnum = z.enum(['owner', 'dentist', 'receptionist', 'assistant']);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

settingsRouter.get('/staff', async (req, res) => {
  const rows = await req.tx(async (db) => (await db.query(
    `select id, email, full_name, phone, role, color, active, mfa_enabled, created_at
       from users order by active desc, role, full_name`)).rows);
  res.json(rows);
});

settingsRouter.post('/staff', requireRole('owner'), async (req, res) => {
  const body = z.object({
    email: z.string().trim().toLowerCase().email(),
    fullName: z.string().trim().min(2).max(120),
    phone: optionalText(30),
    role: roleEnum,
    color: color.optional(),
    tempPassword: z.string().min(passwordRules.min, passwordRules.message).max(200),
  }).parse(req.body);
  const hash = await hashPassword(body.tempPassword);
  const row = await req.tx(async (db) => {
    const { rows } = await db.query(
      `insert into users (clinic_id, email, full_name, phone, role, color, password_hash, must_change_password)
       values (app_clinic_id(), $1, $2, $3, $4, coalesce($5, '#2563eb'), $6, true)
       returning id, email, full_name, role, color`,
      [body.email, body.fullName, body.phone ?? null, body.role, body.color ?? null, hash],
    );
    await audit(db, req, 'staff.create', 'user', rows[0].id, { role: body.role });
    return rows[0];
  });
  res.status(201).json(row);
});

settingsRouter.patch('/staff/:id', requireRole('owner'), async (req, res) => {
  const id = idParam(req);
  const body = z.object({
    fullName: z.string().trim().min(2).max(120).optional(),
    phone: optionalText(30),
    role: roleEnum.optional(),
    color: color.optional(),
    active: z.boolean().optional(),
  }).parse(req.body);
  if (id === req.auth.userId && (body.active === false || (body.role && body.role !== 'owner'))) {
    throw new AppError(400, 'CANNOT_DEMOTE_SELF', 'You cannot deactivate or demote your own account');
  }
  await req.tx(async (db) => {
    const { rowCount } = await db.query(
      `update users set full_name = coalesce($2, full_name), phone = coalesce($3, phone),
              role = coalesce($4, role), color = coalesce($5, color), active = coalesce($6, active)
        where id = $1`,
      [id, body.fullName ?? null, body.phone ?? null, body.role ?? null, body.color ?? null, body.active ?? null],
    );
    if (!rowCount) throw notFound('Staff member');
    if (body.active === false) await db.query('delete from sessions where user_id = $1', [id]);
    await audit(db, req, 'staff.update', 'user', id, { fields: Object.keys(body) });
  });
  res.json({ ok: true });
});

settingsRouter.post('/staff/:id/reset-password', requireRole('owner'), async (req, res) => {
  const id = idParam(req);
  const { tempPassword } = z.object({
    tempPassword: z.string().min(passwordRules.min, passwordRules.message).max(200),
  }).parse(req.body);
  const hash = await hashPassword(tempPassword);
  await req.tx(async (db) => {
    const { rowCount } = await db.query(
      `update users set password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = null,
              mfa_enabled = false, mfa_secret = null
        where id = $1`,
      [id, hash],
    );
    if (!rowCount) throw notFound('Staff member');
    await db.query('delete from sessions where user_id = $1', [id]);
    await audit(db, req, 'staff.reset_password', 'user', id);
  });
  res.json({ ok: true });
});

// -------------------------------------------------------------- procedures
settingsRouter.get('/procedures', async (req, res) => {
  const all = req.query.all === 'true';
  const rows = await req.tx(async (db) => (await db.query(
    `select id, code, name_en, name_ar, default_price, active, tax_category, tax_rate from procedures
      where ($1 or active) order by name_en`, [all])).rows);
  res.json(rows);
});

const TAX_RATES = [1, 2, 3, 4, 5, 7, 8, 10, 16];
const procedureFields = {
  code: optionalText(20),
  nameEn: z.string().trim().min(1).max(120),
  nameAr: z.string().trim().min(1).max(120),
  defaultPrice: money,
  active: z.boolean(),
  // Only matters for clinics registered for sales tax (JoFotara general-sales track).
  taxCategory: z.enum(['S', 'Z', 'O']),
  taxRate: z.number(),
};
const taxOk = (b: { taxCategory?: string; taxRate?: number }) =>
  b.taxCategory === undefined && b.taxRate === undefined ? true
    : b.taxCategory === 'S' ? TAX_RATES.includes(b.taxRate ?? -1) : (b.taxRate ?? 0) === 0;
const taxMsg = { message: 'Tax rate does not match the category', path: ['taxRate'] };
const procedureSchema = z.object({
  ...procedureFields,
  active: procedureFields.active.default(true),
  taxCategory: procedureFields.taxCategory.default('Z'),
  taxRate: procedureFields.taxRate.default(0),
}).refine(taxOk, taxMsg);
const procedurePatch = z.object(procedureFields).partial().refine(taxOk, taxMsg);

settingsRouter.post('/procedures', requireRole('owner'), async (req, res) => {
  const b = procedureSchema.parse(req.body);
  const row = await req.tx(async (db) => {
    const { rows } = await db.query(
      `insert into procedures (clinic_id, code, name_en, name_ar, default_price, active, tax_category, tax_rate)
       values (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7) returning *`,
      [b.code ?? null, b.nameEn, b.nameAr, b.defaultPrice, b.active, b.taxCategory, b.taxRate],
    );
    await audit(db, req, 'procedure.create', 'procedure', rows[0].id);
    return rows[0];
  });
  res.status(201).json(row);
});

settingsRouter.patch('/procedures/:id', requireRole('owner'), async (req, res) => {
  const id = idParam(req);
  const b = procedurePatch.parse(req.body);
  if ((b.taxCategory === undefined) !== (b.taxRate === undefined)) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Send the tax category and rate together');
  }
  await req.tx(async (db) => {
    const { rowCount } = await db.query(
      `update procedures set code = coalesce($2, code), name_en = coalesce($3, name_en),
              name_ar = coalesce($4, name_ar), default_price = coalesce($5, default_price),
              active = coalesce($6, active), tax_category = coalesce($7, tax_category), tax_rate = coalesce($8, tax_rate)
        where id = $1`,
      [id, b.code ?? null, b.nameEn ?? null, b.nameAr ?? null, b.defaultPrice ?? null, b.active ?? null,
       b.taxCategory ?? null, b.taxRate ?? null],
    );
    if (!rowCount) throw notFound('Procedure');
    await audit(db, req, 'procedure.update', 'procedure', id);
  });
  res.json({ ok: true });
});

// --------------------------------------------------------------- audit log
settingsRouter.get('/audit-log', requireRole('owner'), async (req, res) => {
  const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
  const rows = await req.tx(async (db) => (await db.query(
    `select a.id, a.action, a.entity, a.entity_id, a.details, a.ip, a.created_at, u.full_name as user_name
       from audit_log a left join users u on u.id = a.user_id
      order by a.created_at desc limit $1`, [limit])).rows);
  res.json(rows);
});

// ------------------------------------------------------------ e-invoicing
// JoFotara settings. Owner only: these are the clinic's tax identity and keys.
settingsRouter.get('/einvoicing', requireRole('owner'), async (req, res) => {
  const data = await req.tx(async (db) => {
    const { rows: [c] } = await db.query(
      `select jofotara_enabled, jofotara_track, jofotara_terms, jofotara_tax_number, jofotara_seller_name,
              jofotara_income_source, jofotara_client_id, jofotara_secret_enc, jofotara_next_icv from clinics`);
    const open = (await db.query(
      `select e.id, e.kind, e.doc_id, e.status, e.errors, e.attempts, e.last_attempt_at, i.id as invoice_id, i.number,
              p.first_name, p.last_name
         from einvoices e join invoices i on i.id = e.invoice_id join patients p on p.id = i.patient_id
        where e.status in ('pending', 'sending', 'rejected', 'unknown')
        order by e.created_at limit 100`)).rows;
    const { rows: [counts] } = await db.query(
      `select count(*) filter (where status = 'accepted')::int as accepted, count(*)::int as total from einvoices`);
    return { c, open, counts };
  });
  const { jofotara_secret_enc: secret, ...c } = data.c;
  res.json({
    enabled: c.jofotara_enabled, track: c.jofotara_track, terms: c.jofotara_terms,
    taxNumber: c.jofotara_tax_number, sellerName: c.jofotara_seller_name, incomeSource: c.jofotara_income_source,
    clientId: c.jofotara_client_id, hasSecret: !!secret, nextIcv: c.jofotara_next_icv,
    missing: setupProblems(data.c),
    // Tells the owner whether this server talks to the real JoFotara or a test double.
    live: isLiveUrl(config.jofotara.url), sendingAllowed: sendingAllowed(),
    open: data.open, counts: data.counts,
  });
});

settingsRouter.patch('/einvoicing', requireRole('owner'), async (req, res) => {
  const b = z.object({
    enabled: z.boolean(),
    track: z.enum(['income', 'sales']),
    terms: z.enum(['cash', 'receivable']),
    taxNumber: z.string().trim().regex(/^\d{8,12}$/, 'Tax number: 8 to 12 digits'),
    sellerName: z.string().trim().min(2).max(200),
    incomeSource: z.string().trim().regex(/^\d{1,20}$/, 'Income source sequence: digits'),
    clientId: z.string().trim().min(1).max(200),
    secretKey: z.string().trim().min(1).max(500),
  }).partial().parse(req.body);
  await req.tx(async (db) => {
    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (b.track !== undefined) {
      // Changing track after documents were sent would make returns disagree with their originals.
      const { rows: [n] } = await db.query('select count(*)::int as n from einvoices');
      const { rows: [cur] } = await db.query('select jofotara_track from clinics');
      if (n.n > 0 && cur.jofotara_track !== b.track) {
        throw new AppError(409, 'EINVOICE_TRACK_LOCKED', 'The tax track cannot change after e-invoices were sent');
      }
      set('jofotara_track', b.track);
    }
    if (b.terms !== undefined) set('jofotara_terms', b.terms);
    if (b.taxNumber !== undefined) set('jofotara_tax_number', b.taxNumber);
    if (b.sellerName !== undefined) set('jofotara_seller_name', b.sellerName);
    if (b.incomeSource !== undefined) set('jofotara_income_source', b.incomeSource);
    if (b.clientId !== undefined) set('jofotara_client_id', b.clientId);
    if (b.secretKey !== undefined) set('jofotara_secret_enc', encryptSecret(b.secretKey));
    if (sets.length) await db.query(`update clinics set ${sets.join(', ')} where id = app_clinic_id()`, vals);

    if (b.enabled !== undefined) {
      if (b.enabled) {
        const { rows: [c] } = await db.query(
          `select jofotara_tax_number, jofotara_seller_name, jofotara_income_source, jofotara_client_id, jofotara_secret_enc from clinics`);
        const missing = setupProblems(c);
        if (missing.length) throw new AppError(409, 'EINVOICE_SETUP_INCOMPLETE', 'Fill in every JoFotara field first', missing);
      }
      await db.query('update clinics set jofotara_enabled = $1 where id = app_clinic_id()', [b.enabled]);
    }
    // Field names only; never the values (the secret above all).
    await audit(db, req, 'einvoicing.update', 'clinic', req.auth.clinicId, { fields: Object.keys(b) });
  });
  res.json({ ok: true });
});
