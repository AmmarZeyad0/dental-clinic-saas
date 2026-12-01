import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { CalendarCheck2, ReceiptText, Stethoscope } from 'lucide-react';
import { BrandMark } from '../components/Layout';
import { Button, ErrorBox, Field } from '../components/ui';
import { api } from '../lib/api';
import { setLanguage } from '../lib/i18n';

type Mode = 'login' | 'signup' | 'mfa';

export function LoginPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>('login');
  const [form, setForm] = useState({ email: '', password: '', clinicName: '', fullName: '', phone: '', code: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') {
        const res = await api.post<{ mfaRequired: boolean }>('/auth/login', { email: form.email, password: form.password });
        if (res.mfaRequired) return setMode('mfa');
      } else if (mode === 'mfa') {
        await api.post('/auth/mfa/verify', { code: form.code });
      } else {
        await api.post('/auth/signup', {
          clinicName: form.clinicName, fullName: form.fullName, email: form.email, password: form.password,
          phone: form.phone || undefined, locale: i18n.language === 'ar' ? 'ar' : 'en',
        });
      }
      await qc.invalidateQueries({ queryKey: ['me'] });
      navigate((location.state as { from?: string } | null)?.from ?? '/', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <aside className="auth-brand" aria-hidden>
        <div className="auth-brand-top"><BrandMark size={40} /> <strong>{t('app.name')}</strong></div>
        <p className="auth-tagline">{t('auth.tagline')}</p>
        <ul className="auth-points">
          <li><CalendarCheck2 size={20} /> {t('auth.point1')}</li>
          <li><Stethoscope size={20} /> {t('auth.point2')}</li>
          <li><ReceiptText size={20} /> {t('auth.point3')}</li>
        </ul>
      </aside>
      <form className="auth-card" onSubmit={submit}>
        <div className="row between">
          <h1>{mode === 'signup' ? t('auth.signUp') : mode === 'mfa' ? t('auth.mfaTitle') : t('auth.signIn')}</h1>
          <button type="button" className="link-btn" onClick={() => setLanguage(i18n.language === 'ar' ? 'en' : 'ar')}>{t('app.language')}</button>
        </div>
        {mode === 'mfa' ? (
          <>
            <p className="muted">{t('auth.mfaHelp')}</p>
            <Field label={t('auth.code')}>
              <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={form.code} onChange={set('code')} required />
            </Field>
          </>
        ) : (
          <>
            {mode === 'signup' && (
              <>
                <Field label={t('auth.clinicName')}><input value={form.clinicName} onChange={set('clinicName')} required minLength={2} /></Field>
                <Field label={t('auth.fullName')}><input value={form.fullName} onChange={set('fullName')} required minLength={2} /></Field>
                <Field label={t('auth.phone')}><input type="tel" value={form.phone} onChange={set('phone')} /></Field>
              </>
            )}
            <Field label={t('auth.email')}><input type="email" autoComplete="email" value={form.email} onChange={set('email')} required /></Field>
            <Field label={mode === 'signup' ? t('auth.newPassword') : t('auth.password')}>
              <input type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} value={form.password}
                onChange={set('password')} required minLength={mode === 'signup' ? 10 : 1} />
            </Field>
          </>
        )}
        <ErrorBox error={error} />
        <Button type="submit" disabled={busy}>
          {mode === 'signup' ? t('auth.signUp') : mode === 'mfa' ? t('auth.verify') : t('auth.signIn')}
        </Button>
        {mode !== 'mfa' && (
          <button type="button" className="link-btn" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(null); }}>
            {mode === 'login' ? t('auth.noAccount') : t('auth.haveAccount')}
          </button>
        )}
      </form>
    </div>
  );
}

export function ChangePasswordPage({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [ok, setOk] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.post('/auth/change-password', { currentPassword: current, newPassword: next });
      setOk(true);
      setCurrent('');
      setNext('');
      await qc.invalidateQueries({ queryKey: ['me'] });
      onDone?.();
    } catch (err) {
      setError(err);
    }
  }

  const form = (
    <form className={forced ? 'auth-card' : 'stack'} onSubmit={submit}>
      {forced && <h1>{t('auth.changePassword')}</h1>}
      {forced && <p className="muted">{t('auth.mustChange')}</p>}
      <Field label={t('auth.currentPassword')}><input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></Field>
      <Field label={t('auth.newPassword')}><input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} /></Field>
      <ErrorBox error={error} />
      {ok && !forced && <div className="alert alert-ok">{t('app.saved')}</div>}
      <Button type="submit">{t('auth.changePassword')}</Button>
      {forced && (
        <button type="button" className="link-btn" onClick={async () => {
          await api.post('/auth/logout').catch(() => {});
          qc.clear();
          window.location.assign('/login');
        }}>{t('nav.logout')}</button>
      )}
    </form>
  );
  return forced ? <div className="auth-page">{form}</div> : form;
}
