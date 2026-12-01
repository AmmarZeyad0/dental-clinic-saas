import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { runEinvoiceQueue } from '../src/einvoicing.js';
import { classify } from '../src/lib/jofotara/client.js';
import { allocate, buildInvoiceXml, buildReturnXml, micro, type DocumentInput } from '../src/lib/jofotara/ubl.js';
import { addPatient, addStaff, signupClinic, type Client } from './helpers.js';
import { check, startJofotaraMock, type Mock } from './jofotara-mock.js';

const seller = { taxNumber: '12345678', name: 'عيادة الابتسامة & Co', incomeSourceSequence: '9876543' };
const base: DocumentInput = {
  id: 'INV-1', uuid: '3f2b8f0e-6a8e-4f8e-9a51-1c7c1b0b7a11', icv: 1, issueDate: '2026-12-01',
  track: 'income', terms: 'cash', seller, buyerName: 'Lina Haddad',
  lines: [
    { name: 'Composite filling', quantity: 1, unitPrice: '35.000', discount: '0', category: 'Z', rate: 0 },
    { name: 'Scaling <and> polishing', quantity: 2, unitPrice: '12.500', discount: '0', category: 'Z', rate: 0 },
  ],
};

describe('JoFotara documents', () => {
  it('builds an income invoice every JoFotara rule accepts', () => {
    const { xml, payable } = buildInvoiceXml(base);
    expect(check(xml, []).errors).toEqual([]);
    expect(payable).toBe(micro('60'));
    expect(xml).toContain('<cbc:InvoiceTypeCode name="011">388</cbc:InvoiceTypeCode>');
    expect(xml).not.toContain('<cac:TaxTotal>');
    // Names are escaped, not injected as markup.
    expect(xml).toContain('Scaling &lt;and&gt; polishing');
    expect(xml).toContain('عيادة الابتسامة &amp; Co');
    // A cash invoice under 10,000 JOD does not carry the patient's name (data minimisation).
    expect(xml).not.toContain('Lina Haddad');
  });

  it('spreads an invoice discount over the lines to the last fil', () => {
    const shares = allocate(micro('10'), [micro('35'), micro('25'), micro('0.001')]);
    expect(shares.reduce((a, b) => a + b, 0n)).toBe(micro('10'));
    const doc = { ...base, lines: base.lines.map((l, i) => ({ ...l, discount: i === 0 ? '5.833333' : '4.166667' })) };
    const { xml, payable } = buildInvoiceXml(doc);
    expect(check(xml, []).errors).toEqual([]);
    expect(payable).toBe(micro('50'));
  });

  it('takes sales tax out of tax-inclusive prices exactly', () => {
    const doc: DocumentInput = {
      ...base, track: 'sales',
      lines: [
        { name: 'Whitening', quantity: 1, unitPrice: '99.990', discount: '4.990', category: 'S', rate: 16 },
        { name: 'Check-up', quantity: 3, unitPrice: '7.333', discount: '0', category: 'Z', rate: 0 },
        { name: 'Mouthwash', quantity: 2, unitPrice: '3.250', discount: '0', category: 'S', rate: 7 },
      ],
    };
    const { xml, payable } = buildInvoiceXml(doc);
    expect(check(xml, []).errors).toEqual([]);
    // What the patient pays is exactly the sum of what they were charged.
    expect(payable).toBe(micro('95') + micro('21.999') + micro('6.5'));
    expect(xml).toContain('name="012"');
  });

  it('requires and writes the patient name on receivable invoices', () => {
    expect(() => buildInvoiceXml({ ...base, terms: 'receivable', buyerName: ' ' })).toThrow(/patient name/);
    const { xml } = buildInvoiceXml({ ...base, terms: 'receivable' });
    expect(xml).toContain('name="021"');
    expect(xml).toContain('<cbc:RegistrationName>Lina Haddad</cbc:RegistrationName>');
    expect(check(xml, []).errors).toEqual([]);
  });

  it('builds a full return that points at the original and mirrors its lines', () => {
    for (const track of ['income', 'sales'] as const) {
      const original = { ...base, track, lines: [...base.lines, { name: 'Gel', quantity: 1, unitPrice: '5.800', discount: '0', category: 'S' as const, rate: 16 }] };
      const inv = buildInvoiceXml(original);
      const sent = check(inv.xml, []);
      expect(sent.errors).toEqual([]);
      const store = [{ ...sent.doc!, qr: 'x' }];
      const ret = buildReturnXml({ id: 'RET-1', uuid: '7d0c5a4e-2b1f-4c3d-8e9f-0a1b2c3d4e5f', icv: 2, issueDate: '2026-12-02', reason: 'Entered twice', original });
      expect(check(ret.xml, store).errors).toEqual([]);
      expect(ret.payable).toBe(inv.payable);
      expect(ret.xml).toContain('>381</cbc:InvoiceTypeCode>');
      expect(ret.xml).toContain('<cbc:InstructionNote>Entered twice</cbc:InstructionNote>');
    }
  });

  it('refuses documents JoFotara would refuse, before sending', () => {
    expect(() => buildInvoiceXml({ ...base, seller: { ...seller, taxNumber: '123' } })).toThrow(/tax number/);
    expect(() => buildInvoiceXml({ ...base, track: 'sales', lines: [{ ...base.lines[0], category: 'S', rate: 15 }] })).toThrow(/rate 15/);
    expect(() => buildInvoiceXml({ ...base, lines: [] })).toThrow(/at least one line/);
    expect(() => buildReturnXml({ id: 'R', uuid: base.uuid, icv: 2, issueDate: '2026-12-02', reason: ' ', original: base })).toThrow(/reason/);
  });

  it('the simulator catches broken documents (so a pass above means something)', () => {
    const { xml } = buildInvoiceXml(base);
    const codes = (x: string) => check(x, []).errors.map((e) => e.split(':')[0]);
    expect(codes(xml.replace('<cbc:LineExtensionAmount currencyID="JO">35.000000', '<cbc:LineExtensionAmount currencyID="JO">34.000000'))).toContain('LIN-002');
    expect(codes(xml.replace('<cbc:PayableAmount currencyID="JO">60.000000', '<cbc:PayableAmount currencyID="JO">61.000000'))).toContain('TOT-005');
    expect(codes(xml.replace('name="011"', 'name="021"'))).toContain('PTY-007');
    expect(codes(xml.replace('<cbc:CompanyID>12345678', '<cbc:CompanyID>12AB'))).toContain('PTY-001');
    const ret = buildReturnXml({ id: 'RET-9', uuid: '7d0c5a4e-2b1f-4c3d-8e9f-0a1b2c3d4e5f', icv: 2, issueDate: '2026-12-02', reason: 'x y z', original: base }).xml;
    expect(codes(ret)).toContain('RET-001'); // original never accepted
  });

  it('only calls a submission accepted when JoFotara clearly says so', () => {
    const ok = JSON.stringify({ EINV_RESULTS: { status: 'PASS', ERRORS: [] }, EINV_STATUS: 'SUBMITTED', EINV_QR: 'QR==' });
    expect(classify(200, ok).status).toBe('accepted');
    // Success without a QR code to print is not acceptance.
    expect(classify(200, JSON.stringify({ EINV_STATUS: 'SUBMITTED' })).status).toBe('unknown');
    expect(classify(400, JSON.stringify({ EINV_STATUS: 'NOT_SUBMITTED', EINV_RESULTS: { status: 'ERROR', ERRORS: [{ EINV_CODE: 'X', EINV_MESSAGE: 'bad' }] } })))
      .toMatchObject({ status: 'rejected', errors: ['X: bad'] });
    expect(classify(502, '<html>').status).toBe('unknown');
    expect(classify(500, JSON.stringify({ message: 'oops' })).status).toBe('unknown');
    expect(classify(401, 'Unauthorized').status).toBe('rejected');
  });
});

// ------------------------------------------------------------- end to end
async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > until) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

const SETUP = { taxNumber: '12345678', sellerName: 'Smile Dental Clinic', incomeSource: '9876543', clientId: 'test-client', secretKey: 'test-secret' };

async function clinicWithJofotara(extra: Record<string, unknown> = {}) {
  const clinic = await signupClinic('Fawtara Clinic');
  await clinic.c.patch('/api/settings/einvoicing', { ...SETUP, ...extra, enabled: true }).expect(200);
  const patient = await addPatient(clinic.c, { firstName: 'Rami', lastName: 'Saleh' });
  return { ...clinic, patient };
}

async function invoice(c: Client, patientId: string, items: { description: string; unitPrice: number; quantity?: number }[], discount = 0) {
  const res = await c.post('/api/invoices', { patientId, extraItems: items, discount }).expect(201);
  return res.body.id as string;
}

const einvoicesOf = (c: Client, invoiceId: string) => c.get(`/api/invoices/${invoiceId}`).then((r) => r.body.einvoices as { id: string; kind: string; status: string; qr_image: string | null; errors: string[] | null; doc_id: string }[]);
const settled = (list: { status: string }[]) => list.length > 0 && list.every((e) => !['pending', 'sending'].includes(e.status));

describe('JoFotara with the clinic', () => {
  let mock: Mock;
  let admin: pg.Client;
  const saved = { ...config.jofotara };
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await admin.connect();
  });
  afterAll(() => admin.end());
  beforeEach(async () => {
    mock = await startJofotaraMock();
    config.jofotara.url = mock.url;
    config.jofotara.timeoutMs = 2000;
  });
  afterEach(async () => {
    Object.assign(config.jofotara, saved);
    await mock.close();
  });

  it('cannot be switched on until every field is filled, and never shows the secret', async () => {
    const { c, clinicId } = await signupClinic();
    const res = await c.patch('/api/settings/einvoicing', { taxNumber: '12345678', enabled: true });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual(expect.arrayContaining(['sellerName', 'incomeSource', 'clientId', 'secretKey']));

    await c.patch('/api/settings/einvoicing', { ...SETUP, enabled: true }).expect(200);
    const s = await c.get('/api/settings/einvoicing').expect(200);
    expect(s.body).toMatchObject({ enabled: true, hasSecret: true, missing: [], live: false, sendingAllowed: true });
    expect(JSON.stringify(s.body)).not.toContain('test-secret');
    // Stored encrypted, and the audit log names the fields only.
    const { rows: [db] } = await admin.query('select jofotara_secret_enc from clinics where id = $1', [clinicId]);
    expect(db.jofotara_secret_enc).toMatch(/^v1\./);
    expect(db.jofotara_secret_enc).not.toContain('test-secret');
    const { rows: log } = await admin.query(`select details::text from audit_log where clinic_id = $1 and action = 'einvoicing.update'`, [clinicId]);
    expect(log.map((l) => l.details).join()).not.toContain('test-secret');
  });

  it('is the owner\'s business only', async () => {
    const { c } = await signupClinic();
    const rec = await addStaff(c, 'receptionist');
    expect((await rec.c.get('/api/settings/einvoicing')).status).toBe(403);
    expect((await rec.c.patch('/api/settings/einvoicing', { enabled: false })).status).toBe(403);
  });

  it('sends each new invoice to JoFotara and puts the QR code on the receipt', async () => {
    const { c, patient } = await clinicWithJofotara();
    const id = await invoice(c, patient, [{ description: 'Root canal', unitPrice: 120 }, { description: 'X-ray', unitPrice: 15 }], 10);
    const list = await waitFor(() => einvoicesOf(c, id), settled);
    expect(list).toEqual([expect.objectContaining({ kind: 'invoice', doc_id: 'INV-1', status: 'accepted' })]);
    expect(list[0].qr_image).toMatch(/^data:image\/png;base64,/);
    // JoFotara received exactly our invoice: the total after the discount, spread over the lines.
    expect(mock.docs).toHaveLength(1);
    expect(mock.docs[0]).toMatchObject({ id: 'INV-1', icv: 1, typeName: '011', payable: 125 });
    const bill = await c.get('/api/invoices').expect(200);
    expect(bill.body[0].einvoice_status).toBe('accepted');
  });

  it('applies sales tax from the price list for clinics registered for sales tax', async () => {
    const { c, patient } = await clinicWithJofotara({ track: 'sales' });
    const procs = (await c.get('/api/settings/procedures').expect(200)).body;
    const white = procs.find((p: { code: string }) => p.code === 'WHITE');
    await c.patch(`/api/settings/procedures/${white.id}`, { taxCategory: 'S', taxRate: 16, defaultPrice: 116 }).expect(200);
    const t = await c.post(`/api/patients/${patient}/treatments`, { procedureId: white.id, description: 'Whitening', price: 116 }).expect(201);
    const id = (await c.post('/api/invoices', { patientId: patient, treatmentIds: [t.body.id] }).expect(201)).body.id;
    await waitFor(() => einvoicesOf(c, id), settled);
    expect(mock.docs[0]).toMatchObject({ typeName: '012', payable: 116 });
    expect(mock.docs[0].xml).toContain('<cbc:TaxAmount currencyID="JO">16.000000</cbc:TaxAmount>');
    // The tax track is locked once documents exist (returns must match their originals).
    expect((await c.patch('/api/settings/einvoicing', { track: 'income' })).status).toBe(409);
  });

  it('shows a rejection, then sends the same document again once the settings are fixed', async () => {
    const { c, patient } = await clinicWithJofotara({ secretKey: 'wrong-secret' });
    const id = await invoice(c, patient, [{ description: 'Extraction', unitPrice: 30 }]);
    let [e] = await waitFor(() => einvoicesOf(c, id), settled);
    expect(e.status).toBe('rejected');
    expect(e.errors?.join()).toMatch(/Client-Id \/ Secret-Key/);
    const open = (await c.get('/api/settings/einvoicing')).body.open;
    expect(open).toEqual([expect.objectContaining({ id: e.id, status: 'rejected', number: 1 })]);

    await c.patch('/api/settings/einvoicing', { secretKey: 'test-secret' }).expect(200);
    await c.post(`/api/einvoices/${e.id}/retry`).expect(200);
    [e] = await waitFor(() => einvoicesOf(c, id), settled);
    expect(e.status).toBe('accepted');
    expect(mock.docs.map((d) => d.icv)).toEqual([1]);
  });

  it('never turns a timeout into a duplicate tax record', async () => {
    const { c, patient } = await clinicWithJofotara();
    mock.mode = 'timeout';
    config.jofotara.timeoutMs = 300;
    const id = await invoice(c, patient, [{ description: 'Crown', unitPrice: 200 }]);
    let [e] = await waitFor(() => einvoicesOf(c, id), settled);
    expect(e.status).toBe('unknown');
    // JoFotara did record it, a moment too late.
    await waitFor(async () => mock.docs.length, (n) => n === 1);

    // Voiding is refused while the invoice's fate at JoFotara is unclear.
    const v = await c.post(`/api/invoices/${id}/void`, { reason: 'Wrong patient' });
    expect(v.body.error.code).toBe('EINVOICE_OPEN');

    // The owner checked the portal and sends again: the SAME document, so no second record.
    mock.mode = 'normal';
    config.jofotara.timeoutMs = 2000;
    await c.post(`/api/einvoices/${e.id}/retry`).expect(200);
    [e] = await waitFor(() => einvoicesOf(c, id), settled);
    expect(e.status).toBe('accepted');
    expect(mock.docs).toHaveLength(1);
  });

  it('turns a void into an official return that references the original', async () => {
    const { c, patient } = await clinicWithJofotara();
    const id = await invoice(c, patient, [{ description: 'Implant', unitPrice: 450 }]);
    await waitFor(() => einvoicesOf(c, id), settled);
    await c.post(`/api/invoices/${id}/void`, { reason: 'Entered for the wrong patient' }).expect(200);
    const list = await waitFor(() => einvoicesOf(c, id), (l) => l.length === 2 && settled(l));
    expect(list.map((e) => [e.kind, e.doc_id, e.status])).toEqual([['invoice', 'INV-1', 'accepted'], ['return', 'RET-1', 'accepted']]);
    expect(mock.docs[1]).toMatchObject({ code: '381', icv: 2, payable: 450, billingRef: { id: 'INV-1', total: 450 } });
  });

  it('cancels instead of returning an invoice JoFotara never recorded', async () => {
    const { c, patient } = await clinicWithJofotara();
    mock.mode = 'reject';
    const id = await invoice(c, patient, [{ description: 'Exam', unitPrice: 10 }]);
    await waitFor(() => einvoicesOf(c, id), settled);
    await c.post(`/api/invoices/${id}/void`, { reason: 'Test invoice' }).expect(200);
    const list = await einvoicesOf(c, id);
    expect(list.map((e) => e.status)).toEqual(['cancelled']);
  });

  it('keeps invoices queued while JoFotara is down and sends them when it is back', async () => {
    const { c, patient } = await clinicWithJofotara();
    const url = mock.url;
    await mock.close();
    const id = await invoice(c, patient, [{ description: 'Filling', unitPrice: 25 }]);
    let [e] = await waitFor(() => einvoicesOf(c, id), (l) => l[0]?.status === 'pending' && !!l[0].errors);
    expect(e.errors?.join()).toMatch(/Could not reach JoFotara/);
    // Invoicing itself never waits for, or fails because of, JoFotara.
    expect((await c.get(`/api/invoices/${id}`)).status).toBe(200);

    mock = await startJofotaraMock();
    config.jofotara.url = mock.url;
    expect(url).not.toBe('');
    await runEinvoiceQueue();
    [e] = await einvoicesOf(c, id);
    expect(e.status).toBe('accepted');
  });

  it('marks a send interrupted by a crash as unknown rather than sending it again', async () => {
    const { c, patient, clinicId } = await clinicWithJofotara();
    mock.mode = 'reject';
    const id = await invoice(c, patient, [{ description: 'Exam', unitPrice: 10 }]);
    const [e] = await waitFor(() => einvoicesOf(c, id), settled);
    await admin.query(`update einvoices set status = 'sending', last_attempt_at = now() - interval '10 minutes' where id = $1`, [e.id]);
    mock.mode = 'normal';
    const before = mock.requests;
    await runEinvoiceQueue();
    expect((await einvoicesOf(c, id))[0].status).toBe('unknown');
    expect(mock.requests).toBe(before);
    expect(clinicId).toBeTruthy();
  });

  it('refuses to send to the real JoFotara from a test server', async () => {
    const { c, patient } = await clinicWithJofotara();
    config.jofotara.url = 'https://backend.jofotara.gov.jo';
    config.jofotara.allowLive = false;
    const s = await c.get('/api/settings/einvoicing');
    expect(s.body).toMatchObject({ live: true, sendingAllowed: false });
    const id = await invoice(c, patient, [{ description: 'Exam', unitPrice: 10 }]);
    const [e] = await waitFor(() => einvoicesOf(c, id), (l) => !!l[0]?.errors);
    expect(e.status).toBe('pending');
    expect(e.errors?.join()).toMatch(/not allowed to send to the real JoFotara/);
  });

  it('numbers documents 1, 2, 3 per clinic, and one clinic cannot touch another\'s', async () => {
    const a = await clinicWithJofotara();
    const b = await clinicWithJofotara();
    const a1 = await invoice(a.c, a.patient, [{ description: 'A', unitPrice: 1 }]);
    await invoice(b.c, b.patient, [{ description: 'B', unitPrice: 2 }]);
    const a2 = await invoice(a.c, a.patient, [{ description: 'A2', unitPrice: 3 }]);
    await waitFor(() => einvoicesOf(a.c, a2), settled);
    const { rows } = await admin.query(
      'select clinic_id, icv from einvoices where clinic_id = any($1) order by clinic_id, icv', [[a.clinicId, b.clinicId]]);
    expect(rows.filter((r) => r.clinic_id === a.clinicId).map((r) => r.icv)).toEqual([1, 2]);
    expect(rows.filter((r) => r.clinic_id === b.clinicId).map((r) => r.icv)).toEqual([1]);
    const [ea] = await einvoicesOf(a.c, a1);
    expect((await b.c.post(`/api/einvoices/${ea.id}/retry`)).status).toBe(404);
  });
});
