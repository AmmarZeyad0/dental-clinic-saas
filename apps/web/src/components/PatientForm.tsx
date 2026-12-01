import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { splitList } from '../lib/format';
import { Button, ErrorBox, Field } from './ui';

export interface PatientInput {
  firstName: string; lastName: string; phone: string; phone2: string; email: string; gender: '' | 'male' | 'female';
  dateOfBirth: string; address: string; allergies: string; conditions: string; medications: string;
  alertNotes: string; notes: string; smsOptOut: boolean;
}

export function patientToInput(p?: Record<string, any>): PatientInput {
  return {
    firstName: p?.first_name ?? '', lastName: p?.last_name ?? '', phone: p?.phone ?? '', phone2: p?.phone2 ?? '',
    email: p?.email ?? '', gender: p?.gender ?? '', dateOfBirth: p?.date_of_birth ?? '', address: p?.address ?? '',
    allergies: (p?.allergies ?? []).join(', '), conditions: (p?.conditions ?? []).join(', '),
    medications: (p?.medications ?? []).join(', '), alertNotes: p?.alert_notes ?? '', notes: p?.notes ?? '',
    smsOptOut: p?.sms_opt_out ?? false,
  };
}

export function inputToBody(v: PatientInput) {
  return {
    ...v,
    gender: v.gender || null,
    dateOfBirth: v.dateOfBirth || null,
    allergies: splitList(v.allergies),
    conditions: splitList(v.conditions),
    medications: splitList(v.medications),
  };
}

export function PatientForm({ initial, isNew, onSubmit, error, busy, disabled, notice }: {
  initial: PatientInput; isNew?: boolean; onSubmit: (v: PatientInput, consent: boolean) => void;
  error?: unknown; busy?: boolean; disabled?: boolean; notice?: ReactNode;
}) {
  const { t } = useTranslation();
  const [v, setV] = useState(initial);
  const [consent, setConsent] = useState(false);
  const set = (k: keyof PatientInput) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit(v, consent);
  }

  return (
    <form className="form-grid" onSubmit={submit}>
      <fieldset disabled={disabled} className="contents">
        <Field label={t('patients.firstName')}><input value={v.firstName} onChange={set('firstName')} required maxLength={80} /></Field>
        <Field label={t('patients.lastName')}><input value={v.lastName} onChange={set('lastName')} required maxLength={80} /></Field>
        <Field label={t('patients.phone')}><input type="tel" value={v.phone} onChange={set('phone')} placeholder="07XXXXXXXX" /></Field>
        <Field label={t('patients.phone2')}><input type="tel" value={v.phone2} onChange={set('phone2')} /></Field>
        <Field label={t('patients.dob')}><input type="date" value={v.dateOfBirth} onChange={set('dateOfBirth')} /></Field>
        <Field label={t('patients.gender')}>
          <select value={v.gender} onChange={set('gender')}>
            <option value="">-</option>
            <option value="male">{t('patients.male')}</option>
            <option value="female">{t('patients.female')}</option>
          </select>
        </Field>
        <Field label={t('patients.email')}><input type="email" value={v.email} onChange={set('email')} /></Field>
        <Field label={t('patients.address')}><input value={v.address} onChange={set('address')} /></Field>
        <Field label={t('patients.allergies')} hint={t('patients.listHint')}><input className="input-alert" value={v.allergies} onChange={set('allergies')} /></Field>
        <Field label={t('patients.conditions')} hint={t('patients.listHint')}><input className="input-alert" value={v.conditions} onChange={set('conditions')} /></Field>
        <Field label={t('patients.medications')} hint={t('patients.listHint')}><input value={v.medications} onChange={set('medications')} /></Field>
        <Field label={t('patients.alertNotes')}><input className="input-alert" value={v.alertNotes} onChange={set('alertNotes')} /></Field>
        <Field label={t('patients.notes')} wide><textarea rows={2} value={v.notes} onChange={set('notes')} /></Field>
        <label className="check field-wide">
          <input type="checkbox" checked={v.smsOptOut} onChange={(e) => setV({ ...v, smsOptOut: e.target.checked })} />
          {t('patients.smsOptOut')}
        </label>
        {isNew && (
          <label className="check field-wide consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
            {t('patients.consent')}
          </label>
        )}
        {notice && <div className="field-wide">{notice}</div>}
        <div className="field-wide"><ErrorBox error={error} /></div>
        <div className="field-wide"><Button type="submit" disabled={busy}>{t('app.save')}</Button></div>
      </fieldset>
    </form>
  );
}
