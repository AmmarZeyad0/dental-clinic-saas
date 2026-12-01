import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Staff } from '../components/AppointmentModal';
import { Button, Card, ErrorBox, Field, Loading, Tabs, useAsk } from '../components/ui';
import { api } from '../lib/api';
import { dateTime } from '../lib/format';
import { usePerms, useSession } from '../lib/session';
import { EinvoicingSettings } from './EinvoicingSettings';
import { ChangePasswordPage } from './Login';

type Tab = 'clinic' | 'reminders' | 'staff' | 'procedures' | 'einvoicing' | 'account' | 'audit';

export function SettingsPage() {
  const { t } = useTranslation();
  const perms = usePerms();
  const [tab, setTab] = useState<Tab>(perms.owner ? 'clinic' : 'account');
  const tabs: { id: Tab; label: string }[] = perms.owner
    ? [
        { id: 'clinic', label: t('settings.clinic') }, { id: 'reminders', label: t('settings.reminders') },
        { id: 'staff', label: t('settings.staff') }, { id: 'procedures', label: t('settings.procedures') },
        { id: 'einvoicing', label: t('einv.tab') },
        { id: 'account', label: t('settings.account') }, { id: 'audit', label: t('settings.audit') },
      ]
    : [{ id: 'account', label: t('settings.account') }];
  return (
    <div className="page">
      <div className="page-head"><h1>{t('settings.title')}</h1></div>
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'clinic' && <ClinicSettings />}
      {tab === 'reminders' && <ReminderSettings />}
      {tab === 'staff' && <StaffSettings />}
      {tab === 'procedures' && <ProcedureSettings />}
      {tab === 'einvoicing' && <EinvoicingSettings />}
      {tab === 'account' && <AccountSettings />}
      {tab === 'audit' && <AuditLog />}
    </div>
  );
}

function useClinic() {
  return useQuery({ queryKey: ['clinic'], queryFn: () => api.get('/settings/clinic') });
}

function useSaveClinic() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: object) => api.patch('/settings/clinic', body),
    onSuccess: () => qc.invalidateQueries(),
  });
}

function ClinicSettings() {
  const clinic = useClinic();
  if (clinic.isLoading) return <Loading />;
  return <ClinicForm key={JSON.stringify(clinic.data)} c={clinic.data} />;
}

function ClinicForm({ c }: { c: any }) {
  const { t } = useTranslation();
  const save = useSaveClinic();
  const [v, setV] = useState({
    name: c.name, phone: c.phone ?? '', address: c.address ?? '', timezone: c.timezone, currency: c.currency, locale: c.locale,
    dayStart: c.day_start, dayEnd: c.day_end, workingDays: c.working_days as number[],
  });
  const days = t('settings.days', { returnObjects: true }) as string[];
  return (
    <Card>
      <form className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(v); }}>
        <Field label={t('auth.clinicName')}><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} required /></Field>
        <Field label={t('auth.phone')}><input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
        <Field label={t('patients.address')} wide><input value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} /></Field>
        <Field label={t('settings.timezone')}><input value={v.timezone} onChange={(e) => setV({ ...v, timezone: e.target.value })} dir="ltr" /></Field>
        <Field label={t('settings.currency')}><input value={v.currency} maxLength={3} onChange={(e) => setV({ ...v, currency: e.target.value.toUpperCase() })} dir="ltr" /></Field>
        <Field label={t('settings.defaultLanguage')}>
          <select value={v.locale} onChange={(e) => setV({ ...v, locale: e.target.value })}><option value="ar">العربية</option><option value="en">English</option></select>
        </Field>
        <Field label={t('settings.dayStart')}><input type="time" value={v.dayStart} onChange={(e) => setV({ ...v, dayStart: e.target.value })} /></Field>
        <Field label={t('settings.dayEnd')}><input type="time" value={v.dayEnd} onChange={(e) => setV({ ...v, dayEnd: e.target.value })} /></Field>
        <Field label={t('settings.workingDays')} wide group>
          <div className="row gap wrap">
            {days.map((d, i) => (
              <label key={i} className="check">
                <input type="checkbox" checked={v.workingDays.includes(i)}
                  onChange={(e) => setV({ ...v, workingDays: e.target.checked ? [...v.workingDays, i].sort() : v.workingDays.filter((x) => x !== i) })} />
                {d}
              </label>
            ))}
          </div>
        </Field>
        <div className="field-wide"><ErrorBox error={save.error} />{save.isSuccess && <div className="alert alert-ok">{t('app.saved')}</div>}</div>
        <div className="field-wide"><Button type="submit" disabled={save.isPending}>{t('app.save')}</Button></div>
      </form>
    </Card>
  );
}

function ReminderSettings() {
  const clinic = useClinic();
  if (clinic.isLoading) return <Loading />;
  return <ReminderForm key={JSON.stringify(clinic.data)} c={clinic.data} />;
}

function ReminderForm({ c }: { c: any }) {
  const { t } = useTranslation();
  const save = useSaveClinic();
  const [v, setV] = useState({
    remindersEnabled: c.reminders_enabled, reminderHoursBefore: c.reminder_hours_before, recallEnabled: c.recall_enabled,
    recallMonths: c.recall_months, reminderTemplate: c.reminder_template ?? '', recallTemplate: c.recall_template ?? '',
  });
  return (
    <Card>
      <form className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(v); }}>
        <label className="check field-wide"><input type="checkbox" checked={v.remindersEnabled} onChange={(e) => setV({ ...v, remindersEnabled: e.target.checked })} /> {t('settings.remindersEnabled')}</label>
        <Field label={t('settings.hoursBefore')}><input type="number" min={1} max={72} value={v.reminderHoursBefore} onChange={(e) => setV({ ...v, reminderHoursBefore: Number(e.target.value) })} /></Field>
        <Field label={t('settings.reminderTemplate')} hint={t('settings.templateHelp')} wide>
          <textarea rows={2} value={v.reminderTemplate} onChange={(e) => setV({ ...v, reminderTemplate: e.target.value })} maxLength={500} />
        </Field>
        <label className="check field-wide"><input type="checkbox" checked={v.recallEnabled} onChange={(e) => setV({ ...v, recallEnabled: e.target.checked })} /> {t('settings.recallEnabled')}</label>
        <Field label={t('settings.recallMonths')}><input type="number" min={1} max={24} value={v.recallMonths} onChange={(e) => setV({ ...v, recallMonths: Number(e.target.value) })} /></Field>
        <Field label={t('settings.recallTemplate')} hint={t('settings.templateHelp')} wide>
          <textarea rows={2} value={v.recallTemplate} onChange={(e) => setV({ ...v, recallTemplate: e.target.value })} maxLength={500} />
        </Field>
        <div className="field-wide"><ErrorBox error={save.error} />{save.isSuccess && <div className="alert alert-ok">{t('app.saved')}</div>}</div>
        <div className="field-wide"><Button type="submit" disabled={save.isPending}>{t('app.save')}</Button></div>
      </form>
    </Card>
  );
}

function StaffSettings() {
  const { t } = useTranslation();
  const me = useSession();
  const qc = useQueryClient();
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.get<Staff[]>('/settings/staff') });
  const blank = { email: '', fullName: '', phone: '', role: 'dentist', color: '#0f766e', tempPassword: '' };
  const [form, setForm] = useState(blank);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['staff'] });
  const add = useMutation({ mutationFn: () => api.post('/settings/staff', form), onSuccess: () => { setForm(blank); void invalidate(); } });
  const update = useMutation({ mutationFn: ({ id, ...body }: { id: string } & Record<string, unknown>) => api.patch(`/settings/staff/${id}`, body), onSuccess: invalidate });
  const reset = useMutation({ mutationFn: ({ id, tempPassword }: { id: string; tempPassword: string }) => api.post(`/settings/staff/${id}/reset-password`, { tempPassword }) });
  const roles = ['owner', 'dentist', 'receptionist', 'assistant'];
  const [dialog, ask] = useAsk();

  return (
    <div className="stack">
      <Card>
        {staff.isLoading ? <Loading /> : (
          <table className="table">
            <thead><tr><th>{t('patients.name')}</th><th>{t('auth.email')}</th><th>{t('settings.role')}</th><th>{t('settings.color')}</th><th>{t('settings.mfa')}</th><th>{t('settings.active')}</th><th /></tr></thead>
            <tbody>
              {staff.data!.map((s) => (
                <tr key={s.id} className={s.active ? '' : 'faded'}>
                  <td>{s.full_name}</td>
                  <td dir="ltr" className="align-start">{s.email}</td>
                  <td>
                    <select value={s.role} disabled={s.id === me.user.id} onChange={(e) => update.mutate({ id: s.id, role: e.target.value })}>
                      {roles.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
                    </select>
                  </td>
                  <td><input type="color" value={s.color} onChange={(e) => update.mutate({ id: s.id, color: e.target.value })} /></td>
                  <td>{s.mfa_enabled ? t('settings.mfaOn') : t('settings.mfaOff')}</td>
                  <td><input type="checkbox" checked={s.active} disabled={s.id === me.user.id} onChange={(e) => update.mutate({ id: s.id, active: e.target.checked })} /></td>
                  <td className="end">
                    {s.id !== me.user.id && (
                      <Button variant="ghost" onClick={async () => {
                        const p = await ask({ message: `${t('settings.tempPassword')} (${s.full_name})`, input: 'text', minLength: 10 });
                        if (p) reset.mutate({ id: s.id, tempPassword: p });
                      }}>{t('settings.resetPassword')}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <ErrorBox error={update.error ?? reset.error} />
        {reset.isSuccess && <div className="alert alert-ok">{t('app.saved')}</div>}
      </Card>
      <Card title={t('settings.addStaff')}>
        <form className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }}>
          <Field label={t('auth.fullName')}><input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required /></Field>
          <Field label={t('auth.email')}><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></Field>
          <Field label={t('auth.phone')}><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          <Field label={t('settings.role')}>
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{roles.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}</select>
          </Field>
          <Field label={t('settings.color')}><input type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} /></Field>
          <Field label={t('settings.tempPassword')}><input value={form.tempPassword} onChange={(e) => setForm({ ...form, tempPassword: e.target.value })} required minLength={10} /></Field>
          <div className="field-wide"><ErrorBox error={add.error} /></div>
          <div className="field-wide"><Button type="submit" disabled={add.isPending}>{t('app.add')}</Button></div>
        </form>
      </Card>
      {dialog}
    </div>
  );
}

// Exempt, zero-rated, then the sales-tax rates JoFotara accepts.
const TAX_OPTIONS = ['Z', 'O', '16', '10', '8', '7', '5', '4', '3', '2', '1'];

function ProcedureSettings() {
  const { t } = useTranslation();
  const me = useSession();
  const salesTax = me.clinic.jofotara_enabled && me.clinic.jofotara_track === 'sales';
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['procedures', 'all'], queryFn: () => api.get('/settings/procedures?all=true') });
  const blank = { code: '', nameEn: '', nameAr: '', defaultPrice: '' };
  const [form, setForm] = useState(blank);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['procedures'] });
  const add = useMutation({ mutationFn: () => api.post('/settings/procedures', { ...form, defaultPrice: Number(form.defaultPrice || 0) }), onSuccess: () => { setForm(blank); void invalidate(); } });
  const update = useMutation({ mutationFn: ({ id, ...body }: { id: string } & Record<string, unknown>) => api.patch(`/settings/procedures/${id}`, body), onSuccess: invalidate });

  return (
    <div className="stack">
      <Card>
        <p className="muted small">{t('settings.setPrices')}</p>
        {salesTax && <p className="muted small">{t('einv.taxNote')}</p>}
        {list.isLoading ? <Loading /> : (
          <table className="table">
            <thead><tr><th>{t('settings.code')}</th><th>{t('settings.nameEn')}</th><th>{t('settings.nameAr')}</th><th>{t('settings.price')} ({me.clinic.currency})</th>{salesTax && <th>{t('einv.tax')}</th>}<th>{t('settings.active')}</th></tr></thead>
            <tbody>
              {list.data.map((p: any) => (
                <tr key={p.id} className={p.active ? '' : 'faded'}>
                  <td>{p.code}</td>
                  <td>{p.name_en}</td>
                  <td>{p.name_ar}</td>
                  <td>
                    <input className="w-sm" type="number" min={0} step="0.001" defaultValue={Number(p.default_price)}
                      onBlur={(e) => Number(e.target.value) !== Number(p.default_price) && update.mutate({ id: p.id, defaultPrice: Number(e.target.value) })} />
                    {Number(p.default_price) === 0 && <span className="text-danger small"> !</span>}
                  </td>
                  {salesTax && (
                    <td>
                      <select aria-label={t('einv.tax')} value={p.tax_category === 'S' ? String(Number(p.tax_rate)) : p.tax_category}
                        onChange={(e) => {
                          const val = e.target.value;
                          update.mutate(['Z', 'O'].includes(val) ? { id: p.id, taxCategory: val, taxRate: 0 } : { id: p.id, taxCategory: 'S', taxRate: Number(val) });
                        }}>
                        {TAX_OPTIONS.map((o) => <option key={o} value={o}>{o === 'Z' ? t('einv.exempt') : o === 'O' ? t('einv.zero') : `${o}%`}</option>)}
                      </select>
                    </td>
                  )}
                  <td><input type="checkbox" checked={p.active} onChange={(e) => update.mutate({ id: p.id, active: e.target.checked })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <ErrorBox error={update.error} />
      </Card>
      <Card title={t('settings.addProcedure')}>
        <form className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }}>
          <Field label={t('settings.code')}><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></Field>
          <Field label={t('settings.nameEn')}><input value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} required /></Field>
          <Field label={t('settings.nameAr')}><input value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} required /></Field>
          <Field label={t('settings.price')}><input type="number" min={0} step="0.001" value={form.defaultPrice} onChange={(e) => setForm({ ...form, defaultPrice: e.target.value })} required /></Field>
          <div className="field-wide"><ErrorBox error={add.error} /></div>
          <div className="field-wide"><Button type="submit" disabled={add.isPending}>{t('app.add')}</Button></div>
        </form>
      </Card>
    </div>
  );
}

function AccountSettings() {
  const { t } = useTranslation();
  const me = useSession();
  const qc = useQueryClient();
  const [setup, setSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const start = useMutation({ mutationFn: () => api.post('/auth/mfa/setup'), onSuccess: (d) => setSetup(d) });
  const enable = useMutation({
    mutationFn: () => api.post('/auth/mfa/enable', { code }),
    onSuccess: () => { setSetup(null); setCode(''); void qc.invalidateQueries({ queryKey: ['me'] }); },
  });
  const [dialog, ask] = useAsk();
  const disable = useMutation({
    mutationFn: (password: string) => api.post('/auth/mfa/disable', { password }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  return (
    <div className="grid-2">
      <Card title={t('auth.changePassword')}><ChangePasswordPage /></Card>
      <Card title={`${t('settings.mfa')}: ${me.user.mfa_enabled ? t('settings.mfaOn') : t('settings.mfaOff')}`}>
        {me.user.mfa_enabled ? (
          <Button variant="secondary" onClick={async () => { const p = await ask({ message: t('auth.password'), input: 'password' }); if (p) disable.mutate(p); }}>{t('settings.mfaDisable')}</Button>
        ) : setup ? (
          <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); enable.mutate(); }}>
            <p className="small">{t('settings.mfaScan')}</p>
            <img src={setup.qrDataUrl} alt="QR" width={180} height={180} />
            <code className="small" dir="ltr">{setup.secret}</code>
            <Field label={t('auth.code')}><input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} required /></Field>
            <Button type="submit" disabled={enable.isPending}>{t('auth.verify')}</Button>
          </form>
        ) : (
          <Button onClick={() => start.mutate()}>{t('settings.mfaSetup')}</Button>
        )}
        <ErrorBox error={start.error ?? enable.error ?? disable.error} />
        {dialog}
      </Card>
    </div>
  );
}

function AuditLog() {
  const { t } = useTranslation();
  const me = useSession();
  const log = useQuery({ queryKey: ['audit'], queryFn: () => api.get('/settings/audit-log?limit=300') });
  if (log.isLoading) return <Loading />;
  return (
    <Card>
      <table className="table">
        <thead><tr><th>{t('settings.time')}</th><th>{t('settings.user')}</th><th>{t('settings.action')}</th><th /></tr></thead>
        <tbody>
          {log.data.map((e: any) => (
            <tr key={e.id}>
              <td className="nowrap">{dateTime(e.created_at, me.clinic.timezone)}</td>
              <td>{e.user_name ?? '-'}</td>
              <td dir="ltr" className="align-start"><code>{e.action}</code></td>
              <td className="muted small" dir="ltr">{e.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
