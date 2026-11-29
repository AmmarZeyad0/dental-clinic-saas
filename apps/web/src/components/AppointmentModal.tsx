import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { zonedParts, zonedToUtc } from '../lib/format';
import { usePerms, useSession } from '../lib/session';
import { Button, ErrorBox, Field, Modal, StatusBadge } from './ui';

export interface Appointment {
  id: string; patient_id: string; dentist_id: string; starts_at: string; ends_at: string; status: string;
  reason: string | null; notes: string | null; first_name: string; last_name: string; phone: string | null;
  file_no: number; has_alerts: boolean; dentist_name: string; dentist_color: string; reminder_sent_at: string | null;
}

export interface Staff { id: string; full_name: string; role: string; color: string; active: boolean; email: string; phone: string | null; mfa_enabled: boolean }

const NEXT: Record<string, string[]> = {
  booked: ['confirmed', 'arrived', 'no_show', 'cancelled'],
  confirmed: ['arrived', 'no_show', 'cancelled', 'booked'],
  arrived: ['in_chair', 'completed', 'cancelled'],
  in_chair: ['completed', 'arrived'],
  completed: ['in_chair'],
  no_show: ['booked'],
  cancelled: ['booked'],
};

export function useDentists() {
  const q = useQuery({ queryKey: ['staff'], queryFn: () => api.get<Staff[]>('/settings/staff') });
  return (q.data ?? []).filter((s) => s.active && (s.role === 'dentist' || s.role === 'owner'));
}

export function PatientPicker({ value, onChange }: { value: { id: string; name: string } | null; onChange: (p: { id: string; name: string } | null) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q), 250);
    return () => clearTimeout(id);
  }, [q]);
  const results = useQuery({
    queryKey: ['patients', 'pick', debounced],
    queryFn: () => api.get(`/patients${qs({ q: debounced, limit: 8 })}`),
    enabled: debounced.length >= 2,
  });
  if (value) {
    return (
      <div className="picked">
        <span>{value.name}</span>
        <button type="button" className="link-btn" onClick={() => onChange(null)}>{t('app.edit')}</button>
      </div>
    );
  }
  return (
    <div className="picker">
      <input placeholder={t('patients.searchHint')} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      {results.data && results.data.length > 0 && (
        <ul className="picker-list">
          {results.data.map((p: { id: string; first_name: string; last_name: string; phone: string; file_no: number }) => (
            <li key={p.id}>
              <button type="button" onClick={() => onChange({ id: p.id, name: `${p.first_name} ${p.last_name}` })}>
                {p.first_name} {p.last_name} <small className="muted">#{p.file_no} {p.phone}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AppointmentModal({ appointment, defaults, onClose }: {
  appointment?: Appointment;
  defaults?: { patient?: { id: string; name: string }; dentistId?: string; day?: string; time?: string };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const tz = me.clinic.timezone;
  const qc = useQueryClient();
  const dentists = useDentists();

  const startParts = appointment ? zonedParts(appointment.starts_at, tz) : null;
  const [patient, setPatient] = useState(defaults?.patient ?? null);
  const [dentistId, setDentistId] = useState(appointment?.dentist_id ?? defaults?.dentistId ?? '');
  const [day, setDay] = useState(startParts?.day ?? defaults?.day ?? zonedParts(new Date(), tz).day);
  const [time, setTime] = useState(startParts?.time ?? defaults?.time ?? '10:00');
  const [duration, setDuration] = useState(
    appointment ? Math.round((new Date(appointment.ends_at).getTime() - new Date(appointment.starts_at).getTime()) / 60000) : 30,
  );
  const [reason, setReason] = useState(appointment?.reason ?? '');
  const [notes, setNotes] = useState(appointment?.notes ?? '');

  useEffect(() => {
    if (!dentistId && dentists.length) setDentistId(dentists.find((d) => d.id === me.user.id)?.id ?? dentists[0].id);
  }, [dentists, dentistId, me.user.id]);

  const save = useMutation({
    mutationFn: () => {
      const startsAt = zonedToUtc(day, time, tz).toISOString();
      const body = { dentistId, startsAt, durationMinutes: Number(duration), reason, notes };
      return appointment
        ? api.patch(`/appointments/${appointment.id}`, body)
        : api.post('/appointments', { ...body, patientId: patient?.id });
    },
    onSuccess: () => { void qc.invalidateQueries(); onClose(); },
  });
  const setStatus = useMutation({
    mutationFn: (status: string) => api.post(`/appointments/${appointment!.id}/status`, { status }),
    onSuccess: () => { void qc.invalidateQueries(); onClose(); },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  const closed = appointment && ['completed', 'cancelled', 'no_show'].includes(appointment.status);

  return (
    <Modal title={appointment ? t('calendar.appointment') : t('calendar.newAppointment')} onClose={onClose}>
      {appointment && (
        <div className="stack">
          <div className="row between">
            <Link to={`/patients/${appointment.patient_id}`} onClick={onClose}>
              <strong>{appointment.first_name} {appointment.last_name}</strong> <span className="muted">#{appointment.file_no}</span>
            </Link>
            <StatusBadge status={appointment.status} />
          </div>
          {appointment.has_alerts && <div className="alert alert-error">⚠ {t('patients.alerts')}</div>}
          {appointment.reminder_sent_at && <small className="muted">✓ {t('calendar.reminderSent')}</small>}
          {perms.frontDesk && (
            <div className="row gap wrap">
              {NEXT[appointment.status].map((s) => (
                <Button key={s} variant={s === 'cancelled' || s === 'no_show' ? 'secondary' : 'primary'} onClick={() => setStatus.mutate(s)} disabled={setStatus.isPending}>
                  {t(`status.${s}`)}
                </Button>
              ))}
            </div>
          )}
          <ErrorBox error={setStatus.error} />
          <hr />
        </div>
      )}
      <form className="form-grid" onSubmit={submit}>
        {!appointment && (
          <Field label={t('calendar.patient')} wide>
            <PatientPicker value={patient} onChange={setPatient} />
          </Field>
        )}
        <Field label={t('calendar.dentist')}>
          <select value={dentistId} onChange={(e) => setDentistId(e.target.value)} required disabled={!!closed}>
            {dentists.map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}
          </select>
        </Field>
        <Field label={t('calendar.date')}><input type="date" value={day} onChange={(e) => setDay(e.target.value)} required disabled={!!closed} /></Field>
        <Field label={t('calendar.start')}><input type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} required disabled={!!closed} /></Field>
        <Field label={t('calendar.duration')}>
          <select value={duration} onChange={(e) => setDuration(Number(e.target.value))} disabled={!!closed}>
            {[15, 20, 30, 45, 60, 75, 90, 120, 150, 180].map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </Field>
        <Field label={t('calendar.reason')} wide><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field>
        <Field label={t('calendar.notes')} wide><textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></Field>
        <div className="field-wide"><ErrorBox error={save.error} /></div>
        {dentists.length === 0 && <div className="field-wide alert alert-warn">{t('calendar.noDentists')}</div>}
        {perms.frontDesk && (
          <div className="row gap field-wide">
            <Button type="submit" disabled={save.isPending || (!appointment && !patient) || !dentistId}>
              {appointment ? t('calendar.reschedule') : t('app.save')}
            </Button>
            <Button variant="ghost" onClick={onClose}>{t('app.cancel')}</Button>
          </div>
        )}
      </form>
    </Modal>
  );
}
