import { describe, expect, it } from 'vitest';
import { addPatient, addStaff, inHours, signupClinic } from './helpers.js';

describe('appointments', () => {
  it('blocks double booking the same dentist and frees the slot when cancelled', async () => {
    const { c, ownerId } = await signupClinic();
    const p1 = await addPatient(c);
    const p2 = await addPatient(c, { firstName: 'Omar' });
    const start = inHours(30);

    const first = await c.post('/api/appointments', { patientId: p1, dentistId: ownerId, startsAt: start, durationMinutes: 60 }).expect(201);
    const overlap = await c.post('/api/appointments', {
      patientId: p2, dentistId: ownerId, startsAt: new Date(new Date(start).getTime() + 30 * 60_000).toISOString(), durationMinutes: 30,
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.code).toBe('APPOINTMENT_OVERLAP');

    // Back-to-back is fine.
    await c.post('/api/appointments', {
      patientId: p2, dentistId: ownerId, startsAt: new Date(new Date(start).getTime() + 60 * 60_000).toISOString(), durationMinutes: 30,
    }).expect(201);

    // Another dentist can take the same time.
    const dentist = await addStaff(c, 'dentist');
    await c.post('/api/appointments', { patientId: p2, dentistId: dentist.id, startsAt: start, durationMinutes: 30 }).expect(201);

    await c.post(`/api/appointments/${first.body.id}/status`, { status: 'cancelled' }).expect(200);
    await c.post('/api/appointments', { patientId: p2, dentistId: ownerId, startsAt: start, durationMinutes: 30 }).expect(201);
    // Re-opening the cancelled one now clashes.
    const reopen = await c.post(`/api/appointments/${first.body.id}/status`, { status: 'booked' });
    expect(reopen.status).toBe(409);
  });

  it('follows the status workflow and records the last visit', async () => {
    const { c, ownerId } = await signupClinic();
    const p = await addPatient(c);
    const appt = await c.post('/api/appointments', { patientId: p, dentistId: ownerId, startsAt: inHours(2), durationMinutes: 30 }).expect(201);
    const id = appt.body.id;

    const bad = await c.post(`/api/appointments/${id}/status`, { status: 'completed' });
    expect(bad.status).toBe(409);
    for (const s of ['arrived', 'in_chair', 'completed']) {
      await c.post(`/api/appointments/${id}/status`, { status: s }).expect(200);
    }
    const patient = await c.get(`/api/patients/${p}`).expect(200);
    expect(patient.body.last_visit_at).not.toBeNull();
  });

  it('lists appointments in a range and on the today dashboard', async () => {
    const { c, ownerId } = await signupClinic();
    const p = await addPatient(c, { allergies: ['Penicillin'] });
    await c.post('/api/appointments', { patientId: p, dentistId: ownerId, startsAt: inHours(1), durationMinutes: 30, reason: 'Check-up' }).expect(201);
    const list = await c.get(`/api/appointments?from=${encodeURIComponent(inHours(-1))}&to=${encodeURIComponent(inHours(3))}`).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].has_alerts).toBe(true);
    expect(list.body[0].dentist_name).toBe('Dr Owner');
    const today = await c.get('/api/dashboard/today').expect(200);
    expect(today.body).toHaveProperty('collected');
  });

  it('rejects non-dentist staff as the treating dentist', async () => {
    const { c } = await signupClinic();
    const rec = await addStaff(c, 'receptionist');
    const p = await addPatient(c);
    const res = await c.post('/api/appointments', { patientId: p, dentistId: rec.id, startsAt: inHours(5), durationMinutes: 30 });
    expect(res.body.error.code).toBe('INVALID_DENTIST');
  });
});
