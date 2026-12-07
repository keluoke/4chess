import { BoardUI } from './board-ui.js?v=20261124-divergence-cards';
import { boardShortcut, bindBoardWheel } from './board-controls.js?v=20261130-navbar-r2';
import { EvalChart } from './eval-chart.js?v=20261130-ux-brilliant';
import { t, initI18n, getLang, setLanguage } from './i18n.js?v=20261130-lang-dock';
import { normalizeLocale, populateLanguageSelect } from '../i18n/registry.js?v=20261130-i18n-r2';
import { initializePreferences, getPreferences } from '../engine/engine-preferences.js?v=20261207-offline-preferences';
import { decodeReviewSnapshot, reviewStoryRows } from './review-snapshot.js?v=20261130-ux-r2';
import { STOCKFISH_VARIANTS, MAIA_VARIANTS } from '../engine/engine-variants.js?v=20261025-v115';
import { FairPlayGuard } from '../content/fair-play-guard.js?v=20261025-v115';

const byId = id => document.getElementById(id);
const fenSign = fen => fen.split(' ')[1] === 'b' ? -1 : 1;
const moveLabel = move => move.number + (move.turn === 'w' ? '. ' : '… ') + move.san;
const ARROW = { best: { color: 'blue', role: 'sf' }, maia: { color: 'gold', role: 'maia' } };

function scoreForChart(score, fen) {
  return score ? { cp: score.cp * fenSign(fen), text: score.mate === null ? score.text : 'M' + score.mate } : { text: '?' };
}

let getViewState = null;

function renderSnapshot(report, preserved = null) {
  const names = [report.white || t('reviewWhite'), report.black || t('reviewBlack')];
  byId('snapshot-title').textContent = names[0] + '  ' + report.result + '  ' + names[1];
  byId('snapshot-opening').textContent = report.opening;
  byId('snapshot-opening').hidden = !report.opening;
  byId('snapshot-scores').replaceChildren(...report.accuracy.map((accuracy, index) => {
    const group = document.createElement('div');
    const name = document.createElement('dt'), value = document.createElement('dd');
    name.textContent = names[index];
    value.textContent = accuracy === null ? '—' : accuracy.toFixed(1) + '%';
    group.append(name, value);
    return group;
  }));
  const engine = Object.values(STOCKFISH_VARIANTS).find(item => item.key === report.engine)?.name || report.engine;
  const model = Object.values(MAIA_VARIANTS).find(item => item.key === report.model)?.name || report.model;
  byId('snapshot-source').textContent = [t('snapshotProvenance'), engine,
    report.maxDepth && ('D' + report.minDepth + (report.maxDepth > report.minDepth ? '–' + report.maxDepth : '')),
    report.maiaCoverage && [model, report.elo && ('Elo ' + report.elo),
      report.maiaCoverage < report.plies.length && t('reviewMaiaSamples', { valid: report.maiaCoverage, total: report.plies.length })].filter(Boolean).join(' · '),
    report.verified > 0 && t('accuracyVerifiedDepth', { count: report.verified, depth: report.verifiedDepth })].filter(Boolean).join(' · ');

  const boardEl = byId('snapshot-board');
  const board = new BoardUI(boardEl, { orientation: preserved?.orientation === 'black' ? 'black' : 'white' });
  const chart = new EvalChart(byId('snapshot-chart'), ply => show(ply));
  const initial = scoreForChart(report.initial, report.startFen);
  chart.setData(report.plies.map(move => {
    const after = scoreForChart(move.score, move.fenAfter);
    return {
      ply: move.ply, san: move.san, moveNumber: move.number, turn: move.turn,
      fenBefore: move.fenBefore, fenAfter: move.fenAfter,
      evalAfterCp: after.cp, evalAfter: after.text,
      ...(move.ply === 1 && report.initial ? { evalBeforeCp: initial.cp, evalBefore: initial.text } : {}),
      severity: move.quality, isHumanTrap: move.kind === 'trap', isBeyondIntuition: move.kind === 'beyond',
      isBrilliantSacrifice: !!move.isBrilliantSacrifice, sacrificePiece: move.sacrificePiece || null
    };
  }));
  const range = byId('snapshot-range');
  range.max = String(report.plies.length);
  const previous = byId('snapshot-prev'), next = byId('snapshot-next');
  const notation = byId('snapshot-notation');
  const evidence = byId('snapshot-lines');
  const analyze = byId('snapshot-analyze');
  let cursor = 0, selected, activeVariation = null;
  const button = (label, onClick) => {
    const el = document.createElement('button');
    el.type = 'button'; el.className = 'btn-header'; el.textContent = label; el.onclick = onClick;
    return el;
  };
  const moveButtons = report.plies.map(move => {
    const item = document.createElement('li');
    const el = button(moveLabel(move), () => show(move.ply));
    item.append(el);
    return { item, el };
  });
  notation.replaceChildren(...moveButtons.map(entry => entry.item));
  const turns = byId('snapshot-turns');
  turns.replaceChildren(...report.keyPlies.map(ply => {
    const move = report.plies[ply - 1];
    return button(moveLabel(move) + (move.isBrilliantSacrifice ? '!!' : ''), () => show(ply - 1));
  }));
  byId('snapshot-turning').hidden = !turns.children.length;
  const story = byId('snapshot-story');
  story.replaceChildren(...reviewStoryRows(report, getLang()).map(row => {
    const section = document.createElement('section');
    const title = document.createElement('h2');
    title.textContent = row.title;
    const text = document.createElement('p');
    text.textContent = row.note ? row.text + ' · ' + row.note : row.text;
    section.append(title, text);
    if (row.moves.length) {
      const links = document.createElement('div');
      links.className = 'snapshot-tags';
      links.append(...[...new Set(row.moves)].map(move => button(moveLabel(move), () => show(move.ply - 1))));
      section.append(links);
    }
    return section;
  }));
  story.hidden = !story.children.length;

  function analyzeAt(fen) {
    const url = new URL('./index.html', location.href);
    url.hash = new URLSearchParams({ fen, lang: getLang(), ...(report.elo ? { elo: report.elo } : {}) }).toString();
    analyze.href = url.href;
    analyze.hidden = false;
  }

  function applyVariation(step, role) {
    if (FairPlayGuard.isLiveGameInProgress()) return;
    activeVariation = { role, uci: step.uci, fen: step.fen, label: step.label };
    board.setPosition(step.fen, { from: step.uci.slice(0, 2), to: step.uci.slice(2, 4) });
    board.clearArrows();
    boardEl.setAttribute('aria-label', step.label + ' · ' + step.fen.split(' ')[0]);
    byId('snapshot-position').textContent = t('snapshotVariation', { move: step.label });
    analyzeAt(step.fen);
  }

  function show(ply) {
    if (FairPlayGuard.isLiveGameInProgress()) return;
    activeVariation = null;
    cursor = Math.max(0, Math.min(ply, report.plies.length));
    const last = report.plies[cursor - 1];
    const upcoming = report.plies[cursor];
    const fen = last?.fenAfter || report.startFen;
    const position = last ? moveLabel(last) : t('startingPosition');
    board.setPosition(fen, last && { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) });
    boardEl.setAttribute('aria-label', position + ' · ' + fen.split(' ')[0]);
    range.value = String(cursor);
    previous.disabled = cursor === 0;
    next.disabled = cursor === report.plies.length;
    byId('snapshot-position').textContent = position;
    chart.setCursor(cursor);
    selected?.removeAttribute('aria-current');
    selected = moveButtons[cursor - 1]?.el;
    selected?.setAttribute('aria-current', 'step');
    analyzeAt(fen);
    const arrows = [];
    const lines = [];
    for (const [role, label, variation, chance] of [
      ['best', 'Stockfish', upcoming?.best, null],
      ['maia', 'Maia', upcoming?.maia, upcoming?.maiaProb],
      ['played', t('snapshotPlayed'), upcoming?.played, upcoming?.playedProb]
    ]) {
      if (!variation?.length) continue;
      const first = variation[0];
      if (ARROW[role] && !arrows.some(arrow => arrow.from === first.uci.slice(0, 2) && arrow.to === first.uci.slice(2, 4))) {
        arrows.push({ ...ARROW[role], from: first.uci.slice(0, 2), to: first.uci.slice(2, 4) });
      }
      const row = document.createElement('div');
      const text = document.createElement('strong');
      text.textContent = label + ' · ' + first.san + (chance == null ? '' : ' · ' + chance.toFixed(1) + '%');
      row.append(text);
      if (variation.length > 1) {
        const line = document.createElement('div');
        line.className = 'snapshot-tags';
        line.append(...variation.map(step => button(step.label, () => applyVariation(step, role))),
          button(t('snapshotMainLine'), () => show(cursor)));
        row.append(line);
      }
      lines.push(row);
    }
    board.setArrows(arrows);
    evidence.replaceChildren(...lines);
    byId('snapshot-evidence').hidden = !lines.length;
    if (upcoming) {
      byId('snapshot-evidence-title').textContent = [
        moveLabel(upcoming),
        upcoming.isBrilliantSacrifice ? t('brilliantSacrificeText') : '',
        upcoming.kind ? t('snapshotKind_' + upcoming.kind) : ''
      ].filter(Boolean).join(' · ');
      if (upcoming.isBrilliantSacrifice) {
        const line = document.createElement('p');
        line.textContent = t('reviewBrilliantReason', { piece: t('sacrificePiece_' + (upcoming.sacrificePiece || 'piece')) });
        evidence.append(line);
      }
      const losses = [upcoming.playedLoss > 0 && t('snapshotPlayedLoss', { loss: (upcoming.playedLoss / 100).toFixed(2) }),
        upcoming.maiaLoss > 0 && t('snapshotMaiaLoss', { loss: (upcoming.maiaLoss / 100).toFixed(2) })].filter(Boolean);
      if (losses.length) {
        const line = document.createElement('p'); line.textContent = losses.join(' · '); evidence.append(line);
      }
    }
  }
  const flipBtn = byId('snapshot-flip');
  if (flipBtn) flipBtn.onclick = () => board.flip();
  range.oninput = () => show(Number(range.value));
  previous.onclick = () => show(cursor - 1);
  next.onclick = () => show(cursor + 1);
  window.__snapshotAction = action => {
    if (action === 'escape') {
      if (activeVariation) show(cursor);
    } else if (action === 'previous') show(cursor - 1);
    else if (action === 'next') show(cursor + 1);
    else if (action === 'first') show(0);
    else if (action === 'latest') show(report.plies.length);
    else if (action === 'flip') board.flip();
    else if (action === 'prevKeyMoment' || action === 'nextKeyMoment') {
      const targets = [...new Set((report.keyPlies || []).map(ply => ply - 1))].sort((a, b) => a - b);
      if (!targets.length) return;
      const target = action === 'nextKeyMoment'
        ? targets.find(ply => ply > cursor)
        : targets.findLast(ply => ply < cursor);
      if (Number.isInteger(target)) show(target);
    }
  };
  if (!window.__snapshotKeysBound) {
    window.__snapshotKeysBound = true;
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.altKey && !event.metaKey && !event.ctrlKey) {
        window.__snapshotAction?.('escape');
        return;
      }
      const shortcut = boardShortcut(event);
      if (!shortcut || !['previous', 'next', 'first', 'latest', 'flip', 'prevKeyMoment', 'nextKeyMoment'].includes(shortcut)) return;
      event.preventDefault();
      window.__snapshotAction?.(shortcut);
    });
  }
  window.__snapshotWheelUnbind?.();
  window.__snapshotWheelUnbind = bindBoardWheel(boardEl, delta => {
    window.__snapshotAction?.(delta > 0 ? 'next' : 'previous');
  }, direction => !FairPlayGuard.isLiveGameInProgress() && !(direction > 0 ? next.disabled : previous.disabled));
  getViewState = () => ({ cursor, orientation: board.orientation, variation: activeVariation });
  byId('snapshot-report').hidden = false;
  show(preserved?.cursor ?? (report.keyPlies.length ? report.keyPlies[0] - 1 : 0));
  if (preserved?.variation) applyVariation(preserved.variation, preserved.variation.role);
}

const syncSnapshotHeader = () => {
  const lang = getLang();
  const langControl = byId('snapshot-lang');
  if (langControl) {
    if (langControl.tagName === 'SELECT') {
      populateLanguageSelect(langControl, lang);
      langControl.setAttribute('aria-label', t('uiLanguage'));
    } else {
      langControl.textContent = lang === 'zh' ? 'English' : '中文';
      langControl.setAttribute('aria-label', t('switchLanguage'));
    }
  }
  document.title = 'ChessDiff · ' + t('snapshotProvenance');
  const brand = document.querySelector('.snapshot-brand');
  if (brand) brand.href = `./index.html?lang=${lang}`;
  const recoveryLink = byId('snapshot-recovery-link');
  if (recoveryLink) recoveryLink.href = `./index.html?lang=${lang}`;
};

window.addEventListener('hashchange', () => location.reload());
const urlSearch = new URLSearchParams(location.search);
const urlHash = new URLSearchParams(location.hash.slice(1));
const explicitLang = normalizeLocale(urlHash.get('lang') || urlSearch.get('lang'));
if (!explicitLang) await initializePreferences();
await initI18n();
if (explicitLang) {
  if (explicitLang !== getLang()) await setLanguage(explicitLang, { persist: false });
} else {
  const prefLang = normalizeLocale(getPreferences().maia3_lang);
  if (prefLang && prefLang !== getLang()) await setLanguage(prefLang, { persist: false });
}
syncSnapshotHeader();

let loadedReport = null;
let snapshotLangEpoch = 0;
const langBtn = byId('snapshot-lang');
if (langBtn) {
  const switchTo = async next => {
    const normalized = normalizeLocale(next);
    if (!normalized) return;
    const epoch = ++snapshotLangEpoch;
    const prev = getViewState?.();
    const ok = await setLanguage(normalized, { persist: false });
    if (!ok || epoch !== snapshotLangEpoch) {
      syncSnapshotHeader();
      return;
    }
    try {
      const url = new URL(location.href);
      if (url.hash && url.hash.includes('lang=')) {
        const hp = new URLSearchParams(url.hash.slice(1));
        hp.set('lang', normalized);
        url.hash = '#' + hp.toString();
      } else {
        url.searchParams.set('lang', normalized);
      }
      history.replaceState(history.state, '', url);
    } catch {}
    syncSnapshotHeader();
    if (loadedReport) renderSnapshot(loadedReport, prev);
    else status.textContent = t('snapshotInvalid');
  };
  if (langBtn.tagName === 'SELECT') {
    langBtn.onchange = () => { void switchTo(langBtn.value); };
  } else {
    langBtn.onclick = () => { void switchTo(getLang() === 'zh' ? 'en' : 'zh'); };
  }
}

const status = byId('snapshot-status');
status.textContent = t('reviewSharePreparing');
try {
  const token = urlHash.get('review');
  loadedReport = await decodeReviewSnapshot(token);
  if (FairPlayGuard.isLiveGameInProgress()) throw new Error('Fair play lock');
  renderSnapshot(loadedReport);
  status.hidden = true;
} catch {
  status.textContent = t('snapshotInvalid');
  byId('snapshot-recovery')?.removeAttribute('hidden');
}
