import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { Button, EinvoiceBadge, ErrorBox, Loading } from '../components/ui';
import { api } from '../lib/api';
import { dateOnly, money } from '../lib/format';
import { useSession } from '../lib/session';

export function InvoicePrintPage() {
  const { id } = useParams() as { id: string };
  const { t } = useTranslation();
  const me = useSession();
  const tz = me.clinic.timezone;
  const inv = useQuery({
    queryKey: ['invoice', id],
    queryFn: () => api.get(`/invoices/${id}`),
    // Freshly issued: JoFotara usually answers within a second or two; show its QR as soon as it does.
    refetchInterval: (q) => ((q.state.data?.einvoices ?? []) as { status: string }[])
      .some((e) => ['pending', 'sending'].includes(e.status)) ? 1500 : false,
  });
  if (inv.isLoading) return <Loading />;
  if (inv.error) return <ErrorBox error={inv.error} />;
  const d = inv.data;
  const cur = d.clinic.currency;
  const live = d.payments.filter((p: any) => !p.voided_at);
  const einv = d.einvoices?.find((e: any) => e.kind === 'invoice');
  const einvReturn = d.einvoices?.find((e: any) => e.kind === 'return');

  return (
    <div className="print-page">
      <div className="no-print row gap print-actions">
        <Button onClick={() => window.print()}>{t('app.print')}</Button>
        <Button variant="ghost" onClick={() => window.close()}>{t('app.close')}</Button>
      </div>
      <header className="print-head">
        <div>
          <h1>{d.clinic.name}</h1>
          {d.clinic.address && <div>{d.clinic.address}</div>}
          {d.clinic.phone && <div dir="ltr" className="align-start">{d.clinic.phone}</div>}
        </div>
        <div className="end-text">
          <h2>{t('billing.invoice')} #{d.number}</h2>
          <div>{t('billing.date')}: {dateOnly(d.issued_at, tz)}</div>
          {d.status === 'void' && <div className="text-danger"><strong>{t('billing.voided')}</strong></div>}
        </div>
      </header>
      <section className="print-patient">
        <strong>{d.first_name} {d.last_name}</strong> · {t('patients.fileNo')} {d.file_no}
      </section>
      <table className="table print-table">
        <thead><tr><th>{t('treatments.description')}</th><th>{t('billing.quantity')}</th><th>{t('billing.unitPrice')}</th><th>{t('billing.total')}</th></tr></thead>
        <tbody>
          {d.items.map((i: any) => (
            <tr key={i.id}><td>{i.description}</td><td>{i.quantity}</td><td>{money(i.unit_price, cur)}</td><td>{money(i.line_total, cur)}</td></tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td colSpan={3}>{t('billing.subtotal')}</td><td>{money(d.subtotal, cur)}</td></tr>
          {Number(d.discount) > 0 && <tr><td colSpan={3}>{t('billing.discount')}</td><td>-{money(d.discount, cur)}</td></tr>}
          <tr className="strong"><td colSpan={3}>{t('billing.total')}</td><td>{money(d.total, cur)}</td></tr>
          <tr><td colSpan={3}>{t('billing.paid')}</td><td>{money(d.paid, cur)}</td></tr>
          <tr className="strong"><td colSpan={3}>{t('billing.balance')}</td><td>{money(d.balance, cur)}</td></tr>
        </tfoot>
      </table>
      {einv && (
        <section className="einv-block">
          {einv.qr_image && <img src={einv.qr_image} alt={t('einv.qrTitle')} width={132} height={132} />}
          <div className="stack-sm">
            <strong>{t('einv.qrTitle')}</strong>
            <span className="small" dir="ltr">{einv.doc_id}</span>
            <span className="no-print"><EinvoiceBadge status={einv.status} /></span>
            {einvReturn && <span className="small">{t('einv.returnSent')} (<span dir="ltr">{einvReturn.doc_id}</span>) <span className="no-print"><EinvoiceBadge status={einvReturn.status} /></span></span>}
          </div>
        </section>
      )}
      {live.length > 0 && (
        <section>
          <h3>{t('billing.payments')}</h3>
          <table className="table">
            <tbody>
              {live.map((p: any) => (
                <tr key={p.id}><td>{dateOnly(p.received_at, tz)}</td><td>{t(`billing.m.${p.method}`)}</td><td>{money(p.amount, cur)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
