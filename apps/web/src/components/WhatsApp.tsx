import { useTranslation } from 'react-i18next';
import { waLink } from '../lib/whatsapp';

const Icon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden fill="currentColor">
    <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18a8 8 0 0 1-4.1-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8 8 0 1 1 12 20zm4.4-6c-.2-.1-1.4-.7-1.7-.8-.2-.1-.4-.1-.5.1l-.8 1c-.1.2-.3.2-.5.1a6.5 6.5 0 0 1-3.2-2.8c-.2-.4.2-.4.7-1.2.1-.1 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.5-.4h-.5c-.2 0-.4.1-.6.3-.2.2-.8.8-.8 2s.8 2.3.9 2.5c.1.2 1.6 2.5 4 3.5 1.5.6 2 .7 2.8.6.4-.1 1.4-.6 1.6-1.1.2-.5.2-1 .1-1.1l-.4-.3z" />
  </svg>
);

/**
 * Opens the receptionist's WhatsApp with the message ready. Hidden reasons are
 * shown instead of a dead button, so staff know why it is unavailable.
 */
export function WhatsAppButton({ phone, text, label, compact }: { phone: string | null | undefined; text?: string; label?: string; compact?: boolean }) {
  const { t } = useTranslation();
  const href = waLink(phone, text);
  const name = label ?? t('wa.button');
  if (!href) {
    return compact ? null : <span className="btn btn-wa btn-disabled" title={t('wa.noPhone')} aria-disabled="true"><Icon /> {name}</span>;
  }
  return (
    <a className={`btn btn-wa${compact ? ' btn-icon' : ''}`} href={href} target="_blank" rel="noreferrer"
      title={name} aria-label={name}>
      <Icon />{!compact && <> {name}</>}
    </a>
  );
}
