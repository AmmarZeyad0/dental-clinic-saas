import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { AppError, notFound } from '../lib/errors.js';
import { idParam, money, optionalText } from '../lib/http.js';
import { hashPassword, passwordRules } from '../lib/password.js';
import { requireRole } from '../middleware/auth.js';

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
    `select id, code, name_en, name_ar, default_price, active from procedures
      where ($1 or active) order by name_en`, [all])).rows);
  res.json(rows);
});

const procedureSchema = z.object({
  code: optionalText(20),
  nameEn: z.string().trim().min(1).max(120),
  nameAr: z.string().trim().min(1).max(120),
  defaultPrice: money,
  active: z.boolean().default(true),
});

settingsRouter.post('/procedures', requireRole('owner'), async (req, res) => {
  const b = procedureSchema.parse(req.body);
  const row = await req.tx(async (db) => {
    const { rows } = await db.query(
      `insert into procedures (clinic_id, code, name_en, name_ar, default_price, active)
       values (app_clinic_id(), $1, $2, $3, $4, $5) returning *`,
      [b.code ?? null, b.nameEn, b.nameAr, b.defaultPrice, b.active],
    );
    await audit(db, req, 'procedure.create', 'procedure', rows[0].id);
    return rows[0];
  });
  res.status(201).json(row);
});

settingsRouter.patch('/procedures/:id', requireRole('owner'), async (req, res) => {
  const id = idParam(req);
  const b = procedureSchema.partial().parse(req.body);
  await req.tx(async (db) => {
    const { rowCount } = await db.query(
      `update procedures set code = coalesce($2, code), name_en = coalesce($3, name_en),
              name_ar = coalesce($4, name_ar), default_price = coalesce($5, default_price),
              active = coalesce($6, active)
        where id = $1`,
      [id, b.code ?? null, b.nameEn ?? null, b.nameAr ?? null, b.defaultPrice ?? null, b.active ?? null],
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
