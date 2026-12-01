import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Card, EinvoiceBadge, Empty, ErrorBox, Loading, StatusBadge } from '../components/ui';
import { api, qs } from '../lib/api';
import { dateOnly, money } from '../lib/format';
import { useSession } from '../lib/session';
import { balanceMessage } from '../lib/whatsapp';
import { WhatsAppButton } from '../components/WhatsApp';

export function BillingPage() {
  const { t } = useTranslation();
  const me = useSession();
  const cur = me.clinic.currency;
  const [unpaid, setUnpaid] = useState(true);
  const invoices = useQuery({ queryKey: ['invoices', 'all', unpaid], queryFn: () => api.get(`/invoices${qs({ unpaid: unpaid || undefined, limit: 200 })}`) });
  const outstanding = useQuery({ queryKey: ['outstanding'], queryFn: () => api.get('/reports/outstanding') });

  return (
    <div className="page">
      <div className="page-head"><h1>{t('billing.title')}</h1></div>
      <div className="grid-2">
        <Card title={t('billing.invoices')} actions={<label className="check"><input type="checkbox" checked={unpaid} onChange={(e) => setUnpaid(e.target.checked)} /> {t('billing.unpaidOnly')}</label>}>
          {invoices.isLoading ? <Loading /> : invoices.error ? <ErrorBox error={invoices.error} /> : invoices.data.length === 0 ? <Empty>{t('app.none')}</Empty> : (
            <table className="table">
              <thead><tr><th>{t('billing.number')}</th><th>{t('patients.name')}</th><th>{t('billing.date')}</th><th>{t('billing.total')}</th><th>{t('billing.balance')}</th><th /></tr></thead>
              <tbody>
                {invoices.data.map((i: any) => (
                  <tr key={i.id} className={i.status === 'void' ? 'faded' : ''}>
                    <td><Link to={`/print/invoice/${i.id}`} target="_blank">#{i.number}</Link></td>
                    <td><Link to={`/patients/${i.patient_id}`}>{i.first_name} {i.last_name}</Link></td>
                    <td>{dateOnly(i.issued_at, me.clinic.timezone)}</td>
                    <td className="nowrap">{money(i.total, cur)}</td>
                    <td className="nowrap">{money(i.balance, cur)}</td>
                    <td><StatusBadge status={i.status} /> <EinvoiceBadge status={i.einvoice_status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card title={t('billing.outstanding')}>
          {outstanding.isLoading ? <Loading /> : (outstanding.data ?? []).length === 0 ? <Empty>{t('app.none')}</Empty> : (
            <table className="table">
              <tbody>
                {outstanding.data.map((p: any) => (
                  <tr key={p.id}>
                    <td><Link to={`/patients/${p.id}`}>{p.first_name} {p.last_name}</Link> <small className="muted">#{p.file_no}</small></td>
                    <td dir="ltr" className="align-start">{p.phone}</td>
                    <td className="end nowrap text-danger">{money(p.balance, cur)}</td>
                    <td className="end"><WhatsAppButton compact phone={p.phone} label={t('wa.balance')} text={balanceMessage(me.clinic, p.first_name, p.balance)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
