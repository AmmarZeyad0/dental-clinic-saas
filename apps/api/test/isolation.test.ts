import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { addPatient, addStaff, inHours, signupClinic } from './helpers.js';

describe('tenant isolation', () => {
  it('clinic B cannot see or touch clinic A data through the API', async () => {
    const a = await signupClinic('Clinic A');
    const b = await signupClinic('Clinic B');
    const patientA = await addPatient(a.c, { firstName: 'Secret', lastName: 'Patient' });

    await b.c.get(`/api/patients/${patientA}`).expect(404);
    const list = await b.c.get('/api/patients?q=Secret').expect(200);
    expect(list.body).toHaveLength(0);
    await b.c.patch(`/api/patients/${patientA}`, { firstName: 'Hacked' }).expect(404);
    await b.c.get(`/api/patients/${patientA}/chart`).expect(404);

    // Referencing A's patient from B fails at the database (composite foreign key + RLS).
    const res = await b.c.post('/api/appointments', {
      patientId: patientA, dentistId: b.ownerId, startsAt: inHours(48), durationMinutes: 30,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_REFERENCE');

    // B cannot book with A's dentist either.
    const patientB = await addPatient(b.c);
    const res2 = await b.c.post('/api/appointments', {
      patientId: patientB, dentistId: a.ownerId, startsAt: inHours(48), durationMinutes: 30,
    });
    expect(res2.status).toBe(400);

    const staffB = await b.c.get('/api/settings/staff').expect(200);
    expect(staffB.body.map((s: { id: string }) => s.id)).not.toContain(a.ownerId);
  });

  it('row-level security hides other clinics even when a query has no WHERE clause', async () => {
    const a = await signupClinic('RLS A');
    const b = await signupClinic('RLS B');
    await addPatient(a.c);
    await addPatient(b.c);
    await addPatient(b.c);

    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      // No tenant context: the app role sees nothing at all.
      expect((await db.query('select * from patients')).rows).toHaveLength(0);
      expect((await db.query('select * from users')).rows).toHaveLength(0);

      await db.query('begin');
      await db.query("select set_config('app.clinic_id', $1, true)", [b.clinicId]);
      const rows = (await db.query('select clinic_id from patients')).rows;
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.clinic_id === b.clinicId)).toBe(true);

      // Writing a row for another clinic is rejected by the policy's WITH CHECK.
      await expect(
        db.query(`insert into procedures (clinic_id, name_en, name_ar) values ($1, 'x', 'x')`, [a.clinicId]),
      ).rejects.toThrow(/row-level security/);
      await db.query('rollback');

      // The audit log is append-only for the app role.
      await db.query('begin');
      await db.query("select set_config('app.clinic_id', $1, true)", [b.clinicId]);
      await expect(db.query('delete from audit_log')).rejects.toThrow(/permission denied/);
      await db.query('rollback');
    } finally {
      await db.end();
    }
  });
});

describe('role permissions', () => {
  it('receptionists cannot read clinical notes or manage staff; dentists cannot take payments', async () => {
    const { c: owner } = await signupClinic();
    const rec = await addStaff(owner, 'receptionist');
    const dentist = await addStaff(owner, 'dentist');
    const patient = await addPatient(owner);

    await dentist.c.post(`/api/patients/${patient}/notes`, { body: 'Sensitive clinical note' }).expect(201);
    await rec.c.get(`/api/patients/${patient}/notes`).expect(403);
    await dentist.c.get(`/api/patients/${patient}/notes`).expect(200);
    await rec.c.post('/api/settings/staff', {
      email: 'x@y.co', fullName: 'X', role: 'owner', tempPassword: 'temporary-pass-1',
    }).expect(403);
    await dentist.c.post('/api/payments', { patientId: patient, amount: 10, method: 'cash' }).expect(403);
    await rec.c.post('/api/payments', { patientId: patient, amount: 10, method: 'cash' }).expect(201);

    // Every patient view lands in the audit log.
    await rec.c.get(`/api/patients/${patient}`).expect(200);
    const log = await owner.get('/api/settings/audit-log').expect(200);
    expect(log.body.some((e: { action: string }) => e.action === 'patient.view')).toBe(true);
    expect(log.body.some((e: { action: string }) => e.action === 'notes.view')).toBe(true);
  });
});
