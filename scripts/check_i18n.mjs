import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  normalizeLocale,
  resolveLocale
} from '../i18n/registry.js';
import { preferencePatch } from '../engine/engine-preferences.js';

const root = path.resolve(import.meta.dirname, '..');
const namespaces = ['common', 'scan', 'panel', 'live', 'studio'];
const placeholders = text => [...String(text).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();

const enCache = {};
for (const ns of namespaces) {
  const enPath = path.join(root, 'locales', DEFAULT_LOCALE, `${ns}.json`);
  assert(fs.existsSync(enPath), `Missing base locale file: ${enPath}`);
  enCache[ns] = JSON.parse(fs.readFileSync(enPath, 'utf8'));
}

const enMessagesPath = path.join(root, '_locales', 'en', 'messages.json');
const enMessages = JSON.parse(fs.readFileSync(enMessagesPath, 'utf8'));
const enMessageKeys = Object.keys(enMessages);

const tightPanelLimits = {
  panelTitle: 24,
  liveShort: 24,
  notStarted: 32,
  expand: 36,
  btnStandaloneStudio: 40
};

for (const meta of SUPPORTED_LOCALES) {
  for (const ns of namespaces) {
    const file = path.join(root, 'locales', meta.code, `${ns}.json`);
    assert(fs.existsSync(file), `Missing locale file: ${file}`);
    const dict = JSON.parse(fs.readFileSync(file, 'utf8'));
    const base = enCache[ns];
    const baseKeys = Object.keys(base);
    const keys = Object.keys(dict);
    const missing = baseKeys.filter(k => !(k in dict));
    const extra = keys.filter(k => !(k in base));
    assert.deepEqual(missing, [], `${meta.code}/${ns}.json missing keys: ${missing.slice(0, 10).join(', ')}`);
    assert.deepEqual(extra, [], `${meta.code}/${ns}.json extra keys: ${extra.slice(0, 10).join(', ')}`);

    let translatedCount = 0;
    for (const key of baseKeys) {
      assert.equal(typeof dict[key], 'string', `${meta.code}/${ns}.json[${key}] must be a string`);
      assert(dict[key].trim().length > 0, `${meta.code}/${ns}.json[${key}] must be non-empty`);
      const expectedPh = key === 'shareCardHeadlineAlt'
        ? [...new Set([...placeholders(base[key]), 'humanSource'])].sort()
        : placeholders(base[key]);
      const actualPh = placeholders(dict[key]);
      if (key === 'shareCardHeadlineAlt') {
        assert(actualPh.every(p => expectedPh.includes(p)), `Unknown placeholder in ${meta.code}/${ns}.json[${key}]`);
      } else {
        assert.deepEqual(actualPh, expectedPh, `Placeholder mismatch in ${meta.code}/${ns}.json[${key}]`);
      }
      if (dict[key] !== base[key]) translatedCount++;
    }
    if (meta.code !== DEFAULT_LOCALE) {
      const ratio = translatedCount / baseKeys.length;
      assert(ratio >= 0.75, `${meta.code}/${ns}.json translation ratio too low: ${(ratio * 100).toFixed(1)}%`);
    }
    if (ns === 'panel') {
      for (const [key, maxLen] of Object.entries(tightPanelLimits)) {
        assert([...dict[key]].length <= maxLen, `${meta.code}/panel.json[${key}] exceeds ${maxLen} chars (${[...dict[key]].length})`);
      }
    }
  }

  const msgFile = path.join(root, '_locales', meta.chromeLocale, 'messages.json');
  assert(fs.existsSync(msgFile), `Missing Chrome locale file: ${msgFile}`);
  const messages = JSON.parse(fs.readFileSync(msgFile, 'utf8'));
  const msgKeys = Object.keys(messages);
  assert.deepEqual(
    enMessageKeys.filter(k => !(k in messages)),
    [],
    `_locales/${meta.chromeLocale}/messages.json missing keys`
  );
  assert.deepEqual(
    msgKeys.filter(k => !(k in enMessages)),
    [],
    `_locales/${meta.chromeLocale}/messages.json extra keys`
  );
  for (const key of enMessageKeys) {
    assert.equal(typeof messages[key]?.message, 'string', `_locales/${meta.chromeLocale}/messages.json[${key}].message must be string`);
    assert(messages[key].message.trim().length > 0, `_locales/${meta.chromeLocale}/messages.json[${key}].message must be non-empty`);
  }
  assert([...messages.extensionName.message].length <= 75, `_locales/${meta.chromeLocale} extensionName > 75 chars`);
  assert([...messages.extensionDescription.message].length <= 132, `_locales/${meta.chromeLocale} extensionDescription > 132 chars`);
}

// Locale normalization & resolution checks
assert.equal(normalizeLocale('zh'), 'zh');
assert.equal(normalizeLocale('zh-CN'), 'zh');
assert.equal(normalizeLocale('zh_CN'), 'zh');
assert.equal(normalizeLocale('zh-Hans'), 'zh');
assert.equal(normalizeLocale('pt-PT'), 'pt-BR');
assert.equal(normalizeLocale('pt_BR'), 'pt-BR');
assert.equal(normalizeLocale('es-MX'), 'es');
assert.equal(normalizeLocale('de-AT'), 'de');
assert.equal(normalizeLocale('ja'), null);
assert.equal(normalizeLocale(''), null);

assert.equal(resolveLocale({ browserLanguages: ['fr-CA', 'en-US'] }), 'fr');
assert.equal(resolveLocale({ browserLanguages: ['ja-JP', 'ko-KR'] }), 'en');
assert.equal(resolveLocale({ urlLang: 'es', savedLang: 'de', browserLanguages: ['zh-CN'] }), 'es');
assert.equal(resolveLocale({ urlLang: 'invalid', savedLang: 'pl', browserLanguages: ['zh-CN'] }), 'pl');

assert.deepEqual(preferencePatch({ maia3_lang: 'de' }), { maia3_lang: 'de' });
assert.deepEqual(preferencePatch({ maia3_lang: 'pt-BR' }), { maia3_lang: 'pt-BR' });
assert.deepEqual(preferencePatch({ maia3_lang: 'zh-CN' }), { maia3_lang: 'zh' });
assert.deepEqual(preferencePatch({ maia3_lang: '__proto__' }), {});

// Legacy extension bridge protection: old extension without supportedLocales must not overwrite web Tier-1 locale
const listeners = [];
const postedMessages = [];
const storageMap = new Map([['maia3_lang', 'de']]);
globalThis.localStorage = {
  getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: k => storageMap.delete(k)
};
globalThis.location = { origin: 'https://chessdiff.com', pathname: '/analysis/' };
globalThis.window = {
  addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
  postMessage: (data, targetOrigin) => {
    postedMessages.push({ data, targetOrigin });
    if (data?.type === 'DIVERGE_PREFS_READ') {
      queueMicrotask(() => {
        for (const fn of listeners) {
          fn({
            source: globalThis.window,
            origin: 'https://chessdiff.com',
            data: {
              type: 'DIVERGE_PREFS_SNAPSHOT',
              requestId: data.requestId,
              preferences: { maia3_lang: 'en', maiaVariant: '5m' }
            }
          });
        }
      });
    }
  }
};
const { initializePreferences, getPreferences, savePreferences } = await import('../engine/engine-preferences.js');
const initializedPrefs = await initializePreferences();
assert.equal(initializedPrefs.maia3_lang, 'de', 'Legacy extension snapshot must not overwrite web de locale with en');
await savePreferences({ maia3_lang: 'fr', defaultElo: 2000 });
assert.equal(getPreferences().maia3_lang, 'fr');
const lastWrite = postedMessages.filter(m => m.data?.type === 'DIVERGE_PREFS_WRITE').at(-1);
assert.equal(lastWrite?.data?.patch?.maia3_lang, undefined, 'Unsupported locale must not be sent back to legacy extension bridge');
assert.equal(lastWrite?.data?.patch?.defaultElo, 2000);

console.log(`PASS i18n check: ${SUPPORTED_LOCALES.length} locales x ${namespaces.length} namespaces + _locales + resolver + preferencePatch + legacyBridge`);
