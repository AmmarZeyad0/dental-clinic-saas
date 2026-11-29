import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { idParam, money, optionalText, uuid } from '../lib/http.js';
import { getStorage } from '../lib/storage.js';
import { CLINICAL_READ, CLINICAL_WRITE, FRONT_DESK, requireRole } from '../middleware/auth.js';

export const clinicalRouter = Router();

const tooth = z.number().int().refine(
  (t) => {
    const q = Math.floor(t / 10);
    const n = t % 10;
    return (q >= 1 && q <= 4 && n >= 1 && n <= 8) || (q >= 5 && q <= 8 && n >= 1 && n <= 5);
  },
  { message: 'Use FDI tooth numbers (11-48, 51-85)' },
);
const surfaces = z.string().trim().regex(/^[MODBLIFP]{1,5}$/i, 'Surfaces are letters M, O, D, B, L, I, F, P').optional().nullable();

async function assertPatient(db: Db, patientId: string) {
  const { rows } = await db.query('select 1 from patients where id = $1', [patientId]);
  if (!rows[0]) throw notFound('Patient');
}

// ------------------------------------------------------------ dental chart
const CONDITIONS = ['caries', 'filled', 'crown', 'missing', 'root_canal', 'implant', 'bridge',
  'extraction_needed', 'fractured', 'other'] as const;

clinicalRouter.get('/patients/:id/chart', requireRole(...CLINICAL_READ), async (req, res) => {
  const id = idParam(req);
  const rows = await req.tx(async (db) => {
    await assertPatient(db, id);
    await audit(db, req, 'chart.view', 'patient', id);
    return (await db.query(
      `select t.id, t.tooth, t.surfaces, t.condition, t.notes, t.recorded_at, t.resolved_at, u.full_name as recorded_by_name
         from tooth_conditions t left join users u on u.id = t.recorded_by
        where t.patient_id = $1 order by t.tooth, t.recorded_at desc`, [id])).rows;
  });
  res.json(rows);
});

clinicalRouter.post('/patients/:id/chart', requireRole(...CLINICAL_WRITE), async (req, res) => {
  const id = idParam(req);
  const b = z.object({ tooth, surfaces, condition: z.enum(CONDITIONS), notes: optionalText(500) }).parse(req.body);
  const row = await req.tx(async (db) => {
    const { rows } = await db.query(
      `insert into tooth_conditions (clinic_id, patient_id, tooth, surfaces, condition, notes, recorded_by)
       values (app_clinic_id(), $1, $2, $3, $4, $5, app_user_id()) returning id`,
      [id, b.tooth, b.surfaces?.toUpperCase() ?? null, b.condition, b.notes ?? null],
    );
    await audit(db, req, 'chart.add', 'patient', id, { tooth: b.tooth, condition: b.condition });
    return rows[0];
  });
  res.status(201).json(row);
});

clinicalRouter.post('/chart/:id/resolve', requireRole(...CLINICAL_WRITE), async (req, res) => {
  const id = idParam(req);
  await req.tx(async (db) => {
    const { rows } = await db.query(
      'update tooth_conditions set resolved_at = now() where id = $1 and resolved_at is null returning patient_id', [id]);
    if (!rows[0]) throw notFound('Chart entry');
    await audit(db, req, 'chart.resolve', 'patient', rows[0].patient_id, { entry: id });
  });
  res.json({ ok: true });
});

// -------------------------------------------------------------- treatments
const TREATMENT_SELECT = `
  select t.id, t.patient_id, t.plan_id, t.appointment_id, t.dentist_id, t.procedure_id, t.description, t.tooth,
         t.surfaces, t.price, t.discount, t.status, t.notes, t.performed_at, t.invoice_id, t.created_at,
         u.full_name as dentist_name, i.number as invoice_number
    from treatments t
    left join users u on u.id = t.dentist_id
    left join invoices i on i.id = t.invoice_id`;

// Everyone can see treatments (reception needs prices for billing).
clinicalRouter.get('/patients/:id/treatments', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const rows = await req.tx(async (db) => (await db.query(
    `${TREATMENT_SELECT} where t.patient_id = $1 order by coalesce(t.performed_at, t.created_at) desc`, [id])).rows);
  res.json(rows);
});

const treatmentSchema = z.object({
  procedureId: uuid.optional().nullable(),
  description: z.string().trim().min(1).max(300),
  tooth: tooth.optional().nullable(),
  surfaces,
  price: money,
  discount: money.default(0),
  status: z.enum(['planned', 'completed']).default('completed'),
  dentistId: uuid.optional().nullable(),
  appointmentId: uuid.optional().nullable(),
  planId: uuid.optional().nullable(),
  notes: optionalText(1000),
});

async function insertTreatment(db: Db, patientId: string, t: z.infer<typeof treatmentSchema>, defaultDentist: string | null) {
  if (t.discount > t.price) throw badRequest('DISCOUNT_TOO_HIGH', 'Discount cannot exceed price');
  const { rows } = await db.query(
    `insert into treatments (clinic_id, patient_id, plan_id, appointment_id, dentist_id, procedure_id, description,
                             tooth, surfaces, price, discount, status, notes, performed_at, created_by)
     values (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
             case when $11 = 'completed' then now() end, app_user_id())
     returning id`,
    [patientId, t.planId ?? null, t.appointmentId ?? null, t.dentistId ?? defaultDentist, t.procedureId ?? null,
     t.description, t.tooth ?? null, t.surfaces?.toUpperCase() ?? null, t.price, t.discount, t.status, t.notes ?? null],
  );
  return rows[0].id as string;
}

clinicalRouter.post('/patients/:id/treatments', requireRole(...CLINICAL_WRITE), async (req, res) => {
  const id = idParam(req);
  const b = treatmentSchema.parse(req.body);
  const treatmentId = await req.tx(async (db) => {
    const dentist = ['dentist', 'owner'].includes(req.auth.role) ? req.auth.userId : null;
    const tid = await insertTreatment(db, id, b, dentist);
    await audit(db, req, 'treatment.create', 'treatment', tid, { patient: id, status: b.status });
    return tid;
  });
  res.status(201).json({ id: treatmentId });
});

clinicalRouter.patch('/treatments/:id', requireRole(...CLINICAL_WRITE), async (req, res) => {
  const id = idParam(req);
  const b = z.object({
    status: z.enum(['planned', 'completed', 'cancelled']).optional(),
    price: money.optional(),
    discount: money.optional(),
    notes: optionalText(1000),
    dentistId: uuid.optional(),
  }).parse(req.body);
  await req.tx(async (db) => {
    const { rows } = await db.query('select status, invoice_id, plan_id from treatments where id = $1 for update', [id]);
    if (!rows[0]) throw notFound('Treatment');
    if (rows[0].invoice_id) throw new AppError(409, 'ALREADY_INVOICED', 'This treatment is on an invoice. Void the invoice first.');
    await db.query(
      `update treatments
          set status = coalesce($2, status), price = coalesce($3, price), discount = coalesce($4, discount),
              notes = case when $5 then $6 else notes end,
              dentist_id = coalesce($7, dentist_id, case when $8 in ('dentist', 'owner') then app_user_id() end),
              performed_at = case when coalesce($2, status) = 'completed' then coalesce(performed_at, now()) else null end
        where id = $1`,
      [id, b.status ?? null, b.price ?? null, b.discount ?? null, b.notes !== undefined, b.notes ?? null,
       b.dentistId ?? null, req.auth.role],
    );
    // A plan is complete once none of its treatments are still planned.
    if (rows[0].plan_id) {
      await db.query(
        `update treatment_plans set status = 'completed'
          where id = $1 and status = 'accepted'
            and not exists (select 1 from treatments where plan_id = $1 and status = 'planned')`,
        [rows[0].plan_id],
      );
    }
    await audit(db, req, 'treatment.update', 'treatment', id, { fields: Object.keys(b) });
  });
  res.json({ ok: true });
});

// --------------------------------------------------------- treatment plans
clinicalRouter.get('/patients/:id/plans', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const plans = await req.tx(async (db) => {
    const plans = (await db.query(
      `select p.*, u.full_name as created_by_name,
              coalesce(sum(t.price - t.discount) filter (where t.status <> 'cancelled'), 0)::text as total
         from treatment_plans p
         left join treatments t on t.plan_id = p.id
         left join users u on u.id = p.created_by
        where p.patient_id = $1 group by p.id, u.full_name order by p.created_at desc`, [id])).rows;
    const items = (await db.query(`${TREATMENT_SELECT} where t.patient_id = $1 and t.plan_id is not null order by t.created_at`, [id])).rows;
    return plans.map((p) => ({ ...p, items: items.filter((i) => i.plan_id === p.id) }));
  });
  res.json(plans);
});

clinicalRouter.post('/patients/:id/plans', requireRole(...CLINICAL_WRITE), async (req, res) => {
  const id = idParam(req);
  const b = z.object({
    title: z.string().trim().min(1).max(200),
    notes: optionalText(2000),
    items: z.array(treatmentSchema.omit({ status: true, planId: true, appointmentId: true })).min(1).max(60),
  }).parse(req.body);
  const planId = await req.tx(async (db) => {
    await assertPatient(db, id);
    const { rows } = await db.query(
      `insert into treatment_plans (clinic_id, patient_id, title, notes, created_by)
       values (app_clinic_id(), $1, $2, $3, app_user_id()) returning id`,
      [id, b.title, b.notes ?? null],
    );
    for (const item of b.items) {
      await insertTreatment(db, id, { ...item, status: 'planned', planId: rows[0].id }, ['dentist', 'owner'].includes(req.auth.role) ? req.auth.userId : null);
    }
    await audit(db, req, 'plan.create', 'treatment_plan', rows[0].id, { patient: id, items: b.items.length });
    return rows[0].id;
  });
  res.status(201).json({ id: planId });
});

clinicalRouter.post('/plans/:id/status', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const { status } = z.object({ status: z.enum(['proposed', 'accepted', 'rejected']) }).parse(req.body);
  await req.tx(async (db) => {
    const { rowCount } = await db.query(
      `update treatment_plans set status = $2, accepted_at = case when $2 = 'accepted' then now() else null end
        where id = $1 and status <> 'completed'`, [id, status]);
    if (!rowCount) throw notFound('Open treatment plan');
    if (status === 'rejected') {
      await db.query(`update treatments set status = 'cancelled' where plan_id = $1 and status = 'planned'`, [id]);
    }
    await audit(db, req, 'plan.status', 'treatment_plan', id, { status });
  });
  res.json({ ok: true });
});

// ----------------------------------------------------------- clinical notes
clinicalRouter.get('/patients/:id/notes', requireRole(...CLINICAL_READ), async (req, res) => {
  const id = idParam(req);
  const rows = await req.tx(async (db) => {
    await audit(db, req, 'notes.view', 'patient', id);
    return (await db.query(
      `select n.id, n.body, n.appointment_id, n.created_at, u.full_name as author_name
         from clinical_notes n left join users u on u.id = n.author_id
        where n.patient_id = $1 order by n.created_at desc`, [id])).rows;
  });
  res.json(rows);
});

clinicalRouter.post('/patients/:id/notes', requireRole(...CLINICAL_WRITE), async (req, res) => {
  const id = idParam(req);
  const b = z.object({ body: z.string().trim().min(1).max(10_000), appointmentId: uuid.optional().nullable() }).parse(req.body);
  const row = await req.tx(async (db) => {
    const { rows } = await db.query(
      `insert into clinical_notes (clinic_id, patient_id, appointment_id, author_id, body)
       values (app_clinic_id(), $1, $2, app_user_id(), $3) returning id, created_at`,
      [id, b.appointmentId ?? null, b.body],
    );
    await audit(db, req, 'notes.add', 'patient', id);
    return rows[0];
  });
  res.status(201).json(row);
});

// -------------------------------------------------------------------- files
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'application/dicom']);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });

clinicalRouter.get('/patients/:id/files', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const rows = await req.tx(async (db) => (await db.query(
    `select f.id, f.kind, f.original_name, f.mime_type, f.size_bytes, f.created_at, u.full_name as uploaded_by_name
       from files f left join users u on u.id = f.uploaded_by
      where f.patient_id = $1 order by f.created_at desc`, [id])).rows);
  res.json(rows);
});

clinicalRouter.post('/patients/:id/files', requireRole(...FRONT_DESK), upload.single('file'), async (req, res) => {
  const id = idParam(req);
  const file = req.file;
  if (!file) throw badRequest('NO_FILE', 'Attach a file');
  if (!ALLOWED_MIME.has(file.mimetype)) throw badRequest('FILE_TYPE', 'Allowed: JPG, PNG, WEBP, PDF, DICOM');
  const kind = z.enum(['xray', 'photo', 'document', 'other']).catch('other').parse(req.body?.kind);
  const fileId = randomUUID();
  const key = `${req.auth.clinicId}/${id}/${fileId}`;
  const row = await req.tx(async (db) => {
    await assertPatient(db, id);
    await getStorage().put(key, file.buffer, file.mimetype);
    const { rows } = await db.query(
      `insert into files (id, clinic_id, patient_id, kind, original_name, mime_type, size_bytes, storage_key, uploaded_by)
       values ($1, app_clinic_id(), $2, $3, $4, $5, $6, $7, app_user_id()) returning id, kind, original_name, created_at`,
      [fileId, id, kind, file.originalname.slice(0, 200), file.mimetype, file.size, key],
    );
    await audit(db, req, 'file.upload', 'file', fileId, { patient: id, kind });
    return rows[0];
  });
  res.status(201).json(row);
});

clinicalRouter.get('/files/:id/download', requireRole(...FRONT_DESK), async (req, res) => {
  const id = idParam(req);
  const meta = await req.tx(async (db) => {
    const { rows } = await db.query('select * from files where id = $1', [id]);
    if (!rows[0]) throw notFound('File');
    await audit(db, req, 'file.download', 'file', id, { patient: rows[0].patient_id });
    return rows[0];
  });
  const data = await getStorage().get(meta.storage_key);
  res.setHeader('Content-Type', meta.mime_type);
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(meta.original_name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(data);
});

clinicalRouter.delete('/files/:id', requireRole('owner'), async (req, res) => {
  const id = idParam(req);
  const key = await req.tx(async (db) => {
    const { rows } = await db.query('delete from files where id = $1 returning storage_key, patient_id', [id]);
    if (!rows[0]) throw notFound('File');
    await audit(db, req, 'file.delete', 'file', id, { patient: rows[0].patient_id });
    return rows[0].storage_key as string;
  });
  await getStorage().remove(key);
  res.json({ ok: true });
});
