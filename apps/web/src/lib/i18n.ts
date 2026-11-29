import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import ar from '../locales/ar';
import en from '../locales/en';

const saved = (() => {
  try {
    return localStorage.getItem('lang');
  } catch {
    return null;
  }
})();

export function applyDirection(lang: string) {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}

i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ar: { translation: ar } },
  lng: saved ?? 'ar',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnObjects: true,
});
applyDirection(i18n.language);

export function setLanguage(lang: 'ar' | 'en') {
  void i18n.changeLanguage(lang);
  applyDirection(lang);
  try {
    localStorage.setItem('lang', lang);
  } catch {
    /* storage unavailable */
  }
}

export default i18n;
