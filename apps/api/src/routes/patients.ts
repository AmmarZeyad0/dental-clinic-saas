import { Router } from 'express';
import { parse as parseCsv } from 'csv-parse/sync';
import { z } from 'zod';
import type { Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { idParam, optionalText, page } from '../lib/http.js';
import { BILLING_WRITE, FRONT_DESK, requireRole } from '../middleware/auth.js';

export const patientsRouter = Router();

const tags = z.array(z.string().trim().min(1).max(80)).max(30);
const patientFields = {
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  phone: optionalText(30),
  phone2: optionalText(30),
  email: z.string().trim().email().max(200).optional().nullable().or(z.literal('').transform(() => null)),
  gender: z.enum(['male', 'female']).optional().nullable(),
  dateOfBirth: z.string().date().optional().nullable().or(z.literal('').transform(() => null)),
  address: optionalText(300),
  allergies: tags.optional(),
  conditions: tags.optional(),
  medications: tags.optional(),
  alertNotes: optionalText(1000),
  notes: optionalText(4000),
  smsOptOut: z.boolean().optional(),
};

const createSchema = z.object({
  ...patientFields,
  consent: z.literal(true, { error: 'Patient consent is required' }),
  // Set after reception has seen the duplicate-phone warning (e.g. siblings sharing a parent's phone).
  confirmDuplicate: z.boolean().optional(),
});

/** Last 9 digits of a phone number: the Jordanian subscriber number, whatever prefix was typed. */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : null;
}

/** Active patients whose main or second phone matches. */
async function patientsWithPhone(db: Db, phone: string | null | undefined) {
  const key = phoneKey(phone);
  if (!key) return [];
  const { rows } = await db.query(
    `select id, file_no, first_name, last_name, phone from patients
      where archived_at is null
        and (right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) = $1
          or right(regexp_replace(coalesce(phone2, ''), '\\D', '', 'g'), 9) = $1)
      order by file_no limit 5`,
    [key],
  );
  return rows;
}
const updateSchema = z.object(patientFields).partial();

const columns: Record<string, string> = {
  firstName: 'first_name', lastName: 'last_name', phone: 'phone', phone2: 'phone2', email: 'email',
  gender: 'gender', dateOfBirth: 'date_of_birth', address: 'address', allergies: 'allergies',
  conditions: 'conditions', medications: 'medications', alertNotes: 'alert_notes', notes: 'notes',
  smsOptOut: 'sms_opt_out',
};

export async function nextFileNo(db: Db): Promise<number> {
  const { rows } = await db.query(
    'update clinics set next_file_no = next_file_no + 1 where id = app_clinic_id() returning next_file_no - 1 as n',
  );
  return rows[0].n;
}

async function insertPatient(db: Db, userId: string, p: z.infer<typeof updateSchema>, consentNow: boolean) {
  const fileNo = await nextFileNo(db);
  const { rows } = await db.query(
    `insert into patients (clinic_id, file_no, first_name, last_name, phone, phone2, email, gender, date_of_birth,
                           address, allergies, conditions, medications, alert_notes, notes, sms_opt_out,
                           consent_given_at, consent_by)
     values (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
             case when $16 then now() end, case when $16 then $17::uuid end)
     returning id, file_no`,
    [
      fileNo, p.firstName, p.lastName, p.phone ?? null, p.phone2 ?? null, p.email ?? null, p.gender ?? null,
      p.dateOfBirth ?? null, p.address ?? null, p.allergies ?? [], p.conditions ?? [], p.medications ?? [],
      p.alertNotes ?? null, p.notes ?? null, p.smsOptOut ?? false, consentNow, userId,
    ],
  );
  return rows[0] as { id: string; file_no: number };
}

patientsRouter.get('/', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  const archived = req.query.archived === 'true';
  const { limit, offset } = page(req);
  const digits = q.replace(/\D/g, '');
  // Escape LIKE wildcards so a typed % or _ is matched literally.
  const like = q.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`);
  const rows = await req.tx(async (db) => (await db.query(
    `select p.id, p.file_no, p.first_name, p.last_name, p.phone, p.date_of_birth, p.gender, p.last_visit_at,
            (cardinality(p.allergies) + cardinality(p.conditions) > 0 or p.alert_notes is not null) as has_alerts
       from patients p
      where (p.archived_at is not null) = $1
        and ($2 = ''
             or lower(p.first_name || ' ' || p.last_name) like '%' || $6 || '%'
             or ($3 <> '' and length($3) >= 3 and regexp_replace(coalesce(p.phone, ''), '\\D', '', 'g') like '%' || $3 || '%')
             or p.file_no::text = $2)
      order by p.last_name, p.first_name
      limit $4 offset $5`,
    [archived, q, digits, limit, offset, like],
  )).rows);
  res.json(rows);
});

patientsRouter.post('/', requireRole(...FRONT_DESK), async (req, res) => {
  const body = createSchema.parse(req.body);
  const row = await req.tx(async (db) => {
    if (!body.confirmDuplicate) {
      const matches = await patientsWithPhone(db, body.phone);
      if (matches.length) {
        throw new AppError(409, 'DUPLICATE_PHONE', 'A patient with this phone number already exists', matches);
      }
    }
    const created = await insertPatient(db, req.auth.userId, body, true);
    await audit(db, req, 'patient.create', 'patient', created.id);
    return created;
  });
  res.status(201).json(row);
});

patientsRouter.get('/:id', async (req, res) => {
  const id = idParam(req);
  const data = await req.tx(async (db) => {
    const { rows } = await db.query(
      `select p.*,
              coalesce((select sum(total) from invoices i where i.patient_id = p.id and i.status = 'issued'), 0)
                - coalesce((select sum(amount) from payments y where y.patient_id = p.id and y.voided_at is null), 0)
                as balance,
              (select min(starts_at) from appointments a
                where a.patient_id = p.id and a.starts_at > now() and a.status in ('booked', 'confirmed')) as next_appointment_at
         from patients p where p.id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Patient');
    await audit(db, req, 'patient.view', 'patient', id);
    return rows[0];
  });
  data.balance = Number(data.balance).toFixed(3);
  res.json(data);
});

patientsRouter.patch('/:id', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const body = updateSchema.parse(req.body);
  const entries = Object.entries(body).filter(([, v]) => v !== undefined);
  if (!entries.length) return void res.json({ ok: true });
  await req.tx(async (db) => {
    const sets = entries.map(([k], i) => `${columns[k]} = $${i + 2}`).join(', ');
    const { rowCount } = await db.query(
      `update patients set ${sets}, updated_at = now() where id = $1`,
      [id, ...entries.map(([, v]) => v)],
    );
    if (!rowCount) throw notFound('Patient');
    await audit(db, req, 'patient.update', 'patient', id, { fields: entries.map(([k]) => k) });
  });
  res.json({ ok: true });
});

patientsRouter.post('/:id/archive', requireRole('owner', 'receptionist'), async (req, res) => {
  const id = idParam(req);
  const archive = req.body?.archive !== false;
  await req.tx(async (db) => {
    const { rowCount } = await db.query(
      `update patients set archived_at = ${archive ? 'now()' : 'null'}, updated_at = now() where id = $1`,
      [id],
    );
    if (!rowCount) throw notFound('Patient');
    await audit(db, req, archive ? 'patient.archive' : 'patient.unarchive', 'patient', id);
  });
  res.json({ ok: true });
});

patientsRouter.get('/:id/appointments', async (req, res) => {
  const id = idParam(req);
  const rows = await req.tx(async (db) => (await db.query(
    `select a.id, a.starts_at, a.ends_at, a.status, a.reason, u.full_name as dentist_name
       from appointments a join users u on u.id = a.dentist_id
      where a.patient_id = $1 order by a.starts_at desc limit 200`, [id])).rows);
  res.json(rows);
});

// ------------------------------------------------------------- CSV import
// Columns (header row, English names): first_name, last_name, phone, phone2, email,
// gender, date_of_birth, address, allergies, conditions, medications, notes.
// List columns use ';' between items.
patientsRouter.post('/import', requireRole(...BILLING_WRITE), async (req, res) => {
  const body = z.object({
    csv: z.string().min(1).max(5_000_000),
    consentConfirmed: z.literal(true, {
      error: 'Confirm the clinic holds consent for these patients',
    }),
  }).parse(req.body);

  let records: Record<string, string>[];
  try {
    records = parseCsv(body.csv, { columns: (h: string[]) => h.map((c) => c.trim().toLowerCase()), skip_empty_lines: true, trim: true, bom: true });
  } catch {
    throw badRequest('INVALID_CSV', 'Could not read the CSV file');
  }
  if (records.length > 20_000) throw badRequest('TOO_MANY_ROWS', 'Import at most 20,000 patients at a time');

  const list = (v?: string) => (v ? v.split(';').map((s) => s.trim()).filter(Boolean) : []);
  const errors: { row: number; message: string }[] = [];
  const valid: z.infer<typeof updateSchema>[] = [];
  records.forEach((r, i) => {
    const parsed = updateSchema.required({ firstName: true, lastName: true }).safeParse({
      firstName: r.first_name, lastName: r.last_name, phone: r.phone || null, phone2: r.phone2 || null,
      email: r.email || null, gender: r.gender ? r.gender.toLowerCase() : null,
      dateOfBirth: r.date_of_birth || null, address: r.address || null,
      allergies: list(r.allergies), conditions: list(r.conditions), medications: list(r.medications),
      notes: r.notes || null,
    });
    if (parsed.success) valid.push(parsed.data);
    else errors.push({ row: i + 2, message: parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') });
  });
  if (errors.length) {
    throw new AppError(400, 'IMPORT_ERRORS', `${errors.length} rows have problems; nothing was imported`, errors.slice(0, 50));
  }
  await req.tx(async (db) => {
    for (const p of valid) await insertPatient(db, req.auth.userId, p, true);
    await audit(db, req, 'patient.import', 'patient', null, { count: valid.length });
  });
  res.status(201).json({ imported: valid.length });
});
