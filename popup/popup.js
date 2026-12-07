import { initScanView } from './scan-view.js';
import { MAIA_VARIANTS } from '../engine/engine-variants.js';
import { CHECKUP_BACKGROUND_KEY, hasNewCheckupGames, isCheckupReminderToken } from '../engine/checkup-watch.js';
import { initializePreferences, getPreferences, savePreferences, subscribePreferences, engineExperienceHint, readEnginePreferences, studioUrl } from '../engine/engine-preferences.js?v=20261207-engine-preferences';
import { DEFAULT_LOCALE, chromeLocaleFor, guideLangFor, htmlLangFor, normalizeLocale, populateLanguageSelect } from '../i18n/registry.js?v=20261130-i18n-r2';
import { loadNamespace } from '../i18n/loader.js?v=20261130-i18n-r2';

document.addEventListener('DOMContentLoaded', async () => {
  await initializePreferences();
  let prefs = getPreferences();
  const dictionaries = {};
  const loadMessages = async lang => {
    const code = normalizeLocale(lang) || DEFAULT_LOCALE;
    const targets = code === DEFAULT_LOCALE ? [DEFAULT_LOCALE] : [DEFAULT_LOCALE, code];
    await Promise.all([
      loadNamespace('common', code),
      ...targets.map(async target => {
        if (dictionaries[target]) return;
        try {
          dictionaries[target] = await (await fetch(`../_locales/${chromeLocaleFor(target)}/messages.json`)).json();
        } catch {
          dictionaries[target] = {};
        }
      })
    ]);
  };
  await loadMessages(prefs.maia3_lang);
  const message = (key, fallback = '') => {
    const code = normalizeLocale(prefs.maia3_lang) || DEFAULT_LOCALE;
    return dictionaries[code]?.[key]?.message ?? dictionaries[DEFAULT_LOCALE]?.[key]?.message ?? fallback;
  };
  const elo = document.getElementById('default-elo');
  const model = document.getElementById('model-preset-select');
  const sf = document.getElementById('sf-preset-select');
  const cdn = document.getElementById('cdn-url');
  const language = document.getElementById('ui-language');
  const panel = document.getElementById('toggle-panel-switch');
  const overlays = document.getElementById('toggle-live-eval-switch');
  const reminderCard = document.getElementById('popup-checkup');
  const reminderAccounts = document.getElementById('popup-checkup-accounts');
  const contextCard = document.getElementById('popup-tab-context');
  const statusPill = document.getElementById('status-pill');
  const popupPage = document.querySelector('.popup-page');
  let subscriptions = [];
  let tabContext = null;
  let activeTabId = null;

  const renderTabContext = () => {
    if (!contextCard || !statusPill) return;
    if (!tabContext || !tabContext.phase) {
      contextCard.hidden = true;
      popupPage?.classList.remove('has-tab-context');
      delete statusPill.dataset.phase;
      statusPill.textContent = message('reviewOnly');
      return;
    }
    const { phase, platform, closed, actionMode, hasBoard } = tabContext;
    const effectivePhase = (phase === 'study' && !hasBoard) ? 'lobby' : phase;
    const platformLabel = platform === 'lichess' ? 'Lichess' : 'Chess.com';
    const platformUrl = platform === 'lichess' ? 'https://lichess.org/analysis' : 'https://www.chess.com/analysis';
    popupPage?.classList.add('has-tab-context');
    statusPill.dataset.phase = effectivePhase;
    contextCard.dataset.phase = effectivePhase;
    contextCard.hidden = false;

    if (effectivePhase === 'study') {
      statusPill.textContent = `● ${platformLabel}`;
    } else if (effectivePhase === 'live') {
      statusPill.textContent = message('ctxPillLive', '🛡️ Fair Play');
    } else {
      statusPill.textContent = message('ctxPillStandby', 'Standby');
    }

    const head = document.createElement('div');
    head.className = 'ctx-head';
    const dot = document.createElement('span');
    dot.className = 'ctx-dot';
    dot.setAttribute('aria-hidden', 'true');
    const title = document.createElement('span');
    title.textContent = effectivePhase === 'study'
      ? message('ctxStudyTitle', '{platform} · Ready to study').replace('{platform}', platformLabel)
      : effectivePhase === 'live'
        ? message('ctxLiveTitle', 'Fair Play Guard Active')
        : message('ctxLobbyTitle', '{platform} · Waiting for a board').replace('{platform}', platformLabel);
    head.append(dot, title);

    const desc = document.createElement('p');
    desc.className = 'ctx-desc';
    desc.textContent = effectivePhase === 'study'
      ? message('ctxStudyDesc', 'Compare Stockfish and Maia live on this board, or open the full studio.')
      : effectivePhase === 'live'
        ? message('ctxLiveDesc', 'Analysis stays locked during live games and unlocks automatically when finished.')
        : message('ctxLobbyDesc', 'Open an analysis board or a completed game to start dual-engine review.');

    const actions = document.createElement('div');
    actions.className = 'ctx-actions';

    if (effectivePhase === 'study') {
      const studioBtn = document.createElement('button');
      studioBtn.type = 'button';
      studioBtn.className = 'ctx-btn-primary';
      studioBtn.textContent = message(actionMode === 'position' ? 'ctxReviewPosition' : 'ctxReviewGame', 'Open in Studio ↗');
      studioBtn.addEventListener('click', () => {
        if (!activeTabId || studioBtn.disabled) return;
        studioBtn.disabled = true;
        chrome.tabs.sendMessage(activeTabId, { type: 'OPEN_STUDIO_FROM_POPUP' }, (response) => {
          if (!chrome.runtime.lastError && response?.ok === true) {
            window.close();
            return;
          }
          studioBtn.disabled = false;
          if (typeof response?.hasBoard === 'boolean') {
            tabContext.hasBoard = response.hasBoard;
          } else {
            tabContext.hasBoard = false;
          }
          renderTabContext();
        });
      });
      actions.append(studioBtn);
    } else if (effectivePhase === 'lobby' || effectivePhase === 'unknown') {
      const openBoard = document.createElement('a');
      openBoard.className = 'ctx-btn-primary';
      openBoard.href = platformUrl;
      openBoard.target = '_blank';
      openBoard.rel = 'noopener';
      openBoard.textContent = message('ctxOpenAnalysis', '{platform} Analysis ↗').replace('{platform}', platformLabel);
      actions.append(openBoard);
    }

    if (effectivePhase !== 'live' && typeof closed === 'boolean') {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'ctx-btn-secondary';
      toggleBtn.textContent = message(closed ? 'ctxShowPanel' : 'ctxHidePanel', closed ? 'Show Panel' : 'Hide Panel');
      toggleBtn.addEventListener('click', () => {
        const nextClosed = !tabContext.closed;
        tabContext.closed = nextClosed;
        panel.checked = !nextClosed;
        sendToTab({ type: nextClosed ? 'CLOSE_PANEL' : 'OPEN_PANEL' });
        renderTabContext();
      });
      actions.append(toggleBtn);
    }

    contextCard.replaceChildren(...(actions.children.length ? [head, desc, actions] : [head, desc]));
  };
  const renderReminders = () => {
    const rows = [];
    for (const item of subscriptions) {
      if (!['chesscom', 'lichess'].includes(item?.platform) || typeof item.username !== 'string'
        || !isCheckupReminderToken(item.token) || !hasNewCheckupGames(item.state)) continue;
      const platform = item.platform === 'chesscom' ? 'Chess.com' : 'Lichess';
      const name = `${platform} · ${item.username}`;
      const url = new URL(studioUrl(prefs, prefs.defaultElo, prefs.maia3_lang));
      url.hash = new URLSearchParams({ checkup: item.token, empty: '1' }).toString();
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = name;
      const link = document.createElement('a');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = message('popupCheckupOpen') + ' ↗';
      link.setAttribute('aria-label', `${message('popupCheckupOpen')} · ${name}`);
      row.append(label, link);
      rows.push(row);
    }
    reminderAccounts.replaceChildren(...rows);
    reminderCard.hidden = !rows.length;
  };
  const render = () => {
    const code = normalizeLocale(prefs.maia3_lang) || DEFAULT_LOCALE;
    document.documentElement.lang = htmlLangFor(code);
    document.querySelectorAll('[data-i18n]').forEach(el => { const text = message(el.dataset.i18n); if (text) el.textContent = text; });
    if (![...elo.options].some(option => option.value === String(prefs.defaultElo))) elo.add(new Option(String(prefs.defaultElo), String(prefs.defaultElo)));
    elo.value = String(prefs.defaultElo); model.value = prefs.maiaVariant; sf.value = prefs.stockfishVariant;
    populateLanguageSelect(language, code);
    const guideLang = guideLangFor(code);
    document.getElementById('guide-link').href = 'https://chessdiff.com/guide/?lang=' + guideLang;
    document.querySelector('.popup-footer a').href = 'https://chessdiff.com/guide/?lang=' + guideLang + '#about';
    document.getElementById('studio-link').href = studioUrl(prefs, prefs.defaultElo, code);
    renderReminders();
    renderTabContext();
    const hint = document.getElementById('engine-experience-hint'); hint.textContent = engineExperienceHint(prefs, code, true); hint.hidden = !hint.textContent;
  };
  const refreshCdn = async () => { const engines = await readEnginePreferences(); cdn.value = engines.cloudflareCdnUrl; };
  render(); await refreshCdn();
  if (globalThis.chrome?.runtime?.id) initScanView();
  subscribePreferences(async next => { prefs = next; await loadMessages(prefs.maia3_lang); render(); refreshCdn(); });
  if (!globalThis.chrome?.storage?.local) return;
  const saved = await chrome.storage.local.get(['liveEvaluation', CHECKUP_BACKGROUND_KEY]);
  overlays.checked = saved.liveEvaluation !== false;
  const setSubscriptions = value => {
    subscriptions = Array.isArray(value) ? value : [];
    renderReminders();
  };
  setSubscriptions(saved[CHECKUP_BACKGROUND_KEY]);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[CHECKUP_BACKGROUND_KEY]) setSubscriptions(changes[CHECKUP_BACKGROUND_KEY].newValue);
  });
  const sendToTab = async payload => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]?.id) chrome.tabs.sendMessage(tabs[0].id, payload, () => { void chrome.runtime.lastError; });
  };
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tabs[0]?.id ?? null;
  if (activeTabId) chrome.tabs.sendMessage(activeTabId, { type: 'GET_PANEL_STATE' }, response => {
    if (chrome.runtime.lastError || !response) return;
    if (typeof response.closed === 'boolean') panel.checked = !response.closed;
    if (typeof response.liveEvaluation === 'boolean') overlays.checked = response.liveEvaluation;
    tabContext = response;
    renderTabContext();
  });
  panel.addEventListener('change', () => {
    if (tabContext) {
      tabContext.closed = !panel.checked;
      renderTabContext();
    }
    sendToTab({ type: panel.checked ? 'OPEN_PANEL' : 'CLOSE_PANEL' });
  });
  overlays.addEventListener('change', async () => { await chrome.storage.local.set({ liveEvaluation: overlays.checked }); sendToTab({ type: 'SET_LIVE_EVAL', enabled: overlays.checked }); });
  const save = async patch => { await savePreferences(patch); document.getElementById('preference-feedback').textContent = message('preferencesSaved'); };
  elo.addEventListener('change', () => save({ defaultElo: Number(elo.value) }));
  language.addEventListener('change', () => save({ maia3_lang: language.value }));
  model.addEventListener('change', () => save({ maiaVariant: model.value }));
  sf.addEventListener('change', () => save({ stockfishVariant: sf.value }));
  cdn.addEventListener('change', async () => {
    let valid = false;
    try { const url = new URL(cdn.value.trim()); valid = ['https:', 'http:'].includes(url.protocol); } catch {}
    if (!valid) { document.getElementById('preference-feedback').textContent = message('invalidModelUrl'); return; }
    await chrome.storage.local.set({ cloudflareCdnUrl: cdn.value.trim() });
    document.getElementById('preference-feedback').textContent = message('preferencesSaved');
  });
});
