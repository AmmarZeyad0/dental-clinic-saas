import { describe, expect, it } from 'vitest';
import { addPatient, addStaff, signupClinic } from './helpers.js';

describe('clinical records', () => {
  it('records the dental chart with FDI validation', async () => {
    const { c } = await signupClinic();
    const p = await addPatient(c);
    await c.post(`/api/patients/${p}/chart`, { tooth: 36, surfaces: 'mo', condition: 'caries' }).expect(201);
    await c.post(`/api/patients/${p}/chart`, { tooth: 19, condition: 'caries' }).expect(400);
    await c.post(`/api/patients/${p}/chart`, { tooth: 75, condition: 'missing' }).expect(201);
    const chart = await c.get(`/api/patients/${p}/chart`).expect(200);
    expect(chart.body.map((e: { tooth: number }) => e.tooth).sort()).toEqual([36, 75]);
    expect(chart.body.find((e: { tooth: number }) => e.tooth === 36).surfaces).toBe('MO');
  });

  it('creates a treatment plan and completes it item by item', async () => {
    const { c } = await signupClinic();
    const p = await addPatient(c);
    const plan = await c.post(`/api/patients/${p}/plans`, {
      title: 'Lower left molar',
      items: [
        { description: 'Root canal', tooth: 36, price: 120 },
        { description: 'Crown', tooth: 36, price: 180, discount: 30 },
      ],
    }).expect(201);
    const plans = await c.get(`/api/patients/${p}/plans`).expect(200);
    expect(plans.body[0].total).toBe('270.000');
    expect(plans.body[0].items).toHaveLength(2);

    await c.post(`/api/plans/${plan.body.id}/status`, { status: 'accepted' }).expect(200);
    for (const item of plans.body[0].items) {
      await c.patch(`/api/treatments/${item.id}`, { status: 'completed' }).expect(200);
    }
    const after = await c.get(`/api/patients/${p}/plans`).expect(200);
    expect(after.body[0].status).toBe('completed');
  });
});

describe('billing', () => {
  it('invoices completed treatments, takes installments, and blocks overpayment', async () => {
    const { c } = await signupClinic();
    const p = await addPatient(c);
    const t1 = await c.post(`/api/patients/${p}/treatments`, { description: 'Filling', tooth: 14, price: 35.5 }).expect(201);
    const t2 = await c.post(`/api/patients/${p}/treatments`, { description: 'Cleaning', price: 25, discount: 5 }).expect(201);
    await c.post(`/api/patients/${p}/treatments`, { description: 'Future crown', price: 200, status: 'planned' }).expect(201);

    const billable = await c.get(`/api/patients/${p}/billable`).expect(200);
    expect(billable.body).toHaveLength(2);

    const inv = await c.post('/api/invoices', {
      patientId: p, treatmentIds: [t1.body.id, t2.body.id],
      extraItems: [{ description: 'X-ray', quantity: 2, unitPrice: 5 }], discount: 0.5,
    }).expect(201);
    const invoice = await c.get(`/api/invoices/${inv.body.id}`).expect(200);
    expect(invoice.body.subtotal).toBe('65.500');
    expect(invoice.body.total).toBe('65.000');
    expect(invoice.body.number).toBe(1);
    expect(invoice.body.items).toHaveLength(3);

    // Treatments cannot be invoiced twice.
    const again = await c.post('/api/invoices', { patientId: p, treatmentIds: [t1.body.id] });
    expect(again.status).toBe(409);

    await c.post('/api/payments', { patientId: p, invoiceId: inv.body.id, amount: 40, method: 'cash' }).expect(201);
    const over = await c.post('/api/payments', { patientId: p, invoiceId: inv.body.id, amount: 25.001, method: 'cliq' });
    expect(over.body.error.code).toBe('OVERPAYMENT');
    await c.post('/api/payments', { patientId: p, invoiceId: inv.body.id, amount: 25, method: 'cliq' }).expect(201);

    const paid = await c.get(`/api/invoices/${inv.body.id}`).expect(200);
    expect(paid.body.balance).toBe('0.000');
    const patient = await c.get(`/api/patients/${p}`).expect(200);
    expect(patient.body.balance).toBe('0.000');

    const second = await c.post('/api/invoices', { patientId: p, extraItems: [{ description: 'Consult', unitPrice: 10 }] }).expect(201);
    const s = await c.get(`/api/invoices/${second.body.id}`).expect(200);
    expect(s.body.number).toBe(2);
    const outstanding = await c.get('/api/reports/outstanding').expect(200);
    expect(outstanding.body[0].balance).toBe('10.000');
  });

  it('only lets the owner void, and only once payments are voided', async () => {
    const { c } = await signupClinic();
    const rec = await addStaff(c, 'receptionist');
    const p = await addPatient(c);
    const t = await c.post(`/api/patients/${p}/treatments`, { description: 'Extraction', price: 30 }).expect(201);
    const inv = await rec.c.post('/api/invoices', { patientId: p, treatmentIds: [t.body.id] }).expect(201);
    const pay = await rec.c.post('/api/payments', { patientId: p, invoiceId: inv.body.id, amount: 30, method: 'card' }).expect(201);

    await rec.c.post(`/api/invoices/${inv.body.id}/void`, { reason: 'Mistake' }).expect(403);
    const blocked = await c.post(`/api/invoices/${inv.body.id}/void`, { reason: 'Mistake' });
    expect(blocked.body.error.code).toBe('HAS_PAYMENTS');
    await c.post(`/api/payments/${pay.body.id}/void`, { reason: 'Refunded' }).expect(200);
    await c.post(`/api/invoices/${inv.body.id}/void`, { reason: 'Mistake' }).expect(200);

    // The treatment is billable again.
    const billable = await c.get(`/api/patients/${p}/billable`).expect(200);
    expect(billable.body).toHaveLength(1);
  });

  it('produces daily and summary reports', async () => {
    const { c } = await signupClinic();
    const p = await addPatient(c);
    await c.post(`/api/patients/${p}/treatments`, { description: 'Exam', price: 15 }).expect(201);
    await c.post('/api/payments', { patientId: p, amount: 15, method: 'cash' }).expect(201);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Amman' });
    const daily = await c.get(`/api/reports/daily?date=${today}`).expect(200);
    expect(daily.body.collected).toBe('15.000');
    const summary = await c.get(`/api/reports/summary?from=${today}&to=${today}`).expect(200);
    expect(summary.body.byDentist[0].production).toBe('15.000');
    expect(summary.body.newPatients).toBe(1);
  });

  it('imports patients from CSV all-or-nothing', async () => {
    const { c } = await signupClinic();
    const bad = await c.post('/api/patients/import', {
      csv: 'first_name,last_name,phone\nSami,Khalil,0790000000\n,Missing,0790000001\n', consentConfirmed: true,
    });
    expect(bad.body.error.code).toBe('IMPORT_ERRORS');
    expect(bad.body.error.details[0].row).toBe(3);
    const good = await c.post('/api/patients/import', {
      csv: 'first_name,last_name,phone,allergies\nSami,Khalil,0790000000,Latex;Penicillin\nRana,Odeh,0780000000,\n', consentConfirmed: true,
    }).expect(201);
    expect(good.body.imported).toBe(2);
    const list = await c.get('/api/patients?q=0790000000').expect(200);
    expect(list.body[0].has_alerts).toBe(true);
  });
});
