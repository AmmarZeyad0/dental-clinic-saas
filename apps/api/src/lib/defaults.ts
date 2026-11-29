import type { Db } from '../db.js';

/** Starter procedure catalog for a new clinic. Prices start at 0; the owner sets them in Settings. */
export const DEFAULT_PROCEDURES: { code: string; en: string; ar: string }[] = [
  { code: 'EXAM', en: 'Examination', ar: 'فحص' },
  { code: 'XRAY', en: 'X-ray', ar: 'صورة أشعة' },
  { code: 'CLEAN', en: 'Scaling and polishing', ar: 'تنظيف وتلميع' },
  { code: 'FILL-C', en: 'Composite filling', ar: 'حشوة تجميلية' },
  { code: 'FILL-A', en: 'Amalgam filling', ar: 'حشوة فضية' },
  { code: 'RCT', en: 'Root canal treatment', ar: 'علاج عصب' },
  { code: 'EXT', en: 'Simple extraction', ar: 'خلع بسيط' },
  { code: 'EXT-S', en: 'Surgical extraction', ar: 'خلع جراحي' },
  { code: 'CROWN', en: 'Crown', ar: 'تلبيسة' },
  { code: 'BRIDGE', en: 'Bridge (per unit)', ar: 'جسر (لكل وحدة)' },
  { code: 'IMPL', en: 'Implant', ar: 'زراعة' },
  { code: 'WHITE', en: 'Whitening', ar: 'تبييض' },
  { code: 'ORTHO', en: 'Orthodontic visit', ar: 'زيارة تقويم' },
  { code: 'DENT', en: 'Denture', ar: 'طقم أسنان' },
  { code: 'PEDO', en: 'Pediatric treatment', ar: 'علاج أطفال' },
];

export async function seedClinicDefaults(db: Db, clinicId: string): Promise<void> {
  for (const p of DEFAULT_PROCEDURES) {
    await db.query(
      'insert into procedures (clinic_id, code, name_en, name_ar, default_price) values ($1, $2, $3, $4, 0)',
      [clinicId, p.code, p.en, p.ar],
    );
  }
}

export const DEFAULT_TEMPLATES = {
  reminder: {
    ar: 'مرحباً {name}، نذكرك بموعدك في {clinic} يوم {date} الساعة {time}. للتعديل اتصل على {phone}.',
    en: 'Hi {name}, this is a reminder of your appointment at {clinic} on {date} at {time}. To change it call {phone}.',
  },
  recall: {
    ar: 'مرحباً {name}، مرّ وقت على آخر زيارة لك في {clinic}. ننصحك بحجز موعد فحص دوري. للحجز اتصل على {phone}.',
    en: 'Hi {name}, it has been a while since your last visit to {clinic}. We recommend booking a check-up. Call {phone} to book.',
  },
};

export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
}
