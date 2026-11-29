import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { dateOnly } from '../lib/format';
import { setLanguage } from '../lib/i18n';
import { usePerms, useSession } from '../lib/session';

export function Layout({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const links = [
    { to: '/', label: t('nav.today'), show: true },
    { to: '/calendar', label: t('nav.calendar'), show: true },
    { to: '/patients', label: t('nav.patients'), show: true },
    { to: '/billing', label: t('nav.billing'), show: perms.reports },
    { to: '/reports', label: t('nav.reports'), show: perms.reports },
    { to: '/settings', label: t('nav.settings'), show: true },
  ];

  async function logout() {
    await api.post('/auth/logout').catch(() => {});
    qc.clear();
    navigate('/login');
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>◆</span>
          <div>
            <strong>{me.clinic.name}</strong>
            <small>{t('app.name')}</small>
          </div>
        </div>
        <nav>
          {links.filter((l) => l.show).map((l) => (
            <NavLink key={l.to} to={l.to} end={l.to === '/'} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
              {l.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="dot" style={{ background: me.user.color }} />
            <div>
              <div>{me.user.full_name}</div>
              <small>{t(`roles.${me.user.role}`)}</small>
            </div>
          </div>
          <button type="button" className="link-btn" onClick={() => setLanguage(i18n.language === 'ar' ? 'en' : 'ar')}>
            {t('app.language')}
          </button>
          <button type="button" className="link-btn" onClick={logout}>{t('nav.logout')}</button>
        </div>
      </aside>
      <main className="main">
        {!me.writable && <div className="alert alert-warn">{t('app.readOnly')}</div>}
        {me.writable && me.clinic.subscription_status === 'trialing' && me.user.role === 'owner' && (
          <div className="trial-note">{t('app.trialEnds', { date: dateOnly(me.clinic.trial_ends_at, me.clinic.timezone) })}</div>
        )}
        {children}
      </main>
    </div>
  );
}
