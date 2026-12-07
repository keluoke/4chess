import { MAIA_VARIANTS, STOCKFISH_VARIANTS } from './engine-variants.js';
import { DEFAULT_LOCALE, SUPPORTED_LOCALE_CODES, normalizeLocale, resolveLocale } from '../i18n/registry.js?v=20261130-i18n-r2';
import { translateFromCache } from '../i18n/loader.js?v=20261130-i18n-r2';

export { SUPPORTED_LOCALE_CODES };

function configuredMaiaVariant(url) {
  return Object.entries(MAIA_VARIANTS).find(([, spec]) => url === spec.url ||
    url === spec.url.replace('weights.chessdiff.com', 'weights.4chess.cc'))?.[0];
}

export function normalizeEnginePreferences(raw = {}) {
  const configuredVariant = configuredMaiaVariant(raw.cloudflareCdnUrl);
  const maiaVariant = Object.hasOwn(MAIA_VARIANTS, raw.maiaVariant) ? raw.maiaVariant : configuredVariant || '5m';
  return {
    maiaVariant,
    stockfishVariant: Object.hasOwn(STOCKFISH_VARIANTS, raw.stockfishVariant) ? raw.stockfishVariant : 'lite',
    cloudflareCdnUrl: configuredVariant || !raw.cloudflareCdnUrl ? MAIA_VARIANTS[maiaVariant].url : raw.cloudflareCdnUrl
  };
}

export function readEnginePreferences() {
  return new Promise(resolve => {
    if (globalThis.chrome?.storage?.local) chrome.storage.local.get(['maiaVariant', 'stockfishVariant', 'cloudflareCdnUrl'], raw => resolve(normalizeEnginePreferences(raw)));
    else resolve(normalizeEnginePreferences());
  });
}

export function studioUrl(prefs, elo = 1900, lang = DEFAULT_LOCALE) {
  const url = new URL('https://chessdiff.com/analysis/');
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
  const legacyModel = configuredMaiaVariant(raw?.cloudflareCdnUrl);
  if (!patch.maiaVariant && legacyModel) patch.maiaVariant = legacyModel;
  return patch;
}

export function resolveUrlEngineSeed({ sf, maia } = {}, saved = {}, { linked = false } = {}) {
  if (linked) return {};
  const patch = {};
  if (!saved?.stockfishVariant && sf && sf !== 'lite' && Object.hasOwn(STOCKFISH_VARIANTS, sf)) {
    patch.stockfishVariant = sf;
  }
  if (!saved?.maiaVariant && maia && maia !== '5m' && Object.hasOwn(MAIA_VARIANTS, maia)) {
    patch.maiaVariant = maia;
  }
  return patch;
}
const listeners = new Set();
let snapshot = null, linked = false, initialized = false, didInitialBridgeSync = false;
let pendingBridgePatch = {};
let bridgeSupportedLocales = null;
let lastBridgeLang = null;
const requestId = Math.random().toString(36).slice(2);
const hasExtensionStorage = () => !!globalThis.chrome?.storage?.local;
const enginePreferenceKeys = ['stockfishVariant', 'maiaVariant'];
const engineWritesKey = 'diverge_pending_engine_preferences';

function readEngineWrites() {
  try {
    const stored = JSON.parse(localStorage.getItem(engineWritesKey) || '{}');
    return Object.fromEntries(enginePreferenceKeys.flatMap(key => {
      const entry = stored?.[key];
      return typeof entry?.id === 'string' && preferencePatch({ [key]: entry.value })[key] === entry.value
        && typeof entry.value === 'string' ? [[key, entry]] : [];
    }));
  } catch { return {}; }
}

export const hasPendingEngineWrite = (key, id) => readEngineWrites()[key]?.id === id;

function persistEngineWrites(writes) {
  try {
    if (Object.keys(writes).length) localStorage.setItem(engineWritesKey, JSON.stringify(writes));
    else localStorage.removeItem(engineWritesKey);
  } catch {}
}

function sendBridgePatch(patch, writes) {
  const bridgePatch = filterBridgePatch(patch);
  if (!Object.keys(bridgePatch).length) return;
  const engineWriteIds = Object.fromEntries(Object.entries(writes)
    .filter(([key, entry]) => bridgePatch[key] === entry.value)
    .map(([key, entry]) => [key, entry.id]));
  window.postMessage({ type: 'DIVERGE_PREFS_WRITE', requestId, patch: bridgePatch, engineWriteIds }, location.origin);
}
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
function filterBridgePatch(patch) {
  if (!bridgeSupportedLocales || !patch.maia3_lang || bridgeSupportedLocales.has(patch.maia3_lang)) return patch;
  const { maia3_lang: _ignored, ...rest } = patch;
  return rest;
}

export async function savePreferences(raw) {
  const patch = preferencePatch(raw);
  if (!Object.keys(patch).length) return;
  if (hasExtensionStorage()) {
    const write = { ...patch };
    if (patch.maiaVariant) write.cloudflareCdnUrl = MAIA_VARIANTS[patch.maiaVariant].url;
    await chrome.storage.local.set(write);
    receive(patch);
  } else {
    const writes = readEngineWrites();
    let writesChanged = false;
    for (const key of enginePreferenceKeys) {
      if (patch[key] === undefined || (!linked && !writes[key])) continue;
      // A later choice supersedes an unacknowledged write, even while disconnected.
      writes[key] = { id: crypto.randomUUID(), value: patch[key] };
      writesChanged = true;
    }
    if (writesChanged) persistEngineWrites(writes);
    receive(patch);
    if (linked) {
      sendBridgePatch(patch, writes);
    }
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
      snapshot = storedPreferencePatch(localSnapshot());
      notifyPreferences();
    } catch {}
  });
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(getPreferences()), 500);
    window.addEventListener('message', event => {
      if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'DIVERGE_PREFS_SNAPSHOT' || event.data.requestId !== requestId) return;
      linked = true;
      clearTimeout(timer);
      const supportedList = Array.isArray(event.data.supportedLocales) && event.data.supportedLocales.length
        ? event.data.supportedLocales.map(normalizeLocale).filter(Boolean)
        : ['zh', 'en'];
      bridgeSupportedLocales = new Set(supportedList);
      const incoming = storedPreferencePatch(event.data.preferences);
      const incomingLang = incoming.maia3_lang || null;
      const currentLang = getPreferences().maia3_lang;
      if (currentLang && !bridgeSupportedLocales.has(currentLang)) {
        if (lastBridgeLang === null || !incomingLang || incomingLang === lastBridgeLang) {
          delete incoming.maia3_lang;
        }
      }
      if (incomingLang) lastBridgeLang = incomingLang;
      const pending = pendingBridgePatch;
      pendingBridgePatch = {};
      const writes = readEngineWrites();
      for (const [key, entry] of Object.entries(writes)) {
        if (incoming[key] === entry.value && (event.data.engineWriteAcks?.[key] === entry.id || !event.data.supportsEngineWriteAcks)) {
          delete writes[key];
        }
      }
      persistEngineWrites(writes);
      const outstanding = Object.fromEntries(Object.entries(writes).map(([key, entry]) => [key, entry.value]));
      const localBefore = getSavedPreferences();
      const backfill = {};
      const firstSync = !didInitialBridgeSync;
      if (firstSync) {
        didInitialBridgeSync = true;
        for (const key of enginePreferenceKeys) {
          if (incoming[key] === undefined && pending[key] === undefined && localBefore[key] !== undefined) {
            backfill[key] = localBefore[key];
          }
        }
      }
      receive({ ...incoming, ...pending, ...outstanding });
      sendBridgePatch({ ...backfill, ...pending, ...(firstSync ? outstanding : {}) }, writes);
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
