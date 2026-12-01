import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button, Card, EinvoiceBadge, ErrorBox, Field, Loading, useAsk } from '../components/ui';
import { api } from '../lib/api';
import { dateTime } from '../lib/format';
import { useSession } from '../lib/session';

interface Settings {
  enabled: boolean; track: 'income' | 'sales'; terms: 'cash' | 'receivable';
  taxNumber: string | null; sellerName: string | null; incomeSource: string | null; clientId: string | null;
  hasSecret: boolean; missing: string[]; live: boolean; sendingAllowed: boolean;
  counts: { accepted: number; total: number };
  open: { id: string; kind: 'invoice' | 'return'; doc_id: string; status: string; errors: string[] | null; attempts: number;
    last_attempt_at: string | null; invoice_id: string; number: number; first_name: string; last_name: string }[];
}

export function EinvoicingSettings() {
  const q = useQuery({
    queryKey: ['einvoicing'],
    queryFn: () => api.get<Settings>('/settings/einvoicing'),
    // Quick while something is being sent (JoFotara answers in a second or two), slow otherwise.
    refetchInterval: (query) => (query.state.data?.open.some((e) => ['pending', 'sending'].includes(e.status)) ? 1500 : 15_000),
  });
  if (q.isLoading || !q.data) return <Loading />;
  return (
    <div className="stack">
      {/* Not keyed on the data: a refresh after saving must not wipe the form or its "Saved" message. */}
      <EinvoicingForm s={q.data} />
      <Problems s={q.data} />
    </div>
  );
}

function EinvoicingForm({ s }: { s: Settings }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [v, setV] = useState({
    enabled: s.enabled, track: s.track, terms: s.terms, taxNumber: s.taxNumber ?? '', sellerName: s.sellerName ?? '',
    incomeSource: s.incomeSource ?? '', clientId: s.clientId ?? '', secretKey: '',
  });
  const save = useMutation({
    mutationFn: () => {
      // Blank fields are left out, so the server answers with what is still missing.
      const body = Object.fromEntries(Object.entries(v).filter(([, val]) => typeof val !== 'string' || val.trim() !== ''));
      return api.patch('/settings/einvoicing', body);
    },
    onSuccess: () => {
      setV((x) => ({ ...x, secretKey: '' }));
      void qc.invalidateQueries({ queryKey: ['einvoicing'] });
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });

  return (
    <Card title={t('einv.title')}>
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <p className="muted">{t('einv.intro')}</p>
        {!s.live && <div className="alert alert-info">{t('einv.testServer')}</div>}
        {s.live && !s.sendingAllowed && <div className="alert alert-warn">{t('einv.blocked')}</div>}
        <div className="alert alert-warn">{t('einv.firstInvoice')}</div>

        <div className="form-grid">
          <Field label={t('einv.track')} wide>
            <select value={v.track} onChange={set('track')} disabled={s.counts.total > 0}>
              <option value="income">{t('einv.income')}</option>
              <option value="sales">{t('einv.sales')}</option>
            </select>
          </Field>
          <Field label={t('einv.terms')} wide>
            <select value={v.terms} onChange={set('terms')}>
              <option value="cash">{t('einv.cash')}</option>
              <option value="receivable">{t('einv.receivable')}</option>
            </select>
          </Field>
          <Field label={t('einv.taxNumber')}><input value={v.taxNumber} onChange={set('taxNumber')} inputMode="numeric" dir="ltr" maxLength={12} /></Field>
          <Field label={t('einv.sellerName')} hint={t('einv.sellerHint')}><input value={v.sellerName} onChange={set('sellerName')} maxLength={200} /></Field>
          <Field label={t('einv.incomeSource')}><input value={v.incomeSource} onChange={set('incomeSource')} inputMode="numeric" dir="ltr" maxLength={20} /></Field>
          <Field label={t('einv.clientId')}><input value={v.clientId} onChange={set('clientId')} dir="ltr" autoComplete="off" /></Field>
          <Field label={t('einv.secretKey')} hint={s.hasSecret ? t('einv.secretSet') : undefined}>
            <input type="password" value={v.secretKey} onChange={set('secretKey')} dir="ltr" autoComplete="new-password"
              placeholder={s.hasSecret ? '••••••••' : ''} />
          </Field>
        </div>
        <p className="muted small">{t('einv.where')}</p>
        <label className="check switch-row">
          <input type="checkbox" checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} />
          <strong>{t('einv.enabled')}</strong>
        </label>
        <ErrorBox error={save.error} />
        {save.isSuccess && <div className="alert alert-ok">{t('app.saved')}</div>}
        <div className="row gap between wrap">
          <Button type="submit" disabled={save.isPending}>{t('app.save')}</Button>
          {s.counts.accepted > 0 && <span className="muted small">{t('einv.accepted', { n: s.counts.accepted })}</span>}
        </div>
      </form>
    </Card>
  );
}

function Problems({ s }: { s: Settings }) {
  const { t } = useTranslation();
  const me = useSession();
  const qc = useQueryClient();
  const [dialog, ask] = useAsk();
  const retry = useMutation({
    mutationFn: (id: string) => api.post(`/einvoices/${id}/retry`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['einvoicing'] }),
  });
  if (!s.enabled && s.open.length === 0) return null;
  return (
    <Card title={t('einv.problems')}>
      <ErrorBox error={retry.error} />
      {s.open.length === 0 ? <p className="empty">{t('einv.none')}</p> : (
        <table className="table">
          <thead><tr><th>{t('einv.invoiceNo')}</th><th>{t('patients.name')}</th><th /><th>{t('einv.attempts')}</th><th /></tr></thead>
          <tbody>
            {s.open.map((e) => (
              <tr key={e.id}>
                <td className="nowrap">
                  <Link to={`/print/invoice/${e.invoice_id}`} target="_blank">#{e.number}</Link>
                  <div className="muted small">{t(`einv.kind.${e.kind}`)} · <span dir="ltr">{e.doc_id}</span></div>
                </td>
                <td>{e.first_name} {e.last_name}</td>
                <td>
                  <EinvoiceBadge status={e.status} />
                  {e.errors && <ul className="error-list">{e.errors.map((m) => <li key={m} dir="auto">{m}</li>)}</ul>}
                </td>
                <td className="muted small">{e.attempts}{e.last_attempt_at && ` · ${dateTime(e.last_attempt_at, me.clinic.timezone)}`}</td>
                <td className="end">
                  {['rejected', 'unknown'].includes(e.status) && (
                    <Button variant="secondary" disabled={retry.isPending} onClick={async () => {
                      if (e.status === 'unknown' && !(await ask({ message: t('einv.retryUnknown') }))) return;
                      retry.mutate(e.id);
                    }}>{t('einv.retry')}</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {dialog}
    </Card>
  );
}
