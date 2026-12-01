import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { idParam, optionalText, uuid } from '../lib/http.js';
import { FRONT_DESK, requireRole } from '../middleware/auth.js';

export const appointmentsRouter = Router();
export const dashboardRouter = Router();

const STATUSES = ['booked', 'confirmed', 'arrived', 'in_chair', 'completed', 'no_show', 'cancelled'] as const;
type Status = (typeof STATUSES)[number];

const TRANSITIONS: Record<Status, Status[]> = {
  booked: ['confirmed', 'arrived', 'cancelled', 'no_show'],
  confirmed: ['booked', 'arrived', 'cancelled', 'no_show'],
  arrived: ['in_chair', 'completed', 'cancelled', 'booked'],
  in_chair: ['completed', 'arrived'],
  completed: ['in_chair'],
  no_show: ['booked'],
  cancelled: ['booked'],
};

const SELECT = `
  select a.id, a.patient_id, a.dentist_id, a.starts_at, a.ends_at, a.status, a.reason, a.notes,
         a.reminder_sent_at,
         p.first_name, p.last_name, p.phone, p.file_no,
         (cardinality(p.allergies) + cardinality(p.conditions) > 0 or p.alert_notes is not null) as has_alerts,
         u.full_name as dentist_name, u.color as dentist_color
    from appointments a
    join patients p on p.id = a.patient_id
    join users u on u.id = a.dentist_id`;

async function assertDentist(db: Db, dentistId: string) {
  const { rows } = await db.query(
    `select 1 from users where id = $1 and active and role in ('dentist', 'owner')`,
    [dentistId],
  );
  if (!rows[0]) throw badRequest('INVALID_DENTIST', 'Choose an active dentist');
}

const timesSchema = z
  .object({
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }).optional(),
    durationMinutes: z.number().int().min(5).max(480).optional(),
  })
  .transform((v) => {
    const start = new Date(v.startsAt);
    const end = v.endsAt ? new Date(v.endsAt) : new Date(start.getTime() + (v.durationMinutes ?? 30) * 60_000);
    if (end <= start) throw badRequest('INVALID_TIME', 'End time must be after start time');
    if (end.getTime() - start.getTime() > 8 * 3600_000) throw badRequest('INVALID_TIME', 'Appointment is too long');
    return { start: start.toISOString(), end: end.toISOString() };
  });

appointmentsRouter.get('/', async (req, res) => {
  const q = z.object({
    from: z.string().datetime({ offset: true }),
    to: z.string().datetime({ offset: true }),
    dentistId: uuid.optional(),
  }).parse(req.query);
  if (new Date(q.to).getTime() - new Date(q.from).getTime() > 42 * 86400_000) {
    throw badRequest('RANGE_TOO_LARGE', 'Ask for at most 6 weeks at a time');
  }
  const rows = await req.tx(async (db) => (await db.query(
    `${SELECT} where a.starts_at < $2 and a.ends_at > $1 and ($3::uuid is null or a.dentist_id = $3)
     order by a.starts_at`,
    [q.from, q.to, q.dentistId ?? null],
  )).rows);
  res.json(rows);
});

appointmentsRouter.get('/:id', async (req, res) => {
  const id = idParam(req);
  const row = await req.tx(async (db) => (await db.query(`${SELECT} where a.id = $1`, [id])).rows[0]);
  if (!row) throw notFound('Appointment');
  res.json(row);
});

appointmentsRouter.post('/', requireRole(...FRONT_DESK), async (req, res) => {
  const base = z.object({
    patientId: uuid,
    dentistId: uuid,
    reason: optionalText(200),
    notes: optionalText(1000),
  }).parse(req.body);
  const t = timesSchema.parse(req.body);
  const row = await req.tx(async (db) => {
    await assertDentist(db, base.dentistId);
    const { rows } = await db.query(
      `insert into appointments (clinic_id, patient_id, dentist_id, starts_at, ends_at, reason, notes, created_by)
       values (app_clinic_id(), $1, $2, $3, $4, $5, $6, app_user_id()) returning id`,
      [base.patientId, base.dentistId, t.start, t.end, base.reason ?? null, base.notes ?? null],
    );
    await audit(db, req, 'appointment.create', 'appointment', rows[0].id);
    return rows[0];
  });
  res.status(201).json(row);
});

appointmentsRouter.patch('/:id', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const body = z.object({
    dentistId: uuid.optional(),
    reason: optionalText(200),
    notes: optionalText(1000),
    startsAt: z.string().optional(),
  }).parse(req.body);
  const requested = body.startsAt ? timesSchema.parse(req.body) : null;
  await req.tx(async (db) => {
    const { rows } = await db.query(
      'select status, dentist_id, starts_at, ends_at from appointments where id = $1 for update', [id]);
    if (!rows[0]) throw notFound('Appointment');
    // The edit form always sends the time and dentist. Only treat them as a
    // change when they actually differ, so editing notes never resends the
    // reminder or trips the "closed appointment" rule.
    const times = requested
      && (new Date(rows[0].starts_at).getTime() !== new Date(requested.start).getTime()
        || new Date(rows[0].ends_at).getTime() !== new Date(requested.end).getTime())
      ? requested : null;
    const dentistChanged = !!body.dentistId && body.dentistId !== rows[0].dentist_id;
    if (['completed', 'cancelled', 'no_show'].includes(rows[0].status) && (times || dentistChanged)) {
      throw new AppError(409, 'APPOINTMENT_CLOSED', 'Reopen the appointment before moving it');
    }
    if (dentistChanged) await assertDentist(db, body.dentistId!);
    await db.query(
      `update appointments
          set dentist_id = coalesce($2, dentist_id),
              starts_at = coalesce($3, starts_at),
              ends_at = coalesce($4, ends_at),
              reason = case when $5 then $6 else reason end,
              notes = case when $7 then $8 else notes end,
              reminder_sent_at = case when $3 is not null then null else reminder_sent_at end,
              updated_at = now()
        where id = $1`,
      [id, dentistChanged ? body.dentistId : null, times?.start ?? null, times?.end ?? null,
       body.reason !== undefined, body.reason ?? null, body.notes !== undefined, body.notes ?? null],
    );
    if (times) {
      // Moved appointments get a fresh reminder.
      await db.query(`delete from messages where appointment_id = $1 and kind = 'appointment_reminder'`, [id]);
    }
    await audit(db, req, times ? 'appointment.reschedule' : 'appointment.update', 'appointment', id);
  });
  res.json({ ok: true });
});

appointmentsRouter.post('/:id/status', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const { status } = z.object({ status: z.enum(STATUSES) }).parse(req.body);
  await req.tx(async (db) => {
    const { rows } = await db.query(
      'select status, patient_id, starts_at from appointments where id = $1 for update',
      [id],
    );
    if (!rows[0]) throw notFound('Appointment');
    const from = rows[0].status as Status;
    if (from !== status && !TRANSITIONS[from].includes(status)) {
      throw new AppError(409, 'INVALID_STATUS_CHANGE', `Cannot change from ${from} to ${status}`);
    }
    await db.query('update appointments set status = $2, updated_at = now() where id = $1', [id, status]);
    if (status === 'completed') {
      await db.query(
        `update patients set last_visit_at = greatest(coalesce(last_visit_at, $2), $2) where id = $1`,
        [rows[0].patient_id, rows[0].starts_at],
      );
    }
    await audit(db, req, 'appointment.status', 'appointment', id, { from, to: status });
  });
  res.json({ ok: true });
});

// --------------------------------------------------------------- dashboard
dashboardRouter.get('/today', async (req, res) => {
  const data = await req.tx(async (db) => {
    const { rows: [day] } = await db.query(
      `select (date_trunc('day', now() at time zone timezone) at time zone timezone) as start,
              (date_trunc('day', now() at time zone timezone) at time zone timezone) + interval '1 day' as end,
              currency
         from clinics`,
    );
    const appointments = (await db.query(
      `${SELECT} where a.starts_at >= $1 and a.starts_at < $2 order by a.starts_at`,
      [day.start, day.end],
    )).rows;
    const { rows: [money] } = await db.query(
      `select coalesce(sum(amount), 0)::text as collected, count(*)::int as payments
         from payments where voided_at is null and received_at >= $1 and received_at < $2`,
      [day.start, day.end],
    );
    const counts: Record<string, number> = {};
    for (const a of appointments) counts[a.status] = (counts[a.status] ?? 0) + 1;
    return { date: day.start, currency: day.currency, appointments, counts, ...money };
  });
  res.json(data);
});
