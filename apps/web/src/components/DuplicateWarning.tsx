import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { Button } from './ui';

export interface PatientMatch { id: string; file_no: number; first_name: string; last_name: string; phone: string | null }

export function isDuplicate(err: unknown): err is ApiError {
  return err instanceof ApiError && err.code === 'DUPLICATE_PHONE';
}

/**
 * Shown when the API says the phone already belongs to a patient. Reception
 * either picks the existing file or confirms it is a different person
 * (siblings often share a parent's number).
 */
export function DuplicateWarning({ error, onUse, onCreateAnyway, busy }: {
  error: unknown;
  onUse?: (p: PatientMatch) => void;
  onCreateAnyway: () => void;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  if (!isDuplicate(error)) return null;
  const matches = (error.details as PatientMatch[] | undefined) ?? [];
  return (
    <div className="alert alert-warn stack dup-warning" role="alert">
      <strong>{t('quick.dupTitle')}</strong>
      <ul className="dup-list">
        {matches.map((m) => (
          <li key={m.id}>
            <span>
              <strong>{m.first_name} {m.last_name}</strong> <span className="muted">#{m.file_no}</span>{' '}
              <span dir="ltr">{m.phone}</span>
            </span>
            {onUse
              ? <Button variant="secondary" onClick={() => onUse(m)}>{t('quick.useThis')}</Button>
              : <Link className="btn btn-secondary" to={`/patients/${m.id}`}>{t('app.open')}</Link>}
          </li>
        ))}
      </ul>
      <div><Button variant="ghost" onClick={onCreateAnyway} disabled={busy}>{t('quick.createAnyway')}</Button></div>
    </div>
  );
}
