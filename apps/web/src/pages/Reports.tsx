import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, ErrorBox, Field, Loading } from '../components/ui';
import { api, qs } from '../lib/api';
import { addDays, money, timeOnly, todayIn } from '../lib/format';
import { usePerms, useSession } from '../lib/session';

export function ReportsPage() {
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const tz = me.clinic.timezone;
  const cur = me.clinic.currency;
  const [day, setDay] = useState(todayIn(tz));
  const [from, setFrom] = useState(addDays(todayIn(tz), -29));
  const [to, setTo] = useState(todayIn(tz));

  const daily = useQuery({ queryKey: ['report-daily', day], queryFn: () => api.get(`/reports/daily${qs({ date: day })}`) });
  const summary = useQuery({
    queryKey: ['report-summary', from, to],
    queryFn: () => api.get(`/reports/summary${qs({ from, to })}`),
    enabled: perms.owner,
  });

  const d = daily.data;
  const s = summary.data;
  const noShowRate = s && s.appointments.total ? Math.round((s.appointments.no_show / s.appointments.total) * 100) : 0;

  return (
    <div className="page">
      <div className="page-head"><h1>{t('reports.title')}</h1></div>
      <Card title={t('reports.daily')} actions={<input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />}>
        {daily.isLoading ? <Loading /> : daily.error ? <ErrorBox error={daily.error} /> : (
          <div className="stack">
            <div className="stats">
              <div className="stat"><span>{t('reports.collected')}</span><strong>{money(d.collected, cur)}</strong></div>
              {d.byMethod.map((m: any) => (
                <div key={m.method} className="stat"><span>{t(`billing.m.${m.method}`)} ({m.count})</span><strong>{money(m.total, cur)}</strong></div>
              ))}
              <div className="stat"><span>{t('reports.invoicesIssued')} ({d.invoices.count})</span><strong>{money(d.invoices.total, cur)}</strong></div>
            </div>
            <table className="table">
              <tbody>
                {d.payments.map((p: any) => (
                  <tr key={p.id}>
                    <td>{timeOnly(p.received_at, tz)}</td>
                    <td>{p.first_name} {p.last_name} <small className="muted">#{p.file_no}</small></td>
                    <td>{t(`billing.m.${p.method}`)}</td>
                    <td>{p.invoice_number ? `#${p.invoice_number}` : ''}</td>
                    <td className="muted small">{p.received_by_name}</td>
                    <td className="end nowrap">{money(p.amount, cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {perms.owner && (
        <Card title={t('reports.summary')} actions={
          <div className="row gap">
            <Field label={t('reports.from')}><input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></Field>
            <Field label={t('reports.to')}><input type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></Field>
          </div>
        }>
          {summary.isLoading ? <Loading /> : summary.error ? <ErrorBox error={summary.error} /> : s && (
            <div className="stack">
              <div className="stats">
                <div className="stat"><span>{t('reports.collected')}</span><strong>{money(s.collected, cur)}</strong></div>
                <div className="stat"><span>{t('reports.appointments')}</span><strong>{s.appointments.completed} / {s.appointments.total}</strong></div>
                <div className="stat"><span>{t('reports.noShowRate')}</span><strong>{noShowRate}%</strong></div>
                <div className="stat"><span>{t('reports.newPatients')}</span><strong>{s.newPatients}</strong></div>
                <div className="stat"><span>{t('reports.outstanding')}</span><strong className="text-danger">{money(s.outstanding, cur)}</strong></div>
              </div>
              <h4>{t('reports.production')}</h4>
              <table className="table">
                <thead><tr><th>{t('calendar.dentist')}</th><th>{t('reports.treatmentsDone')}</th><th>{t('app.total')}</th></tr></thead>
                <tbody>
                  {s.byDentist.map((r: any) => (
                    <tr key={r.id}><td>{r.full_name}</td><td>{r.treatments}</td><td className="nowrap">{money(r.production, cur)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
