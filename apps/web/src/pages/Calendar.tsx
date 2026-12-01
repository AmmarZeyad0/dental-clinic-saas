import { useQuery } from '@tanstack/react-query';
import { useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AppointmentModal, useDentists, type Appointment } from '../components/AppointmentModal';
import { Plus } from 'lucide-react';
import { Button, Empty, ErrorBox } from '../components/ui';
import { api, qs } from '../lib/api';
import { addDays, dateOnly, fromMinutes, timeOnly, todayIn, toMinutes, zonedParts, zonedToUtc } from '../lib/format';
import { usePerms, useSession } from '../lib/session';

const PX_PER_MIN = 1.6;
const SLOT = 15;

export function CalendarPage() {
  const { t, i18n } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const tz = me.clinic.timezone;
  const rtl = i18n.language === 'ar';
  const [day, setDay] = useState(todayIn(tz));
  const [modal, setModal] = useState<{ appt?: Appointment; dentistId?: string; time?: string } | null>(null);
  const dentists = useDentists();

  const from = zonedToUtc(day, '00:00', tz).toISOString();
  const to = zonedToUtc(addDays(day, 1), '00:00', tz).toISOString();
  const appts = useQuery({
    queryKey: ['appointments', from],
    queryFn: () => api.get<Appointment[]>(`/appointments${qs({ from, to })}`),
    refetchInterval: 60_000,
  });

  // Stretch the visible day if an appointment falls outside working hours.
  let startMin = toMinutes(me.clinic.day_start);
  let endMin = toMinutes(me.clinic.day_end);
  for (const a of appts.data ?? []) {
    const s = zonedParts(a.starts_at, tz);
    const e = zonedParts(a.ends_at, tz);
    if (s.day === day) startMin = Math.min(startMin, Math.floor(s.minutes / 60) * 60);
    endMin = Math.max(endMin, e.day === day ? Math.ceil(e.minutes / 60) * 60 : 24 * 60);
  }
  const height = (endMin - startMin) * PX_PER_MIN;
  const hours: number[] = [];
  for (let m = startMin; m < endMin; m += 60) hours.push(m);

  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  const closedDay = !me.clinic.working_days.includes(weekday);

  function onColumnClick(e: MouseEvent<HTMLDivElement>, dentistId: string) {
    if (!perms.frontDesk || e.target !== e.currentTarget) return;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const minute = startMin + Math.floor(y / PX_PER_MIN / SLOT) * SLOT;
    setModal({ dentistId, time: fromMinutes(minute) });
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{t('calendar.title')}</h1>
          <p className="muted">
            {t(`settings.days.${weekday}`)} · {dateOnly(day)}
          </p>
        </div>
        <div className="row gap">
          <Button variant="secondary" onClick={() => setDay(addDays(day, -1))} aria-label={t('calendar.prev')}>{rtl ? '›' : '‹'}</Button>
          <Button variant="secondary" onClick={() => setDay(todayIn(tz))}>{t('calendar.today')}</Button>
          <Button variant="secondary" onClick={() => setDay(addDays(day, 1))} aria-label={t('calendar.next')}>{rtl ? '‹' : '›'}</Button>
          <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
          {perms.frontDesk && <Button onClick={() => setModal({})}><Plus size={18} aria-hidden /> {t('calendar.newAppointment')}</Button>}
        </div>
      </div>
      <ErrorBox error={appts.error} />
      {dentists.length === 0 ? <Empty>{t('calendar.noDentists')}</Empty> : (
        <div className={`calendar${closedDay ? ' calendar-closed' : ''}`}>
          <div className="cal-header">
            <div className="cal-gutter" />
            {dentists.map((d) => (
              <div key={d.id} className="cal-col-head"><span className="dot" style={{ background: d.color }} /> {d.full_name}</div>
            ))}
          </div>
          <div className="cal-body">
            <div className="cal-gutter" style={{ height }}>
              {hours.map((m) => (
                <div key={m} className="cal-hour" style={{ top: (m - startMin) * PX_PER_MIN }}>{fromMinutes(m)}</div>
              ))}
            </div>
            {dentists.map((d) => (
              <div key={d.id} className="cal-col" style={{ height, backgroundSize: `100% ${60 * PX_PER_MIN}px` }}
                onClick={(e) => onColumnClick(e, d.id)}>
                {(appts.data ?? []).filter((a) => a.dentist_id === d.id).map((a) => {
                  const s = zonedParts(a.starts_at, tz);
                  const top = (s.day === day ? s.minutes : 0) - startMin;
                  const dur = (new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60000;
                  const faded = ['cancelled', 'no_show'].includes(a.status);
                  return (
                    <button key={a.id} type="button" className={`cal-appt status-${a.status}${faded ? ' faded' : ''}`}
                      style={{ top: top * PX_PER_MIN, height: Math.max(dur * PX_PER_MIN - 2, 18), borderInlineStartColor: d.color }}
                      onClick={() => setModal({ appt: a })}>
                      <strong>{a.has_alerts && '⚠ '}{timeOnly(a.starts_at, tz)} {a.first_name} {a.last_name}</strong>
                      {dur >= 30 && <span>{a.reason ?? ''} · {t(`status.${a.status}`)}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
      {modal && (
        <AppointmentModal appointment={modal.appt} defaults={{ dentistId: modal.dentistId, day, time: modal.time }} onClose={() => setModal(null)} />
      )}
    </div>
  );
}
