import { DEFAULT_LOCALE, normalizeLocale } from '../i18n/registry.js?v=20261130-i18n-r2';
import { getCachedDict, loadNamespace, translateFromCache } from '../i18n/loader.js?v=20261130-i18n-r2';

export const scanMessages = {
  get en() { return getCachedDict('scan', 'en') || {}; },
  get zh() { return getCachedDict('scan', 'zh') || {}; }
};

export async function loadScanLocale(lang = DEFAULT_LOCALE) {
  return loadNamespace('scan', normalizeLocale(lang) || DEFAULT_LOCALE);
}

export function scanText(key, lang = DEFAULT_LOCALE, params = {}) {
  return translateFromCache('scan', normalizeLocale(lang) || DEFAULT_LOCALE, key, params);
}
