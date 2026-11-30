import { DEFAULT_LOCALE, normalizeLocale } from './registry.js?v=20261130-i18n-r2';

const cache = new Map();
const inflight = new Map();
const failed = new Map();
const FAILURE_COOLDOWN_MS = 30_000;
const nodeFs = globalThis.process?.versions?.node ? globalThis.process.getBuiltinModule?.('fs') || null : null;
globalThis.addEventListener?.('online', () => failed.clear());

function namespaceCache(namespace) {
  let map = cache.get(namespace);
  if (!map) {
    map = new Map();
    cache.set(namespace, map);
  }
  return map;
}

function localeUrl(namespace, locale) {
  return new URL(`../locales/${locale}/${namespace}.json`, import.meta.url);
}

export function getCachedDict(namespace, locale = DEFAULT_LOCALE) {
  const code = normalizeLocale(locale) || DEFAULT_LOCALE;
  const map = namespaceCache(namespace);
  if (map.has(code)) return map.get(code);
  if (nodeFs) {
    try {
      const raw = nodeFs.readFileSync(localeUrl(namespace, code), 'utf8');
      const parsed = JSON.parse(raw);
      map.set(code, parsed);
      return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

async function fetchLocaleDict(namespace, code) {
  const map = namespaceCache(namespace);
  if (map.has(code)) return map.get(code);
  const key = `${namespace}:${code}`;
  if (inflight.has(key)) return inflight.get(key);
  const failedAt = failed.get(key);
  if (failedAt && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
    throw new Error(`Cooldown active for ${namespace}/${code}`);
  }
  const task = (async () => {
    if (nodeFs) {
      return getCachedDict(namespace, code) || {};
    }
    try {
      const response = await fetch(localeUrl(namespace, code));
      if (!response.ok) throw new Error(`HTTP ${response.status} loading ${namespace}/${code}`);
      const parsed = await response.json();
      failed.delete(key);
      map.set(code, parsed);
      return parsed;
    } catch (error) {
      failed.set(key, Date.now());
      throw error;
    }
  })().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}

export async function loadNamespace(namespace, locale = DEFAULT_LOCALE) {
  const code = normalizeLocale(locale) || DEFAULT_LOCALE;
  if (nodeFs) {
    const base = getCachedDict(namespace, DEFAULT_LOCALE) || {};
    if (code === DEFAULT_LOCALE) return base;
    return getCachedDict(namespace, code) || base;
  }
  if (code === DEFAULT_LOCALE) {
    try {
      return await fetchLocaleDict(namespace, DEFAULT_LOCALE);
    } catch (error) {
      console.warn(`[i18n] Failed to load ${namespace}/${DEFAULT_LOCALE}:`, error);
      return {};
    }
  }
  const [fallbackResult, targetResult] = await Promise.allSettled([
    fetchLocaleDict(namespace, DEFAULT_LOCALE),
    fetchLocaleDict(namespace, code)
  ]);
  const base = fallbackResult.status === 'fulfilled' ? fallbackResult.value : {};
  if (targetResult.status === 'fulfilled') return targetResult.value;
  console.warn(`[i18n] Failed to load ${namespace}/${code}, falling back to ${DEFAULT_LOCALE}:`, targetResult.reason);
  return base;
}

export function interpolate(template, params = {}) {
  let text = String(template);
  for (const [k, v] of Object.entries(params)) {
    text = text.replaceAll(`{${k}}`, String(v));
  }
  return text;
}

export function translateFromCache(namespace, locale, key, params = {}, fallback = key) {
  const code = normalizeLocale(locale) || DEFAULT_LOCALE;
  const dict = getCachedDict(namespace, code);
  const base = code === DEFAULT_LOCALE ? dict : getCachedDict(namespace, DEFAULT_LOCALE);
  const raw = dict?.[key] ?? base?.[key] ?? fallback;
  return interpolate(raw, params);
}
