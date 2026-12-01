import { useQueryClient } from '@tanstack/react-query';
import { BarChart3, CalendarDays, Globe, LayoutDashboard, LogOut, Receipt, Settings, Users, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { dateOnly } from '../lib/format';
import { setLanguage } from '../lib/i18n';
import { usePerms, useSession } from '../lib/session';

/** The product mark (same tooth as the app icon). */
export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="9" fill="currentColor" />
      <path d="M10 9c-2.5 0-4 2-4 5 0 4 2 9 3.5 9S11 18 13 18s2 5 3.5 5S21 18 21 14c0-3-1.5-5-4-5-1.5 0-2 1-3.5 1S11.5 9 10 9z" transform="translate(2.5 0)" fill="#fff" />
    </svg>
  );
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export function Layout({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const me = useSession();
  const perms = usePerms();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const links: { to: string; label: string; icon: LucideIcon; show: boolean }[] = [
    { to: '/', label: t('nav.today'), icon: LayoutDashboard, show: true },
    { to: '/calendar', label: t('nav.calendar'), icon: CalendarDays, show: true },
    { to: '/patients', label: t('nav.patients'), icon: Users, show: true },
    { to: '/billing', label: t('nav.billing'), icon: Receipt, show: perms.reports },
    { to: '/reports', label: t('nav.reports'), icon: BarChart3, show: perms.reports },
    { to: '/settings', label: t('nav.settings'), icon: Settings, show: true },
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
          <BrandMark />
          <div className="brand-text">
            <strong>{me.clinic.name}</strong>
            <small>{t('app.name')}</small>
          </div>
        </div>
        <nav aria-label={t('app.name')}>
          {links.filter((l) => l.show).map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
              <Icon size={19} strokeWidth={1.9} aria-hidden />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="avatar" style={{ background: me.user.color }} aria-hidden>{initials(me.user.full_name)}</span>
            <div className="user-text">
              <div>{me.user.full_name}</div>
              <small>{t(`roles.${me.user.role}`)}</small>
            </div>
          </div>
          <div className="foot-actions">
            <button type="button" className="foot-btn" onClick={() => setLanguage(i18n.language === 'ar' ? 'en' : 'ar')}>
              <Globe size={16} aria-hidden /> {t('app.language')}
            </button>
            <button type="button" className="foot-btn" onClick={logout}>
              <LogOut size={16} aria-hidden className="flip-rtl" /> {t('nav.logout')}
            </button>
          </div>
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
