export const DEFAULT_LOCALE = 'en';

export const SUPPORTED_LOCALES = [
  { code: 'en', htmlLang: 'en', chromeLocale: 'en', fileLocale: 'en', intlLocale: 'en', label: 'English' },
  { code: 'es', htmlLang: 'es', chromeLocale: 'es', fileLocale: 'es', intlLocale: 'es', label: 'Español' },
  { code: 'ru', htmlLang: 'ru', chromeLocale: 'ru', fileLocale: 'ru', intlLocale: 'ru', label: 'Русский' },
  { code: 'de', htmlLang: 'de', chromeLocale: 'de', fileLocale: 'de', intlLocale: 'de', label: 'Deutsch' },
  { code: 'fr', htmlLang: 'fr', chromeLocale: 'fr', fileLocale: 'fr', intlLocale: 'fr', label: 'Français' },
  { code: 'pt-BR', htmlLang: 'pt-BR', chromeLocale: 'pt_BR', fileLocale: 'pt-BR', intlLocale: 'pt-BR', label: 'Português (Brasil)' },
  { code: 'pl', htmlLang: 'pl', chromeLocale: 'pl', fileLocale: 'pl', intlLocale: 'pl', label: 'Polski' },
  { code: 'it', htmlLang: 'it', chromeLocale: 'it', fileLocale: 'it', intlLocale: 'it', label: 'Italiano' },
  { code: 'zh', htmlLang: 'zh-CN', chromeLocale: 'zh_CN', fileLocale: 'zh-CN', intlLocale: 'zh-CN', label: '简体中文' }
];

export const SUPPORTED_LOCALE_CODES = SUPPORTED_LOCALES.map(locale => locale.code);

const LOCALE_BY_CODE = new Map(SUPPORTED_LOCALES.map(locale => [locale.code, locale]));
const EXACT_MATCHES = new Map();
for (const locale of SUPPORTED_LOCALES) {
  EXACT_MATCHES.set(locale.code.toLowerCase(), locale.code);
  EXACT_MATCHES.set(locale.htmlLang.toLowerCase(), locale.code);
  EXACT_MATCHES.set(locale.chromeLocale.toLowerCase().replace(/_/g, '-'), locale.code);
}

const PREFIX_MAP = [
  ['zh', 'zh'],
  ['pt', 'pt-BR'],
  ['en', 'en'],
  ['es', 'es'],
  ['ru', 'ru'],
  ['de', 'de'],
  ['fr', 'fr'],
  ['pl', 'pl'],
  ['it', 'it']
];

export function normalizeLocale(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/_/g, '-').toLowerCase();
  if (!cleaned) return null;
  if (EXACT_MATCHES.has(cleaned)) return EXACT_MATCHES.get(cleaned);
  for (const [prefix, code] of PREFIX_MAP) {
    if (cleaned === prefix || cleaned.startsWith(`${prefix}-`)) return code;
  }
  return null;
}

export function resolveLocale({ urlLang, savedLang, browserLanguages } = {}) {
  const fromUrl = normalizeLocale(urlLang);
  if (fromUrl) return fromUrl;
  const fromSaved = normalizeLocale(savedLang);
  if (fromSaved) return fromSaved;
  const nav = globalThis.navigator;
  const candidates = Array.isArray(browserLanguages)
    ? browserLanguages
    : (Array.isArray(nav?.languages) && nav.languages.length ? nav.languages : [nav?.language || nav?.userLanguage]);
  for (const tag of candidates) {
    const matched = normalizeLocale(tag);
    if (matched) return matched;
  }
  return DEFAULT_LOCALE;
}

export function getLocaleMeta(code) {
  const normalized = normalizeLocale(code) || DEFAULT_LOCALE;
  return LOCALE_BY_CODE.get(normalized) || LOCALE_BY_CODE.get(DEFAULT_LOCALE);
}

export function htmlLangFor(code) {
  return getLocaleMeta(code).htmlLang;
}

export function chromeLocaleFor(code) {
  return getLocaleMeta(code).chromeLocale;
}

export function intlLocaleFor(code) {
  return getLocaleMeta(code).intlLocale;
}

export function guideLangFor(code) {
  return (normalizeLocale(code) || DEFAULT_LOCALE) === 'zh' ? 'zh' : 'en';
}

export function populateLanguageSelect(selectEl, currentCode = DEFAULT_LOCALE) {
  if (!selectEl) return;
  const existing = [...selectEl.options].map(option => `${option.value}:${option.textContent}`);
  const expected = SUPPORTED_LOCALES.map(locale => `${locale.code}:${locale.label}`);
  if (existing.length !== expected.length || existing.some((item, index) => item !== expected[index])) {
    selectEl.replaceChildren(...SUPPORTED_LOCALES.map(locale => {
      const option = selectEl.ownerDocument.createElement('option');
      option.value = locale.code;
      option.textContent = locale.label;
      return option;
    }));
  }
  selectEl.value = normalizeLocale(currentCode) || DEFAULT_LOCALE;
}
