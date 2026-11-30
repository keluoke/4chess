import { MAIA_VARIANTS, STOCKFISH_VARIANTS } from './engine-variants.js';
import { DEFAULT_LOCALE, SUPPORTED_LOCALE_CODES, normalizeLocale, resolveLocale } from '../i18n/registry.js?v=20261130-i18n';
import { translateFromCache } from '../i18n/loader.js?v=20261130-i18n';

export function normalizeEnginePreferences(raw = {}) {
  const legacy = Object.entries(MAIA_VARIANTS).find(([, spec]) => spec.url === raw.cloudflareCdnUrl)?.[0];
  const maiaVariant = Object.hasOwn(MAIA_VARIANTS, raw.maiaVariant) ? raw.maiaVariant : legacy || '5m';
  return {
    maiaVariant,
    stockfishVariant: Object.hasOwn(STOCKFISH_VARIANTS, raw.stockfishVariant) ? raw.stockfishVariant : 'lite',
    cloudflareCdnUrl: raw.cloudflareCdnUrl || MAIA_VARIANTS[maiaVariant].url
  };
}

export function readEnginePreferences() {
  return new Promise(resolve => {
    if (globalThis.chrome?.storage?.local) chrome.storage.local.get(['maiaVariant', 'stockfishVariant', 'cloudflareCdnUrl'], raw => resolve(normalizeEnginePreferences(raw)));
    else resolve(normalizeEnginePreferences());
  });
}

export function studioUrl(prefs, elo = 1900, lang = DEFAULT_LOCALE) {
  const url = new URL('https://4chess.cc/analysis/');
  url.searchParams.set('sf', prefs.stockfishVariant);
  url.searchParams.set('maia', prefs.maiaVariant);
  url.searchParams.set('elo', String(elo));
  url.searchParams.set('lang', normalizeLocale(lang) || DEFAULT_LOCALE);
  return url.href;
}

// UI preferences only. Game data, model bytes and engine commands never cross this bridge.
export const SHARED_PREFERENCE_KEYS = ['maiaVariant', 'stockfishVariant', 'maia3_lang', 'defaultElo', 'maia3_target_elo', 'diverge_ui_theme', 'showHeatmap', 'showArrows', 'showStockfishArrows', 'showProbability', 'studio_depth', 'studio_max_depth', 'studio_review_mode', 'studio_orientation', 'diverge_sound_enabled'];
const PREFERENCE_CHOICES = {
  maiaVariant: Object.keys(MAIA_VARIANTS),
  stockfishVariant: Object.keys(STOCKFISH_VARIANTS),
  maia3_lang: SUPPORTED_LOCALE_CODES,
  diverge_ui_theme: ['light', 'dark', 'system'],
  studio_orientation: ['white', 'black'],
  studio_depth: [10, 14],
  studio_max_depth: [20, 22],
  studio_review_mode: ['quick', 'deep']
};

export function preferencePatch(raw = {}) {
  const patch = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return patch;
  for (const key of SHARED_PREFERENCE_KEYS) {
    const value = raw[key];
    if (key === 'maia3_lang') {
      const normalized = normalizeLocale(value);
      if (normalized) patch.maia3_lang = normalized;
      continue;
    }
    const choices = PREFERENCE_CHOICES[key];
    const isRating = key === 'defaultElo' || key === 'maia3_target_elo';
    const valid = choices ? choices.includes(value) :
      isRating ? Number.isInteger(value) && value >= 600 && value <= 2600 : typeof value === 'boolean';
    if (valid) patch[key] = value;
  }
  if (patch.studio_max_depth === undefined && patch.studio_depth !== undefined) {
    patch.studio_max_depth = patch.studio_depth === 14 ? 22 : 20;
  }
  if (patch.defaultElo !== undefined) patch.maia3_target_elo = patch.defaultElo;
  else if (patch.maia3_target_elo !== undefined) patch.defaultElo = patch.maia3_target_elo;
  return patch;
}

export function storedPreferencePatch(raw = {}) {
  const patch = preferencePatch(raw);
  const legacyModel = Object.entries(MAIA_VARIANTS).find(([, spec]) => spec.url === raw?.cloudflareCdnUrl)?.[0];
  if (!patch.maiaVariant && legacyModel) patch.maiaVariant = legacyModel;
  return patch;
}
const listeners = new Set();
let snapshot = null, linked = false, initialized = false;
let pendingBridgePatch = {};
const requestId = Math.random().toString(36).slice(2);
const hasExtensionStorage = () => !!globalThis.chrome?.storage?.local;
function localSnapshot() {
  let raw = {};
  try {
    const versions = JSON.parse(localStorage.getItem('diverge_engine_versions') || '{}');
    raw = { maiaVariant: versions.model, stockfishVariant: versions.engine, maia3_lang: localStorage.getItem('maia3_lang'), defaultElo: Number(localStorage.getItem('maia3_target_elo')), diverge_ui_theme: localStorage.getItem('diverge_ui_theme'), diverge_sound_enabled: localStorage.getItem('diverge_sound_enabled') !== 'false', ...JSON.parse(localStorage.getItem('diverge_preferences') || '{}') };
  } catch {}
  return raw;
}
export function getPreferences() {
  const saved = getSavedPreferences();
  return { maiaVariant: '5m', stockfishVariant: 'lite', maia3_lang: resolveLocale(), defaultElo: 1900, showHeatmap: false, showArrows: true, showStockfishArrows: true, showProbability: true, studio_max_depth: 20, studio_review_mode: 'quick', studio_orientation: 'white', diverge_sound_enabled: true, ...saved };
}
export const getSavedPreferences = () => ({ ...(snapshot ?? storedPreferencePatch(localSnapshot())) });

function notifyPreferences() {
  for (const listener of listeners) listener(getPreferences(), linked || hasExtensionStorage());
}

function receive(patch) {
  snapshot = { ...getSavedPreferences(), ...storedPreferencePatch(patch) };
  if (!hasExtensionStorage()) {
    try {
      localStorage.setItem('diverge_preferences', JSON.stringify(snapshot));
      localStorage.setItem('diverge_engine_versions', JSON.stringify({ engine: snapshot.stockfishVariant, model: snapshot.maiaVariant }));
      if (snapshot.maia3_lang) localStorage.setItem('maia3_lang', snapshot.maia3_lang);
      if (snapshot.defaultElo) localStorage.setItem('maia3_target_elo', String(snapshot.defaultElo));
      if (snapshot.diverge_ui_theme) localStorage.setItem('diverge_ui_theme', snapshot.diverge_ui_theme);
      localStorage.setItem('diverge_sound_enabled', String(snapshot.diverge_sound_enabled));
    } catch {}
  }
  notifyPreferences();
}
export function subscribePreferences(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export async function savePreferences(raw) {
  const patch = preferencePatch(raw);
  if (!Object.keys(patch).length) return;
  if (hasExtensionStorage()) {
    const write = { ...patch };
    if (patch.maiaVariant) write.cloudflareCdnUrl = MAIA_VARIANTS[patch.maiaVariant].url;
    await chrome.storage.local.set(write);
    receive(patch);
  } else {
    receive(patch);
    if (linked) window.postMessage({ type: 'DIVERGE_PREFS_WRITE', requestId, patch }, location.origin);
    else if (initialized) Object.assign(pendingBridgePatch, patch);
  }
}
export async function initializePreferences() {
  if (initialized) return getPreferences();
  initialized = true;
  if (hasExtensionStorage()) {
    const raw = await chrome.storage.local.get([...SHARED_PREFERENCE_KEYS, 'cloudflareCdnUrl']);
    snapshot = storedPreferencePatch(raw);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const patch = Object.fromEntries(Object.entries(changes).map(([key, change]) => [key, change.newValue]));
      if (Object.keys(storedPreferencePatch(patch)).length) receive(patch);
    });
    return getPreferences();
  }
  snapshot = storedPreferencePatch(localSnapshot());
  window.addEventListener('storage', event => {
    if (event.key !== 'diverge_preferences' && event.key !== null) return;
    try {
      snapshot = storedPreferencePatch(event.newValue ? JSON.parse(event.newValue) : localSnapshot());
      notifyPreferences();
    } catch {}
  });
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(getPreferences()), 500);
    window.addEventListener('message', event => {
      if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'DIVERGE_PREFS_SNAPSHOT' || event.data.requestId !== requestId) return;
      linked = true;
      clearTimeout(timer);
      const pending = pendingBridgePatch;
      pendingBridgePatch = {};
      receive({ ...storedPreferencePatch(event.data.preferences), ...pending });
      if (Object.keys(pending).length) window.postMessage({ type: 'DIVERGE_PREFS_WRITE', requestId, patch: pending }, location.origin);
      resolve(getPreferences());
    });
    window.postMessage({ type: 'DIVERGE_PREFS_READ', requestId }, location.origin);
  });
}
export const preferencesLinked = () => linked || hasExtensionStorage();

export function engineExperienceHint(prefs, lang = DEFAULT_LOCALE, extension = false) {
  const code = normalizeLocale(lang) || DEFAULT_LOCALE;
  const notes = [];
  if (prefs.maiaVariant === '79m') {
    notes.push(translateFromCache('common', code, 'hintMaia79m', {}, 'Maia 79M: about 159 MiB initially, with higher memory use. A move may take several seconds or longer. Choose 5M for a quicker response; downloads are cached.'));
  } else if (prefs.maiaVariant === '23m') {
    notes.push(translateFromCache('common', code, 'hintMaia23m', {}, 'Maia 23M: about 104 MiB initially, usually slower than 5M. Later visits reuse the cache.'));
  }
  if (prefs.stockfishVariant === 'standard') {
    const key = extension ? 'hintSfStandardExt' : 'hintSfStandardWeb';
    const fallback = extension
      ? 'SF19 Standard uses the full evaluation network: about 95 MiB initially, with longer startup and computation. This choice applies only to web review; the floating panel stays on SF19 Lite.'
      : 'SF19 Standard uses the full evaluation network: about 95 MiB initially, with longer startup and computation. Choose Lite for quicker browsing.';
    notes.push(translateFromCache('common', code, key, {}, fallback));
  }
  return notes.join('\n\n');
}
