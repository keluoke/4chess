/* Appearance preference only; no engine or game state is touched. */
import { savePreferences, subscribePreferences } from '../engine/engine-preferences.js?v=20261207-offline-preferences';
import { DEFAULT_LOCALE, normalizeLocale } from '../i18n/registry.js?v=20261130-i18n-r2';
import { getCachedDict, loadNamespace, translateFromCache } from '../i18n/loader.js?v=20261130-i18n-r2';

const themeKey = 'diverge_ui_theme';
const validThemes = new Set(['light', 'dark']);
const systemTheme = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
const activeLocale = () => normalizeLocale(document.documentElement.lang) || DEFAULT_LOCALE;
const attemptedLocales = new Set();
globalThis.addEventListener?.('online', () => attemptedLocales.clear());

const applyTheme = (theme) => {
  const resolved = validThemes.has(theme) ? theme : systemTheme();
  if (validThemes.has(theme)) document.body.dataset.theme = theme;
  else delete document.body.dataset.theme;
  const locale = activeLocale();
  if (!getCachedDict('common', locale) && !attemptedLocales.has(locale)) {
    attemptedLocales.add(locale);
    void loadNamespace('common', locale).then(() => {
      if (getCachedDict('common', locale)) applyTheme(savedTheme);
    });
  }
  document.querySelectorAll('[data-theme-toggle]').forEach(button => {
    const isDark = resolved === 'dark';
    button.textContent = translateFromCache('common', locale, isDark ? 'themeLight' : 'themeDark', {}, isDark ? 'Light' : 'Dark');
    button.setAttribute('aria-label', translateFromCache(
      'common',
      locale,
      isDark ? 'themeSwitchToLight' : 'themeSwitchToDark',
      {},
      isDark ? 'Switch to light theme' : 'Switch to dark theme'
    ));
  });
};
const extensionStorage = globalThis.chrome?.storage?.local;
let savedTheme = null;
if (extensionStorage) {
  extensionStorage.get(themeKey, result => { savedTheme = result[themeKey]; applyTheme(savedTheme); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[themeKey]) { savedTheme = changes[themeKey].newValue; applyTheme(savedTheme); }
  });
} else {
  try { savedTheme = localStorage.getItem(themeKey); } catch {}
}
applyTheme(savedTheme);
subscribePreferences(prefs => { if (prefs.diverge_ui_theme) { savedTheme = prefs.diverge_ui_theme; applyTheme(savedTheme); } });
new MutationObserver(() => applyTheme(savedTheme)).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(savedTheme));
document.querySelectorAll('[data-theme-toggle]').forEach(button => button.addEventListener('click', () => {
  savedTheme = (document.body.dataset.theme || systemTheme()) === 'dark' ? 'light' : 'dark';
  applyTheme(savedTheme);
  savePreferences({ diverge_ui_theme: savedTheme });
  if (extensionStorage) extensionStorage.set({ [themeKey]: savedTheme });
  else { try { localStorage.setItem(themeKey, savedTheme); } catch {} }
}));
