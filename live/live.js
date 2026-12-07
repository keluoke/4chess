import { BoardUI } from '../analysis/board-ui.js?v=20261124-perspective';
import { boardShortcut, bindBoardWheel, playNavigationSound } from '../analysis/board-controls.js?v=20261130-navbar-r2';
import { soundEffects } from '../analysis/sound-effects.js?v=20261025-v115';
import { ChessBoard } from '../engine/chess-core.js';
import { FairPlayGuard } from '../content/fair-play-guard.js';
import { expectedScore, intuitionKind } from '../engine/review-policy.js';
import { RATINGS, probabilities, highlightMaiaTrend, renderMaiaTrendLegend, renderMaiaTrendPlot
} from '../analysis/maia-elo-trend.js?v=20261204-perf-r3';
import { engineExperienceHint, getSavedPreferences, initializePreferences, savePreferences, subscribePreferences } from '../engine/engine-preferences.js?v=20261207-offline-preferences';
import { MAIA_VARIANTS } from '../engine/engine-variants.js';
import { ModelCache } from '../engine/model-cache.js';
import { modelCacheKeys } from '../engine/model-loader.js?v=20261124-mobile';
import { canvasPng, copyPng, copyShareLink, downloadPng } from '../analysis/share-export.js?v=20261124-divergence-cards';
import { sharedAnalysis } from './shared-analysis.js?v=20261201-channel';
import { livePositionKey } from '../engine/live-analysis-position.js';
import { DEFAULT_LOCALE, htmlLangFor, intlLocaleFor, normalizeLocale, populateLanguageSelect, resolveLocale } from '../i18n/registry.js?v=20261130-i18n-r2';
import { getCachedDict, loadNamespace, translateFromCache } from '../i18n/loader.js?v=20261130-i18n-r2';
import { conditionalRound, summarizeMatches, teamRoundParts } from './team-matches.js?v=20261201-team-r5';
import { teamKey } from '../engine/live-team-identity.js?v=20261201-team-r5';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const explicitEvent = params.get('event') || (params.has('round') ? 'wcc2026' : null);
let eventId = explicitEvent;
const urlLang = normalizeLocale(params.get('lang'));
let savedLang = getSavedPreferences().maia3_lang;
if (!savedLang) {
  try { savedLang = localStorage.getItem('maia3_lang'); } catch {}
}
let lang = resolveLocale({ urlLang, savedLang });
let liveLangEpoch = 0;
let userSwitchedLang = false;
let lastSyncedPrefLang = null;
await Promise.all([
  loadNamespace('live', lang),
  loadNamespace('common', lang)
]);
if (lang !== DEFAULT_LOCALE && (!getCachedDict('live', lang) || !getCachedDict('common', lang))) {
  lang = DEFAULT_LOCALE;
}
const t = (key, locale = lang) => translateFromCache('live', normalizeLocale(locale) || DEFAULT_LOCALE, key);
const foreground = () => !document.hidden;
const analysisAllowed = () => window.top === window && !FairPlayGuard.isLiveGameInProgress();
const initialPly = /^\d{1,6}$/.test(params.get('ply') || '') ? Number(params.get('ply')) : null;
const MAX_SHARED_VARIATION = 128;
// Keep modules at least two pixels wide in the poster's 154 px QR area.
const MAX_POSTER_QR_URL = 230;
const compactLayout = matchMedia('(max-width: 720px)');
const mobileDownloads = compactLayout.matches || matchMedia('(pointer: coarse)').matches;
const maiaSizes = { '5m': '28 MiB', '23m': '104 MiB', '79m': '159 MiB' };
const trendSamples = new Map();

const state = {
  event: null, round: params.get('round'), game: params.get('game'), followEvent: !params.get('round'),
  snapshot: null, cursor: 0, follow: initialPly === null, channel: null, eventEpoch: 0,
  initialPly, initialVariation: params.get('line'), initialBase: params.get('base'),
  branch: null, unseen: false, stale: false, roundKey: 0,
  engines: null, engineEnabled: analysisAllowed(), requestedKey: '', analysis: null, analyzing: false, requestVersion: 0,
  cachedMaia: [],
  settings: { maiaVariant: mobileDownloads ? '5m' : '23m', maiaMode: mobileDownloads ? 'off' : 'download',
    stockfishVariant: 'lite', depth: 18, elo: 2600, sfArrows: true, maiaArrows: true }
};
const reviewable = snapshot => snapshot?.status === 'finished' && snapshot.moves.length > 0 &&
  FairPlayGuard.verifyConcludedGame(snapshot.pgn).ok;
const positionAnalysisAllowed = () => analysisAllowed() && (eventId === 'wcc2026' || reviewable(state.snapshot));
const board = new BoardUI($('event-board'), {
  orientation: params.get('orientation') === 'black' ? 'black' : 'white',
  brilliantArrows: true,
  touchTapOnly: true,
  onMove(move, fen) {
    state.boardFen = fen;
    state.boardMove = move.uci;
    if (!state.snapshot || !positionAnalysisAllowed()) {
      paintBoard();
      return;
    }
    state.branch = extendBranch(state.branch, move, fen);
    state.follow = false;
    stopPlayback();
    soundEffects.playSoundForMove(move.san);
    cancelAnalysis();
    paintClocks();
    paintControls();
    void analyzeMove();
  }
});

const fenAt = ply => state.snapshot?.moves[ply - 1]?.fen || state.snapshot?.initialFen || ChessBoard.INITIAL_FEN;
const historyAt = ply => Array.from({ length: Math.min(7, ply) }, (_, index) => fenAt(Math.max(0, ply - 7) + index));

function extendBranch(branch, move, fen) {
  const baseFen = branch?.baseFen ?? fenAt(state.cursor);
  const history = branch ? [...branch.history, branch.fen].slice(-7) : [...historyAt(state.cursor), baseFen].slice(-7);
  return { baseFen, fen, move, history, line: [...(branch?.line || []), move.uci] };
}

function restoreVariation(line, base, ply) {
  const moves = line.split('.');
  const startingFen = fenAt(ply);
  if (!positionAnalysisAllowed() || base !== startingFen || moves.length > MAX_SHARED_VARIATION) return null;
  const trial = new ChessBoard(startingFen);
  let branch = null;
  for (const uci of moves) {
    const move = trial.getLegalMoves().find(candidate => candidate.uci === uci);
    if (!move) return null;
    trial.makeMove(move);
    branch = extendBranch(branch, move, trial.getFen());
  }
  return branch;
}

function playerName(player, locale = lang) {
  return player?.[locale === 'zh' ? 'name' : 'nameEn'] || '';
}

function clock(seconds) {
  if (!Number.isFinite(seconds)) return '–:––';
  const value = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(value / 60);
  const sec = String(value % 60).padStart(2, '0');
  return minutes < 60 ? minutes + ':' + sec : Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') + ':' + sec;
}

function paintLanguage() {
  document.documentElement.lang = htmlLangFor(lang);
  for (const element of document.querySelectorAll('[data-copy]')) element.textContent = t(element.dataset.copy);
  for (const element of document.querySelectorAll('[data-label]')) element.setAttribute('aria-label', t(element.dataset.label));
  for (const [id, keys] of Object.entries({ first: 'ArrowUp Home', previous: 'ArrowLeft J', next: 'ArrowRight K', latest: 'ArrowDown End', 'flip-board': 'F' })) {
    $(id).title = `${$(id).getAttribute('aria-label')} (${keys.replace('ArrowUp Home', '↑ / Home').replace('ArrowDown End', '↓ / End').replace('ArrowLeft J', '← / J').replace('ArrowRight K', '→ / K')})`;
    $(id).setAttribute('aria-keyshortcuts', keys);
  }
  $('btn-settings').title = t('settings');
  const langControl = $('language');
  if (langControl) {
    if (langControl.tagName === 'SELECT') {
      populateLanguageSelect(langControl, lang);
      langControl.setAttribute('aria-label', t('languageLabel'));
    } else {
      langControl.textContent = lang === 'en' ? '中文' : 'EN';
    }
  }
  $('round-rail').setAttribute('aria-label', t('schedule'));
  const navStudio = $('nav-studio');
  if (navStudio) navStudio.href = '/analysis/?lang=' + encodeURIComponent(lang);
  paint();
}

function arrangeMoment() {
  const badge = $('intuition-tag');
  if (compactLayout.matches) {
    $('mobile-moment-slot').append(badge);
    $('round-title').closest('.round-strip').append($('new-move'));
    $('trend-mobile-slot').append($('trend-toggle'));
  } else {
    $('ply-note').before(badge);
    $('event-moves').closest('.event-panel').prepend($('new-move'));
    $('trend-desktop-slot').append($('trend-toggle'));
  }
  paint();
}

const RESULTS = { '1-0': '1–0', '0-1': '0–1', '1/2-1/2': '½–½' };
const currentRound = () => state.event?.rounds.find(round => round.id === state.round);
function syncRoundUrl(round, game) {
  const url = new URL(location.href);
  for (const key of ['event', 'round', 'game', 'ply', 'line', 'base']) url.searchParams.delete(key);
  if (round) {
    url.searchParams.set('event', eventId);
    url.searchParams.set('round', round);
    if (game) url.searchParams.set('game', game);
    url.searchParams.set('orientation', board.orientation);
  } else if (explicitEvent) {
    url.searchParams.set('event', explicitEvent);
  }
  history.replaceState(history.state, '', url);
}

const selectRound = (id, game = null) => {
  state.followEvent = false;
  state.persistSelection = true;
  state.initialPly = state.initialVariation = state.initialBase = null;
  syncRoundUrl(id, game);
  chooseRound(id, game);
};
const roundLabel = (event, round) => event.eventId === 'wcc2026' && round.number ? t('game').replace('{n}', round.number) :
  event.teamTable ? teamRoundParts(round.name, t).filter(Boolean).join(' · ') : round.name;
const roundName = round => roundLabel(state.event, round);

const teamName = name => (lang === 'zh' ? state.teamNames?.get(teamKey(name)) : null) ?? name;
const roleLabel = role => role === 'championship' ? t('teamChampionship') : role === 'thirdPlace' ? t('teamThirdPlace') : '';
const matchScore = match => match.finished ? match.scores.map(score => score === 0.5 ? '½' : String(score).replace(/\.5$/, '½')).join('–') : '—';
const matchProgress = match => t('teamBoardsFinished').replace('{ready}', match.finished).replace('{total}', match.boards);
const matchLabel = match => [roleLabel(match.role), match.teams.map(teamName).join(' – '), matchScore(match), matchProgress(match)]
  .filter(Boolean).join(' · ');

function roundTime(timestamp, withZone = false) {
  if (!timestamp) return '';
  const timeZone = lang === 'zh' ? 'Asia/Shanghai' : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const text = new Intl.DateTimeFormat(intlLocaleFor(lang), {
    weekday: withZone ? 'short' : undefined, month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone,
    timeZoneName: withZone && lang !== 'zh' ? 'short' : undefined
  }).format(timestamp);
  return withZone && lang === 'zh' ? text + '（北京时间）' : text;
}

function downloadFile(blob, filename) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function showNextOnCalendar() {
  const next = nextRoundOf(state.event);
  if (!next?.startsAt) return;
  const iso = value => new Date(value).toISOString().replace(/[-:]|\.\d+/g, '');
  const title = [eventTitle(state.event), roundName(next)].join(' · ').replace(/[\r\n]+/g, ' ')
    .replace(/[\\,;]/g, character => '\\' + character);
  const url = new URL('/live/', location.origin);
  url.search = new URLSearchParams({ event: eventId, round: next.id, lang });
  const calendar = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ChessDiff//Chess Live//EN', 'BEGIN:VEVENT',
    'UID:' + eventId + '-' + next.id + '@chessdiff.com', 'DTSTAMP:' + iso(Date.now()), 'DTSTART:' + iso(next.startsAt),
    'SUMMARY:' + title, 'URL:' + url.href, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  downloadFile(new Blob([calendar], { type: 'text/calendar;charset=utf-8' }), eventId + '-' + next.id + '.ics');
}

const nextRoundOf = event => event?.rounds.find(round => round.id === event.nextRoundId)
  || event?.rounds.find(round => round.status === 'scheduled');
const eventTitle = event => lang === 'zh' ? event.title : event.titleEn;
const activeRoundOf = event => event?.rounds.find(round => round.id === event.activeRoundId)
  || event?.rounds.find(round => round.status === 'live');
const userIsExploring = () => state.round && (!state.follow || state.branch || board.gesture || board.selectedSq ||
  board.promotionPicker || document.querySelector('dialog[open]'));

function paintChannel() {
  const event = state.event;
  const snapshot = state.snapshot;
  const current = activeRoundOf(event);
  const next = nextRoundOf(event);
  const windowEnded = event?.status === 'finished';
  const live = current?.status === 'live' || (snapshot?.status === 'live' && state.round === current?.id);
  const active = Boolean(current && !windowEnded);
  const watching = active && state.round === current.id && state.followEvent && state.follow;
  const visibleBoard = Boolean(event && !state.eventProblem && !state.roundProblem &&
    event.provider !== 'schedule' && (event.rounds.length || snapshot));
  const empty = state.channel && !state.channel.current && !eventId;
  const agenda = event?.provider === 'schedule' && !windowEnded;
  const finishedRound = visibleBoard && (event?.teamTable ? snapshot?.roundStatus : snapshot?.status) === 'finished' ? currentRound() : null;
  const statusKey = state.eventProblem || state.roundProblem || (empty ? 'channelEmpty' :
    !event ? (state.channelFailed || state.eventStale ? 'unavailable' : 'loading') :
    windowEnded ? 'channelFinished' : live ? 'channelLive' : active || event.status === 'waiting' ? 'channelWaiting' :
    next || Date.now() < event.startsAt ? 'channelUpcoming' : 'channelTbd');
  const details = [];
  if (active) details.push(roundName(current));
  if (!windowEnded && next) {
    const time = t('nextRoundAt').replace('{round}', roundName(next)).replace('{time}', roundTime(next.startsAt, true));
    details.push(finishedRound ? t('channelUpcoming') + ' · ' + time : time);
  }
  if (!windowEnded && !next && event && Date.now() < event.startsAt) details.push(roundTime(event.startsAt, true));
  if (windowEnded && event.expiresAt) details.push(t('replayUntil').replace('{time}', roundTime(event.expiresAt, true)));
  if (active && !watching && snapshot?.moves.length) details.push(t('viewingReplay'));
  const stale = state.stale || state.eventStale || (state.channelStale && !event);
  if (stale && visibleBoard) details.push(snapshot?.updatedAt
    ? t('lastReceived').replace('{time}', roundTime(snapshot.updatedAt, true)) : t('waitingMove'));
  else if (active && live && snapshot?.updatedAt) details.push(
    t('lastUpdate').replace('{time}', roundTime(snapshot.updatedAt, true)));
  if (agenda) details.push(t('scheduleOnly'));
  const title = $('channel-title');
  const titleText = finishedRound ? roundName(finishedRound) + ' · ' + t('finished') : t(statusKey);
  if (title.textContent !== titleText) title.textContent = titleText;
  $('channel-panel').dataset.state = stale ? 'stale' : live ? 'live' : '';
  $('channel-panel').dataset.watching = String(live && state.round === current?.id && !state.roundProblem && !stale);
  $('channel-detail').hidden = !details.length || Boolean(state.eventProblem || state.roundProblem);
  const detail = details.join(' · ');
  if ($('channel-detail').textContent !== detail) $('channel-detail').textContent = detail;
  $('channel-follow').hidden = Boolean(state.eventProblem || !active || watching || event.provider === 'schedule');
  $('channel-schedule').hidden = !event?.rounds.length || Boolean(state.eventProblem);
  $('channel-schedule').textContent = t(windowEnded ? 'eventReplay' : 'schedule');
  $('channel-calendar').hidden = !next?.startsAt || Boolean(state.eventProblem || windowEnded || finishedRound);
  $('channel-retry').hidden = !state.channelFailed && !stale && !state.eventProblem && !state.roundProblem;
  $('channel-retry').textContent = t(state.eventProblem || state.roundProblem ? 'channelHome' : 'channelRetry');
  const source = state.expiredSource || event?.source;
  const link = $('channel-source');
  link.hidden = !source || !(state.eventProblem || state.roundProblem || event?.provider === 'schedule' || stale || active && !live);
  if (source) link.href = source;
  const layout = $('event-layout');
  layout.hidden = !visibleBoard;
  layout.dataset.teamWatch = String(Boolean(event?.teamTable && !reviewable(snapshot)));
  $('event-source').hidden = !visibleBoard;
  const rail = $('round-rail');
  if (rail.hidden && visibleBoard) {
    rail.hidden = false;
    state.railRound = null;
    if (event) paintEvent();
  } else rail.hidden = !visibleBoard;
  const games = visibleBoard ? (snapshot?.games ?? []) : [];
  const grouped = paintTeamRound(visibleBoard, games);
  const selector = $('channel-board-select');
  $('channel-boards').hidden = games.length < 2 || grouped;
  const gamesKey = JSON.stringify([lang, games, snapshot?.gameId]);
  if (state.gamesKey !== gamesKey) {
    state.gamesKey = gamesKey;
    selector.replaceChildren(...games.map(game => new Option(
      [game.board ? t('boardNumber').replace('{n}', game.board) : '', playerName(game.white) + ' – ' + playerName(game.black),
        RESULTS[game.result] || t(game.status)].filter(Boolean).join(' · '), game.id, false, game.id === snapshot.gameId)));
  }
  const events = [state.channel?.current, ...(state.channel?.events ?? [])].filter(Boolean);
  const eventList = $('channel-events');
  eventList.hidden = !events.length || (events.length === 1 && events[0].eventId === eventId);
  const eventsKey = JSON.stringify([lang, eventId, events]);
  if (state.eventsKey !== eventsKey) {
    const focused = eventList.contains(document.activeElement) && document.activeElement.dataset.event;
    state.eventsKey = eventsKey;
    eventList.replaceChildren(...events.map(other => {
      const anchor = document.createElement('a');
      anchor.href = '/live/?' + new URLSearchParams({ event: other.eventId, lang });
      anchor.dataset.event = other.eventId;
      anchor.dataset.status = other.status;
      if (other.eventId === eventId) anchor.setAttribute('aria-current', 'page');
      const name = Object.assign(document.createElement('strong'), { textContent: eventTitle(other) });
      const key = { live: 'channelLive', waiting: 'channelWaiting', finished: 'channelFinished',
        intermission: 'channelUpcoming', scheduled: 'scheduled' }[other.status];
      const round = other.activeRound ?? other.nextRound;
      const nextStart = other.nextRound?.startsAt ?? (other.status === 'scheduled' ? other.startsAt : null);
      const date = !other.activeRound && other.status !== 'finished' ? roundTime(nextStart) : '';
      const detail = Object.assign(document.createElement('span'), {
        textContent: [key ? t(key) : '', round ? roundLabel(other, round) : '', date].filter(Boolean).join(' · ')
      });
      anchor.append(name, detail);
      return anchor;
    }));
    if (focused) [...eventList.children].find(link => link.dataset.event === focused)?.focus({ preventScroll: true });
  }
}

function paintTeamRound(visibleBoard, games) {
  const round = currentRound();
  const event = state.event;
  const team = visibleBoard && event?.teamTable && round;
  const rows = games.length ? games : round?.games ?? [];
  const matches = team ? summarizeMatches(rows, round.matches) : [];
  const section = $('team-round');
  section.hidden = !matches.length;
  if (!matches.length) return false;
  const current = matches.find(match => match.games.some(game => game.id === state.game));
  const chosen = current ?? (!state.game ? matches.find(match => match.games.length) ?? matches[0] : null);
  const key = JSON.stringify([lang, event.eventId, event.teamNames, event.standings, round.id, round.status, matches, state.game]);
  if (state.teamKey !== key) {
    state.teamKey = key;
    const active = section.contains(document.activeElement) && document.activeElement.dataset.focus;
    $('team-round-title').textContent = roundName(round) + ' · ' + t('teamRoundScore');
    const standings = $('team-standings');
    standings.hidden = !event.standings;
    if (event.standings) standings.href = event.standings;
    $('team-matchups').replaceChildren(...matches.map((match, index) => {
      const selectable = match.games.length && matches.length > 1;
      const card = document.createElement(selectable ? 'button' : 'div');
      card.className = 'team-match';
      const label = document.createElement('span');
      label.className = 'team-match-label';
      label.textContent = [roleLabel(match.role), matchProgress(match)].filter(Boolean).join(' · ');
      const names = document.createElement('span');
      names.className = 'team-match-names';
      const title = name => Object.assign(document.createElement('span'), { textContent: teamName(name) });
      const score = Object.assign(document.createElement('strong'), { textContent: matchScore(match) });
      names.append(title(match.teams[0]), score, title(match.teams[1]));
      card.append(label, names);
      if (selectable) {
        card.type = 'button';
        card.dataset.focus = 'match-' + index;
        card.setAttribute('aria-pressed', String(match === chosen));
        card.onclick = () => {
          if (match === chosen) return;
          const game = match.games.find(game => game.status === 'live') ?? match.games[0];
          selectRound(round.id, game.id);
        };
      }
      return card;
    }));
    const boards = $('team-board-list');
    const scroll = boards.scrollLeft;
    boards.hidden = !chosen?.games.length;
    boards.replaceChildren(...(chosen?.games ?? []).map((game, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.focus = 'game-' + game.id;
      button.dataset.status = game.status;
      const board = t('boardNumber').replace('{n}', game.board ?? index + 1);
      const players = playerName(game.white) + ' – ' + playerName(game.black);
      const status = RESULTS[game.result] || t(game.status === 'live' ? 'live' : 'waitingMove');
      button.setAttribute('aria-pressed', String(state.game === game.id));
      button.setAttribute('aria-label', [board, players, status].join(' · '));
      const meta = Object.assign(document.createElement('span'), { className: 'team-board-meta' });
      meta.append(...[board, status].map(text => Object.assign(document.createElement('span'), { textContent: text })));
      button.append(meta, Object.assign(document.createElement('strong'), { textContent: players }));
      button.onclick = () => selectRound(round.id, game.id);
      return button;
    }));
    boards.scrollLeft = scroll;
    if (active) [...section.querySelectorAll('[data-focus]')].find(node => node.dataset.focus === active)?.focus({ preventScroll: true });
    const selected = boards.querySelector('[aria-pressed="true"]');
    if (selected) {
      const left = selected.getBoundingClientRect().left - boards.getBoundingClientRect().left;
      if (left < 0) boards.scrollLeft += left;
      else if (left + selected.offsetWidth > boards.clientWidth) boards.scrollLeft += left + selected.offsetWidth - boards.clientWidth;
    }
  }
  return rows.every(game => matches.some(match => match.games.includes(game)));
}

function paintSchedule() {
  const { event } = state;
  if (!event) return;
  const ended = event.status === 'finished';
  const filter = $('channel-game-filter');
  const searching = event.rounds.some(round => round.gameCount > 1);
  filter.hidden = !searching;
  filter.placeholder = t(event.teamTable ? 'teamFind' : 'findPlayer');
  filter.setAttribute('aria-label', filter.placeholder);
  const term = filter.value.trim().toLocaleLowerCase(intlLocaleFor(lang));
  $('channel-schedule-title').textContent = t(ended ? 'eventReplay' : 'schedule');
  $('channel-schedule-calendar').hidden = ended || !event.rounds.some(round => round.status === 'scheduled' && round.startsAt);
  const score = $('channel-final-score');
  score.hidden = !(ended && event.players.length === 2 && !event.scoreIncomplete);
  if (!score.hidden) score.textContent = event.players.map(player => playerName(player) + ' ' + event.score[player.id]).join(' – ');

  const standings = $('schedule-standings');
  standings.hidden = !event.teamTable || !event.standings;
  if (!standings.hidden) standings.href = event.standings;
  const select = (roundId, game) => {
    $('channel-schedule-dialog').close();
    selectRound(roundId, game);
  };
  const playerLabel = game => playerName(game.white) + ' – ' + playerName(game.black);
  const phases = new Map();
  const items = event.rounds.flatMap(round => {
    const names = game => [game.white.name, game.white.nameEn, game.black.name, game.black.nameEn,
      teamName(game.whiteTeam), teamName(game.blackTeam), game.whiteTeam, game.blackTeam].join(' ').toLocaleLowerCase(intlLocaleFor(lang));
    const games = (round.games ?? []).filter(game => !term || names(game).includes(term));
    const matches = event.teamTable ? summarizeMatches(round.games ?? [], round.matches).filter(match => !term ||
      match.games.some(game => games.includes(game)) || match.teams.some(name => [name, teamName(name)]
        .some(value => value.toLocaleLowerCase(intlLocaleFor(lang)).includes(term)))) : [];
    if (term && !games.length && !matches.length) return [];
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    const date = roundTime(round.startsAt, true);
    const conditional = event.teamTable && conditionalRound(round);
    const session = conditional ? t('teamIfNeeded') : RESULTS[round.result] || t(round.status);
    const [phase, shortName] = event.teamTable ? teamRoundParts(round.name, t) : ['', roundName(round)];
    button.textContent = [shortName, session, date, round.gameCount > 1 && !matches.length ? t('boardCount').replace('{n}', round.gameCount) : '',
      round.gameCount === 1 && games[0] && eventId !== 'wcc2026' ? playerLabel(games[0]) : ''].filter(Boolean).join(' · ');
    if (event.provider === 'schedule' || conditional) button.disabled = true;
    button.onclick = () => select(round.id, null);
    item.append(button);
    const appendBoards = (parent, games) => {
      const boards = document.createElement('ul');
      for (const game of games) {
        const row = document.createElement('li');
        const open = document.createElement('button');
        open.type = 'button';
        open.textContent = [game.board ? t('boardNumber').replace('{n}', game.board) : '', playerLabel(game),
          RESULTS[game.result] || t(game.status)].filter(Boolean).join(' · ');
        open.onclick = () => select(round.id, game.id);
        row.append(open);
        boards.append(row);
      }
      parent.append(boards);
    };
    for (const match of matches) {
      const matchGames = match.games.filter(game => games.includes(game));
      const header = document.createElement(matchGames.length ? 'summary' : 'div');
      header.textContent = matchLabel(match);
      const group = document.createElement(matchGames.length ? 'details' : 'div');
      group.className = 'schedule-match';
      group.append(header);
      if (matchGames.length) {
        group.open = Boolean(term);
        appendBoards(group, matchGames);
      }
      item.append(group);
    }
    const ungrouped = games.filter(game => !matches.some(match => match.games.includes(game)));
    if (round.gameCount > 1 && ungrouped.length) appendBoards(item, ungrouped);
    if (phase) {
      if (!phases.has(phase)) phases.set(phase, { items: [], open: false });
      const group = phases.get(phase);
      group.open ||= Boolean(term || round.id === state.round || round.ongoing || round.status === 'scheduled');
      group.items.push(item);
      if (group.items.length > 1) return [];
      const wrapper = document.createElement('li');
      wrapper.dataset.phase = phase;
      return [wrapper];
    }
    return [item];
  });
  for (const item of items) {
    const phase = item.dataset.phase;
    if (!phase) continue;
    const group = phases.get(phase);
    const details = document.createElement('details');
    details.className = 'schedule-phase';
    details.open = group.open;
    const label = Object.assign(document.createElement('summary'), { textContent: phase });
    const rounds = document.createElement('ol');
    rounds.append(...group.items);
    details.append(label, rounds);
    item.append(details);
  }
  $('channel-rounds').replaceChildren(...items);
}
$('channel-game-filter').oninput = paintSchedule;
$('channel-schedule').onclick = () => {
  $('channel-game-filter').value = '';
  paintSchedule();
  $('channel-schedule-dialog').showModal();
};
$('channel-schedule-calendar').onclick = showNextOnCalendar;
$('channel-calendar').onclick = showNextOnCalendar;
$('channel-follow').onclick = () => {
  state.followEvent = true;
  state.persistSelection = false;
  state.initialPly = state.initialVariation = state.initialBase = null;
  syncRoundUrl(null, null);
  state.roundProblem = null;
  const round = activeRoundOf(state.event);
  if (round && round.id !== state.round) chooseRound(round.id);
  else jump(state.snapshot?.moves.length || 0, true);
};
$('channel-retry').onclick = () => {
  if (state.eventProblem || state.roundProblem) {
    location.assign('/live/?' + new URLSearchParams({ lang }));
    return;
  }
  clearTimeout(state.roundTimer);
  clearTimeout(state.eventTimer);
  clearTimeout(state.channelTimer);
  void pollEvent();
  void pollRound();
  void pollChannel();
};
$('channel-board-select').onchange = event => selectRound(state.round, event.target.value);


function paintRoundRail(rounds) {
  const rail = $('round-rail');
  const key = JSON.stringify([lang, state.event?.teamTable, rounds.map(({ id, number, name, status, result, startsAt, ongoing }) =>
    [id, number, name, status, result, startsAt, ongoing])]);
  const refresh = key !== state.railKey;
  if (refresh) {
    const focused = rail.contains(document.activeElement) && document.activeElement.dataset.round;
    state.railKey = key;
    rail.replaceChildren(...rounds.map(round => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.round = round.id;
      button.dataset.status = round.status;
      const name = document.createElement('span');
      name.textContent = eventId === 'wcc2026' && round.number ? 'G' + round.number : roundName(round);
      const detail = document.createElement('strong');
      const conditional = state.event?.teamTable && conditionalRound(round);
      detail.textContent = (conditional ? t('teamIfNeeded') : RESULTS[round.result] ||
        (round.status === 'live' ? t('live') : round.status === 'scheduled' ? roundTime(round.startsAt) : '')) || t(round.status);
      button.disabled = Boolean(conditional);
      button.setAttribute('aria-label', `${roundName(round)} · ${detail.textContent}`);
      button.append(name, detail);
      return button;
    }));
    if (focused) Array.from(rail.children).find(button => button.dataset.round === focused)?.focus({ preventScroll: true });
  }
  if (refresh || state.railRound !== state.round) {
    state.railRound = state.round;
    for (const button of rail.children) {
      if (button.dataset.round === state.round) {
        button.setAttribute('aria-current', 'true');
        const left = button.getBoundingClientRect().left - rail.getBoundingClientRect().left + rail.scrollLeft;
        if (left < rail.scrollLeft) rail.scrollLeft = left;
        else if (left + button.offsetWidth > rail.scrollLeft + rail.clientWidth) rail.scrollLeft = left + button.offsetWidth - rail.clientWidth;
      } else button.removeAttribute('aria-current');
    }
  }
}

function roundPlayers(round) {
  const [first, second] = state.event?.players || [];
  const hasClassicalOrder = eventId === 'wcc2026' && round?.number >= 1 && round.number <= 14;
  const expected = hasClassicalOrder ? (round.number % 2 ? [first, second] : [second, first]) : [];
  return [state.snapshot?.white ?? expected[0], state.snapshot?.black ?? expected[1]];
}

function remainingTime(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

function paintCountdown() {
  const round = currentRound();
  const status = state.snapshot?.status ?? round?.status;
  const remaining = Math.ceil(((round?.startsAt ?? 0) - Date.now()) / 1000);
  const countingDown = status === 'scheduled' && remaining > 0;
  const label = countingDown ? t('countdown').replace('{time}', remainingTime(remaining)) : '';
  const hero = $('channel-countdown');
  hero.hidden = !countingDown || round.id !== nextRoundOf(state.event)?.id ||
    Boolean(activeRoundOf(state.event) || state.eventProblem || state.roundProblem);
  if (!hero.hidden) {
    if (hero.textContent !== label) hero.textContent = label;
    hero.dateTime = new Date(round.startsAt).toISOString();
  }

  const countdown = $('round-countdown');
  countdown.parentElement.dataset.countingDown = String(countingDown);
  const notice = hero.hidden && status === 'scheduled' && round?.startsAt ? label || t('waiting') : '';
  countdown.hidden = !notice;
  if (countdown.textContent !== notice) countdown.textContent = notice;
}

function paintRoundHeading() {
  const round = currentRound();
  $('round-title').hidden = !round;
  const result = RESULTS[state.snapshot?.result] || RESULTS[round?.result];
  const status = state.snapshot?.status || round?.status;
  if (round) $('round-title').textContent = roundName(round) + (result ? ' · ' + result : '');
  const time = $('round-time');
  time.hidden = status !== 'scheduled' || !round?.startsAt;
  if (!time.hidden) {
    time.textContent = roundTime(round.startsAt);
    time.dateTime = new Date(round.startsAt).toISOString();
  }
  paintCountdown();
}

function paintEvent() {
  const shortTitle = eventId === 'wcc2026' ? t(compactLayout.matches ? 'mobileTitle' : 'title') : t('channelName');
  $('title').textContent = shortTitle;
  const event = state.event;
  if (!event) {
    document.title = shortTitle + ' · ChessDiff';
    $('match-score').replaceChildren();
    return;
  }
  const title = eventTitle(event);
  $('title').textContent = eventId === 'wcc2026' ? shortTitle : title;
  $('title').title = title;
  document.title = title + ' · ChessDiff';
  const score = $('match-score');
  const names = event.players.map(player => Object.assign(document.createElement('span'), { className: 'score-full', textContent: playerName(player) }));
  const shortNames = { '14205483': lang === 'zh' ? '辛' : 'SIN', '46616543': lang === 'zh' ? '古' : 'GUK' };
  const short = event.players.map(player => Object.assign(document.createElement('span'), {
    className: 'score-short', textContent: shortNames[player.id] ?? playerName(player)
  }));
  const amounts = event.players.map(player => event.scoreIncomplete ? '—' : event.score[player.id]);
  const result = Object.assign(document.createElement('strong'), { textContent: amounts.join(' – ') });
  score.setAttribute('aria-label', [t('score'), names[0]?.textContent, result.textContent, names[1]?.textContent].filter(Boolean).join(' '));
  if (names.length === 2) score.replaceChildren(names[0], short[0], result, names[1], short[1]);
  else score.replaceChildren();

  paintRoundRail(event.rounds.map(round => {
    const snapshot = round.id === state.round && (state.snapshot?.games?.length ?? 0) < 2 ? state.snapshot : null;
    return snapshot && ['live', 'finished'].includes(snapshot.status) && round.status !== 'cancelled'
      ? { ...round, status: snapshot.status, result: RESULTS[snapshot.result] ? snapshot.result : round.result } : round;
  }));
}

function paintBoard() {
  const moves = state.snapshot?.moves || [];
  const played = moves[state.cursor - 1];
  const hint = state.branch?.move || played;
  const fen = state.branch?.fen || fenAt(state.cursor);
  if (state.boardFen !== fen || state.boardMove !== hint?.uci) {
    state.boardFen = fen;
    state.boardMove = hint?.uci;
    board.setPosition(fen, hint ? { from: hint.uci.slice(0, 2), to: hint.uci.slice(2, 4) } : null);
  }
  const [white, black] = roundPlayers(currentRound());
  for (const [side, player] of [['white', white], ['black', black]]) {
    $(side + '-name').textContent = (playerName(player) || t(side)) + (player?.rating ? ' · ' + player.rating : '');
  }
  paintClocks();
}

function paintClocks() {
  const snapshot = state.snapshot;
  const recent = snapshot?.moves.slice(0, state.cursor) || [];
  const turnToMove = snapshot?.status === 'live' && state.follow && !state.branch && !state.stale
    && state.cursor === snapshot.moves.length ? state.boardFen?.split(' ')[1] : null;
  for (const [side, turn] of [['white', 'w'], ['black', 'b']]) {
    const lastMove = recent.findLast(move => move.turn === turn);
    const lastClock = Number.isFinite(lastMove?.clk) ? lastMove : recent.findLast(move => move.turn === turn && Number.isFinite(move.clk));
    const active = turnToMove === turn;
    const estimated = active && lastClock && lastClock === lastMove && Number.isFinite(snapshot.updatedAt);
    const elapsed = estimated ? Math.max(0, (Date.now() - snapshot.updatedAt) / 1000) : 0;
    const remaining = lastClock ? Math.max(0, lastClock.clk - elapsed) : null;
    const time = $(side + '-clock');
    const text = clock(remaining);
    if (time.textContent !== text) time.textContent = text;
    time.title = estimated ? t('estimatedClock') : '';
    time.dataset.low = String(remaining !== null && remaining < 300);
    $(side + '-seat').dataset.toMove = String(active);
  }
}

function paintMoves() {
  const stack = $('event-moves');
  stack.dataset.guessing = String(!!state.reviewGuess);
  stack.dataset.placeholder = t('waitingMove');
  stack.setAttribute('aria-label', t('moves'));
  const moves = state.snapshot?.moves;
  let changed = false;
  if (state.movesSource !== moves || state.movesRound !== state.roundKey) {
    const key = JSON.stringify([state.roundKey, moves?.map(move => [move.moveNumber, move.turn, move.san])]);
    changed = state.movesKey !== key;
    state.movesKey = key;
    state.movesRound = state.roundKey;
    state.movesSource = moves;
  }
  if (changed) {
    const focusedPly = stack.contains(document.activeElement) ? document.activeElement.dataset.ply : null;
    const nodes = [];
    let row, number;
    for (const move of moves ?? []) {
      if (move.moveNumber !== number) {
        number = move.moveNumber;
        row = document.createElement('div');
        row.className = 'move-row';
        const label = document.createElement('span');
        label.textContent = number + '.';
        row.append(label);
        if (move.turn === 'b') row.append(document.createElement('span'));
        nodes.push(row);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.ply = move.ply;
      button.textContent = move.san;
      row.append(button);
    }
    stack.replaceChildren(...nodes);
    if (focusedPly) stack.querySelector('[data-ply="' + focusedPly + '"]')?.focus({ preventScroll: true });
  }
  const layout = compactLayout.matches;
  if (!changed && state.movesCursor === state.cursor && state.movesCompact === layout) return;
  state.movesCursor = state.cursor;
  state.movesCompact = layout;
  stack.querySelector('[aria-current="step"]')?.removeAttribute('aria-current');
  const active = stack.querySelector('[data-ply="' + state.cursor + '"]');
  if (!active) {
    stack.scrollTo(0, 0);
    return;
  }
  active.setAttribute('aria-current', 'step');
  // Keep scrolling inside the score sheet, including when a key skips several visible rows.
  const item = active.getBoundingClientRect();
  const viewport = stack.getBoundingClientRect();
  const top = viewport.top + stack.clientTop;
  const left = viewport.left + stack.clientLeft;
  if (layout) {
    if (item.left < left) stack.scrollLeft += item.left - left;
    else if (item.right > left + stack.clientWidth) stack.scrollLeft += item.right - left - stack.clientWidth;
  } else {
    if (item.top < top) stack.scrollTop += item.top - top;
    else if (item.bottom > top + stack.clientHeight) stack.scrollTop += item.bottom - top - stack.clientHeight;
  }
}

function paintControls() {
  const length = state.snapshot?.moves.length || 0;
  const round = currentRound();
  const status = $('event-status');
  const showStale = state.stale && Boolean(state.snapshot?.moves.length || round?.status === 'live' || round?.status === 'waiting');
  status.dataset.state = showStale ? 'stale' : '';
  status.textContent = t(showStale ? (state.snapshot?.moves.length ? 'stale' : 'unavailable')
    : state.snapshot?.status || round?.status || 'loading');
  const source = state.snapshot?.source || round?.source || state.event?.source;
  if (source) $('source').href = source;
  $('ply-note').textContent = state.branch ? t('branch')
    : length ? state.cursor + t('of') + length : t('waitingMove');
  $('ply-note').dataset.following = String(state.follow);
  $('return-game').hidden = !state.branch;
  $('new-move').hidden = !state.unseen;
  $('new-move').textContent = t('newMove');
  $('previous').disabled = state.cursor === 0 && !state.branch;
  $('first').disabled = $('previous').disabled;
  $('next').disabled = state.cursor === length && !state.branch;
  $('latest').disabled = state.follow && !state.branch;
  paintPlayback();
  paintSoundToggle();
  $('copy-live-link').disabled = $('moment').disabled = !canSharePosition(round);
  paintRoundHeading();
  paintWorkbenchLink();
  paintChannel();
  paintAnalysis();
}

function paintPlayback() {
  const playing = Boolean(state.replayTimer);
  const control = $('play');
  control.textContent = playing ? '⏸' : '▶';
  control.title = `${t(playing ? 'pausePlay' : 'play')} (Space)`;
  control.setAttribute('aria-label', control.title);
  control.setAttribute('aria-keyshortcuts', 'Space');
  control.setAttribute('aria-pressed', String(playing));
  control.disabled = !playing && (state.branch || state.cursor >= (state.snapshot?.moves.length ?? 0));
}

function paintSoundToggle() {
  const enabled = soundEffects.enabled;
  $('sound-on').toggleAttribute('hidden', !enabled);
  $('sound-off').toggleAttribute('hidden', enabled);
  $('setting-sound').checked = enabled;
  const button = $('sound');
  button.title = `${t(enabled ? 'mute' : 'unmute')} (M)`;
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-keyshortcuts', 'M');
  button.setAttribute('aria-pressed', String(enabled));
  button.classList.toggle('muted', !enabled);
}

function paintWorkbenchLink() {
  const link = $('workbench-game');
  const snapshot = state.snapshot;
  const ready = reviewable(snapshot) && analysisAllowed();
  $('live-review').hidden = link.hidden = $('review-downloads').hidden = !ready;
  $('review-gif').disabled = !!state.gifOwner;
  const gifStatus = $('gif-status');
  gifStatus.hidden = !ready || !state.gifStatus;
  const message = state.gifStatus ? t(state.gifStatus) : '';
  if (gifStatus.textContent !== message) gifStatus.textContent = message;
  if (!ready) {
    link.removeAttribute('href');
    return;
  }
  const returnLink = new URL(liveLinks(false).link);
  link.href = '/analysis/#' + new URLSearchParams({
    pgn: snapshot.pgn, orientation: board.orientation, lang, ply: String(state.cursor), broadcast: returnLink.search, overview: '1'
  });
  link.textContent = t('reviewGame');
  const { review } = state;
  $('review-coverage').textContent = review?.covered
    ? t('reviewCoverage').replace('{ready}', review.covered).replace('{total}', review.length)
    : t(state.event?.precompute ? 'reviewPending' : 'reviewReady');
  const key = JSON.stringify([lang, review?.moments]);
  if (state.reviewPaintKey !== key) {
    state.reviewPaintKey = key;
    $('review-positions').replaceChildren(...(review?.moments ?? []).map(moment => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = [String(moment.moveNumber) + (moment.turn === 'b' ? '…' : '.'), t(moment.kind), 'SF D' + moment.depth].join(' · ');
      button.onclick = () => {
        state.reviewGuess = moment;
        jump(moment.ply - 1, false, false, true);
        $('event-board').scrollIntoView({ block: 'nearest' });
      };
      item.append(button);
      return item;
    }));
  }
  $('review-guess').hidden = !state.reviewGuess;
  if (state.reviewGuess) $('review-guess-text').textContent = t(state.branch ? 'guessMade' : 'guessMove');
  const answer = $('review-answer');
  answer.hidden = !state.reviewRevealed;
  if (!answer.hidden) {
    const moment = state.reviewRevealed;
    const choices = new ChessBoard(fenAt(moment.ply - 1)).getLegalMoves();
    const name = uci => choices.find(move => move.uci === uci)?.san || uci;
    const parts = [t('playedMove').replace('{move}', moment.san), 'Stockfish D' + moment.depth + ' · ' + name(moment.best)];
    if (moment.maia) {
      const rate = Intl.NumberFormat(intlLocaleFor(lang), { style: 'percent', maximumFractionDigits: 1 }).format(moment.maia.chance);
      parts.push('Maia ' + moment.maia.elo + ' · ' + name(moment.maia.uci) + ' (' + rate + ')');
    }
    answer.textContent = parts.join(' · ');
  }
}

$('review-reveal').onclick = () => {
  const moment = state.reviewGuess;
  if (moment) {
    jump(moment.ply);
    state.reviewRevealed = moment;
    paintWorkbenchLink();
  }
};

function replayFilename(snapshot, format) {
  return [eventId, snapshot.roundId, snapshot.gameId].filter(Boolean).join('-') + '.' + format;
}

$('review-pgn').onclick = () => {
  const snapshot = state.snapshot;
  if (!reviewable(snapshot) || !analysisAllowed()) return;
  const blob = new Blob([snapshot.pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
  downloadFile(blob, replayFilename(snapshot, 'pgn'));
};

$('review-gif').onclick = async () => {
  const snapshot = state.snapshot;
  if (!reviewable(snapshot) || !analysisAllowed() || state.gifOwner) return;
  const owner = state.gifOwner = Symbol();
  state.gifStatus = 'gifPreparing';
  paintWorkbenchLink();
  const orientation = board.orientation;
  const players = roundPlayers(currentRound()).map(player => playerName(player)).join(' – ');
  const filename = replayFilename(snapshot, 'gif');
  const isCurrent = () => state.gifOwner === owner && state.snapshot?.status === 'finished' &&
    state.snapshot.pgn === snapshot.pgn && analysisAllowed();
  try {
    const { encodeReplayGif } = await import('./replay-gif.js?v=20261201-replay');
    const blob = await encodeReplayGif({ snapshot, orientation, players, openingLabel: t('startPosition'), isCurrent });
    if (blob && isCurrent()) downloadFile(blob, filename);
    if (state.gifOwner === owner) state.gifStatus = null;
  } catch {
    if (state.gifOwner === owner) state.gifStatus = 'gifFailed';
  } finally {
    if (state.gifOwner === owner) {
      state.gifOwner = null;
      paintWorkbenchLink();
    }
  }
};

$('live-review').ontoggle = event => {
  if (event.target.open) void loadReview(state.snapshot, state.roundKey);
  else if (state.reviewGuess) jump(state.cursor);
};

async function loadReview(snapshot, key) {
  if (!$('live-review').open || !reviewable(snapshot) || !snapshot.gameId || !analysisAllowed() || !state.event?.precompute || state.reviewBusy) return;
  const revision = await livePositionKey(snapshot.initialFen, snapshot.moves, snapshot.moves.length);
  if (key !== state.roundKey || state.snapshot !== snapshot || (state.review?.revision === revision && state.review.covered >= snapshot.moves.length)) return;
  const owner = Symbol();
  state.reviewBusy = owner;
  const query = new URLSearchParams({ event: eventId, round: snapshot.roundId, game: snapshot.gameId });
  try {
    const response = await fetch('/api/live/review?' + query, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const result = await response.json();
    if (key === state.roundKey && state.snapshot === snapshot && result.round === snapshot.roundId &&
        result.gameId === snapshot.gameId && result.revision === revision) {
      state.review = result;
      paintWorkbenchLink();
    }
  } catch { /* Keep replay controls available during a partial analysis. */ }
  finally { if (state.reviewBusy === owner) state.reviewBusy = null; }
}

function paint() {
  paintEvent();
  paintBoard();
  paintMoves();
  paintControls();
}

function cancelAnalysis() {
  closeTrend();
  clearTimeout(state.sharedTimer);
  state.sharedRetry = null;
  state.sharedPending = false;
  state.requestVersion++;
  state.requestedKey = '';
  state.analysis = null;
  state.moment = null;
  if (state.analyzing) state.engines?.cancel();
}

function closeTrend() {
  state.trend = null;
  if ($('live-trend').open && displayedTrend) $('live-trend').close();
  displayedTrend = null;
}

function showTrendView(table) {
  $('trend-chart').hidden = table;
  $('trend-data').hidden = !table;
  $('trend-chart-view').setAttribute('aria-pressed', String(!table));
  $('trend-data-view').setAttribute('aria-pressed', String(table));
}

function renderTrend(trend) {
  if (shareSession?.trend === trend) paintPosterProgress(shareSession, trend);
  if (!$('live-trend').open || state.trend !== trend) return;
  const { position, samples } = trend;
  const count = completeBands(trend);
  $('trend-status').textContent = t('trendProgress').replace('{count}', count).replace('{total}', RATINGS.length);
  $('trend-retry').hidden = Boolean(trend.pending) || count === RATINGS.length;
  const conclusion = trendConclusion(trend);
  $('trend-conclusion').textContent = conclusion;
  $('trend-conclusion').hidden = !conclusion;
  $('trend-chart').replaceChildren(renderMaiaTrendPlot($('trend-data').querySelector('table'), position.series, samples, position.elo));
  highlightMaiaTrend($('live-trend'), trend.highlighted ?? null);
}

const engineTrendMove = series => series.find(move => move.role === 'sf' || move.role === 'consensus');

function trendConclusion({ position, samples }, locale = lang) {
  const best = engineTrendMove(position.series);
  if (!best) return '';
  const points = RATINGS.map(elo => ({ elo, probability: samples.get(elo)?.get(best.uci) }));
  if (!points.every(point => Number.isFinite(point.probability))) return '';
  const peak = points.reduce((highest, point) => point.probability > highest.probability ? point : highest);
  return t(peak.probability < 3 ? 'blindSpot' : 'trendPeak', locale)
    .replace('{move}', best.san).replace('{elo}', peak.elo).replace('{prob}', peak.probability.toFixed(1));
}

function trendFor(position) {
  if (state.trend?.position !== position) {
    const key = JSON.stringify([MAIA_VARIANTS[state.settings.maiaVariant].key, position.fen, position.history]);
    const samples = position.samples ?? trendSamples.get(key) ?? new Map();
    if (RATINGS.includes(position.elo) && !samples.has(position.elo)) samples.set(position.elo, probabilities(position.moves));
    if (!position.samples) {
      trendSamples.delete(key);
      trendSamples.set(key, samples);
      if (trendSamples.size > 24) trendSamples.delete(trendSamples.keys().next().value);
    }
    state.trend = { position, samples };
  }
  return state.trend;
}

function completeBand(trend, elo) {
  return trend.position.series.every(move => Number.isFinite(trend.samples.get(elo)?.get(move.uci)));
}

function sampleTrend(trend, requireSeries = false) {
  const obsolete = () => state.trend !== trend || !analysisAllowed() || !foreground();
  if (obsolete()) return;
  if (trend.pending) {
    if (requireSeries && !trend.requiresSeries) return trend.pending.then(() => sampleTrend(trend, true));
    return trend.pending;
  }
  trend.requiresSeries = requireSeries;
  trend.pending = (async () => {
    await state.momentTask;
    for (const elo of [...RATINGS].sort((a, b) => Math.abs(a - trend.position.elo) - Math.abs(b - trend.position.elo))) {
      if (obsolete()) return;
      const saved = trend.samples.get(elo);
      if (saved && (!requireSeries || completeBand(trend, elo))) continue;
      const moves = await state.engines.sampleMaia(trend.position, elo, obsolete);
      if (obsolete()) return;
      const sample = probabilities(moves);
      if (sample.size) trend.samples.set(elo, new Map([...(saved ?? []), ...sample]));
      renderTrend(trend);
    }
  })().catch(error => {
    if (!obsolete()) console.debug('Broadcast Maia trend unavailable', error);
  }).finally(() => {
    trend.pending = null;
    if (!obsolete()) renderTrend(trend);
  });
  renderTrend(trend);
  return trend.pending;
}

function paintEvaluation(result) {
  const evaluation = result?.evaluation;
  const share = (expectedScore(evaluation?.cp) ?? .5) * 100;
  const text = evaluation?.text ?? '—';
  const gauge = $('evaluation-gauge');
  gauge.classList.toggle('flipped', board.orientation === 'black');
  gauge.setAttribute('aria-label', t('whiteEvaluation') + ' ' + text);
  gauge.style.setProperty('--white-share', share + '%');
  const mobileGauge = $('mobile-gauge-score');
  mobileGauge.textContent = evaluation ? text : '';
  mobileGauge.hidden = !evaluation;
  $('gauge-white').style.height = share + '%';
  $('gauge-black').style.height = 100 - share + '%';
  $('gauge-score-white').textContent = !evaluation || evaluation.cp >= 0 ? text : '';
  $('gauge-score-black').textContent = evaluation?.cp < 0 ? text : '';
  const sf = state.settings.sfArrows && result?.stockfish?.uci;
  const maia = state.settings.maiaArrows && result?.maia?.uci;
  const arrowKey = JSON.stringify([sf, maia]);
  if (state.arrowKey === arrowKey) return;
  state.arrowKey = arrowKey;
  const arrows = [];
  const add = (uci, color, role) => arrows.push({ from: uci.slice(0, 2), to: uci.slice(2, 4), color, role });
  if (sf) add(sf, 'green', sf === maia ? 'consensus' : 'sf');
  if (maia && maia !== sf) add(maia, 'gold', 'maia');
  board.setArrows(arrows);
}

function paintAnalysis() {
  const allowed = positionAnalysisAllowed() && !state.reviewGuess;
  const result = allowed && state.engineEnabled ? state.analysis : null;
  $('trend-toggle').disabled = !allowed || !state.snapshot;
  $('trend-toggle').title = t(result?.trend ? 'trend' : 'perspectiveDisabled');
  if (state.trend) renderTrend(state.trend);
  $('engine-lines').hidden = !result && !compactLayout.matches;
  $('analyze').disabled = !state.preferencesReady || !allowed;
  const control = state.engineEnabled ? (result || state.analyzing || !state.requestedKey ? 'pause' : 'retry') : 'analyze';
  $('analyze').textContent = t(state.sharedPending ? 'sharedLocal' : compactLayout.matches ? 'mobile' + control[0].toUpperCase() + control.slice(1) : control);
  $('analyze').setAttribute('aria-label', t(state.sharedPending ? 'sharedLocal' : control));
  const kind = result && state.moment && intuitionKind(state.moment);
  $('intuition-tag').hidden = !kind;
  const momentText = kind ? state.moment.san + ' · ' + t(kind) : '';
  $('intuition-tag').textContent = kind && compactLayout.matches ? t(kind) : momentText;
  $('intuition-tag').title = momentText;
  $('engine-note').textContent = !state.engineEnabled || !allowed ? ''
    : state.sharedPending ? t('sharedPending') : result?.cloud && result.maiaReady
      ? t('sharedSource').replace('{depth}', result.depth).replace('{elo}', result.cloudElo)
      : result?.maiaReady || result?.terminal ? '' : state.analyzing ? t('engineBusy') : result ? (state.settings.maiaMode === 'off' ? '' : t('partial'))
      : state.requestedKey ? t('engineFailed') : '';
  paintCandidateLines(result);
  const loadMaia = $('load-maia');
  const mode = state.settings.maiaMode;
  const awaitingModel = mobileDownloads && allowed && state.engineEnabled && !state.sharedPending && !result?.maiaReady && !result?.terminal;
  const offerDownload = mode === 'off' || (state.requestedKey && !state.analyzing);
  loadMaia.hidden = !awaitingModel || !state.preferencesReady;
  loadMaia.disabled = !offerDownload || !state.snapshot;
  const size = maiaSizes[state.settings.maiaVariant];
  if (awaitingModel) loadMaia.textContent = offerDownload ? t('loadMaia').replace('{size}', size) : t('loadingMaia');
  loadMaia.setAttribute('aria-label', t('loadMaiaLabel').replace('{model}', MAIA_VARIANTS[state.settings.maiaVariant].name).replace('{size}', size));
  $('maia-candidates').hidden = !loadMaia.hidden;
  paintEvaluation(result);
  paintEngineStatus();
  updateTrendDialog(result);
  updatePoster();
}

function paintCandidateLines(result) {
  const stockfish = result?.stockfishLines ?? [];
  const maia = result?.maiaLines ?? [];
  const row = (score, san, continuation, id, probability) => {
    const item = Object.assign(document.createElement('div'), { className: 'candidate-line' });
    if (id) item.id = id;
    const moves = Object.assign(document.createElement('div'), { className: 'candidate-variation' });
    moves.append(Object.assign(document.createElement('strong'), { textContent: san }));
    for (const move of continuation) moves.append(Object.assign(document.createElement('span'), { textContent: move.label }));
    const number = Object.assign(document.createElement('span'), { className: 'candidate-score', textContent: score?.text ?? '—' });
    if (score?.approximate) {
      number.textContent = '≈' + score.text;
      number.classList.add('approximate');
      number.title = t('quickScore');
      number.setAttribute('aria-label', t('quickScore') + ' ' + score.text);
    }
    item.append(number, moves);
    if (probability !== undefined) item.append(Object.assign(document.createElement('span'), {
      className: 'candidate-probability', textContent: probability
    }));
    return item;
  };
  $('sf-candidates').replaceChildren(...(stockfish.length ? stockfish.map((line, index) =>
    row(line.evaluation, line.variation[0]?.san ?? '—', line.variation.slice(1, 5), !index && 'sf-line')
  ) : [row(result?.evaluation, result?.stockfish?.san ?? '—', [], 'sf-line')]));
  const chances = probabilities(maia);
  $('maia-candidates').replaceChildren(...(maia.length ? maia.map((move, index) => {
    const chance = chances.get(move.uci);
    return row(result.maiaEvaluations?.get(move.uci), move.san, [], !index && 'maia-line', Number.isFinite(chance) ? `${chance.toFixed(1)}%` : '—');
  }) : [row(null, result?.maia?.san ?? '—', [], 'maia-line', '—')]));
  $('show-lines').hidden = stockfish.length < 2 && maia.length < 2;
}

function paintEngineStatus() {
  const { stockfishVariant, maiaVariant, depth } = state.settings;
  const sfName = stockfishVariant === 'standard' ? t('sfStandardName') : t('sfLiteName');
  const maiaName = MAIA_VARIANTS[maiaVariant].name;
  const reached = state.analysis?.depth;
  const cloudActive = Boolean(state.analysis?.cloud && state.analysis.maiaReady);
  $('sf-edition').textContent = compactLayout.matches ? 'SF19' : `${cloudActive ? 'Stockfish 19' : sfName} · ${reached ? 'D' + reached : `${t('targetDepth')} D${depth}`}`;
  $('maia-edition').textContent = compactLayout.matches ? 'Maia-3' : (cloudActive ? MAIA_VARIANTS['79m'].name : maiaName);
  $('engine-hint').textContent = engineExperienceHint(state.settings, lang);
  const status = state.engines?.status?.();
  for (const [slot, name] of [['sf', sfName], ['maia', maiaName]]) {
    const health = status?.[slot];
    const phase = health?.state;
    const label = phase === 'ready' ? 'engineReady' : phase === 'error' ? 'engineError' : phase === 'downloading' ? 'engineDownloading'
      : health?.stage === 'cache' ? 'engineCache' : health?.stage === 'preparing' ? 'enginePreparing'
      : phase === 'starting' || phase === 'loading' ? 'engineStarting'
      : cloudActive ? 'localStandby' : 'engineIdle';
    const source = health?.source === 'cache' ? t('engineCacheSource') : health?.source === 'cdn' ? 'Cloudflare CDN'
      : health?.source === 'bundled' ? t('engineBundled') : '';
    const percent = Number.isFinite(health?.percent) ? health.percent : null;
    const detail = phase === 'downloading' ? (percent === null ? health.loadedMB && `${health.loadedMB} MiB` : `${percent}%`) : '';
    const cloudSuffix = phase === 'idle' && cloudActive ? t('cloudActive') : '';
    const text = [name, [t(label), detail].filter(Boolean).join(' '), phase !== 'idle' ? source : cloudSuffix].filter(Boolean).join(' · ');
    if ($(slot + '-status').textContent !== text) $(slot + '-status').textContent = text;
    const progress = $(slot + '-progress');
    progress.hidden = phase !== 'downloading' || !state.engineEnabled;
    progress.setAttribute('aria-label', name);
    progress.title = text;
    if (percent === null) progress.removeAttribute('value');
    else progress.value = percent;
  }
}

function applyPreferences() {
  const saved = getSavedPreferences();
  const prefLang = normalizeLocale(saved.maia3_lang);
  const initialUrlLocked = !!urlLang && !userSwitchedLang;
  if (prefLang && prefLang !== lastSyncedPrefLang) {
    lastSyncedPrefLang = prefLang;
    if (!initialUrlLocked && prefLang !== lang) {
      const hasUrlLang = new URL(location.href).searchParams.has('lang');
      void switchLiveLanguage(prefLang, { persist: false, updateUrl: userSwitchedLang || hasUrlLang });
    }
  }
  if (typeof saved.diverge_sound_enabled === 'boolean' && soundEffects.enabled !== saved.diverge_sound_enabled) {
    soundEffects.enabled = saved.diverge_sound_enabled;
  }
  paintSoundToggle();
  const stockfishVariant = (mobileDownloads ? state.mobileStockfish : saved.stockfishVariant) || 'lite';
  const preferredMaia = state.mobileMaia || saved.maiaVariant || (mobileDownloads ? '5m' : '23m');
  const cached = [preferredMaia, ...Object.keys(MAIA_VARIANTS)].find(variant => state.cachedMaia.includes(variant));
  const maiaVariant = mobileDownloads ? state.mobileMaia || cached || preferredMaia : preferredMaia;
  const maiaMode = !mobileDownloads || state.maiaDownloadVariant === maiaVariant ? 'download'
    : state.cachedMaia.includes(maiaVariant) ? 'cache' : 'off';
  const settings = {
    maiaVariant, maiaMode, stockfishVariant,
    depth: stockfishVariant === 'standard' ? saved.studio_max_depth ?? 22 : 18,
    elo: saved.defaultElo ?? 2600, sfArrows: saved.showStockfishArrows ?? true, maiaArrows: saved.showArrows ?? true
  };
  const previous = state.settings;
  state.settings = settings;
  state.preferencesReady = true;
  $('live-sf').disabled = $('live-maia').disabled = $('event-elo').disabled = false;
  $('live-sf').value = settings.stockfishVariant;
  $('live-maia').value = settings.maiaVariant;
  $('setting-sf-arrows').checked = settings.sfArrows;
  $('setting-maia-arrows').checked = settings.maiaArrows;
  const elo = $('event-elo');
  if (!Array.from(elo.options).some(option => Number(option.value) === settings.elo)) elo.add(new Option(String(settings.elo)));
  elo.value = String(settings.elo);
  if (['maiaVariant', 'maiaMode', 'stockfishVariant', 'depth', 'elo'].some(key => settings[key] !== previous[key])) {
    cancelAnalysis();
    if (state.engines && (settings.stockfishVariant !== previous.stockfishVariant
      || settings.maiaVariant !== previous.maiaVariant || settings.maiaMode !== previous.maiaMode)) {
      const keepStockfish = settings.stockfishVariant === previous.stockfishVariant;
      state.reusableStockfish = keepStockfish ? state.engines.stockfish : null;
      state.engines.dispose?.(keepStockfish);
      state.engines = null;
    }
    if (state.reusableStockfish && state.reusableStockfish.variant !== stockfishVariant) {
      state.reusableStockfish.reset();
      state.reusableStockfish = null;
    }
    if (state.engines) state.engines.depth = settings.depth;
  }
  void analyzeMove();
  paintAnalysis();
}

async function analyzeMove() {
  if (!state.snapshot || !state.preferencesReady || !state.engineEnabled || !positionAnalysisAllowed() || state.reviewGuess || !foreground()) return;
  const { cursor, branch } = state;
  if (!branch && !state.snapshot.initialFen) return;
  const move = branch ? null : state.snapshot.moves[cursor - 1];
  const elo = state.settings.elo;
  const position = { fen: branch?.fen ?? fenAt(cursor), history: branch?.history ?? historyAt(cursor), elo };
  const before = move ? { fen: fenAt(cursor - 1), history: historyAt(cursor - 1), elo } : null;
  const mainline = branch ? null : state.snapshot.moves.slice(0, cursor).map(step => step.uci);
  const key = JSON.stringify([state.round, cursor, position, mainline]);
  if (state.requestedKey === key) return;
  closeTrend();
  clearTimeout(state.sharedTimer);
  state.sharedRetry = null;
  state.sharedPending = false;
  const version = ++state.requestVersion;
  state.requestedKey = key;
  state.analysis = null;
  state.moment = null;
  if (state.analyzing) {
    state.engines?.cancel();
    paintAnalysis();
    return;
  }
  state.analyzing = true;
  paintAnalysis();
  const inactive = () => state.requestVersion !== version || !foreground() || !positionAnalysisAllowed() || state.reviewGuess;
  let sharedReady = false;
  let cacheFallback = false;
  const obsolete = () => inactive() || sharedReady;
  try {
    if (!branch && state.localAnalysisRound !== state.round && (eventId === 'wcc2026' || state.event?.precompute)) {
      const cached = await sharedAnalysis(eventId, state.snapshot, cursor, position);
      if (obsolete()) return;
      if (cached?.display) {
        state.analysis = cached.display;
        state.moment = cached.moment || null;
        return;
      }
      if (cached?.pending) {
        const ready = state.engines?.status();
        cacheFallback = (state.settings.stockfishVariant === 'lite' || ready?.sf.state === 'ready') &&
          (ready?.maia?.state === 'ready' || state.cachedMaia.includes(state.settings.maiaVariant));
        state.sharedPending = !cacheFallback;
        let refreshing = false;
        state.sharedRetry = async () => {
          if (inactive() || refreshing) return;
          clearTimeout(state.sharedTimer);
          refreshing = true;
          const next = await sharedAnalysis(eventId, state.snapshot, cursor, position);
          refreshing = false;
          if (inactive()) return;
          if (next?.display) {
            sharedReady = true;
            state.sharedPending = false;
            state.sharedRetry = null;
            state.analysis = next.display;
            state.moment = next.moment || null;
            if (state.analyzing) state.engines?.cancel();
            paintAnalysis();
          } else if (next?.pending) {
            state.sharedTimer = setTimeout(state.sharedRetry, 8500);
          } else {
            state.sharedRetry = null;
            if (state.sharedPending) {
              state.requestedKey = '';
              void analyzeMove();
            }
          }
        };
        state.sharedTimer = setTimeout(state.sharedRetry, 8500);
        if (!cacheFallback) return;
      }
    }
    if (!cacheFallback && state.settings.maiaMode === 'download' && state.engines?.maia?.cacheOnly &&
        state.engines.status().maia?.state !== 'ready') {
      state.reusableStockfish = state.engines.stockfish;
      state.engines.dispose(true);
      state.engines = null;
    }
    if (!state.engines) {
      const { LiveEngines } = await import('./engines.js?v=20261125-position-poster');
      if (obsolete()) return;
      const settings = cacheFallback ? { ...state.settings, maiaMode: 'cache' } : state.settings;
      const owner = new LiveEngines(settings, () => { if (state.engines === owner) paintEngineStatus(); }, state.reusableStockfish);
      state.engines = owner;
      state.reusableStockfish = null;
    }
    const result = await state.engines.inspect(position, obsolete, partial => {
      if (obsolete()) return;
      state.analysis = partial;
      paintAnalysis();
    });
    if (!result || obsolete()) return;
    state.analysis = result;
    const engines = state.engines;
    const classify = move && (result.maiaReady || (result.terminal && state.settings.maiaMode !== 'off'));
    const momentTask = state.momentTask = classify ? engines.classify(move, before, position, obsolete).then(moment => {
      if (!obsolete()) {
        state.moment = moment;
        paintAnalysis();
        return moment;
      }
    }).catch(error => {
      if (!obsolete()) console.debug('Broadcast move classification unavailable', error);
    }) : null;
    // Classification and the supplementary scores share a single Stockfish queue.
    state.maiaScoreTask = result.maiaReady && Promise.resolve(momentTask).then(() => {
      if (!obsolete()) return engines.fillMaiaEvaluations(position, result, obsolete, () => {
        if (!obsolete()) paintCandidateLines(result);
      });
    }).catch(error => {
      if (!obsolete()) console.debug('Broadcast candidate scores unavailable', error);
    });
    paintAnalysis();
    await momentTask;
    await state.maiaScoreTask;
  } catch (error) {
    console.debug('Broadcast analysis unavailable', error);
  } finally {
    state.maiaScoreTask = null;
    state.momentTask = null;
    state.analyzing = false;
    if (state.requestedKey && state.requestVersion !== version) {
      state.requestedKey = '';
      void analyzeMove();
    }
    paintAnalysis();
  }
}

function jump(ply, follow = false, replay = false, keepGuess = false) {
  if (!keepGuess) state.reviewGuess = null;
  state.reviewRevealed = null;
  const previous = state.cursor;
  const fromBranch = Boolean(state.branch);
  if (!replay) stopPlayback();
  state.cursor = Math.max(0, Math.min(ply, state.snapshot?.moves.length || 0));
  state.follow = follow;
  state.branch = null;
  if (follow) state.unseen = false;
  if (fromBranch && previous === state.cursor) soundEffects.playMove(0.4);
  else playNavigationSound(previous, state.cursor, state.snapshot?.moves[state.cursor - 1]?.san);
  cancelAnalysis();
  paint();
  void analyzeMove();
}

function stopPlayback() {
  if (!state.replayTimer) return;
  clearInterval(state.replayTimer);
  state.replayTimer = null;
  paintPlayback();
}

function togglePlayback() {
  if (state.replayTimer) return stopPlayback();
  if (state.branch || state.cursor >= (state.snapshot?.moves.length ?? 0)) return;
  state.replayTimer = setInterval(() => {
    const latest = state.snapshot?.moves.length ?? 0;
    const next = state.cursor + 1;
    if (next <= latest) jump(next, next === latest, true);
    if (next >= latest) stopPlayback();
  }, 1200);
  paintPlayback();
}

function chooseRound(round, game = null) {
  if (round === state.round && game === state.game && state.snapshot) return;
  stopPlayback();
  state.roundAbort?.abort();
  state.roundKey++;
  state.round = round;
  state.game = game;
  state.roundProblem = null;
  state.stale = false;
  state.review = state.reviewBusy = state.reviewGuess = state.reviewRevealed = null;
  $('live-review').open = false;
  state.gifOwner = state.gifStatus = null;
  state.snapshot = null;
  state.roundTag = null;
  state.follow = true;
  state.unseen = false;
  state.branch = null;
  state.cursor = 0;
  cancelAnalysis();
  clearTimeout(state.roundTimer);
  paint();
  if (foreground() && round && state.event?.provider !== 'schedule') void pollRound();
}

function retryDelay(response, normal) {
  const retry = Number(response?.headers.get('Retry-After'));
  const delay = Number.isFinite(retry) && retry > 0 ? retry * 1000 : 0;
  return Math.min(2_147_483_647, Math.max(normal, delay) + Math.random() * 1200);
}

function switchEvent(id) {
  if (eventId === id) return;
  eventId = id;
  state.eventEpoch++;
  state.eventController?.abort();
  state.eventBusy = false;
  state.event = state.eventTag = state.eventProblem = state.expiredSource = null;
  state.eventStale = false;
  if (state.persistSelection) {
    state.persistSelection = false;
    syncRoundUrl(null, null);
  }
  clearTimeout(state.eventTimer);
  chooseRound(null);
  if (id) void pollEvent();
}

async function pollChannel() {
  if (state.channelBusy || !foreground()) return;
  state.channelBusy = true;
  let response;
  try {
    const headers = state.channelTag ? { 'If-None-Match': state.channelTag } : {};
    response = await fetch('/api/live/channel', { headers, cache: 'no-cache', signal: AbortSignal.timeout(6000) });
    if (response.status === 404 && !state.channel && !explicitEvent) {
      // Older Pages deployments have no channel endpoint.
      switchEvent('wcc2026');
    } else if (response.ok) {
      state.channelTag = response.headers.get('ETag');
      state.channel = await response.json();
    } else if (response.status !== 304) throw new Error('Channel unavailable');
    state.channelStale = response.headers.get('X-Stale') === '1';
    state.channelFailed = false;
    if (!explicitEvent && state.channel && !state.channelStale) {
      const id = state.channel.current?.eventId ?? null;
      if (id !== eventId && (!eventId || !state.event || (!userIsExploring() && state.followEvent) ||
          (state.event.expiresAt && state.event.expiresAt <= Date.now()))) switchEvent(id);
    }
  } catch { state.channelFailed = true; }
  finally {
    state.channelBusy = false;
    paintChannel();
    if (foreground()) state.channelTimer = setTimeout(pollChannel, retryDelay(response, 45000));
  }
}

async function pollEvent() {
  if (!eventId || state.eventBusy || !foreground()) return;
  state.eventBusy = true;
  const epoch = state.eventEpoch;
  const controller = new AbortController();
  state.eventController = controller;
  const timeout = setTimeout(() => controller.abort(), 7500);
  let response;
  try {
    const headers = state.eventTag ? { 'If-None-Match': state.eventTag } : {};
    response = await fetch('/api/live/event?' + new URLSearchParams({ id: eventId }), {
      headers, cache: 'no-cache', signal: controller.signal
    });
    if (epoch !== state.eventEpoch) return;
    if (response.status === 404 || response.status === 410) {
      const expired = response.status === 410;
      state.expiredSource = expired ? (await response.json()).source : null;
      if (epoch !== state.eventEpoch) return;
      chooseRound(null);
      state.event = null;
      state.eventProblem = expired ? 'channelExpired' : 'eventMissing';
      paint();
      if (!explicitEvent) void pollChannel();
      return;
    }
    if (response.ok) {
      const event = await response.json();
      if (epoch !== state.eventEpoch) return;
      state.event = event;
      state.teamNames = new Map(Object.entries(event.teamNames ?? {}).map(([name, label]) => [teamKey(name), label]));
      state.eventTag = response.headers.get('ETag');
      const rounds = event.rounds;
      const nextLive = activeRoundOf(event)?.id ?? null;
      if (!rounds.some(round => round.id === state.round)) {
        if (state.round && !state.followEvent) {
          state.roundProblem = 'roundMissing';
        } else if (event.provider !== 'schedule') {
          const target = nextLive || nextRoundOf(event)?.id || rounds.findLast(round => round.status === 'finished')?.id;
          if (target) chooseRound(target);
        }
      } else if (state.followEvent && nextLive && nextLive !== state.round && !userIsExploring()) {
        chooseRound(nextLive);
      } else if (!state.roundProblem && !state.snapshot && state.roundBusy !== state.roundKey) {
        void pollRound();
      }
      paintEvent();
    } else if (response.status !== 304) throw new Error('Event HTTP ' + response.status);
    state.eventStale = response.headers.get('X-Stale') === '1';
  } catch {
    if (epoch === state.eventEpoch) state.eventStale = true;
  } finally {
    clearTimeout(timeout);
    if (epoch === state.eventEpoch) {
      state.eventBusy = false;
      paintControls();
      if (foreground() && !state.eventProblem) state.eventTimer = setTimeout(pollEvent, retryDelay(response, 30000));
    }
  }
}

async function pollRound() {
  if (!state.round || state.roundProblem || state.event?.provider === 'schedule' ||
      state.roundBusy === state.roundKey || !foreground()) return;
  const key = state.roundKey;
  state.roundBusy = key;
  const controller = new AbortController();
  state.roundAbort = controller;
  const timeout = setTimeout(() => controller.abort(), 7500);
  let response;
  try {
    const query = new URLSearchParams({ event: eventId, id: state.round });
    if (state.game) query.set('game', state.game);
    const headers = state.roundTag ? { 'If-None-Match': state.roundTag } : {};
    response = await fetch('/api/live/round?' + query, { headers, cache: 'no-cache', signal: controller.signal });
    if (key !== state.roundKey) return;
    state.stale = response.headers.get('X-Stale') === '1';
    if (response.status === 304) {
      paintBoard();
      if (state.snapshot) void loadReview(state.snapshot, key);
      return;
    }
    if (response.status === 404 && state.game) {
      state.roundProblem = 'roundMissing';
      return;
    }
    if (response.status === 410) {
      void pollEvent();
      return;
    }
    if (!response.ok) throw new Error('Round HTTP ' + response.status);
    const next = await response.json();
    if (key !== state.roundKey || next.roundId !== state.round) return;
    state.roundTag = response.headers.get('ETag');
    const old = state.snapshot;
    if (!state.game && next.games?.length > 1) {
      state.game = next.gameId;
      state.roundTag = null;
      if (state.persistSelection) syncRoundUrl(state.round, state.game);
    }
    const mainlineChanged = old && (old.gameId !== next.gameId || old.initialFen !== next.initialFen || old.moves.length !== next.moves.length ||
      next.moves.some((move, i) => old.moves[i]?.uci !== move.uci));
    if (state.follow && mainlineChanged && (board.gesture || board.selectedSq || board.promotionPicker
      || $('live-trend').open || $('share-card-dialog').open)) {
      state.follow = false;
    }
    state.snapshot = next;
    if (mainlineChanged) state.review = state.reviewGuess = state.reviewRevealed = null;
    if (state.initialPly !== null) {
      state.cursor = Math.min(state.initialPly, next.moves.length);
      if (state.initialVariation !== null) {
        state.branch = state.cursor === state.initialPly ? restoreVariation(state.initialVariation, state.initialBase, state.cursor) : null;
        if (!state.branch) $('live-link-status').textContent = t('variationUnavailable');
        state.initialVariation = null;
      }
      state.initialPly = null;
      state.follow = false;
    } else if (state.follow) {
      state.cursor = next.moves.length;
      if (old && state.cursor > old.moves.length && old.moves.every((move, i) => move.uci === next.moves[i]?.uci)
        && foreground() && soundEffects.audioCtx) {
        playNavigationSound(old.moves.length, state.cursor, next.moves.at(-1).san);
      }
    } else if (mainlineChanged) {
      state.unseen = true;
      if (!state.branch) state.cursor = Math.min(state.cursor, next.moves.length);
    }
    // A correction can replace the occupied mainline position. Keep a trial branch separate.
    paint();
    void analyzeMove();
    void loadReview(next, key);
  } catch {
    if (key === state.roundKey) state.stale = true;
  } finally {
    clearTimeout(timeout);
    if (key === state.roundKey) {
      state.roundBusy = null;
      paintBoard();
      paintControls();
      if (foreground() && !state.roundProblem) {
        const pause = state.snapshot?.roundStatus === 'live' ? 9500 : state.snapshot?.status === 'finished' ? 60000 :
          state.snapshot?.status === 'scheduled' ? 15000 : 9500;
        state.roundTimer = setTimeout(pollRound, retryDelay(response, pause));
      }
    }
  }
}

$('round-rail').onclick = event => {
  const button = event.target.closest('[data-round]');
  if (button) selectRound(button.dataset.round);
};
$('round-rail').onkeydown = event => {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const button = event.target.closest('[data-round]');
  if (!button) return;
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    const available = [...$('round-rail').querySelectorAll('button:not(:disabled)')];
    const index = available.indexOf(button);
    const target = { ArrowLeft: available[index - 1], ArrowRight: available[index + 1], Home: available[0], End: available.at(-1) }[event.key];
    event.preventDefault();
    event.stopPropagation();
    target?.focus();
  }
};
$('event-moves').onclick = event => {
  const ply = event.target.closest('[data-ply]')?.dataset.ply;
  if (ply) jump(Number(ply));
};
$('first').onclick = () => jump(0);
$('previous').onclick = () => jump(state.branch ? state.cursor : state.cursor - 1);
$('next').onclick = () => jump(state.branch ? state.cursor : state.cursor + 1);
$('play').onclick = togglePlayback;
$('clear-notes').onclick = () => board.clearAnnotations();
$('return-game').onclick = () => jump(state.cursor, false, false, Boolean(state.reviewGuess));
function toggleSound() {
  const enabled = soundEffects.toggle();
  paintSoundToggle();
  void savePreferences({ diverge_sound_enabled: enabled });
  if (enabled) soundEffects.playMove();
}
$('sound').onclick = $('setting-sound').onchange = toggleSound;
$('show-lines').onclick = () => {
  const expanded = $('engine-lines').classList.toggle('expanded');
  $('show-lines').setAttribute('aria-expanded', String(expanded));
};
window.addEventListener('keydown', event => {
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
  if (board.promotionPicker) {
    if (event.key === 'Escape') { event.preventDefault(); board.closePromotion(); }
    return;
  }
  if (event.key === 'Escape' && state.branch) { event.preventDefault(); $('return-game').click(); return; }
  const shortcut = boardShortcut(event);
  if (!shortcut) return;
  const button = $({ play: 'play', flip: 'flip-board' }[shortcut] || shortcut);
  if (!button) return;
  event.preventDefault();
  if (!event.repeat || shortcut === 'previous' || shortcut === 'next') button.click();
});
bindBoardWheel($('event-board'), delta => {
  $(delta > 0 ? 'next' : 'previous')?.click();
}, direction => !document.querySelector('dialog[open]') && !board.promotionPicker && !(direction > 0 ? $('next')?.disabled : $('previous')?.disabled));
for (const type of ['pointerup', 'keydown']) {
  window.addEventListener(type, function unlock(event) {
    if (!event.isTrusted) return;
    soundEffects.unlock();
    window.removeEventListener(type, unlock, true);
  }, { capture: true });
}
$('latest').onclick = $('new-move').onclick = () => jump(state.snapshot?.moves.length || 0, true);
function paintBoardOrientation() {
  const blackAtBottom = board.orientation === 'black';
  const frame = $('board-frame');
  frame.closest('.board-column').dataset.orientation = board.orientation;
  frame.before($(blackAtBottom ? 'white-seat' : 'black-seat'));
  frame.after($(blackAtBottom ? 'black-seat' : 'white-seat'));
}
$('flip-board').onclick = () => {
  board.flip();
  paintBoardOrientation();
  paintEvaluation(state.analysis);
  paintWorkbenchLink();
};
const switchLiveLanguage = async (next, { persist = true, updateUrl = true } = {}) => {
  const code = normalizeLocale(next) || DEFAULT_LOCALE;
  const epoch = ++liveLangEpoch;
  if (persist) userSwitchedLang = true;
  await Promise.all([
    loadNamespace('live', code),
    loadNamespace('common', code)
  ]);
  if (epoch !== liveLangEpoch) return;
  const loaded = code === DEFAULT_LOCALE || (!!getCachedDict('live', code) && !!getCachedDict('common', code));
  if (!loaded) {
    if ($('language')?.tagName === 'SELECT') $('language').value = lang;
    return;
  }
  lang = code;
  if (persist) {
    lastSyncedPrefLang = code;
    void savePreferences({ maia3_lang: code });
  }
  if (updateUrl) {
    try {
      const url = new URL(location.href);
      url.searchParams.set('lang', code);
      history.replaceState(history.state, '', url);
    } catch {}
  }
  paintLanguage();
};
if ($('language').tagName === 'SELECT') {
  $('language').onchange = () => { void switchLiveLanguage($('language').value); };
} else {
  $('language').onclick = () => { void switchLiveLanguage(lang === 'zh' ? 'en' : 'zh'); };
}
$('event-elo').onchange = () => void savePreferences({ defaultElo: Number($('event-elo').value) });
$('live-sf').onchange = () => {
  const stockfishVariant = $('live-sf').value;
  if (mobileDownloads) state.mobileStockfish = stockfishVariant;
  void savePreferences({ stockfishVariant });
};
$('live-maia').onchange = () => {
  const maiaVariant = $('live-maia').value;
  if (mobileDownloads) state.mobileMaia = maiaVariant;
  void savePreferences({ maiaVariant });
};
$('load-maia').onclick = () => {
  if (!state.snapshot || !analysisAllowed()) return;
  state.mobileMaia = state.maiaDownloadVariant = state.settings.maiaVariant;
  cancelAnalysis();
  applyPreferences();
};
$('setting-sf-arrows').onchange = () => void savePreferences({ showStockfishArrows: $('setting-sf-arrows').checked });
$('setting-maia-arrows').onchange = () => void savePreferences({ showArrows: $('setting-maia-arrows').checked });
$('btn-settings').onclick = () => $('live-settings').showModal();
function analysisAction(locale = lang) {
  if (state.sharedPending) return { label: t('sharedLocal', locale), run: () => $('analyze').click() };
  if (!state.engineEnabled) return { label: t('enablePoster', locale), run: () => $('analyze').click() };
  const load = $('load-maia');
  if (!load.hidden && !load.disabled) return { label: load.getAttribute('aria-label'), run: () => load.click() };
  if (state.requestedKey && !state.analyzing) return {
    retry: true, label: t('retry', locale), run: () => { cancelAnalysis(); void analyzeMove(); }
  };
  return null;
}

let trendBoard, displayedTrend;
function updateTrendDialog(result) {
  if (!$('live-trend').open || !analysisAllowed() || !foreground()) return;
  const position = result?.trend;
  const trend = position ? trendFor(position) : null;
  const action = !trend && !result?.terminal && analysisAction();
  $('trend-enable').hidden = !action;
  if (action) $('trend-enable').textContent = action.label;
  $('trend-enable').onclick = action ? action.run : null;
  $('trend-results').hidden = !trend;
  trendBoard ||= new BoardUI($('trend-board'), { interactive: false });
  if (trendBoard.orientation !== board.orientation) trendBoard.flip();
  if (trendBoard.chess.getFen() !== state.boardFen) trendBoard.setPosition(state.boardFen, board.lastMove);
  if (!trend) {
    trendBoard.setArrows([]);
    $('trend-status').textContent = t(result?.terminal ? 'trendTerminal' :
      state.sharedPending ? 'sharedPending' : action ? 'perspectiveDisabled' : 'engineBusy');
    return;
  }
  if (displayedTrend === trend) return;
  displayedTrend = trend;
  const { stockfish, maia } = result;
  const arrow = (uci, color, role) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), color, role });
  const same = stockfish?.uci && stockfish.uci === maia?.uci;
  trendBoard.setArrows([
    stockfish?.uci && arrow(stockfish.uci, 'green', same ? 'consensus' : 'sf'),
    maia?.uci && !same && arrow(maia.uci, 'gold', 'maia')
  ].filter(Boolean));
  renderMaiaTrendLegend($('trend-legend'), position.series, uci => {
    trend.highlighted = trend.highlighted === uci ? null : uci;
    highlightMaiaTrend($('live-trend'), trend.highlighted);
  });
  void sampleTrend(trend);
}
$('trend-toggle').onclick = () => {
  const dialog = $('live-trend');
  if (dialog.open || !state.snapshot || !analysisAllowed() || !foreground()) return;
  stopPlayback();
  displayedTrend = null;
  dialog.showModal();
  showTrendView(false);
  updateTrendDialog(state.engineEnabled ? state.analysis : null);
};
$('trend-chart-view').onclick = () => showTrendView(false);
$('trend-data-view').onclick = () => showTrendView(true);
$('trend-retry').onclick = () => { if (state.trend) void sampleTrend(state.trend, true); };
$('analyze').onclick = () => {
  if (!analysisAllowed()) return;
  if (state.sharedPending) {
    state.localAnalysisRound = state.round;
    cancelAnalysis();
    void analyzeMove();
    return;
  }
  const failed = state.requestedKey && !state.analysis && !state.analyzing;
  state.engineEnabled = failed || !state.engineEnabled;
  cancelAnalysis();
  paintAnalysis();
  void analyzeMove();
};
function canSharePosition(round) {
  return Boolean(round && state.snapshot && state.boardFen && analysisAllowed());
}

function liveLinks(includeBranch = true) {
  const query = new URLSearchParams({
    event: eventId, round: state.round, lang, ply: String(state.cursor), orientation: board.orientation
  });
  if (state.game) query.set('game', state.game);
  const baseLink = 'https://chessdiff.com/live/?' + query;
  if (includeBranch && state.branch) {
    if (state.branch.line.length > MAX_SHARED_VARIATION) return null;
    query.set('line', state.branch.line.join('.'));
    query.set('base', state.branch.baseFen);
  }
  const link = 'https://chessdiff.com/live/?' + query;
  return { link, qrLink: link.length <= MAX_POSTER_QR_URL ? link : baseLink };
}

$('copy-live-link').onclick = async () => {
  if (!canSharePosition(currentRound())) return;
  const links = liveLinks();
  if (!links) {
    $('live-link-status').textContent = t('variationTooLong');
    return;
  }
  const copied = await copyShareLink(links.link, $('live-link-field'));
  $('live-link-status').textContent = copied ? t('linkCopied') : '';
};

let shareSession;
const posterImageButtons = ['btn-share-card-copy', 'btn-share-card-download'];
const shareDialogCurrent = share => shareSession === share && $('share-card-dialog').open && analysisAllowed() && foreground();
const posterCurrent = share => shareDialogCurrent(share) && state.boardFen === share.fen;

function posterNotice(share, key, action = null, label = t('retry', share.lang)) {
  $('share-card-status').textContent = t(key, share.lang);
  $('share-card-retry').hidden = !action;
  $('share-card-retry').textContent = label;
  share.action = action;
}

function completeBands(trend) {
  return RATINGS.filter(elo => completeBand(trend, elo)).length;
}

function paintPosterProgress(share, trend) {
  if (!posterCurrent(share) || !share.pending) return;
  const count = completeBands(trend);
  $('share-card-progress').firstElementChild.style.width = (12 + count / RATINGS.length * 76) + '%';
  posterNotice(share, count >= 3 ? 'posterDrawing' : 'posterStart');
}

function posterSpec(share, analysis, trend, moment) {
  const { lang: locale } = share;
  const { stockfish: sf, maia, evaluation } = analysis;
  const chance = probabilities([maia]).get(maia.uci);
  const percent = Number.isFinite(chance) ? Math.round(chance) + '%' : '—';
  const enginePick = engineTrendMove(trend.position.series);
  const blind = !!enginePick && Math.max(...RATINGS.map(elo => trend.samples.get(elo).get(enginePick.uci))) < 3;
  const kind = !share.branch && moment && intuitionKind(moment);
  const score = analysis.maiaEvaluations?.get(maia.uci);
  const maiaScore = score ? (score.approximate ? '≈' : '') + score.text : '—';
  const sfScore = evaluation?.text ?? '—';
  let outlook = '';
  if (Number.isFinite(evaluation?.cp)) {
    const key = evaluation.isMate ? (evaluation.cp > 0 ? 'posterWhiteMate' : 'posterBlackMate')
      : evaluation.cp > 0 ? 'posterWhiteEdge' : evaluation.cp < 0 ? 'posterBlackEdge' : 'posterEqual';
    outlook = t(key, locale) + ' ' + sfScore;
  }
  return {
    ...share,
    move: { fen: share.fen, bestUci: sf.uci, bestSan: sf.san, maiaTopUci: maia.uci, maiaTopSan: maia.san },
    badge: blind ? t('posterBlindBadge', locale) : kind ? t(kind, locale) : '',
    blind, blindUci: enginePick?.uci, blindNote: t('posterBlindNote', locale),
    subtitle: [share.players, outlook].filter(Boolean).join(' · '),
    chartTitle: t('posterChart', locale), chartNote: t('posterChartNote', locale),
    source: analysis.cloud ? [share.broadcastSource, 'Stockfish D' + analysis.depth, 'Maia 79M'].filter(Boolean).join(' · ') : undefined,
    scan: t(share.qrLink === share.link ? 'posterScan' : 'posterScanGame', locale),
    series: trend.position.series, samples: trend.samples,
    legend: [
      { role: 'sf', text: t('posterEngineChoice', locale) + ' ' + sf.san + ' (' + sfScore + ')' },
      { role: 'maia', text: t('posterHumanChoice', locale) + ' ' + maia.san + ' (' + percent + ', ' + maiaScore + ')' }
    ]
  };
}

function retryPoster(share) {
  share.failed = false;
  updatePoster();
}

function updatePoster() {
  const share = shareSession;
  if (!share || !posterCurrent(share) || share.pending || share.blob || share.failed) return;
  const analysis = state.analysis;
  if (analysis?.terminal) {
    posterNotice(share, 'posterTerminal');
    return;
  }
  if (!state.engineEnabled || !analysis?.trend || !analysis.stockfish || !analysis.maia) {
    const action = analysisAction(share.lang);
    posterNotice(share, state.sharedPending ? 'sharedPending' :
      action?.retry ? 'posterIncomplete' : 'posterStart', action?.run, action?.label);
    return;
  }
  const trend = share.trend = trendFor(analysis.trend);
  const momentTask = state.momentTask ?? state.moment;
  const scoreTask = state.maiaScoreTask;
  const current = () => posterCurrent(share) && state.trend === trend;
  share.pending = true;
  paintPosterProgress(share, trend);
  void (async () => {
    await sampleTrend(trend, true);
    const [moment] = await Promise.all([momentTask, scoreTask]);
    if (!current()) return;
    if (completeBands(trend) !== RATINGS.length) throw new Error('Incomplete forecast');
    const { renderPositionPoster } = await import('../analysis/position-poster.js?v=20261125-position-poster');
    const canvas = $('share-card-canvas');
    if (!await renderPositionPoster(canvas, posterSpec(share, analysis, trend, moment), current) || !current()) return;
    const blob = await canvasPng(canvas);
    if (!blob) throw new Error('PNG encoding failed');
    if (!current()) return;
    share.blob = blob;
    $('share-card-progress').firstElementChild.style.width = '100%';
    $('share-card-placeholder').hidden = true;
    canvas.hidden = false;
    $('share-card-status').textContent = '';
    for (const id of posterImageButtons) $(id).disabled = false;
  })().catch(() => {
    if (!current()) return;
    share.failed = true;
    posterNotice(share, 'posterIncomplete', () => retryPoster(share));
  }).finally(() => {
    share.pending = false;
    if (!current()) updatePoster();
  });
}

$('moment').onclick = () => {
  const round = currentRound();
  if (!canSharePosition(round)) return;
  stopPlayback();
  const links = liveLinks();
  if (!links) {
    $('live-link-status').textContent = t('variationTooLong');
    return;
  }
  const ply = state.cursor;
  const branch = state.branch;
  const played = state.snapshot?.moves[ply - 1];
  const players = roundPlayers(round).map(player => playerName(player));
  const status = state.snapshot?.status ?? round.status;
  const mover = played && (players[played.turn === 'w' ? 0 : 1] || t(played.turn === 'w' ? 'white' : 'black'));
  const headline = branch ? t('posterVariation').replace('{move}', branch.move.san)
    : played ? played.moveNumber + (played.turn === 'w' ? '. ' : '… ') + played.san + ' · ' + mover
      : roundName(round) + ' · ' + t(status === 'scheduled' ? 'posterUpcoming' : 'startPosition');
  shareSession = {
    fen: state.boardFen, orientation: board.orientation, lang, branch: Boolean(branch),
    event: [eventTitle(state.event), roundName(round)].filter(Boolean).join(' · '),
    broadcastSource: state.event.provider === 'lichess' ? 'Lichess Broadcast' : eventTitle(state.event),
    headline, players: players.filter(Boolean).join(' vs '), ...links,
    filename: [eventId === 'wcc2026' ? 'chessdiff-wcc' : 'chessdiff-' + eventId, round.id, String(ply), branch && 'variation', 'poster'].filter(Boolean).join('-') + '.png'
  };
  $('share-card-link-field').hidden = true;
  $('share-card-qr-note').hidden = links.qrLink === links.link;
  $('share-card-copy-status').textContent = '';
  $('share-card-placeholder').hidden = false;
  $('share-card-canvas').hidden = true;
  $('share-card-progress').firstElementChild.style.width = '6%';
  for (const id of posterImageButtons) $(id).disabled = true;
  $('btn-share-card-link').disabled = false;
  $('share-card-dialog').showModal();
  posterNotice(shareSession, 'posterStart');
  updatePoster();
};

$('btn-close-share-card').onclick = () => $('share-card-dialog').close();
$('share-card-dialog').addEventListener('close', () => {
  if (!$('share-card-dialog').open) shareSession = null;
});
$('share-card-retry').onclick = () => shareSession?.action?.();
$('btn-share-card-copy').onclick = async () => {
  const share = shareSession;
  if (!share?.blob || !posterCurrent(share)) return;
  try {
    await copyPng(share.blob);
    if (posterCurrent(share)) posterNotice(share, 'posterCopied');
  } catch {
    if (posterCurrent(share)) posterNotice(share, 'posterCopyFail');
  }
};
$('btn-share-card-download').onclick = () => {
  const share = shareSession;
  if (!share?.blob || !posterCurrent(share)) return;
  downloadPng(share.blob, share.filename);
  posterNotice(share, 'posterSaved');
};
$('btn-share-card-link').onclick = async () => {
  const share = shareSession;
  if (!share || !shareDialogCurrent(share)) return;
  const copied = await copyShareLink(share.link, $('share-card-link-field'));
  if (shareDialogCurrent(share)) $('share-card-copy-status').textContent = t(copied ? 'linkCopied' : 'linkCopyManual', share.lang);
};

document.addEventListener('visibilitychange', () => {
  clearTimeout(state.channelTimer);
  clearTimeout(state.eventTimer);
  clearTimeout(state.roundTimer);
  clearTimeout(state.sharedTimer);
  if (foreground()) {
    paintClocks();
    paintCountdown();
    void pollChannel();
    void pollEvent();
    void pollRound();
    if (state.sharedRetry) void state.sharedRetry();
    if (state.engineEnabled) void analyzeMove();
    updatePoster();
  } else {
    stopPlayback();
    if (state.trend?.pending) closeTrend();
    if (state.analyzing) cancelAnalysis();
  }
});
subscribePreferences(applyPreferences);
void initializePreferences().then(applyPreferences, applyPreferences);
if (analysisAllowed()) {
  const variants = Object.entries(MAIA_VARIANTS).map(([variant, { url }]) => [variant, modelCacheKeys(url)]);
  void ModelCache.findModelKeys(variants.flatMap(([, keys]) => keys)).then(keys => {
    state.cachedMaia = variants.filter(([, candidates]) => candidates.some(key => keys.includes(key))).map(([variant]) => variant);
    if (state.preferencesReady && state.sharedPending && state.cachedMaia.includes(state.settings.maiaVariant)) {
      state.requestedKey = '';
    }
    if (state.preferencesReady) applyPreferences();
  });
}
compactLayout.addEventListener('change', arrangeMoment);
paintBoardOrientation();
paintLanguage();
arrangeMoment();
setInterval(() => {
  if (!foreground()) return;
  paintCountdown();
  paintClocks();
}, 1000);
if (explicitEvent) void pollEvent();
void pollChannel();
