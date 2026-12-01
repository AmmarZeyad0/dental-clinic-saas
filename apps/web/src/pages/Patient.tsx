import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { AppointmentModal } from '../components/AppointmentModal';
import { DentalChart } from '../components/DentalChart';
import { inputToBody, PatientForm, patientToInput } from '../components/PatientForm';
import { Button, Card, Empty, ErrorBox, Field, Loading, StatusBadge, Tabs, useAsk } from '../components/ui';
import { api } from '../lib/api';
import { ageFrom, dateOnly, dateTime, money } from '../lib/format';
import { usePerms, useSession } from '../lib/session';
import { PatientBilling } from './PatientBilling';
import { WhatsAppButton } from '../components/WhatsApp';

type Tab = 'overview' | 'appointments' | 'chart' | 'treatments' | 'notes' | 'files' | 'billing';

export function PatientPage() {
  const { id } = useParams() as { id: string };
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const tz = me.clinic.timezone;
  const [tab, setTab] = useState<Tab>('overview');
  const [booking, setBooking] = useState(false);
  const patient = useQuery({ queryKey: ['patient', id], queryFn: () => api.get(`/patients/${id}`) });

  if (patient.isLoading) return <Loading />;
  if (patient.error) return <ErrorBox error={patient.error} />;
  const p = patient.data;
  const name = `${p.first_name} ${p.last_name}`;
  const alerts: string[] = [...p.allergies, ...p.conditions, ...(p.alert_notes ? [p.alert_notes] : [])];

  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'overview', label: t('tabs.overview'), show: true },
    { id: 'appointments', label: t('tabs.appointments'), show: true },
    { id: 'chart', label: t('tabs.chart'), show: perms.clinicalRead },
    { id: 'treatments', label: t('tabs.treatments'), show: true },
    { id: 'notes', label: t('tabs.notes'), show: perms.clinicalRead },
    { id: 'files', label: t('tabs.files'), show: true },
    { id: 'billing', label: t('tabs.billing'), show: true },
  ];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{name} {p.archived_at && <span className="badge badge-cancelled">{t('patients.archive')}</span>}</h1>
          <p className="muted">
            {t('patients.fileNo')} {p.file_no}
            {ageFrom(p.date_of_birth) !== null && ` · ${t('patients.age')} ${ageFrom(p.date_of_birth)}`}
            {p.phone && <> · <span dir="ltr">{p.phone}</span></>}
          </p>
        </div>
        <div className="row gap">
          <div className="stat stat-inline"><span>{t('patients.balance')}</span><strong className={Number(p.balance) > 0 ? 'text-danger' : ''}>{money(p.balance, me.clinic.currency)}</strong></div>
          {p.next_appointment_at && <div className="stat stat-inline"><span>{t('patients.nextAppointment')}</span><strong>{dateTime(p.next_appointment_at, tz)}</strong></div>}
          <WhatsAppButton phone={p.phone} />
          {perms.frontDesk && <Button onClick={() => setBooking(true)}>{t('patients.book')}</Button>}
        </div>
      </div>
      {alerts.length > 0 && (
        <div className="alert alert-error medical-alert"><strong>⚠ {t('patients.alerts')}:</strong> {alerts.join(' · ')}
          {p.medications.length > 0 && <div className="small">{t('patients.medications')}: {p.medications.join(', ')}</div>}
        </div>
      )}
      <Tabs tabs={tabs.filter((x) => x.show)} active={tab} onChange={setTab} />
      {tab === 'overview' && <Overview patient={p} />}
      {tab === 'appointments' && <Appointments patientId={id} />}
      {tab === 'chart' && <DentalChart patientId={id} />}
      {tab === 'treatments' && <Treatments patientId={id} />}
      {tab === 'notes' && <Notes patientId={id} />}
      {tab === 'files' && <Files patientId={id} />}
      {tab === 'billing' && <PatientBilling patientId={id} balance={p.balance} patient={p} />}
      {booking && <AppointmentModal defaults={{ patient: { id, name } }} onClose={() => setBooking(false)} />}
    </div>
  );
}

function Overview({ patient }: { patient: any }) {
  const { t } = useTranslation();
  const perms = usePerms();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (body: object) => api.patch(`/patients/${patient.id}`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['patient', patient.id] }),
  });
  const archive = useMutation({
    mutationFn: () => api.post(`/patients/${patient.id}/archive`, { archive: !patient.archived_at }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const [dialog, ask] = useAsk();
  return (
    <Card actions={perms.billingWrite && (
      <Button variant="secondary" onClick={async () => (await ask({ message: t('app.confirm') })) && archive.mutate()}>
        {patient.archived_at ? t('patients.unarchive') : t('patients.archive')}
      </Button>
    )}>
      <PatientForm key={patient.updated_at} initial={patientToInput(patient)} disabled={!perms.frontDesk}
        busy={save.isPending} error={save.error} onSubmit={(v) => save.mutate(inputToBody(v))} />
      {save.isSuccess && <div className="alert alert-ok">{t('app.saved')}</div>}
      {dialog}
    </Card>
  );
}

function Appointments({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const me = useSession();
  const list = useQuery({ queryKey: ['patient-appts', patientId], queryFn: () => api.get(`/patients/${patientId}/appointments`) });
  if (list.isLoading) return <Loading />;
  return (
    <Card>
      {list.data.length === 0 ? <Empty>{t('today.empty')}</Empty> : (
        <table className="table">
          <tbody>
            {list.data.map((a: any) => (
              <tr key={a.id}>
                <td>{dateTime(a.starts_at, me.clinic.timezone)}</td>
                <td>{a.dentist_name}</td>
                <td>{a.reason}</td>
                <td><StatusBadge status={a.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

interface Procedure { id: string; name_en: string; name_ar: string; default_price: string }

function useProcedures() {
  return useQuery({ queryKey: ['procedures'], queryFn: () => api.get<Procedure[]>('/settings/procedures') }).data ?? [];
}

function Treatments({ patientId }: { patientId: string }) {
  const { t, i18n } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const qc = useQueryClient();
  const procedures = useProcedures();
  const cur = me.clinic.currency;
  const blank = { procedureId: '', description: '', tooth: '', price: '', discount: '0', status: 'completed' };
  const [form, setForm] = useState(blank);
  const [planOpen, setPlanOpen] = useState(false);
  const pname = (p: Procedure) => (i18n.language === 'ar' ? p.name_ar : p.name_en);

  const list = useQuery({ queryKey: ['treatments', patientId], queryFn: () => api.get(`/patients/${patientId}/treatments`) });
  const plans = useQuery({ queryKey: ['plans', patientId], queryFn: () => api.get(`/patients/${patientId}/plans`) });
  const invalidate = () => qc.invalidateQueries();
  const add = useMutation({
    mutationFn: () => api.post(`/patients/${patientId}/treatments`, {
      procedureId: form.procedureId || null, description: form.description, tooth: form.tooth ? Number(form.tooth) : null,
      price: Number(form.price), discount: Number(form.discount || 0), status: form.status,
    }),
    onSuccess: () => { setForm(blank); void invalidate(); },
  });
  const update = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api.patch(`/treatments/${id}`, { status }),
    onSuccess: invalidate,
  });
  const [dialog, ask] = useAsk();
  const planStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api.post(`/plans/${id}/status`, { status }),
    onSuccess: invalidate,
  });

  function pick(procedureId: string) {
    const p = procedures.find((x) => x.id === procedureId);
    setForm({ ...form, procedureId, description: p ? pname(p) : form.description, price: p ? String(Number(p.default_price)) : form.price });
  }

  return (
    <div className="stack">
      {perms.clinicalWrite && (
        <Card title={t('treatments.add')}>
          <form className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }}>
            <Field label={t('treatments.procedure')}>
              <select value={form.procedureId} onChange={(e) => pick(e.target.value)}>
                <option value="">-</option>
                {procedures.map((p) => <option key={p.id} value={p.id}>{pname(p)}</option>)}
              </select>
            </Field>
            <Field label={t('treatments.description')}><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required /></Field>
            <Field label={t('treatments.tooth')}><input type="number" min={11} max={85} value={form.tooth} onChange={(e) => setForm({ ...form, tooth: e.target.value })} /></Field>
            <Field label={t('treatments.price')}><input type="number" min={0} step="0.001" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required /></Field>
            <Field label={t('treatments.discount')}><input type="number" min={0} step="0.001" value={form.discount} onChange={(e) => setForm({ ...form, discount: e.target.value })} /></Field>
            <Field label={t('treatments.statusLabel')}>
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="completed">{t('status.completed')}</option>
                <option value="planned">{t('status.planned')}</option>
              </select>
            </Field>
            <div className="field-wide"><ErrorBox error={add.error ?? update.error} /></div>
            <div className="field-wide"><Button type="submit" disabled={add.isPending}>{t('app.add')}</Button></div>
          </form>
        </Card>
      )}

      <Card title={t('treatments.title')}>
        {list.isLoading ? <Loading /> : list.data.length === 0 ? <Empty>{t('treatments.empty')}</Empty> : (
          <table className="table">
            <thead><tr><th>{t('billing.date')}</th><th>{t('treatments.description')}</th><th>{t('treatments.tooth')}</th><th>{t('calendar.dentist')}</th><th>{t('treatments.net')}</th><th>{t('treatments.statusLabel')}</th><th /></tr></thead>
            <tbody>
              {list.data.map((x: any) => (
                <tr key={x.id} className={x.status === 'cancelled' ? 'faded' : ''}>
                  <td className="nowrap">{dateOnly(x.performed_at ?? x.created_at, me.clinic.timezone)}</td>
                  <td>{x.description}</td>
                  <td>{x.tooth}{x.surfaces ? ` ${x.surfaces}` : ''}</td>
                  <td>{x.dentist_name}</td>
                  <td className="nowrap">{money(Number(x.price) - Number(x.discount), cur)}</td>
                  <td><StatusBadge status={x.status} /> {x.invoice_number && <small className="muted">{t('treatments.invoiced', { n: x.invoice_number })}</small>}</td>
                  <td className="cell-actions"><div className="row gap end">
                    {perms.clinicalWrite && !x.invoice_id && x.status === 'planned' && (
                      <Button variant="secondary" onClick={() => update.mutate({ id: x.id, status: 'completed' })}>{t('treatments.complete')}</Button>
                    )}
                    {perms.clinicalWrite && !x.invoice_id && x.status !== 'cancelled' && (
                      <Button variant="ghost" onClick={async () => (await ask({ message: `${t('treatments.cancel')}: ${x.description}?`, danger: true })) && update.mutate({ id: x.id, status: 'cancelled' })}>{t('treatments.cancel')}</Button>
                    )}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={t('treatments.plans')} actions={perms.clinicalWrite && <Button variant="secondary" onClick={() => setPlanOpen(!planOpen)}>{t('treatments.newPlan')}</Button>}>
        {planOpen && <PlanForm patientId={patientId} procedures={procedures} onDone={() => setPlanOpen(false)} />}
        <ErrorBox error={planStatus.error} />
        {(plans.data ?? []).length === 0 && !planOpen && <Empty>{t('app.none')}</Empty>}
        {(plans.data ?? []).map((plan: any) => (
          <div key={plan.id} className="plan">
            <div className="row between">
              <div><strong>{plan.title}</strong> <StatusBadge status={plan.status} /> <span className="muted small">{dateOnly(plan.created_at, me.clinic.timezone)} · {plan.created_by_name}</span></div>
              <div className="row gap">
                <strong>{money(plan.total, cur)}</strong>
                {perms.frontDesk && plan.status === 'proposed' && (
                  <>
                    <Button onClick={() => planStatus.mutate({ id: plan.id, status: 'accepted' })}>{t('treatments.accept')}</Button>
                    <Button variant="ghost" onClick={() => planStatus.mutate({ id: plan.id, status: 'rejected' })}>{t('treatments.reject')}</Button>
                  </>
                )}
              </div>
            </div>
            <ul className="plan-items">
              {plan.items.map((i: any) => (
                <li key={i.id} className={i.status === 'cancelled' ? 'faded' : ''}>
                  {i.tooth && <strong>#{i.tooth} </strong>}{i.description} · {money(Number(i.price) - Number(i.discount), cur)} <StatusBadge status={i.status} />
                </li>
              ))}
            </ul>
            {plan.notes && <p className="muted small">{plan.notes}</p>}
          </div>
        ))}
      </Card>
      {dialog}
    </div>
  );
}

function PlanForm({ patientId, procedures, onDone }: { patientId: string; procedures: Procedure[]; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState([{ procedureId: '', description: '', tooth: '', price: '' }]);
  const save = useMutation({
    mutationFn: () => api.post(`/patients/${patientId}/plans`, {
      title, notes,
      items: items.filter((i) => i.description).map((i) => ({
        procedureId: i.procedureId || null, description: i.description, tooth: i.tooth ? Number(i.tooth) : null, price: Number(i.price || 0),
      })),
    }),
    onSuccess: () => { void qc.invalidateQueries(); onDone(); },
  });
  const setItem = (idx: number, patch: Partial<(typeof items)[number]>) => setItems(items.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  const total = items.reduce((s, i) => s + Number(i.price || 0), 0);

  return (
    <form className="stack plan-form" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <Field label={t('treatments.planTitle')}><input value={title} onChange={(e) => setTitle(e.target.value)} required /></Field>
      {items.map((it, idx) => (
        <div key={idx} className="row gap wrap plan-item-row">
          <select value={it.procedureId} onChange={(e) => {
            const p = procedures.find((x) => x.id === e.target.value);
            setItem(idx, { procedureId: e.target.value, description: p ? (i18n.language === 'ar' ? p.name_ar : p.name_en) : it.description, price: p ? String(Number(p.default_price)) : it.price });
          }}>
            <option value="">{t('treatments.procedure')}</option>
            {procedures.map((p) => <option key={p.id} value={p.id}>{i18n.language === 'ar' ? p.name_ar : p.name_en}</option>)}
          </select>
          <input placeholder={t('treatments.description')} value={it.description} onChange={(e) => setItem(idx, { description: e.target.value })} />
          <input className="w-sm" type="number" min={11} max={85} placeholder={t('treatments.tooth')} value={it.tooth} onChange={(e) => setItem(idx, { tooth: e.target.value })} />
          <input className="w-sm" type="number" min={0} step="0.001" placeholder={t('treatments.price')} value={it.price} onChange={(e) => setItem(idx, { price: e.target.value })} />
          <button type="button" className="icon-btn" onClick={() => setItems(items.filter((_, i) => i !== idx))} aria-label={t('app.delete')}>×</button>
        </div>
      ))}
      <div className="row between">
        <Button variant="ghost" onClick={() => setItems([...items, { procedureId: '', description: '', tooth: '', price: '' }])}>+ {t('treatments.addItem')}</Button>
        <strong>{t('app.total')}: {total.toFixed(3)}</strong>
      </div>
      <Field label={t('calendar.notes')}><textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <ErrorBox error={save.error} />
      <div className="row gap"><Button type="submit" disabled={save.isPending}>{t('app.save')}</Button><Button variant="ghost" onClick={onDone}>{t('app.cancel')}</Button></div>
    </form>
  );
}

function Notes({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const qc = useQueryClient();
  const [body, setBody] = useState('');
  const list = useQuery({ queryKey: ['notes', patientId], queryFn: () => api.get(`/patients/${patientId}/notes`) });
  const add = useMutation({
    mutationFn: () => api.post(`/patients/${patientId}/notes`, { body }),
    onSuccess: () => { setBody(''); void qc.invalidateQueries({ queryKey: ['notes', patientId] }); },
  });
  return (
    <div className="stack">
      {perms.clinicalWrite && (
        <Card>
          <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }}>
            <textarea rows={4} placeholder={t('notes.placeholder')} value={body} onChange={(e) => setBody(e.target.value)} required />
            <ErrorBox error={add.error} />
            <div><Button type="submit" disabled={add.isPending}>{t('notes.add')}</Button></div>
          </form>
        </Card>
      )}
      <Card>
        {list.isLoading ? <Loading /> : list.data.length === 0 ? <Empty>{t('notes.empty')}</Empty> : list.data.map((n: any) => (
          <div key={n.id} className="note">
            <div className="muted small">{dateTime(n.created_at, me.clinic.timezone)} · {n.author_name}</div>
            <p>{n.body}</p>
          </div>
        ))}
      </Card>
    </div>
  );
}

function Files({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState('xray');
  const list = useQuery({ queryKey: ['files', patientId], queryFn: () => api.get(`/patients/${patientId}/files`) });
  const upload = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('file', file!);
      return api.post(`/patients/${patientId}/files`, fd);
    },
    onSuccess: () => { setFile(null); void qc.invalidateQueries({ queryKey: ['files', patientId] }); },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/files/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['files', patientId] }),
  });
  const kinds = ['xray', 'photo', 'document', 'other'];
  const [dialog, ask] = useAsk();
  return (
    <div className="stack">
      {perms.frontDesk && (
        <Card>
          <form className="row gap wrap" onSubmit={(e: FormEvent) => { e.preventDefault(); if (file) upload.mutate(); }}>
            <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.dcm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <select value={kind} onChange={(e) => setKind(e.target.value)}>{kinds.map((k) => <option key={k} value={k}>{t(`files.${k}`)}</option>)}</select>
            <Button type="submit" disabled={!file || upload.isPending}>{t('files.upload')}</Button>
          </form>
          <ErrorBox error={upload.error} />
        </Card>
      )}
      <Card>
        {list.isLoading ? <Loading /> : list.data.length === 0 ? <Empty>{t('files.empty')}</Empty> : (
          <table className="table">
            <tbody>
              {list.data.map((f: any) => (
                <tr key={f.id}>
                  <td><a href={`/api/files/${f.id}/download`} target="_blank" rel="noreferrer">{f.original_name}</a></td>
                  <td>{t(`files.${f.kind}`)}</td>
                  <td className="muted small">{(f.size_bytes / 1024).toFixed(0)} KB</td>
                  <td className="muted small">{dateTime(f.created_at, me.clinic.timezone)} · {f.uploaded_by_name}</td>
                  <td className="end">{perms.ownerWrite && <Button variant="ghost" onClick={async () => (await ask({ message: `${t('app.delete')}: ${f.original_name}?`, danger: true })) && remove.mutate(f.id)}>{t('app.delete')}</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {dialog}
    </div>
  );
}
