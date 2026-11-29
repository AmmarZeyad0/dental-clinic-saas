import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runReminders } from '../src/reminders.js';
import { setSms, normalizePhone, type SmsSender } from '../src/lib/sms.js';
import { addPatient, inHours, signupClinic } from './helpers.js';

const sent: { to: string; body: string }[] = [];
const fake: SmsSender = { send: async (to, body) => { sent.push({ to, body }); return { ok: true, ref: 'test' }; } };

describe('reminders', () => {
  let admin: pg.Client;
  beforeAll(async () => {
    setSms(fake);
    admin = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await admin.connect();
  });
  afterAll(() => admin.end());

  it('normalises Jordanian phone numbers', () => {
    expect(normalizePhone('079 123 4567')).toBe('+962791234567');
    expect(normalizePhone('00962781234567')).toBe('+962781234567');
    expect(normalizePhone('12')).toBeNull();
  });

  it('sends one reminder per upcoming appointment and skips opted-out patients', async () => {
    const { c, ownerId, clinicId } = await signupClinic('Reminder Clinic');
    await c.patch('/api/settings/clinic', { phone: '065000000', recallEnabled: false }).expect(200);
    const p1 = await addPatient(c, { firstName: 'Yousef', phone: '0791111111' });
    const p2 = await addPatient(c, { firstName: 'Optout', phone: '0792222222', smsOptOut: true });
    const p3 = await addPatient(c, { firstName: 'Later', phone: '0793333333' });
    await c.post('/api/appointments', { patientId: p1, dentistId: ownerId, startsAt: inHours(3), durationMinutes: 30 }).expect(201);
    await c.post('/api/appointments', { patientId: p2, dentistId: ownerId, startsAt: inHours(4), durationMinutes: 30 }).expect(201);
    await c.post('/api/appointments', { patientId: p3, dentistId: ownerId, startsAt: inHours(72), durationMinutes: 30 }).expect(201);

    sent.length = 0;
    await runReminders();
    const mine = sent.filter((m) => m.body.includes('Reminder Clinic'));
    expect(mine).toHaveLength(1);
    expect(mine[0].to).toBe('+962791111111');
    expect(mine[0].body).toContain('Yousef');

    // Running again sends nothing new.
    sent.length = 0;
    await runReminders();
    expect(sent.filter((m) => m.body.includes('Reminder Clinic'))).toHaveLength(0);

    const { rows } = await admin.query(
      'select status, count(*)::int as n from messages where clinic_id = $1 group by status order by status', [clinicId]);
    expect(rows).toEqual([{ status: 'sent', n: 1 }, { status: 'skipped', n: 1 }]);
  });

  it('sends recall messages to patients overdue for a check-up', async () => {
    const { c, clinicId } = await signupClinic('Recall Clinic');
    await c.patch('/api/settings/clinic', { remindersEnabled: false }).expect(200);
    const p = await addPatient(c, { firstName: 'Overdue', phone: '0794444444' });
    await addPatient(c, { firstName: 'Recent', phone: '0795555555' });
    await admin.query(`update patients set last_visit_at = now() - interval '7 months' where id = $1`, [p]);
    await admin.query(`update patients set last_visit_at = now() - interval '1 month' where clinic_id = $1 and id <> $2`, [clinicId, p]);
    // Force the clinic into working hours for the test.
    await admin.query(`update clinics set timezone = $2 where id = $1`, [clinicId, zoneAtHour(12)]);

    sent.length = 0;
    await runReminders();
    const mine = sent.filter((m) => m.body.includes('Recall Clinic'));
    expect(mine).toHaveLength(1);
    expect(mine[0].body).toContain('Overdue');

    sent.length = 0;
    await runReminders();
    expect(sent.filter((m) => m.body.includes('Recall Clinic'))).toHaveLength(0);
  });
});

/** Finds an IANA zone where the local hour is currently near `hour`. */
function zoneAtHour(hour: number): string {
  const zones = ['Pacific/Kiritimati', 'Pacific/Auckland', 'Asia/Tokyo', 'Asia/Shanghai', 'Asia/Kolkata', 'Asia/Dubai',
    'Asia/Amman', 'Europe/Paris', 'Europe/London', 'Atlantic/Azores', 'America/Sao_Paulo', 'America/New_York',
    'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'Pacific/Pago_Pago'];
  for (const z of zones) {
    const h = Number(new Intl.DateTimeFormat('en', { timeZone: z, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    if (h >= hour - 1 && h <= hour + 2) return z;
  }
  throw new Error('no zone found');
}
