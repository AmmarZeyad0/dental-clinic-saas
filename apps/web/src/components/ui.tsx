import { useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Inbox, type LucideIcon } from 'lucide-react';
import { ApiError } from '../lib/api';

export function Button({ variant = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost' }) {
  return <button type="button" className={`btn btn-${variant} ${className}`} {...props} />;
}

/** A labelled input. Use `group` when the content holds several controls (a <label> must wrap only one). */
export function Field({ label, hint, children, wide, group }: { label: string; hint?: string; children: ReactNode; wide?: boolean; group?: boolean }) {
  const cls = `field${wide ? ' field-wide' : ''}`;
  const inner = (
    <>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </>
  );
  return group ? <div className={cls} role="group" aria-label={label}>{inner}</div> : <label className={cls}>{inner}</label>;
}

export function ErrorBox({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  let text = t('errors.generic');
  let details: string[] = [];
  if (error instanceof ApiError) {
    text = error.code === 'NETWORK' ? t('errors.network') : t(`errors.${error.code}`, { defaultValue: error.message });
    // Name the field in the user's language; the server's wording is English only.
    if (error.fields) details = error.fields.map((f) => `${t(`fields.${f.path.split('.')[0]}`, { defaultValue: f.path })}: ${t('invalid')}`);
    if (Array.isArray(error.details)) details = (error.details as { row: number; message: string }[]).map((d) => `#${d.row}: ${d.message}`);
  }
  return (
    <div className="alert alert-error" role="alert">
      {text}
      {details.length > 0 && <ul>{details.slice(0, 10).map((d) => <li key={d}>{d}</li>)}</ul>}
    </div>
  );
}

// Open modals, newest last. Escape closes only the top one (e.g. a confirm over an appointment).
const openModals: symbol[] = [];

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const me = Symbol('modal');
    openModals.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openModals[openModals.length - 1] === me) closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      openModals.splice(openModals.indexOf(me), 1);
    };
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="close">×</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, active, onChange }: { tabs: { id: T; label: string }[]; active: T; onChange: (id: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button key={tab.id} type="button" role="tab" aria-selected={active === tab.id}
          className={`tab${active === tab.id ? ' tab-active' : ''}`} onClick={() => onChange(tab.id)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  return <span className={`badge badge-${status}`}>{t(`status.${status}`)}</span>;
}

/** JoFotara status of an invoice: accepted, waiting, rejected, unclear. */
export function EinvoiceBadge({ status }: { status: string | null | undefined }) {
  const { t } = useTranslation();
  if (!status) return null;
  return <span className={`badge badge-einv badge-einv-${status}`}>{t(`einv.status.${status}`)}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><Inbox size={28} strokeWidth={1.5} aria-hidden /><p>{children}</p></div>;
}

/** A headline number with its icon, e.g. today's appointments. */
export function Stat({ icon: Icon, label, value, tone = 'teal' }: { icon: LucideIcon; label: string; value: ReactNode; tone?: 'teal' | 'blue' | 'amber' | 'violet' | 'green' }) {
  return (
    <div className="stat stat-card">
      <span className={`stat-icon tone-${tone}`} aria-hidden><Icon size={20} /></span>
      <div className="stat-text"><span>{label}</span><strong>{value}</strong></div>
    </div>
  );
}

export function Loading() {
  const { t } = useTranslation();
  return <p className="muted">{t('app.loading')}</p>;
}

export function Card({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <div className="card-head">
          {title && <h3>{title}</h3>}
          {actions && <div className="row gap">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * In-app replacement for window.confirm / window.prompt, which look broken on
 * tablets and cannot be translated or styled.
 *   const [dialog, ask] = useAsk();
 *   if (await ask({ message })) ...                       // confirm
 *   const reason = await ask({ message, input: 'text' }); // prompt (null = cancelled)
 */
interface AskOptions { message: string; input?: 'text' | 'password'; minLength?: number; danger?: boolean }

export function useAsk(): [ReactNode, (o: AskOptions) => Promise<string | null>] {
  const [opts, setOpts] = useState<AskOptions | null>(null);
  const resolver = useRef<((v: string | null) => void) | null>(null);
  const ask = useCallback((o: AskOptions) => new Promise<string | null>((resolve) => {
    resolver.current = resolve;
    setOpts(o);
  }), []);
  const finish = useCallback((v: string | null) => {
    resolver.current?.(v);
    resolver.current = null;
    setOpts(null);
  }, []);
  return [opts ? <AskDialog key={opts.message} opts={opts} onDone={finish} /> : null, ask];
}

function AskDialog({ opts, onDone }: { opts: AskOptions; onDone: (v: string | null) => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const min = opts.input ? opts.minLength ?? 1 : 0;
  const tooShort = !!opts.input && value.trim().length < min;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!tooShort) onDone(opts.input ? value.trim() : 'yes');
  }
  return (
    <Modal title={t('confirm.title')} onClose={() => onDone(null)}>
      <form className="stack" onSubmit={submit}>
        <p className="ask-message">{opts.message}</p>
        {opts.input && (
          <input type={opts.input} value={value} onChange={(e) => setValue(e.target.value)} autoFocus
            aria-label={opts.message} />
        )}
        {opts.input && min > 1 && tooShort && value.length > 0 && <small className="muted">{t('confirm.reasonMin')}</small>}
        <div className="row gap">
          <Button type="submit" variant={opts.danger ? 'danger' : 'primary'} disabled={tooShort} autoFocus={!opts.input}>
            {t('confirm.yes')}
          </Button>
          <Button variant="ghost" onClick={() => onDone(null)}>{t('app.cancel')}</Button>
        </div>
      </form>
    </Modal>
  );
}
