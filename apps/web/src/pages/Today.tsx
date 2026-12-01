import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { AppointmentModal, type Appointment } from '../components/AppointmentModal';
import { Plus, Armchair, CalendarDays, CheckCircle2, Clock, Wallet } from 'lucide-react';
import { Button, Card, Empty, ErrorBox, Loading, Stat, StatusBadge } from '../components/ui';
import { WhatsAppButton } from '../components/WhatsApp';
import { reminderText } from '../lib/whatsapp';
import { api } from '../lib/api';
import { dateOnly, money, timeOnly } from '../lib/format';
import { usePerms, useSession } from '../lib/session';

const QUICK_NEXT: Record<string, string> = { booked: 'arrived', confirmed: 'arrived', arrived: 'in_chair', in_chair: 'completed' };

export function TodayPage() {
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const tz = me.clinic.timezone;
  const qc = useQueryClient();
  const [open, setOpen] = useState<Appointment | 'new' | null>(null);
  const today = useQuery({ queryKey: ['today'], queryFn: () => api.get('/dashboard/today'), refetchInterval: 60_000 });
  const advance = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api.post(`/appointments/${id}/status`, { status }),
    onSuccess: () => qc.invalidateQueries(),
  });

  if (today.isLoading) return <Loading />;
  if (today.error) return <ErrorBox error={today.error} />;
  const d = today.data;
  const list: Appointment[] = d.appointments;
  const active = list.filter((a) => !['cancelled', 'no_show'].includes(a.status));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{t('today.title')}</h1>
          <p className="muted">{dateOnly(d.date, tz)}</p>
        </div>
        {perms.frontDesk && <Button onClick={() => setOpen('new')}><Plus size={18} aria-hidden /> {t('calendar.newAppointment')}</Button>}
      </div>

      <div className="stats">
        <Stat icon={CalendarDays} tone="blue" label={t('today.appointments')} value={active.length} />
        <Stat icon={Clock} tone="amber" label={t('today.waiting')} value={d.counts.arrived ?? 0} />
        <Stat icon={Armchair} tone="violet" label={t('status.in_chair')} value={d.counts.in_chair ?? 0} />
        <Stat icon={CheckCircle2} tone="green" label={t('today.done')} value={d.counts.completed ?? 0} />
        {perms.reports && <Stat icon={Wallet} tone="teal" label={t('today.collected')} value={money(d.collected, d.currency)} />}
      </div>

      <Card>
        <ErrorBox error={advance.error} />
        {list.length === 0 ? <Empty>{t('today.empty')}</Empty> : (
          <table className="table today-table">
            <tbody>
              {list.map((a) => (
                <tr key={a.id} className={['cancelled', 'no_show'].includes(a.status) ? 'faded' : ''}>
                  <td className="nowrap t-time"><strong>{timeOnly(a.starts_at, tz)}</strong></td>
                  <td className="t-patient">
                    <Link to={`/patients/${a.patient_id}`}>{a.first_name} {a.last_name}</Link>
                    {a.has_alerts && <span className="alert-dot" title={t('patients.alerts')}>⚠</span>}
                    <div className="muted small">{a.reason}</div>
                  </td>
                  <td className="t-dentist"><span className="dot" style={{ background: a.dentist_color }} /> {a.dentist_name}</td>
                  <td className="t-status"><StatusBadge status={a.status} /></td>
                  <td className="cell-actions t-actions"><div className="row gap end">
                    {perms.frontDesk && QUICK_NEXT[a.status] && (
                      <Button onClick={() => advance.mutate({ id: a.id, status: QUICK_NEXT[a.status] })} disabled={advance.isPending}>
                        {t(`status.${QUICK_NEXT[a.status]}`)}
                      </Button>
                    )}
                    {['booked', 'confirmed'].includes(a.status) && (
                      <WhatsAppButton compact phone={a.phone} label={t('wa.reminder')}
                        text={reminderText(me.clinic, a.first_name, a.starts_at)} />
                    )}
                    <Button variant="ghost" onClick={() => setOpen(a)}>{t('app.open')}</Button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {open && <AppointmentModal appointment={open === 'new' ? undefined : open} onClose={() => setOpen(null)} />}
    </div>
  );
}
