import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { dateOnly } from '../lib/format';
import { usePerms, useSession } from '../lib/session';
import { Button, Card, ErrorBox, Field, Loading } from './ui';

const CONDITIONS = ['caries', 'filled', 'crown', 'missing', 'root_canal', 'implant', 'bridge', 'extraction_needed', 'fractured', 'other'];

// FDI layout as the dentist faces the patient: patient's right on the viewer's left.
const PERMANENT = {
  upper: [[18, 17, 16, 15, 14, 13, 12, 11], [21, 22, 23, 24, 25, 26, 27, 28]],
  lower: [[48, 47, 46, 45, 44, 43, 42, 41], [31, 32, 33, 34, 35, 36, 37, 38]],
};
const PRIMARY = {
  upper: [[55, 54, 53, 52, 51], [61, 62, 63, 64, 65]],
  lower: [[85, 84, 83, 82, 81], [71, 72, 73, 74, 75]],
};

interface Entry { id: string; tooth: number; surfaces: string | null; condition: string; notes: string | null; recorded_at: string; resolved_at: string | null; recorded_by_name: string }

export function DentalChart({ patientId }: { patientId: string }) {
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const qc = useQueryClient();
  const [primary, setPrimary] = useState(false);
  const [tooth, setTooth] = useState<number | null>(null);
  const [condition, setCondition] = useState('caries');
  const [surfaces, setSurfaces] = useState('');
  const [notes, setNotes] = useState('');

  const chart = useQuery({ queryKey: ['chart', patientId], queryFn: () => api.get<Entry[]>(`/patients/${patientId}/chart`) });
  const add = useMutation({
    mutationFn: () => api.post(`/patients/${patientId}/chart`, { tooth, condition, surfaces: surfaces || null, notes }),
    onSuccess: () => { setSurfaces(''); setNotes(''); void qc.invalidateQueries({ queryKey: ['chart', patientId] }); },
  });
  const resolve = useMutation({
    mutationFn: (id: string) => api.post(`/chart/${id}/resolve`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['chart', patientId] }),
  });

  if (chart.isLoading) return <Loading />;
  const entries = chart.data ?? [];
  const current = new Map<number, string>();
  for (const e of [...entries].reverse()) if (!e.resolved_at) current.set(e.tooth, e.condition);
  const layout = primary ? PRIMARY : PERMANENT;

  const row = (teeth: number[][]) => (
    <div className="teeth-row">
      {teeth.map((half, i) => (
        <div key={i} className="teeth-half">
          {half.map((n) => (
            <button key={n} type="button" className={`tooth cond-${current.get(n) ?? 'none'}${tooth === n ? ' tooth-selected' : ''}`}
              onClick={() => setTooth(n)} title={current.get(n) ? t(`chart.c.${current.get(n)}`) : ''}>
              <span className="tooth-num">{n}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    if (tooth) add.mutate();
  }

  return (
    <div className="stack">
      <Card actions={<label className="check"><input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)} /> {t('chart.primary')}</label>}>
        {/* The chart keeps the clinical orientation in both languages. */}
        <div className="chart" dir="ltr">
          <div className="chart-label">{t('chart.upper')}</div>
          {row(layout.upper)}
          <div className="chart-divider" />
          {row(layout.lower)}
          <div className="chart-label">{t('chart.lower')}</div>
          <div className="row between muted small"><span>{t('chart.right')}</span><span>{t('chart.left')}</span></div>
        </div>
        <div className="legend">
          {CONDITIONS.map((c) => <span key={c} className="legend-item"><span className={`swatch cond-${c}`} />{t(`chart.c.${c}`)}</span>)}
        </div>
      </Card>
      {perms.clinicalWrite && (
        <Card title={tooth ? `${t('chart.tooth')} ${tooth}` : t('chart.selectTooth')}>
          <form className="form-grid" onSubmit={submit}>
            <Field label={t('chart.condition')}>
              <select value={condition} onChange={(e) => setCondition(e.target.value)}>
                {CONDITIONS.map((c) => <option key={c} value={c}>{t(`chart.c.${c}`)}</option>)}
              </select>
            </Field>
            <Field label={t('chart.surfaces')}><input value={surfaces} onChange={(e) => setSurfaces(e.target.value.toUpperCase())} maxLength={5} dir="ltr" /></Field>
            <Field label={t('calendar.notes')} wide><input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></Field>
            <div className="field-wide"><ErrorBox error={add.error} /></div>
            <div className="field-wide"><Button type="submit" disabled={!tooth || add.isPending}>{t('chart.addCondition')}</Button></div>
          </form>
        </Card>
      )}
      <Card title={t('chart.history')}>
        <table className="table">
          <tbody>
            {entries.filter((e) => !tooth || e.tooth === tooth).map((e) => (
              <tr key={e.id} className={e.resolved_at ? 'faded' : ''}>
                <td><strong>{e.tooth}</strong> {e.surfaces}</td>
                <td><span className={`swatch cond-${e.condition}`} /> {t(`chart.c.${e.condition}`)}</td>
                <td>{e.notes}</td>
                <td className="muted small">{dateOnly(e.recorded_at, me.clinic.timezone)} · {e.recorded_by_name}</td>
                <td className="end">
                  {e.resolved_at ? <span className="muted small">{t('chart.resolved')}</span>
                    : perms.clinicalWrite && <Button variant="ghost" onClick={() => resolve.mutate(e.id)}>{t('chart.resolve')}</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
