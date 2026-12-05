import { FairPlayGuard } from '../content/fair-play-guard.js?v=20261025-v115';
import {
  ACTIVE_PROFILE_KEY,
  DEFAULT_PROFILE_ID,
  StudyStore,
  buildTrapRecord,
  parseAliases,
  resolvePerspective,
  trapId
} from './study-store.js?v=20261124-checkup-cards-r2';
import { GameAnalyzer } from '../engine/game-analyzer.js?v=20261205-pgn-glyphs';
import { gameLinkInput, readPgnTags } from '../engine/chess-notation.js?v=20261120-import';
import { renderCheckupMiniBoard } from './checkup-fit-view.js?v=20261130-ux-r2';
import { getLang, t } from './i18n.js?v=20261130-lang-dock';

function playerName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return /^[?*–—-]+$/.test(name) ? '' : name;
}

function gameSource(game) {
  const pgn = game?.pgn;
  if (typeof pgn !== 'string' || !FairPlayGuard.verifyConcludedGame(pgn).ok) return null;
  const tags = readPgnTags(pgn);
  return {
    pgn,
    white: playerName(tags.white) || playerName(game.white),
    black: playerName(tags.black) || playerName(game.black),
    result: tags.result || game.result,
    date: tags.utcdate || tags.date || game.date || '',
    url: game.url || '',
    ply: game.ply
  };
}

function publicSourceUrl(url) {
  try {
    const link = new URL(url);
    if (link.protocol !== 'https:' || link.username || link.password || link.port) return '';
    const source = GameAnalyzer.gameSource(link);
    if (source?.platform === 'lichess') return `https://lichess.org/${source.id}`;
    if (source?.platform === 'chesscom') return `https://www.chess.com/game/${source.type}/${source.id}`;
  } catch {}
  return '';
}

function sameTrap(a, b) {
  return a?.fenBefore === b.fenBefore && a?.ply === b.ply &&
    (a?.playedUci || a?.uci) === (b.playedUci || b.uci);
}

function sourcePositions(trap, source) {
  if (!source) return false;
  const ply = source.ply ?? trap.ply;
  if (!Number.isSafeInteger(ply) || ply < 1) return false;
  const positions = GameAnalyzer.buildPositionChain(GameAnalyzer.parsePgn(source.pgn));
  return !positions.isPartial && positions[ply]?.uci === (trap.playedUci || trap.uci) &&
    positions[ply - 1]?.fen === trap.fenBefore ? positions : null;
}

function legacyKey(trap) {
  return JSON.stringify([trap.id, trap.ply, trap.fenBefore, trap.playedUci || trap.uci, trap.createdAt]);
}

export class MistakeBank {
  filter = 'due';
  phase = 'all';
  sort = 'due';
  openGeneration = 0;
  refreshGeneration = 0;
  renderGeneration = 0;
  savedIds = new Set();
  legacySources = new Map();
  profiles = [];
  activeProfile = null;

  constructor(app, store = new StudyStore()) {
    this.app = app;
    this.store = store;
    this.supported = typeof location === 'undefined' || location.protocol !== 'chrome-extension:';
    this.button = document.getElementById('btn-mistake-bank');
    this.badge = document.getElementById('mistake-bank-due-badge');
    this.dialog = document.getElementById('mistake-bank-dialog');
    this.closeBtn = document.getElementById('btn-close-mistake-bank');
    this.profileSelect = document.getElementById('bank-profile-select');
    this.btnNewProfile = document.getElementById('btn-bank-new-profile');
    this.btnEditProfile = document.getElementById('btn-bank-edit-profile');
    this.btnDeleteProfile = document.getElementById('btn-bank-delete-profile');
    this.profileForm = document.getElementById('bank-profile-form');
    this.profileNameInput = document.getElementById('bank-profile-name');
    this.profileAliasesInput = document.getElementById('bank-profile-aliases');
    this.btnCancelProfile = document.getElementById('btn-bank-profile-cancel');
    this.btnPractice = document.getElementById('btn-bank-practice');
    this.btnExport = document.getElementById('btn-bank-export');
    this.btnImport = document.getElementById('btn-bank-import');
    this.importInput = document.getElementById('bank-import-file');
    this.phaseSelect = document.getElementById('bank-phase-filter');
    this.sortSelect = document.getElementById('bank-sort-filter');
    this.statsEl = document.getElementById('bank-stats-bar');
    this.statusEl = document.getElementById('bank-status-note');
    this.listEl = document.getElementById('bank-trap-list');
    this.toolbar = document.getElementById('bank-toolbar');
    this.reportContextEl = document.getElementById('bank-report-context');
    this.filterButtons = [...document.querySelectorAll('#mistake-bank-dialog [data-bank-filter]')];

    if (!this.supported) {
      if (this.button) this.button.hidden = true;
      return;
    }

    this.bindEvents();
    this.ready = this.refreshState();
    window.addEventListener('storage', event => {
      if (event.key === ACTIVE_PROFILE_KEY) this.refreshState().catch(console.warn);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.refreshState().catch(console.warn);
    });
  }

  allowed() {
    return this.supported && !this.app.scanSourceLocked && !FairPlayGuard.isLiveGameInProgress();
  }

  bindEvents() {
    if (this.button) {
      this.button.hidden = false;
      this.button.onclick = () => this.open();
    }
    if (this.closeBtn) this.closeBtn.onclick = () => this.close();
    if (this.dialog) {
      this.dialog.addEventListener('click', event => {
        if (event.target === this.dialog) {
          const rect = this.dialog.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
            this.close();
          }
        }
      });
      this.dialog.addEventListener('close', () => this.button?.focus({ preventScroll: true }));
    }
    if (this.profileSelect) {
      this.profileSelect.onchange = () => this.selectProfile(this.profileSelect.value);
    }
    if (this.btnNewProfile) {
      this.btnNewProfile.onclick = () => this.openProfileEditor(null);
    }
    if (this.btnEditProfile) {
      this.btnEditProfile.onclick = () => this.openProfileEditor(this.activeProfile);
    }
    if (this.btnDeleteProfile) {
      this.btnDeleteProfile.onclick = async () => {
        if (!this.activeProfile || this.activeProfile.id === DEFAULT_PROFILE_ID) return;
        await this.store.deleteProfile(this.activeProfile.id);
        await this.refreshState();
        await this.renderDialog();
        this.app.renderBlunderCards?.();
        this.app.reviewOverview?.render?.();
      };
    }
    if (this.btnCancelProfile) {
      this.btnCancelProfile.onclick = () => {
        if (this.profileForm) this.profileForm.hidden = true;
      };
    }
    if (this.profileForm) {
      this.profileForm.onsubmit = async event => {
        event.preventDefault();
        const displayName = this.profileNameInput?.value?.trim();
        if (!displayName) return;
        const saved = await this.store.saveProfile({
          id: this.editingProfileId || undefined,
          displayName,
          aliases: parseAliases(this.profileAliasesInput?.value || '')
        });
        this.store.setActiveProfileId(saved.id);
        this.profileForm.hidden = true;
        this.editingProfileId = null;
        await this.refreshState();
        await this.renderDialog();
        this.app.renderBlunderCards?.();
        this.app.reviewOverview?.render?.();
      };
    }
    for (const btn of this.filterButtons) {
      btn.onclick = () => {
        this.filter = btn.dataset.bankFilter || 'due';
        this.renderDialog();
      };
    }
    if (this.phaseSelect) {
      this.phaseSelect.onchange = () => {
        this.phase = this.phaseSelect.value || 'all';
        this.renderDialog();
      };
    }
    if (this.sortSelect) {
      this.sortSelect.onchange = () => {
        this.sort = this.sortSelect.value || 'due';
        this.renderDialog();
      };
    }
    if (this.btnPractice) {
      this.btnPractice.onclick = () => this.startDailyPractice();
    }
    if (this.btnExport) {
      this.btnExport.onclick = () => this.exportJson();
    }
    const previousSite = document.getElementById('bank-previous-site');
    if (previousSite && location.hostname === 'chessdiff.com') previousSite.hidden = false;
    if (this.btnImport && this.importInput) {
      this.btnImport.onclick = () => this.importInput.click();
      this.importInput.onchange = async event => {
        const file = event.target.files?.[0];
        this.importInput.value = '';
        if (!file) return;
        try {
          const payload = JSON.parse(await file.text());
          const summary = await this.store.importBackup(payload);
          await this.refreshState();
          await this.renderDialog();
          this.app.showToast?.(t('bankImportDone', summary));
        } catch {
          this.app.showToast?.(t('bankImportError'));
        }
      };
    }
  }

  openProfileEditor(profile) {
    if (!this.profileForm) return;
    this.editingProfileId = profile?.id || null;
    if (this.profileNameInput) this.profileNameInput.value = profile?.displayName || '';
    if (this.profileAliasesInput) this.profileAliasesInput.value = (profile?.aliases || []).join(', ');
    this.profileForm.hidden = false;
    this.profileNameInput?.focus();
  }

  async refreshState() {
    if (!this.supported) return;
    const generation = ++this.refreshGeneration;
    await this.store.init();
    const [profiles, profile] = await Promise.all([this.store.listProfiles(), this.store.getActiveProfile()]);
    const traps = await this.store.listTraps(profile.id, { filter: 'all' });
    if (generation !== this.refreshGeneration || profile.id !== this.store.getActiveProfileId()) return;
    const previousId = this.activeProfile?.id;
    this.profiles = profiles;
    this.activeProfile = profile;
    if (this.reportContext?.profileId !== profile.id) this.reportContext = null;
    this.savedIds = new Set(traps.map(item => item.id));
    const due = traps.filter(item => (item.srs?.nextReviewAt ?? 0) <= Date.now()).length;
    if (this.badge) {
      this.badge.textContent = String(due);
      this.badge.hidden = due === 0;
    }
    if (this.button) {
      this.button.hidden = !this.allowed();
    }
    this.app.studyProfilesChanged?.(previousId);
  }

  async selectProfile(id) {
    this.store.setActiveProfileId(id);
    await this.refreshState();
    if (this.dialog?.open) await this.renderDialog();
    this.app.renderBlunderCards?.();
    this.app.reviewOverview?.render?.();
  }

  async updateProfileAccount(id, platform, username, options) {
    const saved = await this.store.setProfileAccount(id, platform, username, options);
    if (!saved) throw new Error('Profile does not exist');
    await this.refreshState();
    if (!options?.remove) this.app.checkupReminders?.offerAfterLink(saved);
    this.app.renderBlunderCards?.();
    this.app.reviewOverview?.render?.();
  }

  profileLabel(profile) {
    return profile.id === DEFAULT_PROFILE_ID && profile.displayName === 'Default' ? t('bankDefaultProfile') : profile.displayName;
  }

  renderProfileOptions(select) {
    if (!select) return;
    select.replaceChildren();
    for (const profile of this.profiles) {
      const option = document.createElement('option');
      option.value = profile.id;
      option.textContent = this.profileLabel(profile);
      option.selected = profile.id === this.activeProfile?.id;
      select.add(option);
    }
  }

  renderProfilePicker(select, name) {
    const single = this.profiles.length < 2;
    select.hidden = single;
    name.hidden = !single;
    name.textContent = this.activeProfile ? this.profileLabel(this.activeProfile) : '';
    this.renderProfileOptions(select);
  }

  async open({ report } = {}) {
    if (!this.allowed() || !this.dialog) return;
    const generation = ++this.openGeneration;
    await this.refreshState();
    if (generation !== this.openGeneration || !this.allowed()) return;
    const previousContext = this.reportContext;
    this.reportContext = report?.profileId === this.activeProfile?.id ? report : null;
    if (this.reportContext?.ids || (previousContext && !this.reportContext)) {
      this.filter = this.reportContext ? 'all' : 'due';
      this.phase = 'all';
      this.sort = 'due';
    }
    await this.renderDialog();
    if (generation !== this.openGeneration || !this.allowed()) return;
    if (!this.dialog.open) this.dialog.showModal();
    (this.btnPractice && !this.btnPractice.disabled ? this.btnPractice : this.closeBtn)?.focus({ preventScroll: true });
  }

  close() {
    this.openGeneration++;
    if (this.dialog?.open) this.dialog.close();
  }

  currentMeta() {
    return {
      white: playerName(this.app.pgnTags?.white) || playerName(this.app.sessionInput?.white),
      black: playerName(this.app.pgnTags?.black) || playerName(this.app.sessionInput?.black),
      platform: this.app.checkupGame?.platform,
      result: this.app.pgnTags?.result || this.app.sessionInput?.result || '*',
      isSample: !!this.app.isSampleGame,
      isPositionOnly: document.body.classList.contains('position-only')
    };
  }

  getPerspective() {
    return resolvePerspective(this.currentMeta(), this.activeProfile);
  }

  isSaved(move) {
    if (!this.activeProfile || !move?.fenBefore || !move?.uci) return false;
    return this.savedIds.has(trapId(this.activeProfile.id, move.fenBefore, move.uci));
  }

  eligibleMove(move, review) {
    return this.allowed() && !!review && !review.isPartial && !review.engineOnly &&
      move?.divergenceType === 'intuition_trap' && move.divergenceStatus === 'confirmed' &&
      Number.isFinite(move.verifiedExpectedScoreLoss);
  }

  triggerMoveFor(move) {
    if (!Number.isInteger(move?.ply) || move.ply <= 1) return null;
    const prev = this.app.positions?.[move.ply - 1];
    return prev?.from && prev?.to ? { from: prev.from, to: prev.to, san: prev.san || '' } : null;
  }

  currentGameSource(move) {
    const input = this.app.sessionInput;
    const current = this.app.positions?.[move.ply];
    if (this.app.positions?.isPartial || !current || !sameTrap({
      fenBefore: this.app.positions[move.ply - 1]?.fen, ply: current.ply, uci: current.uci
    }, move)) return null;
    return gameSource({ ...input, url: input?.publicGameUrl, ply: move.ply });
  }

  reportSources(report) {
    const sources = new Map();
    const games = new Map();
    for (const trap of report.traps || report.topTraps || []) {
      const game = report.games?.[trap.gameIndex];
      if (!game) continue;
      if (!games.has(game)) games.set(game, gameSource(game));
      const source = games.get(game);
      const found = game.trapEvidence?.some(candidate => sameTrap(candidate, trap));
      if (source && (found || (!game.trapEvidence?.length && sourcePositions(trap, source)))) sources.set(trap.id, { ...source, ply: trap.ply });
    }
    return sources;
  }

  indexLegacySources(reports) {
    const index = new Map();
    const seen = new Set();
    for (const report of reports) {
      for (const game of [...(report.games || []), ...(report.rolling?.games || [])]) {
        if (!game.trapEvidence?.length || seen.has(game)) continue;
        seen.add(game);
        const source = gameSource(game);
        if (!source) continue;
        for (const trap of game.trapEvidence) {
          const key = legacyKey(trap);
          const choices = index.get(key) || new Map();
          choices.set(source.url || source.pgn, { ...source, ply: trap.ply });
          index.set(key, choices);
        }
      }
    }
    return index;
  }

  sourceFor(trap, report = this.reportContext) {
    const selected = report?.ids ? report.sources?.get(trap.id) : null;
    if (selected) return selected;
    const saved = gameSource(trap.source);
    if (saved) return saved;
    const choices = [...(this.legacySources.get(legacyKey(trap))?.values() || [])];
    if (choices.length === 1) return choices[0];
    const matching = choices.filter(source => (trap.source?.url && source.url === trap.source.url) ||
      (source.white && source.black && source.white === trap.source?.white && source.black === trap.source?.black &&
        (!trap.source.date || source.date === trap.source.date)));
    if (matching.length === 1) return matching[0];
    const url = publicSourceUrl(trap.source?.url);
    return url ? { url, ply: trap.source?.ply } : null;
  }

  sourceLine(source) {
    const line = document.createElement('p');
    line.className = 'bank-trap-source';
    line.textContent = source?.white || source?.black
      ? `⚪ ${source.white || t('reviewWhite')} · ⚫ ${source.black || t('reviewBlack')}`
      : t(source ? 'bankSourceGame' : 'bankSourceUnavailable');
    return line;
  }

  practiceLeadIn(trap) {
    if (!trap.source?.pgn) return null;
    const ply = trap.source.ply ?? trap.ply;
    const positions = sourcePositions(trap, trap.source);
    if (!positions || ply < 2) return null;
    const start = Math.max(0, ply - 3);
    return { fen: positions[start].fen, steps: positions.slice(start + 1, ply) };
  }

  sourceGameButton(trap, source) {
    if (!source || !Number.isSafeInteger(source.ply ?? trap.ply) || (source.ply ?? trap.ply) < 1) return null;
    const button = this.action('bankOpenSourceGame', () => {
      if (!this.allowed()) return;
      if (source.pgn && !sourcePositions(trap, source)) {
        const status = document.createElement('span');
        status.setAttribute('role', 'status');
        status.textContent = t('bankSourceMismatch');
        button.replaceWith(status);
        return;
      }
      const params = source.pgn ? gameLinkInput(source.pgn, source) : new URLSearchParams({ url: source.url });
      params.set('trapPly', String(source.ply ?? trap.ply));
      params.set('trapMove', trap.playedUci || trap.uci);
      params.set('trapFen', trap.fenBefore);
      params.set('orientation', trap.turn === 'b' ? 'black' : 'white');
      params.set('lang', getLang());
      const url = new URL(location.pathname, location.origin);
      url.hash = params.toString();
      window.open(url.href, '_blank', 'noopener,noreferrer');
    });
    return button;
  }

  async saveMove(move, review) {
    if (!this.eligibleMove(move, review)) return null;
    const epoch = this.app.gameEpoch;
    const source = this.currentGameSource(move);
    await this.refreshState();
    if (this.app.gameEpoch !== epoch || !this.allowed()) return null;
    const record = buildTrapRecord(move, review, {
      profileId: this.activeProfile.id,
      source: source || {},
      triggerMove: this.triggerMoveFor(move)
    });
    if (!record) return null;
    const outcome = await this.store.upsertTrap(record);
    await this.refreshState();
    return outcome;
  }

  async saveBatchForPerspective(review) {
    if (!this.allowed() || !review?.allMoves?.length) return { added: 0 };
    const epoch = this.app.gameEpoch;
    await this.refreshState();
    if (this.app.gameEpoch !== epoch || !this.allowed()) return { added: 0 };
    const profileId = this.activeProfile.id;
    const perspective = this.getPerspective();
    if (perspective.mode !== 'self' || !perspective.side) return { added: 0 };
    let added = 0;
    for (const move of review.allMoves) {
      if (move.turn !== perspective.side) continue;
      if (this.app.gameEpoch !== epoch || profileId !== this.store.getActiveProfileId() || !this.allowed()) break;
      if (!this.eligibleMove(move, review)) continue;
      const record = buildTrapRecord(move, review, {
        profileId,
        source: this.currentGameSource(move) || {},
        triggerMove: this.triggerMoveFor(move)
      });
      if (!record) continue;
      const outcome = await this.store.upsertTrap(record);
      if (outcome?.added) added++;
    }
    await this.refreshState();
    this.app.renderBlunderCards?.();
    this.app.reviewOverview?.render?.();
    return { added };
  }

  addCardActions(card, move, review) {
    if (!this.allowed()) return;
    const row = document.createElement('div');
    row.className = 'review-card-study-actions';

    if (this.app.consequencePlayer?.canPlay(move)) {
      const btnReplay = document.createElement('button');
      btnReplay.type = 'button';
      btnReplay.className = 'btn-header review-consequence-btn';
      btnReplay.textContent = t('consequenceWatch');
      btnReplay.onclick = () => {
        this.app.goToPly(move.ply, { before: true, revealCandidates: true });
        this.app.consequencePlayer.play(move, { mode: 'played' });
      };
      row.append(btnReplay);
    }

    if (this.eligibleMove(move, review)) {
      const btnSave = document.createElement('button');
      btnSave.type = 'button';
      btnSave.className = 'btn-header review-bank-save';
      const syncLabel = () => {
        const saved = this.isSaved(move);
        btnSave.textContent = t(saved ? 'bankSaved' : 'bankSave');
        btnSave.setAttribute('aria-pressed', String(saved));
      };
      syncLabel();
      btnSave.onclick = async () => {
        if (this.isSaved(move)) {
          await this.store.removeTrap(trapId(this.activeProfile.id, move.fenBefore, move.uci));
          await this.refreshState();
          syncLabel();
          this.app.reviewOverview?.render?.();
        } else {
          await this.saveMove(move, review);
          syncLabel();
          this.app.showToast?.(t('bankSavedToast'));
          this.app.reviewOverview?.render?.();
        }
      };
      row.append(btnSave);
    }

    if (row.childElementCount) card.append(row);
  }

  renderOverviewSave(button, review) {
    if (!button) return;
    if (!this.allowed() || !review || review.isPartial || review.engineOnly) {
      button.hidden = true;
      return;
    }
    const perspective = this.getPerspective();
    if (perspective.mode !== 'self' || !perspective.side) {
      button.hidden = true;
      return;
    }
    const traps = (review.allMoves || []).filter(move =>
      move.turn === perspective.side && this.eligibleMove(move, review)
    );
    const unsaved = traps.filter(move => !this.isSaved(move));
    if (!traps.length) {
      button.hidden = true;
      return;
    }
    button.hidden = false;
    button.disabled = !unsaved.length;
    button.textContent = unsaved.length
      ? t('bankSaveMineBatch', { count: unsaved.length })
      : t('bankAllMineSaved', { count: traps.length });
    button.onclick = async () => {
      const { added } = await this.saveBatchForPerspective(review);
      if (added) this.app.showToast?.(t('bankSavedBatchToast', { count: added }));
    };
  }

  async startPracticeQueue(queue, startItem = queue[0], bankReport = this.reportContext) {
    if (!this.allowed() || !queue.length || queue.some(item => item.profileId !== this.activeProfile?.id)) return;
    this.close();
    const sourcedQueue = queue.map(trap => ({ ...trap, source: this.sourceFor(trap, bankReport) }));
    const sourcedStart = sourcedQueue.find(trap => trap.id === startItem?.id) || sourcedQueue[0];
    let writes = Promise.resolve();
    this.app.startPractice(sourcedStart, {
      queue: sourcedQueue,
      mode: 'bank',
      bankReport,
      onItemResult: (item, status) => {
        const save = writes.then(async () => {
          const before = await this.store.get('traps', item.id);
          if (!before) return null;
          const after = await this.store.recordPracticeResult(item.id, status);
          await this.refreshState();
          return after && { before: before.srs, after: after.srs };
        });
        writes = save.catch(() => {});
        return save;
      }
    });
  }

  filterReportTraps(traps, context = this.reportContext) {
    if (!context?.ids) return traps;
    const ids = new Set(context.ids);
    return traps.filter(item => ids.has(item.id));
  }

  practiceSelection(traps) {
    const now = Date.now();
    const due = traps.filter(item => (item.srs?.nextReviewAt ?? 0) <= now);
    return { queue: (due.length ? due : traps).slice(0, 5), due: !!due.length };
  }

  async startDailyPractice() {
    const { id } = this.activeProfile;
    const { filter, phase, sort, reportContext, openGeneration } = this;
    const traps = await this.store.listTraps(id, { filter, phase, sort });
    if (openGeneration !== this.openGeneration || !this.dialog.open || this.activeProfile?.id !== id ||
        this.store.getActiveProfileId() !== id || filter !== this.filter || phase !== this.phase || sort !== this.sort ||
        reportContext !== this.reportContext) return;
    const { queue } = this.practiceSelection(this.filterReportTraps(traps, reportContext));
    await this.startPracticeQueue(queue);
  }

  action(label, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-header';
    button.textContent = t(label);
    button.onclick = run;
    return button;
  }

  renderReportContext() {
    if (!this.reportContextEl) return;
    const context = this.reportContext;
    this.reportContextEl.hidden = !context;
    this.reportContextEl.replaceChildren();
    if (!context) return;
    const copy = document.createElement('strong');
    copy.textContent = context.ids ? t('bankThisCheckup') : t('bankFilterAll');
    const back = this.action('checkupReplayBack', () => {
      this.close();
      void context.onReturn();
    });
    this.reportContextEl.append(copy, back);
    if (context.ids) this.reportContextEl.append(this.action('bankViewAllSaved', () => {
      this.reportContext = { ...context, ids: null };
      void this.renderDialog();
    }));
  }

  resetFilters() {
    this.filter = 'all';
    this.phase = 'all';
    void this.renderDialog();
  }

  async exportJson() {
    const backup = await this.store.exportBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `chessdiff-study-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  formatDue(trap, now = Date.now()) {
    const next = trap.srs?.nextReviewAt ?? 0;
    if (next <= now) return t('bankDueNow');
    const hours = Math.ceil((next - now) / 3600000);
    if (hours < 24) return t('bankDueHours', { hours });
    return t('bankDueDays', { days: Math.ceil(hours / 24) });
  }

  async renderDialog() {
    if (!this.dialog || !this.activeProfile) return;
    this.renderProfileOptions(this.profileSelect);
    if (this.btnDeleteProfile) {
      this.btnDeleteProfile.hidden = this.activeProfile.id === DEFAULT_PROFILE_ID;
    }
    for (const btn of this.filterButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.bankFilter === this.filter));
    }
    if (this.phaseSelect) this.phaseSelect.value = this.phase;
    if (this.sortSelect) this.sortSelect.value = this.sort;

    const generation = ++this.renderGeneration;
    const id = this.activeProfile.id;
    const { filter, phase, sort, reportContext, openGeneration } = this;
    const [matches, stats, checkups] = await Promise.all([
      this.store.listTraps(id, { filter, phase, sort }),
      this.store.getProfileStats(id),
      this.store.listCheckups(id)
    ]);
    if (generation !== this.renderGeneration || openGeneration !== this.openGeneration || id !== this.activeProfile?.id ||
        id !== this.store.getActiveProfileId()) return;
    const traps = this.filterReportTraps(matches, reportContext);
    this.legacySources = this.indexLegacySources(checkups);
    this.renderReportContext();
    const hasSaved = reportContext?.ids ? reportContext.ids.some(id => this.savedIds.has(id)) : stats.total > 0;
    if (this.toolbar) this.toolbar.hidden = !hasSaved;

    if (this.statsEl) {
      this.statsEl.hidden = !!reportContext?.ids || (!stats.total && !checkups.length);
      if (!this.statsEl.hidden) {
        this.statsEl.replaceChildren();
        const summaryLine = document.createElement('span');
        summaryLine.textContent = t('bankStatsSummary', {
          due: stats.dueTotal,
          mastered: stats.masteredTotal,
          opening: stats.dueByPhase.opening,
          middlegame: stats.dueByPhase.middlegame,
          endgame: stats.dueByPhase.endgame
        });
        this.statsEl.append(summaryLine);
        const eloSeries = checkups.filter(c => Number.isFinite(c?.closestElo)).slice(0, 3).reverse().map(c => c.closestElo);
        if (eloSeries.length) {
          const trendLine = document.createElement('small');
          trendLine.textContent = t('bankCheckupTrendNote', { trend: eloSeries.join(' → ') });
          this.statsEl.append(trendLine);
        }
      }
    }

    if (this.statusEl) {
      const aliases = this.activeProfile.aliases?.length
        ? t('bankAliasesNote', { aliases: this.activeProfile.aliases.join(', ') })
        : t('bankNoAliasesNote');
      const persistNote = this.store.persistent ? '' : ` · ${t('bankSessionOnlyNote')}`;
      this.statusEl.textContent = `${aliases}${persistNote}`;
    }

    if (this.btnPractice) {
      const { queue, due } = this.practiceSelection(traps);
      this.btnPractice.hidden = !queue.length;
      this.btnPractice.disabled = !queue.length;
      this.btnPractice.textContent = t(due ? 'bankStartDuePractice' : 'bankStartAnyPractice', { count: queue.length });
    }

    if (!this.listEl) return;
    this.listEl.replaceChildren();
    if (!traps.length) {
      const empty = document.createElement('div');
      empty.className = 'bank-empty';
      const message = document.createElement('p');
      if (hasSaved) {
        message.textContent = t(filter === 'due' && phase === 'all' ? 'bankNoDueTraps' : 'bankNoFilterMatches');
        empty.append(message, this.action('bankViewAllSaved', () => this.resetFilters()));
      } else if (reportContext?.ids) {
        message.textContent = t('bankNoCheckupSaved');
        empty.append(message);
      } else {
        message.textContent = t('bankEmpty');
        empty.append(message, this.action('checkupBtn', () => {
          this.close();
          void this.app.checkup?.open();
        }));
      }
      this.listEl.append(empty);
      return;
    }

    for (const trap of traps) {
      const card = document.createElement('article');
      card.className = 'bank-trap-item';
      card.dataset.trapId = trap.id;

      const header = document.createElement('div');
      header.className = 'bank-trap-header';
      const title = document.createElement('strong');
      title.textContent = t('practiceRound', {
        side: t(trap.turn === 'b' ? 'reviewBlack' : 'reviewWhite'), round: trap.moveNumber || 1
      });
      const meta = document.createElement('span');
      meta.className = 'bank-trap-meta';
      meta.textContent = [t(`bankPhase_${trap.phase || 'middlegame'}`), this.formatDue(trap)].join(' · ');
      header.append(title, meta);

      const source = this.sourceFor(trap, reportContext);
      const main = document.createElement('div');
      main.className = 'bank-trap-main';
      const retry = this.action('retryMove', () => this.startPracticeQueue([trap], trap));
      retry.classList.add('bank-trap-open');
      retry.setAttribute('aria-label', `${retry.textContent} · ${title.textContent}`);
      main.append(this.sourceLine(source), header);
      const metrics = [];
      if (Number.isFinite(trap.humanProb) && trap.humanProb >= 0 && trap.humanProb <= 1 && Number.isFinite(trap.elo)) {
        metrics.push(t('bankTrapMaia', { elo: trap.elo, prob: Math.round(trap.humanProb * 100) }));
      }
      if (Number.isFinite(trap.eslLoss)) metrics.push(t('bankTrapLossOnly', { loss: Number(trap.eslLoss.toFixed(1)) }));
      if (metrics.length) {
        const details = document.createElement('small');
        details.className = 'bank-trap-sub';
        details.textContent = metrics.join(' · ');
        main.append(details);
      }
      main.append(retry);

      const menu = document.createElement('details');
      menu.className = 'bank-trap-menu';
      const summary = document.createElement('summary');
      summary.className = 'btn-header';
      summary.textContent = '…';
      summary.setAttribute('aria-label', t('bankTrapMenu'));
      const actions = document.createElement('div');
      actions.className = 'bank-trap-actions';
      const sourceButton = this.sourceGameButton(trap, source);
      if (sourceButton) actions.append(sourceButton);
      actions.append(this.action('practiceDualEngine', () => {
        this.close();
        this.app.enterTemporaryPositionAnalysis?.({ ...trap, source }, { returnTo: 'bank', bankReport: this.reportContext });
      }));
      actions.append(this.action('bankRemove', async () => {
        await this.store.removeTrap(trap.id);
        await this.refreshState();
        await this.renderDialog();
        this.app.renderBlunderCards?.();
      }));
      menu.append(summary, actions);

      const trigger = trap.triggerMove;
      const diagram = renderCheckupMiniBoard(trap.fenBefore, trigger?.from && trigger?.to ? trigger.from + trigger.to : null);
      diagram.classList.add('bank-trap-board');
      card.append(diagram, main, menu);
      this.listEl.append(card);
    }
  }
}
