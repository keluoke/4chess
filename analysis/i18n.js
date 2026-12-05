/**
 * ChessDiff Studio Internationalization (i18n) Module
 * Delegates locale resolution and JSON loading to ../i18n/registry.js and ../i18n/loader.js
 * Persists user preference to localStorage and chrome.storage.local
 */

import {
  DEFAULT_LOCALE,
  guideLangFor,
  htmlLangFor,
  normalizeLocale,
  populateLanguageSelect,
  resolveLocale
} from '../i18n/registry.js?v=20261130-i18n-r2';
import {
  getCachedDict,
  interpolate,
  loadNamespace
} from '../i18n/loader.js?v=20261130-i18n-r2';

const STORAGE_KEY = 'maia3_lang';

export const DICTIONARY = {
  get en() { return getCachedDict('studio', 'en') || {}; },
  get zh() { return getCachedDict('studio', 'zh') || {}; }
};

let currentLang = DEFAULT_LOCALE;
let langEpoch = 0;
const listeners = new Set();

export function getLang() {
  return currentLang;
}

export function t(key, params = {}, lang = currentLang) {
  const code = normalizeLocale(lang) || DEFAULT_LOCALE;
  const studio = getCachedDict('studio', code);
  const studioEn = code === DEFAULT_LOCALE ? studio : getCachedDict('studio', DEFAULT_LOCALE);
  const common = getCachedDict('common', code);
  const commonEn = code === DEFAULT_LOCALE ? common : getCachedDict('common', DEFAULT_LOCALE);
  const raw = studio?.[key] ?? common?.[key] ?? studioEn?.[key] ?? commonEn?.[key] ?? key;
  return interpolate(raw, params);
}

export function onLanguageChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function applyTranslations({ persist = false } = {}) {
  document.documentElement.lang = htmlLangFor(currentLang);

  const reviewGuide = document.getElementById('studio-review-guide');
  if (reviewGuide) reviewGuide.href = `../guide/index.html?lang=${guideLangFor(currentLang)}#review-method`;

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    const translated = t(key);
    if (translated && translated !== key) {
      el.textContent = translated;
    }
  });

  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    const translated = t(key);
    if (translated && translated !== key) {
      el.title = translated;
    }
  });

  document.querySelectorAll('[data-i18n-aria]').forEach(el => {
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria')));
  });

  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    const translated = t(key);
    if (translated && translated !== key) {
      el.placeholder = translated;
    }
  });

  const title = t('appTitle');
  if (title && title !== 'appTitle') document.title = title;
  const description = document.querySelector('meta[name=description]');
  const descText = t('appDescription');
  if (description && descText && descText !== 'appDescription') description.content = descText;

  const langControl = document.getElementById('btn-lang-toggle');
  if (langControl) {
    if (langControl.tagName === 'SELECT') {
      populateLanguageSelect(langControl, currentLang);
      langControl.setAttribute('aria-label', t('uiLanguage'));
      if (!langControl.__i18nBound) {
        langControl.__i18nBound = true;
        langControl.addEventListener('change', (e) => {
          void setLanguage(e.target.value);
        });
      }
    } else {
      langControl.textContent = currentLang === 'zh' ? 'English' : '中文';
      langControl.setAttribute('aria-label', t('switchLanguage'));
      if (!langControl.__i18nBound) {
        langControl.__i18nBound = true;
        langControl.addEventListener('click', (e) => {
          e.preventDefault();
          void toggleLanguage();
        });
      }
    }
  }

  document.querySelectorAll('[data-theme-toggle]').forEach(button => {
    const isDark = (document.body.dataset.theme || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
    button.textContent = t(isDark ? 'themeLight' : 'themeDark');
    button.setAttribute('aria-label', t(isDark ? 'themeSwitchToLight' : 'themeSwitchToDark'));
  });

  listeners.forEach((fn) => {
    try {
      fn(currentLang, { persist });
    } catch (e) {
      console.warn('[i18n] listener error:', e);
    }
  });
}

function localeReady(code) {
  return code === DEFAULT_LOCALE || (!!getCachedDict('studio', code) && !!getCachedDict('common', code));
}

export async function setLanguage(lang, { persist = true } = {}) {
  const normalized = normalizeLocale(lang);
  if (!normalized) return false;
  const epoch = ++langEpoch;
  await Promise.all([
    loadNamespace('studio', normalized),
    loadNamespace('common', normalized)
  ]);
  if (epoch !== langEpoch) return false;
  if (!localeReady(normalized)) {
    const langControl = document.getElementById('btn-lang-toggle');
    if (langControl?.tagName === 'SELECT') langControl.value = currentLang;
    return false;
  }
  currentLang = normalized;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, normalized);
    } catch (e) {}
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: normalized });
      } catch (e) {}
    }
  }
  applyTranslations({ persist });
  return true;
}

export async function toggleLanguage() {
  const next = currentLang === 'zh' ? 'en' : 'zh';
  await setLanguage(next);
  return currentLang;
}

export async function initI18n() {
  const searchParams = new URLSearchParams(window.location.search);
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
  const hashParams = new URLSearchParams(hash);
  const rawUrlLang = searchParams.get('lang') || hashParams.get('lang');
  const explicitUrlLang = normalizeLocale(rawUrlLang);

  let saved = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch (e) {}

  const targetLang = resolveLocale({
    urlLang: explicitUrlLang,
    savedLang: saved
  });

  const langControl = document.getElementById('btn-lang-toggle');
  if (langControl && !langControl.__i18nBound) {
    langControl.__i18nBound = true;
    if (langControl.tagName === 'SELECT') {
      langControl.addEventListener('change', (e) => {
        void setLanguage(e.target.value);
      });
    } else {
      langControl.addEventListener('click', (e) => {
        e.preventDefault();
        void toggleLanguage();
      });
    }
  }

  await Promise.all([
    loadNamespace('studio', targetLang),
    loadNamespace('common', targetLang)
  ]);
  currentLang = localeReady(targetLang) ? targetLang : DEFAULT_LOCALE;

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.get([STORAGE_KEY], (res) => {
      const extLang = normalizeLocale(res?.[STORAGE_KEY]);
      if (!explicitUrlLang && extLang && extLang !== currentLang) {
        void setLanguage(extLang, { persist: false });
      }
    });
  }

  applyTranslations({ persist: false });
}
