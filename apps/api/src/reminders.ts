import { withTenant, withoutTenant, type Db } from './db.js';
import { DEFAULT_TEMPLATES, fillTemplate } from './lib/defaults.js';
import { getSms, normalizePhone } from './lib/sms.js';

interface Clinic {
  id: string;
  name: string;
  phone: string | null;
  timezone: string;
  locale: 'ar' | 'en';
  reminders_enabled: boolean;
  reminder_hours_before: number;
  recall_enabled: boolean;
  recall_months: number;
  reminder_template: string | null;
  recall_template: string | null;
  last_recall_run_on: string | null;
  today: string;
}

export interface RunStats {
  clinics: number;
  reminders: number;
  recalls: number;
  failed: number;
  skipped: number;
}

function formatDate(d: Date, c: Clinic) {
  const locale = c.locale === 'ar' ? 'ar-JO' : 'en-GB';
  return {
    date: new Intl.DateTimeFormat(locale, { timeZone: c.timezone, weekday: 'long', day: 'numeric', month: 'long' }).format(d),
    time: new Intl.DateTimeFormat(locale, { timeZone: c.timezone, hour: 'numeric', minute: '2-digit' }).format(d),
  };
}

async function deliver(db: Db, messageId: string, to: string, body: string, stats: RunStats) {
  const result = await getSms().send(to, body).catch((e: Error) => ({ ok: false, error: e.message, ref: undefined }));
  if (result.ok) {
    await db.query(`update messages set status = 'sent', sent_at = now(), provider_ref = $2 where id = $1`, [messageId, result.ref ?? null]);
  } else {
    stats.failed++;
    await db.query(`update messages set status = 'failed', error = $2 where id = $1`, [messageId, (result.error ?? '').slice(0, 500)]);
  }
  return result.ok;
}

async function runAppointmentReminders(db: Db, c: Clinic, stats: RunStats) {
  const { rows } = await db.query(
    `select a.id, a.starts_at, p.id as patient_id, p.first_name, p.phone, p.sms_opt_out
       from appointments a join patients p on p.id = a.patient_id
      where a.status in ('booked', 'confirmed')
        and a.reminder_sent_at is null
        and a.starts_at > now()
        and a.starts_at <= now() + make_interval(hours => $1)
        and not exists (select 1 from messages m where m.appointment_id = a.id and m.kind = 'appointment_reminder')
      order by a.starts_at limit 200`,
    [c.reminder_hours_before],
  );
  const template = c.reminder_template || DEFAULT_TEMPLATES.reminder[c.locale];
  for (const a of rows) {
    const phone = normalizePhone(a.phone);
    const { date, time } = formatDate(new Date(a.starts_at), c);
    const body = fillTemplate(template, { name: a.first_name, clinic: c.name, date, time, phone: c.phone ?? '' });
    const skip = a.sms_opt_out ? 'patient opted out' : !phone ? 'no valid phone number' : null;
    const { rows: [msg] } = await db.query(
      `insert into messages (clinic_id, patient_id, appointment_id, kind, to_phone, body, status, error)
       values (app_clinic_id(), $1, $2, 'appointment_reminder', $3, $4, $5, $6)
       on conflict do nothing returning id`,
      [a.patient_id, a.id, phone ?? a.phone ?? '', body, skip ? 'skipped' : 'queued', skip],
    );
    if (!msg) continue;
    if (skip) {
      stats.skipped++;
    } else if (await deliver(db, msg.id, phone!, body, stats)) {
      stats.reminders++;
    }
    await db.query('update appointments set reminder_sent_at = now() where id = $1', [a.id]);
  }
}

async function runRecalls(db: Db, c: Clinic, stats: RunStats) {
  if (c.last_recall_run_on === c.today) return;
  const { rows } = await db.query(
    `select p.id, p.first_name, p.phone from patients p
      where p.archived_at is null and not p.sms_opt_out and p.phone is not null
        and p.last_visit_at < now() - make_interval(months => $1)
        and not exists (select 1 from appointments a where a.patient_id = p.id and a.starts_at > now()
                          and a.status in ('booked', 'confirmed'))
        and not exists (select 1 from messages m where m.patient_id = p.id and m.kind = 'recall'
                          and m.created_at > now() - make_interval(months => $1))
      order by p.last_visit_at limit 100`,
    [c.recall_months],
  );
  const template = c.recall_template || DEFAULT_TEMPLATES.recall[c.locale];
  for (const p of rows) {
    const phone = normalizePhone(p.phone);
    if (!phone) continue;
    const body = fillTemplate(template, { name: p.first_name, clinic: c.name, phone: c.phone ?? '' });
    const { rows: [msg] } = await db.query(
      `insert into messages (clinic_id, patient_id, kind, to_phone, body) values (app_clinic_id(), $1, 'recall', $2, $3) returning id`,
      [p.id, phone, body],
    );
    if (await deliver(db, msg.id, phone, body, stats)) stats.recalls++;
  }
  await db.query('update clinics set last_recall_run_on = $1 where id = app_clinic_id()', [c.today]);
}

/** One pass over every active clinic. Safe to run repeatedly or from several workers. */
export async function runReminders(): Promise<RunStats> {
  const stats: RunStats = { clinics: 0, reminders: 0, recalls: 0, failed: 0, skipped: 0 };
  const clinicIds = await withoutTenant(async (db) => (await db.query('select id from worker_list_clinics()')).rows);
  for (const { id } of clinicIds) {
    stats.clinics++;
    try {
      await withTenant(id, null, async (db) => {
        // Serialise per clinic so two workers never send the same batch.
        const { rows: [lock] } = await db.query('select pg_try_advisory_xact_lock(hashtext($1)) as ok', [id]);
        if (!lock.ok) return;
        const { rows: [c] } = await db.query<Clinic>(
          `select *, to_char(now() at time zone timezone, 'YYYY-MM-DD') as today from clinics`);
        if (c.reminders_enabled) await runAppointmentReminders(db, c, stats);
        // Recalls go out once a day, during working hours in the clinic's timezone.
        const hour = Number(new Intl.DateTimeFormat('en', { timeZone: c.timezone, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
        if (c.recall_enabled && hour >= 10 && hour < 18) await runRecalls(db, c, stats);
      });
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', msg: 'reminder run failed', clinic: id, error: (err as Error).message }));
    }
  }
  return stats;
}
