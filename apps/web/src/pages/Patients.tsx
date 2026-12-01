import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { DuplicateWarning, isDuplicate } from '../components/DuplicateWarning';
import { inputToBody, PatientForm, patientToInput } from '../components/PatientForm';
import { Search, UserPlus } from 'lucide-react';
import { Button, Card, Empty, ErrorBox, Field, Loading, Modal } from '../components/ui';
import { api, qs } from '../lib/api';
import { ageFrom, dateOnly } from '../lib/format';
import { usePerms, useSession } from '../lib/session';

export function PatientsPage() {
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [archived, setArchived] = useState(false);
  const [modal, setModal] = useState<'new' | 'import' | null>(null);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);

  const list = useQuery({
    queryKey: ['patients', debounced, archived],
    queryFn: () => api.get(`/patients${qs({ q: debounced, archived: archived || undefined, limit: 100 })}`),
  });
  const [draft, setDraft] = useState<object | null>(null);
  const create = useMutation({
    mutationFn: (body: object) => { setDraft(body); return api.post<{ id: string }>('/patients', body); },
    onSuccess: (res) => { void qc.invalidateQueries({ queryKey: ['patients'] }); navigate(`/patients/${res.id}`); },
  });

  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('patients.title')}</h1>
        <div className="row gap">
          {perms.billingWrite && <Button variant="secondary" onClick={() => setModal('import')}>{t('patients.import')}</Button>}
          {perms.frontDesk && <Button onClick={() => setModal('new')}><UserPlus size={18} aria-hidden /> {t('patients.new')}</Button>}
        </div>
      </div>
      <div className="row gap toolbar">
        <div className="search-wrap"><Search size={18} aria-hidden className="search-icon" /><input className="search" type="search" placeholder={t('patients.searchHint')} value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></div>
        <label className="check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> {t('patients.archived')}</label>
      </div>
      <Card>
        {list.isLoading ? <Loading /> : list.error ? <ErrorBox error={list.error} /> : list.data.length === 0 ? <Empty>{t('patients.empty')}</Empty> : (
          <table className="table">
            <thead>
              <tr><th>{t('patients.fileNo')}</th><th>{t('patients.name')}</th><th>{t('patients.phone')}</th><th>{t('patients.age')}</th><th>{t('patients.lastVisit')}</th></tr>
            </thead>
            <tbody>
              {list.data.map((p: any) => (
                <tr key={p.id} className="clickable" onClick={() => navigate(`/patients/${p.id}`)}>
                  <td>{p.file_no}</td>
                  <td>
                    <Link to={`/patients/${p.id}`}>{p.first_name} {p.last_name}</Link>
                    {p.has_alerts && <span className="alert-dot" title={t('patients.alerts')}>⚠</span>}
                  </td>
                  <td dir="ltr" className="align-start">{p.phone}</td>
                  <td>{ageFrom(p.date_of_birth) ?? ''}</td>
                  <td>{dateOnly(p.last_visit_at, me.clinic.timezone)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {modal === 'new' && (
        <Modal title={t('patients.new')} onClose={() => setModal(null)} wide>
          <PatientForm isNew initial={patientToInput()} busy={create.isPending}
            error={isDuplicate(create.error) ? null : create.error}
            notice={<DuplicateWarning error={create.error} busy={create.isPending}
              onCreateAnyway={() => draft && create.mutate({ ...draft, confirmDuplicate: true })} />}
            onSubmit={(v, consent) => create.mutate({ ...inputToBody(v), consent })} />
        </Modal>
      )}
      {modal === 'import' && <ImportModal onClose={() => setModal(null)} />}
    </div>
  );
}

function ImportModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [csv, setCsv] = useState('');
  const [consent, setConsent] = useState(false);
  const run = useMutation({
    mutationFn: () => api.post<{ imported: number }>('/patients/import', { csv, consentConfirmed: consent }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['patients'] }),
  });
  return (
    <Modal title={t('patients.import')} onClose={onClose}>
      <div className="stack">
        <p className="muted small">{t('patients.importHelp')}</p>
        <Field label="CSV">
          <input type="file" accept=".csv,text/csv" onChange={async (e) => setCsv((await e.target.files?.[0]?.text()) ?? '')} />
        </Field>
        <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> {t('patients.importConsent')}</label>
        <ErrorBox error={run.error} />
        {run.data && <div className="alert alert-ok">{t('patients.imported', { count: run.data.imported })}</div>}
        <div className="row gap">
          <Button disabled={!csv || !consent || run.isPending} onClick={() => run.mutate()}>{t('patients.import')}</Button>
          <Button variant="ghost" onClick={onClose}>{t('app.close')}</Button>
        </div>
      </div>
    </Modal>
  );
}
