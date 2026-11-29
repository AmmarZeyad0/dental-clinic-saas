import i18n from './i18n';

const locale = () => (i18n.language === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB');

export function money(value: string | number | null | undefined, currency = 'JOD'): string {
  const n = Number(value ?? 0);
  return `${n.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 3 })} ${currency === 'JOD' && i18n.language === 'ar' ? 'د.أ' : currency}`;
}

export function dateTime(iso: string | null | undefined, tz: string): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat(locale(), { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

export function dateOnly(iso: string | null | undefined, tz?: string): string {
  if (!iso) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00Z`) : new Date(iso);
  return new Intl.DateTimeFormat(locale(), { timeZone: tz ?? 'UTC', dateStyle: 'medium' }).format(d);
}

export function timeOnly(iso: string, tz: string): string {
  return new Intl.DateTimeFormat(locale(), { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

export function ageFrom(dob: string | null | undefined): number | null {
  if (!dob) return null;
  const b = new Date(`${dob}T00:00:00`);
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  if (now.getMonth() < b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() < b.getDate())) age--;
  return age;
}

// ---- timezone helpers: the calendar always works in the clinic's timezone ----

function offsetMinutes(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return (Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - at.getTime()) / 60000;
}

/** Clinic wall-clock time ('2026-12-01', '10:30') to a real instant. */
export function zonedToUtc(day: string, time: string, tz: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off = offsetMinutes(tz, new Date(guess));
  let t = guess - off * 60000;
  const off2 = offsetMinutes(tz, new Date(t));
  if (off2 !== off) t = guess - off2 * 60000;
  return new Date(t);
}

/** An instant to the clinic's local day ('YYYY-MM-DD') and minutes since midnight. */
export function zonedParts(iso: string | Date, tz: string): { day: string; minutes: number; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const h = Number(get('hour'));
  const m = Number(get('minute'));
  return { day: `${get('year')}-${get('month')}-${get('day')}`, minutes: h * 60 + m, time: `${get('hour')}:${get('minute')}` };
}

export function todayIn(tz: string): string {
  return zonedParts(new Date(), tz).day;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
export const fromMinutes = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

export const splitList = (s: string) => s.split(/[,،;]/).map((x) => x.trim()).filter(Boolean);
