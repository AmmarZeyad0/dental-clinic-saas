import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runReminders } from '../src/reminders.js';
import { setSms, type SmsSender } from '../src/lib/sms.js';
import { addPatient, inHours, signupClinic } from './helpers.js';

const sent: { to: string; body: string }[] = [];
const fake: SmsSender = { send: async (to, body) => { sent.push({ to, body }); return { ok: true, ref: 'test' }; } };

describe('appointment edits', () => {
  beforeAll(() => setSms(fake));
  afterAll(() => { sent.length = 0; });

  it('does not resend the reminder when only notes change (the form always sends the time)', async () => {
    const { c, ownerId } = await signupClinic('Edit Clinic');
    await c.patch('/api/settings/clinic', { recallEnabled: false }).expect(200);
    const p = await addPatient(c, { firstName: 'Noor', phone: '0796666666' });
    const startsAt = inHours(3);
    const { body: { id } } = await c.post('/api/appointments', { patientId: p, dentistId: ownerId, startsAt, durationMinutes: 30 }).expect(201);

    sent.length = 0;
    await runReminders();
    expect(sent.filter((m) => m.body.includes('Edit Clinic'))).toHaveLength(1);

    // Same time and duration, new notes: exactly what the appointment form sends.
    await c.patch(`/api/appointments/${id}`, { dentistId: ownerId, startsAt, durationMinutes: 30, notes: 'Bring x-ray' }).expect(200);
    const appt = await c.get(`/api/appointments/${id}`).expect(200);
    expect(appt.body.notes).toBe('Bring x-ray');
    expect(appt.body.reminder_sent_at).not.toBeNull();

    sent.length = 0;
    await runReminders();
    expect(sent.filter((m) => m.body.includes('Edit Clinic'))).toHaveLength(0);

    // A real move does reset the reminder.
    await c.patch(`/api/appointments/${id}`, { dentistId: ownerId, startsAt: inHours(4), durationMinutes: 30 }).expect(200);
    sent.length = 0;
    await runReminders();
    expect(sent.filter((m) => m.body.includes('Edit Clinic'))).toHaveLength(1);
  });

  it('lets reception edit notes on a finished appointment but not move it', async () => {
    const { c, ownerId } = await signupClinic();
    const p = await addPatient(c);
    const startsAt = inHours(1);
    const { body: { id } } = await c.post('/api/appointments', { patientId: p, dentistId: ownerId, startsAt, durationMinutes: 30 }).expect(201);
    for (const s of ['arrived', 'in_chair', 'completed']) await c.post(`/api/appointments/${id}/status`, { status: s }).expect(200);

    await c.patch(`/api/appointments/${id}`, { dentistId: ownerId, startsAt, durationMinutes: 30, notes: 'Paid in cash' }).expect(200);
    const moved = await c.patch(`/api/appointments/${id}`, { dentistId: ownerId, startsAt: inHours(5), durationMinutes: 30 });
    expect(moved.status).toBe(409);
    expect(moved.body.error.code).toBe('APPOINTMENT_CLOSED');
  });
});

describe('money owed', () => {
  it('reports the same outstanding total on the summary and the outstanding list', async () => {
    const { c } = await signupClinic();
    const a = await addPatient(c, { firstName: 'Owes' });
    const b = await addPatient(c, { firstName: 'Credit' });
    // Patient A: 100 invoiced, 30 paid on account (not against the invoice) -> owes 70.
    const invA = await c.post('/api/invoices', { patientId: a, extraItems: [{ description: 'Filling', unitPrice: 100 }] }).expect(201);
    await c.post('/api/payments', { patientId: a, amount: 30, method: 'cash' }).expect(201);
    // Patient B: 50 invoiced, 50 paid against it, plus 20 prepaid -> in credit, owes nothing.
    const invB = await c.post('/api/invoices', { patientId: b, extraItems: [{ description: 'Cleaning', unitPrice: 50 }] }).expect(201);
    await c.post('/api/payments', { patientId: b, invoiceId: invB.body.id, amount: 50, method: 'card' }).expect(201);
    await c.post('/api/payments', { patientId: b, amount: 20, method: 'cash' }).expect(201);
    expect(invA.status).toBe(201);

    const list = await c.get('/api/reports/outstanding').expect(200);
    const listTotal = list.body.reduce((s: number, r: { balance: string }) => s + Number(r.balance), 0);
    expect(listTotal).toBe(70);

    const today = new Date().toISOString().slice(0, 10);
    const summary = await c.get(`/api/reports/summary?from=${today}&to=${today}`).expect(200);
    expect(Number(summary.body.outstanding)).toBe(70);
  });
});

describe('patient search', () => {
  it('treats % and _ as plain characters', async () => {
    const { c } = await signupClinic();
    await addPatient(c, { firstName: 'Sami' });
    await addPatient(c, { firstName: 'Rana' });
    const res = await c.get(`/api/patients?q=${encodeURIComponent('%')}`).expect(200);
    expect(res.body).toHaveLength(0);
  });
});

describe('duplicate patients', () => {
  it('warns when the phone already belongs to a patient, and allows it once confirmed', async () => {
    const { c } = await signupClinic();
    const first = await addPatient(c, { firstName: 'Ahmad', lastName: 'Saleh', phone: '0797777777' });

    // Same number typed differently.
    const dup = await c.post('/api/patients', { firstName: 'Ahmed', lastName: 'Saleh', phone: '+962 79 777 7777', consent: true });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_PHONE');
    expect(dup.body.error.details).toEqual([expect.objectContaining({ id: first, first_name: 'Ahmad', file_no: expect.any(Number) })]);

    // A sibling sharing the parent's phone is legitimate.
    await c.post('/api/patients', { firstName: 'Sara', lastName: 'Saleh', phone: '0797777777', consent: true, confirmDuplicate: true }).expect(201);
    // Different number is fine.
    await c.post('/api/patients', { firstName: 'Other', lastName: 'Person', phone: '0798888888', consent: true }).expect(201);
  });

  it('never matches patients of another clinic', async () => {
    const a = await signupClinic();
    const b = await signupClinic();
    await addPatient(a.c, { phone: '0799999990' });
    await b.c.post('/api/patients', { firstName: 'X', lastName: 'Y', phone: '0799999990', consent: true }).expect(201);
  });
});

describe('front-desk WhatsApp wording', () => {
  it('gives the app the same reminder wording the SMS worker uses, custom or default', async () => {
    const { c } = await signupClinic();
    const me = await c.get('/api/auth/me').expect(200);
    expect(me.body.clinic.reminder_template).toContain('{name}');
    await c.patch('/api/settings/clinic', { reminderTemplate: 'See you {date}, {name}!' }).expect(200);
    const after = await c.get('/api/auth/me').expect(200);
    expect(after.body.clinic.reminder_template).toBe('See you {date}, {name}!');
  });
});
