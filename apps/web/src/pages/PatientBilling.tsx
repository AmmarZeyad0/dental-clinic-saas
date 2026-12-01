import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button, Card, EinvoiceBadge, Empty, ErrorBox, Field, StatusBadge, useAsk } from '../components/ui';
import { api, qs } from '../lib/api';
import { dateOnly, dateTime, money } from '../lib/format';
import { usePerms, useSession } from '../lib/session';
import { balanceMessage } from '../lib/whatsapp';
import { WhatsAppButton } from '../components/WhatsApp';

const METHODS = ['cash', 'card', 'cliq', 'bank_transfer', 'other'];

export function PatientBilling({ patientId, balance, patient }: { patientId: string; balance: string; patient: { first_name: string; phone: string | null } }) {
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const qc = useQueryClient();
  const cur = me.clinic.currency;
  const tz = me.clinic.timezone;

  const billable = useQuery({ queryKey: ['billable', patientId], queryFn: () => api.get(`/patients/${patientId}/billable`) });
  const invoices = useQuery({ queryKey: ['invoices', patientId], queryFn: () => api.get(`/invoices${qs({ patientId })}`) });
  const payments = useQuery({ queryKey: ['payments', patientId], queryFn: () => api.get(`/patients/${patientId}/payments`) });

  const [selected, setSelected] = useState<string[]>([]);
  const [discount, setDiscount] = useState('0');
  const [extra, setExtra] = useState({ description: '', quantity: '1', unitPrice: '', tax: 'Z' });
  const salesTax = me.clinic.jofotara_enabled && me.clinic.jofotara_track === 'sales';
  const [pay, setPay] = useState({ amount: '', method: 'cash', invoiceId: '', reference: '' });

  const invalidate = () => qc.invalidateQueries();
  const createInvoice = useMutation({
    mutationFn: () => api.post<{ id: string }>('/invoices', {
      patientId, treatmentIds: selected, discount: Number(discount || 0),
      extraItems: extra.description && extra.unitPrice ? [{
        description: extra.description, quantity: Number(extra.quantity || 1), unitPrice: Number(extra.unitPrice),
        ...(['Z', 'O'].includes(extra.tax) ? { taxCategory: extra.tax, taxRate: 0 } : { taxCategory: 'S', taxRate: Number(extra.tax) }),
      }] : [],
    }),
    onSuccess: (res) => {
      // Ready to take payment for the invoice just issued: reception only presses "Record payment".
      const total = Math.max(selectedTotal, 0);
      setSelected([]); setDiscount('0'); setExtra({ description: '', quantity: '1', unitPrice: '', tax: 'Z' });
      setPay((p) => ({ ...p, invoiceId: res.id, amount: total > 0 ? String(Number(total.toFixed(3))) : p.amount }));
      void invalidate();
    },
  });
  const recordPayment = useMutation({
    mutationFn: () => api.post('/payments', {
      patientId, amount: Number(pay.amount), method: pay.method, invoiceId: pay.invoiceId || null, reference: pay.reference || null,
    }),
    onSuccess: () => { setPay({ amount: '', method: 'cash', invoiceId: '', reference: '' }); void invalidate(); },
  });
  const voidInvoice = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.post(`/invoices/${id}/void`, { reason }),
    onSuccess: invalidate,
  });
  const voidPayment = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.post(`/payments/${id}/void`, { reason }),
    onSuccess: invalidate,
  });

  const items = billable.data ?? [];
  const selectedTotal = items.filter((i: any) => selected.includes(i.id)).reduce((s: number, i: any) => s + Number(i.price) - Number(i.discount), 0)
    + (extra.unitPrice ? Number(extra.unitPrice) * Number(extra.quantity || 1) : 0) - Number(discount || 0);
  const unpaid = (invoices.data ?? []).filter((i: any) => i.status === 'issued' && Number(i.balance) > 0);

  const [dialog, ask] = useAsk();
  const askReason = () => ask({ message: t('billing.voidReason'), input: 'text', minLength: 3, danger: true });

  return (
    <div className="stack">
      <div className="stats">
        <div className="stat"><span>{t('patients.balance')}</span><strong className={Number(balance) > 0 ? 'text-danger' : ''}>{money(balance, cur)}</strong></div>
        {Number(balance) > 0 && (
          <WhatsAppButton phone={patient.phone} label={t('wa.balance')} text={balanceMessage(me.clinic, patient.first_name, balance)} />
        )}
      </div>

      {perms.billingWrite && (
        <Card title={t('billing.createInvoice')}>
          <p className="muted small">{t('billing.billable')}</p>
          {items.length === 0 ? <Empty>{t('billing.nothingToBill')}</Empty> : (
            <table className="table">
              <tbody>
                {items.map((i: any) => (
                  <tr key={i.id}>
                    <td><input type="checkbox" checked={selected.includes(i.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, i.id] : selected.filter((x) => x !== i.id))} /></td>
                    <td>{i.description}{i.tooth ? ` #${i.tooth}` : ''}</td>
                    <td className="muted small">{dateOnly(i.performed_at, tz)} · {i.dentist_name}</td>
                    <td className="end nowrap">{money(Number(i.price) - Number(i.discount), cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <form className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); createInvoice.mutate(); }}>
            <Field label={t('billing.extraItem')}><input value={extra.description} onChange={(e) => setExtra({ ...extra, description: e.target.value })} /></Field>
            <Field label={t('billing.quantity')}><input type="number" min={1} value={extra.quantity} onChange={(e) => setExtra({ ...extra, quantity: e.target.value })} /></Field>
            <Field label={t('billing.unitPrice')}><input type="number" min={0} step="0.001" value={extra.unitPrice} onChange={(e) => setExtra({ ...extra, unitPrice: e.target.value })} /></Field>
            {salesTax && (
              <Field label={t('einv.tax')}>
                <select value={extra.tax} onChange={(e) => setExtra({ ...extra, tax: e.target.value })}>
                  {['Z', 'O', '16', '10', '8', '7', '5', '4', '3', '2', '1'].map((o) => (
                    <option key={o} value={o}>{o === 'Z' ? t('einv.exempt') : o === 'O' ? t('einv.zero') : `${o}%`}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label={t('billing.discount')}><input type="number" min={0} step="0.001" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
            <div className="field-wide row between">
              <strong>{t('billing.total')}: {money(Math.max(selectedTotal, 0), cur)}</strong>
              <Button type="submit" disabled={createInvoice.isPending || (!selected.length && !(extra.description && extra.unitPrice))}>{t('billing.createInvoice')}</Button>
            </div>
            <div className="field-wide"><ErrorBox error={createInvoice.error} /></div>
          </form>
        </Card>
      )}

      {perms.billingWrite && (
        <Card title={t('billing.recordPayment')}>
          <form className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); recordPayment.mutate(); }}>
            <Field label={t('billing.amount')}><input type="number" min={0.001} step="0.001" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} required /></Field>
            <Field label={t('billing.method')}>
              <select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
                {METHODS.map((m) => <option key={m} value={m}>{t(`billing.m.${m}`)}</option>)}
              </select>
            </Field>
            <Field label={t('billing.applyTo')}>
              <select value={pay.invoiceId} onChange={(e) => {
                const inv = unpaid.find((i: any) => i.id === e.target.value);
                setPay({ ...pay, invoiceId: e.target.value, amount: inv && !pay.amount ? String(Number(inv.balance)) : pay.amount });
              }}>
                <option value="">{t('billing.noInvoice')}</option>
                {unpaid.map((i: any) => <option key={i.id} value={i.id}>#{i.number} · {money(i.balance, cur)}</option>)}
              </select>
            </Field>
            <Field label={t('billing.reference')}><input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></Field>
            <div className="field-wide"><ErrorBox error={recordPayment.error} /></div>
            <div className="field-wide"><Button type="submit" disabled={recordPayment.isPending}>{t('billing.recordPayment')}</Button></div>
          </form>
        </Card>
      )}

      <Card title={t('billing.invoices')}>
        <ErrorBox error={voidInvoice.error} />
        {(invoices.data ?? []).length === 0 ? <Empty>{t('app.none')}</Empty> : (
          <table className="table">
            <thead><tr><th>{t('billing.number')}</th><th>{t('billing.date')}</th><th>{t('billing.total')}</th><th>{t('billing.balance')}</th><th /><th /></tr></thead>
            <tbody>
              {invoices.data.map((i: any) => (
                <tr key={i.id} className={i.status === 'void' ? 'faded' : ''}>
                  <td>#{i.number}</td>
                  <td>{dateOnly(i.issued_at, tz)}</td>
                  <td>{money(i.total, cur)}</td>
                  <td className={Number(i.balance) > 0 && i.status === 'issued' ? 'text-danger' : ''}>{money(i.balance, cur)}</td>
                  <td><StatusBadge status={i.status} /> <EinvoiceBadge status={i.einvoice_status} /></td>
                  <td className="cell-actions"><div className="row gap end">
                    <Link className="btn btn-ghost" to={`/print/invoice/${i.id}`} target="_blank">{t('app.print')}</Link>
                    {perms.ownerWrite && i.status === 'issued' && (
                      <Button variant="ghost" onClick={async () => { const reason = await askReason(); if (reason) voidInvoice.mutate({ id: i.id, reason }); }}>{t('billing.void')}</Button>
                    )}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={t('billing.payments')}>
        <ErrorBox error={voidPayment.error} />
        {(payments.data ?? []).length === 0 ? <Empty>{t('app.none')}</Empty> : (
          <table className="table">
            <tbody>
              {payments.data.map((p: any) => (
                <tr key={p.id} className={p.voided_at ? 'faded' : ''}>
                  <td>{dateTime(p.received_at, tz)}</td>
                  <td>{money(p.amount, cur)}</td>
                  <td>{t(`billing.m.${p.method}`)} {p.reference && <small className="muted">({p.reference})</small>}</td>
                  <td>{p.invoice_number ? `#${p.invoice_number}` : ''}</td>
                  <td className="muted small">{p.received_by_name}</td>
                  <td className="end">
                    {p.voided_at ? <span className="muted small">{t('billing.voided')}</span>
                      : perms.ownerWrite && <Button variant="ghost" onClick={async () => { const reason = await askReason(); if (reason) voidPayment.mutate({ id: p.id, reason }); }}>{t('billing.void')}</Button>}
                  </td>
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
