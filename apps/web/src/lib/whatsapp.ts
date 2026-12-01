import en from '../locales/en';
import ar from '../locales/ar';

/**
 * Click-to-chat links (https://wa.me/...). Free, no provider account: the
 * receptionist's own WhatsApp opens with the message ready to send.
 */

/** Jordanian numbers to international digits without '+' (wa.me format). Null if unusable. */
export function waNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let p = raw.replace(/[\s\-()]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  if (p.startsWith('00')) p = p.slice(2);
  if (/^07\d{8}$/.test(p)) p = '962' + p.slice(1);
  if (/^7\d{8}$/.test(p)) p = '962' + p;
  return /^\d{8,15}$/.test(p) ? p : null;
}

export function waLink(phone: string | null | undefined, text?: string): string | null {
  const n = waNumber(phone);
  if (!n) return null;
  return `https://wa.me/${n}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');
}

/** Patients get messages in the clinic's language, whatever language the receptionist uses. */
export function balanceText(locale: 'ar' | 'en', values: { name: string; clinic: string; amount: string }): string {
  return fill((locale === 'ar' ? ar : en).wa.balanceText, values);
}

export function reminderText(
  clinic: { name: string; phone: string | null; timezone: string; locale: 'ar' | 'en'; reminder_template: string },
  patientFirstName: string,
  startsAt: string,
): string {
  const loc = clinic.locale === 'ar' ? 'ar-JO' : 'en-GB';
  const d = new Date(startsAt);
  return fill(clinic.reminder_template, {
    name: patientFirstName,
    clinic: clinic.name,
    date: new Intl.DateTimeFormat(loc, { timeZone: clinic.timezone, weekday: 'long', day: 'numeric', month: 'long' }).format(d),
    time: new Intl.DateTimeFormat(loc, { timeZone: clinic.timezone, hour: 'numeric', minute: '2-digit' }).format(d),
    phone: clinic.phone ?? '',
  });
}

/** Amount as the patient reads it, in the clinic's language (not the receptionist's). */
export function patientMoney(locale: 'ar' | 'en', value: string | number, currency: string): string {
  const n = Number(value).toLocaleString(locale === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB', { maximumFractionDigits: 3 });
  return `${n} ${currency === 'JOD' ? (locale === 'ar' ? 'د.أ' : 'JD') : currency}`;
}

/** Balance reminder text for one patient. */
export function balanceMessage(
  clinic: { name: string; locale: 'ar' | 'en'; currency: string },
  firstName: string,
  balance: string | number,
): string {
  return balanceText(clinic.locale, { name: firstName, clinic: clinic.name, amount: patientMoney(clinic.locale, balance, clinic.currency) });
}
