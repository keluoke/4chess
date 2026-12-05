import { getLang, t } from './i18n.js?v=20261130-lang-dock';
import { FairPlayGuard } from '../content/fair-play-guard.js';
import { retryVerdict, canPractice } from '../engine/review-policy.js?v=20261130-ux-brilliant';
import { legalVariation } from '../engine/position-lines.js';
import { buildReplaySteps } from './consequence-player.js?v=20261205-trap-practice';
import { soundEffects } from './sound-effects.js?v=20261025-v115';

export class ReviewPractice {
  constructor(app) { this.app = app; this.generation = 0; app.practiceResults ||= new Map(); }
  get inProgress() { return this.active || this.finished || this.suspended; }
  allowed() { return !this.app.scanSourceLocked && !FairPlayGuard.isLiveGameInProgress(); }
  itemKey(item) { return this.mode === 'bank' ? (item?.id || item?.fenBefore) : item?.ply; }

  canExploreAfterAnswer() {
    return this.active && !this.busy && !this.answering && (this.hasAttempt || this.revealed || this.verdict === 'retryGood');
  }

  triggerMoveForItem(item = this.item) {
    if (item?.triggerMove?.from && item?.triggerMove?.to) return item.triggerMove;
    if (this.mode !== 'bank' && Number.isInteger(item?.ply) && item.ply > 1) {
      const posBefore = this.app.positions?.[item.ply - 1];
      if (posBefore?.fen === item.fenBefore && posBefore?.from && posBefore?.to) {
        return { from: posBefore.from, to: posBefore.to, san: posBefore.san || '' };
      }
    }
    return null;
  }

  triggerLastMove(item = this.item) {
    const trig = this.triggerMoveForItem(item);
    return trig ? { from: trig.from, to: trig.to } : null;
  }

  start(item, { queue = [item], mode = 'game', onItemResult = null, bankReport = null } = {}) {
    this.stop();
    if (!this.allowed()) return;
    this.mode = mode;
    this.bankReport = mode === 'bank' ? bankReport : null;
    this.onItemResult = typeof onItemResult === 'function' ? onItemResult : null;
    this.queue = mode === 'bank'
      ? queue.filter(entry => !!entry?.fenBefore).slice()
      : queue.filter(canPractice).slice();
    if (!this.queue.length) return;
    this.origin = this.app.capturePracticeOrigin?.();
    const targetKey = this.itemKey(item);
    this.index = Math.max(0, this.queue.findIndex(entry => this.itemKey(entry) === targetKey));
    this.epoch = this.app.gameEpoch;
    this.results = new Map();
    if (this.app.isPlaying) this.app.toggleAutoPlay();
    this.app.consequencePlayer?.stop?.();
    this.showItem();
  }

  updateHeader() {
    if (this.mode === 'bank') this.app.setBankStudyContext?.(this.item, { index: this.index, total: this.queue.length });
  }

  showItem() {
    const app = this.app;
    if (!this.allowed() || this.epoch !== app.gameEpoch) { this.stop(); return; }
    this.stopVariationTimer();
    this.stopLeadIn();
    this.generation++;
    this.active = true; this.suspended = false; this.busy = false; this.answering = true;
    this.item = this.queue[this.index];
    this.hinted = this.revealed = this.hasAttempt = false;
    this.submittedMove = null; this.submittedFen = null;
    this.verdict = null; this.attempts = 0; this.referenceResult = null;
    this.variationSteps = []; this.variationCursor = 0; this.variationLabel = ''; this.variationColor = null;
    this.variationBaseFen = this.item.fenBefore; this.variationBaseMove = this.triggerLastMove();
    this.branchMoves = []; this.branchCursor = 0;

    if (this.mode === 'bank') {
      document.body.classList.remove('empty-study');
      const intro = document.getElementById('empty-study-intro');
      if (intro) intro.hidden = true;
      app.boardUI?.setOrientation?.(this.item.turn === 'b' ? 'black' : 'white');
      app.boardUI?.setPosition?.(this.item.fenBefore, this.triggerLastMove());
    } else {
      app.goToPly(this.item.ply, { before: true, practice: true, silent: true });
      const trigMove = this.triggerLastMove();
      if (trigMove) app.boardUI?.setPosition?.(this.item.fenBefore, trigMove);
    }
    clearTimeout(app.resumeReviewTimer);
    app.positionAnalysis?.cancel?.();
    document.body.classList.add('practice-active');
    app.boardUI?.clearArrows?.(); app.positionAnalysis?.clearOverlays?.();
    this.updateHeader();
    this.renderPanel();
  }

  renderPanel() {
    const app = this.app;
    const side = t(this.item.turn === 'w' ? 'reviewWhite' : 'reviewBlack');
    if (app.el?.boardStatusText) {
      app.el.boardStatusText.textContent = t('practiceRound', { side, round: this.item.moveNumber || 1 });
    }
    const mobileContext = document.getElementById('practice-context');
    const titleText = this.mode === 'bank' && this.queue.length === 1
      ? t('bankPracticeOne') : t('practiceProgress', { current: this.index + 1, total: this.queue.length });
    if (mobileContext) mobileContext.textContent = `${titleText} · ${app.el?.boardStatusText?.textContent || ''}`;
    this.panel = document.getElementById('practice-panel');
    this.panel.hidden = false; this.panel.replaceChildren();
    const title = document.createElement('h2'); title.textContent = titleText;
    this.panel.append(title);
    this.leadIn = this.mode === 'bank' ? app.mistakeBank?.practiceLeadIn?.(this.item) : null;

    const trig = this.triggerMoveForItem();
    if (trig?.san) {
      const trigNote = document.createElement('p');
      trigNote.className = 'practice-trigger-note';
      trigNote.textContent = t('practiceTriggerMove', { san: trig.san });
      this.panel.append(trigNote);
    }

    this.message = document.createElement('p'); this.message.setAttribute('role', 'status'); this.message.textContent = t('retryPrompt');
    this.trapEvidence = document.createElement('p'); this.trapEvidence.className = 'practice-trap-evidence';
    this.scheduleNote = document.createElement('p'); this.scheduleNote.className = 'practice-schedule'; this.scheduleNote.setAttribute('role', 'status');
    this.stepperBox = document.createElement('div'); this.stepperBox.className = 'practice-stepper'; this.stepperBox.hidden = true;
    this.branchNote = document.createElement('p'); this.branchNote.className = 'practice-branch-note'; this.branchNote.hidden = true;
    this.comparison = document.createElement('div'); this.comparison.className = 'practice-comparison';
    const controls = document.createElement('div'); controls.className = 'practice-controls';
    this.controls = {};
    for (const [key, label, action] of [
      ['next', this.index + 1 === this.queue.length ? 'practiceFinish' : 'practiceNext', () => this.next()],
      ['retry', 'practiceRetry', () => this.retry()], ['hint', 'practiceHint', () => this.hint()],
      ['reveal', 'practiceReveal', () => this.reveal()],
      ['analyze', 'practiceDualEngine', () => this.openDualEngineAnalysis()],
      ['share', 'shareCardBtn', () => this.openShareCard()],
      ['skip', 'practiceSkip', () => this.next(true)], ['exit', this.mode === 'bank' ? 'bankBackToBank' : 'practiceBack', () => this.returnToWorkbench()]
    ]) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn-header'; button.textContent = t(label);
      button.onclick = action; controls.append(button); this.controls[key] = button;
    }
    this.controls.next.classList.add('btn-primary');
    if (this.mode === 'bank') {
      const shortcut = document.createElement('kbd');
      shortcut.textContent = 'Enter';
      shortcut.setAttribute('aria-hidden', 'true');
      this.controls.next.append(shortcut);
    }
    if (this.leadIn) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'btn-header';
      button.textContent = t(this.leadIn.steps.length === 2 ? 'bankLeadInTwo' : 'bankLeadInOne');
      button.onclick = () => this.playLeadIn();
      this.controls.context = button;
      this.panel.append(button);
    }
    this.panel.append(this.message, this.trapEvidence, this.comparison, this.stepperBox, this.branchNote, this.scheduleNote, controls);
    this.syncControls();
    this.renderStepper();
    title.tabIndex = -1; title.focus({ preventScroll: true });
    if (this.mode === 'bank' && globalThis.matchMedia?.('(max-width:720px)')?.matches) {
      app.el?.boardContainer?.closest('.board-column')?.scrollIntoView({ block: 'start' });
    } else if (mobileContext?.getClientRects().length) {
      mobileContext.scrollIntoView({ block: 'start' });
    } else {
      this.panel.scrollIntoView({ block: 'nearest' });
    }
  }

  canAdvance() {
    if (this.mode === 'bank' && this.answering) return false;
    const key = this.itemKey(this.item);
    return this.revealed || this.verdict === 'retryGood' || ['independent', 'hinted', 'revealed'].includes(this.results?.get(key)?.status);
  }

  syncControls() {
    if (!this.controls) return;
    const ready = this.canAdvance();
    const postAnswer = this.canExploreAfterAnswer();
    this.controls.next.hidden = !ready;
    this.controls.retry.hidden = !(postAnswer && (this.hasAttempt || this.revealed));
    this.controls.hint.hidden = this.hasAttempt || ready;
    this.controls.reveal.hidden = ready;
    this.controls.analyze.hidden = !postAnswer;
    this.controls.share.hidden = !postAnswer || !this.app.shareCard;
    this.controls.skip.hidden = ready;
    if (this.controls.context) this.controls.context.hidden = !this.answering;
    for (const [key, button] of Object.entries(this.controls)) {
      button.disabled = ((this.busy || !!this.leadInTimer) && key !== 'exit') || (key === 'next' && !ready);
    }
    if (this.app.el?.boardContainer) this.app.el.boardContainer.inert = this.busy || !!this.leadInTimer;
  }

  stopVariationTimer() {
    clearInterval(this.variationTimer);
    this.variationTimer = null;
  }

  stopLeadIn() {
    clearInterval(this.leadInTimer);
    this.leadInTimer = null;
  }

  playLeadIn() {
    if (!this.active || !this.answering || this.busy || !this.allowed() || this.epoch !== this.app.gameEpoch ||
        this.leadInTimer || !this.leadIn?.steps.length) return;
    const { fen, steps } = this.leadIn;
    const generation = this.generation;
    this.app.boardUI.setPosition(fen);
    let index = 0;
    this.leadInTimer = setInterval(() => {
      if (!this.active || this.generation !== generation || !this.allowed() || this.epoch !== this.app.gameEpoch) {
        this.stop();
        return;
      }
      const step = steps[index++];
      this.app.boardUI.setPosition(step.fen, { from: step.from, to: step.to });
      if (index === steps.length) {
        this.stopLeadIn();
        this.syncControls();
      }
    }, 380);
    this.syncControls();
  }

  loadVariation({ baseFen, baseMove = null, pv = [], label = '', limit = 4, color = null } = {}) {
    this.stopVariationTimer();
    this.branchMoves = [];
    this.branchCursor = 0;
    this.variationBaseFen = baseFen || this.item.fenBefore;
    this.variationBaseMove = baseMove;
    this.variationSteps = pv.length ? buildReplaySteps(this.variationBaseFen, pv, limit) : [];
    this.variationCursor = 0;
    this.variationLabel = label;
    this.variationColor = color;
    if (color) this.showVariationArrow();
    this.renderStepper();
  }

  renderStepper() {
    if (!this.stepperBox) return;
    this.stepperBox.replaceChildren();
    if (this.branchNote) {
      const inBranch = this.branchMoves.length > 0;
      this.branchNote.hidden = !inBranch;
      if (inBranch) this.branchNote.textContent = t('practiceBranchNote');
    }
    const inBranch = this.branchMoves.length > 0;
    const steps = inBranch ? this.branchMoves : this.variationSteps;
    const cursor = inBranch ? this.branchCursor : this.variationCursor;
    if (!steps.length) {
      this.stepperBox.hidden = true;
      return;
    }
    this.stepperBox.hidden = false;

    const status = document.createElement('span');
    status.className = 'practice-stepper-label';
    if (cursor > 0 && steps[cursor - 1]) {
      const step = steps[cursor - 1];
      status.textContent = t('practiceVariationStep', {
        label: inBranch ? t('chartBranch') : this.variationLabel,
        current: cursor,
        total: steps.length,
        san: step.san
      });
    } else {
      status.textContent = t('practiceVariationReady', {
        label: inBranch ? t('chartBranch') : this.variationLabel,
        line: steps.map(s => s.san).join(' ')
      });
    }

    const btns = document.createElement('div');
    btns.className = 'practice-stepper-btns';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button'; prevBtn.className = 'btn-header'; prevBtn.textContent = '◀';
    prevBtn.setAttribute('aria-label', t('btnPrev'));
    prevBtn.disabled = cursor <= 0 && !inBranch;
    prevBtn.onclick = () => this.stepVariation(-1);

    const playBtn = document.createElement('button');
    playBtn.type = 'button'; playBtn.className = 'btn-header';
    playBtn.textContent = this.variationTimer ? '⏸' : '▶';
    playBtn.setAttribute('aria-label', t('btnPlay'));
    playBtn.hidden = inBranch;
    playBtn.onclick = () => this.toggleVariationPlay();

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button'; nextBtn.className = 'btn-header'; nextBtn.textContent = '▶|';
    nextBtn.setAttribute('aria-label', t('btnNext'));
    nextBtn.disabled = cursor >= steps.length;
    nextBtn.onclick = () => this.stepVariation(1);

    btns.append(prevBtn, playBtn, nextBtn);
    this.stepperBox.append(status, btns);
  }

  stepVariation(delta) {
    if (!this.active || this.busy || !this.canExploreAfterAnswer()) return;
    this.stopVariationTimer();
    if (this.branchMoves.length > 0) {
      const next = Math.max(0, Math.min(this.branchMoves.length, this.branchCursor + delta));
      this.branchCursor = next;
      if (next === 0) {
        this.branchMoves = [];
        this.syncBoardToVariation();
      } else {
        const step = this.branchMoves[next - 1];
        this.app.boardUI?.setPosition?.(step.fen, { from: step.from, to: step.to });
        if (delta > 0) soundEffects?.playSoundForMove?.(step.san);
      }
      this.renderStepper();
      return;
    }
    if (!this.variationSteps.length) return;
    const next = Math.max(0, Math.min(this.variationSteps.length, this.variationCursor + delta));
    if (next === this.variationCursor) return;
    this.variationCursor = next;
    this.syncBoardToVariation({ sound: delta > 0 });
    this.renderStepper();
  }

  showVariationArrow() {
    const steps = this.variationSteps;
    const step = steps[this.variationCursor] || steps.at(-1);
    if (this.variationColor && step) {
      this.app.boardUI?.setArrows?.([{ from: step.from, to: step.to, color: this.variationColor }]);
    }
  }

  syncBoardToVariation({ sound = false } = {}) {
    if (this.variationCursor === 0) {
      this.app.boardUI?.setPosition?.(this.variationBaseFen, this.variationBaseMove);
      this.showVariationArrow();
      return;
    }
    const step = this.variationSteps[this.variationCursor - 1];
    if (step) {
      this.app.boardUI?.setPosition?.(step.fen, { from: step.from, to: step.to });
      if (sound) soundEffects?.playSoundForMove?.(step.san);
      this.showVariationArrow();
    }
  }

  toggleVariationPlay({ sound = true } = {}) {
    if (!this.active || this.busy || !this.variationSteps.length || this.branchMoves.length > 0) return;
    if (this.variationTimer) {
      this.stopVariationTimer();
      this.renderStepper();
      return;
    }
    if (this.variationCursor >= this.variationSteps.length) {
      this.variationCursor = 0;
      this.syncBoardToVariation();
    }
    this.variationTimer = setInterval(() => {
      if (!this.active || this.busy || !this.allowed() || this.epoch !== this.app.gameEpoch ||
          this.variationCursor >= this.variationSteps.length) {
        this.stopVariationTimer();
        this.renderStepper();
        return;
      }
      this.variationCursor++;
      this.syncBoardToVariation({ sound });
      this.renderStepper();
    }, 750);
    this.renderStepper();
  }

  handleBoardMove(move, fenAfter) {
    if (!this.active || !this.allowed() || this.epoch !== this.app.gameEpoch) { this.stop(); return; }
    if (this.leadInTimer) return;
    if (this.busy) {
      if (this.submittedFen) this.app.boardUI?.setPosition?.(this.submittedFen);
      return;
    }
    if (this.canExploreAfterAnswer()) {
      this.stopVariationTimer();
      this.app.boardUI?.clearArrows?.();
      this.branchMoves = [
        ...this.branchMoves.slice(0, this.branchCursor),
        { uci: move.uci, san: move.san, from: move.fromSq, to: move.toSq, fen: fenAfter }
      ];
      this.branchCursor = this.branchMoves.length;
      this.renderStepper();
      return;
    }
    return this.submit(move, fenAfter);
  }

  openDualEngineAnalysis() {
    if (!this.active || !this.item?.fenBefore) return;
    this.app.enterTemporaryPositionAnalysis?.(this.item, { returnTo: 'practice' });
  }

  openShareCard() {
    if (!this.item || !this.app.shareCard) return;
    const item = this.item;
    const payload = {
      ...item,
      san: item.san || item.playedSan,
      bestSan: item.verifiedBestSan || item.bestSan,
      bestUci: item.verifiedBestUci || item.bestUci,
      humanRawProbability: Number.isFinite(item.humanRawProbability) ? item.humanRawProbability : item.humanProb,
      verifiedExpectedScoreLoss: Number.isFinite(item.verifiedExpectedScoreLoss) ? item.verifiedExpectedScoreLoss : item.eslLoss
    };
    this.app.shareCard.open(payload, { elo: item.elo || this.app.currentElo });
  }

  suspendForTempAnalysis() {
    if (!this.active) return;
    this.stopVariationTimer();
    this.stopLeadIn();
    this.active = false;
    this.suspended = true;
    document.body.classList.remove('practice-active');
    if (this.panel) this.panel.hidden = true;
  }

  resumeFromTempAnalysis(orientation) {
    if (!this.suspended || !this.item) return;
    this.suspended = false;
    this.active = true;
    document.body.classList.add('practice-active');
    if (orientation) this.app.boardUI?.setOrientation?.(orientation);
    if (this.panel) this.panel.hidden = false;
    this.updateHeader();
    if (this.branchMoves.length > 0 && this.branchCursor > 0) {
      const step = this.branchMoves[this.branchCursor - 1];
      this.app.boardUI?.setPosition?.(step.fen, { from: step.from, to: step.to });
    } else if (this.variationSteps.length > 0) {
      this.syncBoardToVariation();
    } else if (this.hasAttempt && this.submittedFen) {
      this.app.boardUI?.setPosition?.(this.submittedFen, this.submittedMove ? { from: this.submittedMove.fromSq, to: this.submittedMove.toSq } : null);
    } else {
      this.app.boardUI?.setPosition?.(this.item.fenBefore, this.triggerLastMove());
    }
    this.syncControls();
    this.renderStepper();
    this.panel?.querySelector('h2')?.focus({ preventScroll: true });
  }

  retry() {
    this.stopVariationTimer();
    this.branchMoves = [];
    this.branchCursor = 0;
    this.variationSteps = [];
    this.variationCursor = 0;
    this.variationColor = null;
    this.app.boardUI?.clearArrows?.();
    if (this.trapEvidence) {
      this.trapEvidence.textContent = '';
      this.trapEvidence.classList.remove('is-repeat');
    }
    this.answering = true;
    this.hasAttempt = false;
    this.verdict = null;
    this.submittedMove = null;
    this.submittedFen = null;
    this.app.boardUI.setPosition(this.item.fenBefore, this.triggerLastMove());
    this.message.textContent = t('retryPrompt');
    this.comparison.replaceChildren();
    this.syncControls();
    this.renderStepper();
  }

  showTrapEvidence() {
    const { humanProb, elo, eslLoss } = this.item;
    const info = [];
    if (Number.isFinite(humanProb) && humanProb >= 0 && humanProb <= 1 && Number.isFinite(elo)) {
      info.push(t('bankTrapMaia', { elo, prob: Math.round(humanProb * 100) }));
    }
    if (Number.isFinite(eslLoss)) info.push(t('bankTrapLossOnly', { loss: Number(eslLoss.toFixed(1)) }));
    if (this.verdict === 'retryGood' && !this.revealed && (this.item.playedUci || this.item.uci) &&
        this.submittedMove?.uci !== (this.item.playedUci || this.item.uci)) info.unshift(t('bankAvoidedTrap'));
    this.trapEvidence.textContent = info.join(' · ');
  }

  feedback(best, move, played) {
    if (!this.comparison) return;
    const rows = [];
    const showComparison = this.revealed || this.verdict === 'retryGood';
    if (this.mode === 'bank' && showComparison) this.showTrapEvidence();
    this.comparison.classList.toggle('practice-trap-comparison', this.mode === 'bank' && showComparison);
    const before = this.item.fenBefore;
    if (move?.san) rows.push(['practiceYourMove', move.san]);
    const playedSan = this.item.san || this.item.playedSan;
    if (showComparison && playedSan) rows.push(['practicePlayedMove', playedSan]);
    if (showComparison && best?.bestMove?.san) {
      const pv = best.pv?.[0] === best.bestMove.uci ? best.pv : [best.bestMove.uci];
      const line = this.formatLine(before, pv);
      rows.push([this.mode === 'bank' ? 'bankStockfishLine' : 'practiceBestLine', line || best.bestMove.san]);
    }
    if (showComparison && this.mode !== 'bank' && this.item.maiaTopSan && this.item.divergenceStatus === 'confirmed') {
      rows.push(['practiceMaiaMove', this.item.maiaTopSan]);
    }
    const reply = this.mode === 'bank' ? this.variationSteps.map(step => step.uci) : played?.pv;
    if (this.verdict === 'retryAgain' && reply?.length) {
      const line = this.formatLine(this.submittedFen, reply);
      if (line) rows.push(['practiceReply', line]);
    }
    this.comparison.replaceChildren();
    for (const [label, value] of rows) {
      const row = document.createElement('p');
      const name = document.createElement('span');
      name.textContent = t(label);
      const content = document.createElement('strong');
      content.textContent = value;
      row.append(name, content);
      this.comparison.append(row);
    }
  }

  formatLine(fen, pv) {
    return legalVariation(fen, pv, 3).map(move => move.label).join(' ');
  }

  record(status) {
    const key = this.itemKey(this.item);
    const achieved = this.results?.get(key)?.status;
    if (['independent', 'hinted'].includes(achieved)) status = achieved;
    const record = { status, attempts: this.attempts || 0 };
    this.results?.set(key, record);
    if (this.mode !== 'bank') this.app.practiceResults.set(this.item.ply, record);
    if (this.mode === 'bank' && achieved === 'independent' && status === 'independent') return;
    const results = this.results;
    const canShow = () => this.active && this.results === results && this.itemKey(this.item) === key && this.scheduleNote?.isConnected;
    Promise.resolve(this.onItemResult?.(this.item, status, record)).then(change => {
      if (!change?.after || !canShow() || !['independent', 'hinted', 'revealed', 'attempted'].includes(status)) return;
      const time = Number(change.after.nextReviewAt);
      if (!Number.isFinite(time) || !Number.isFinite(new Date(time).getTime())) return;
      const next = new Intl.DateTimeFormat(getLang(), { dateStyle: 'medium' }).format(time);
      const before = (change.before?.stage ?? 0) + 1;
      const after = (change.after.stage ?? 0) + 1;
      this.scheduleNote.textContent = t(after > before ? 'bankStageAdvanced' : 'bankNextReview', { from: before, to: after, next });
    }).catch(() => {
      if (canShow()) this.scheduleNote.textContent = t('checkupTrapSaveError');
    });
  }

  referenceReady(best) { return Number.isFinite(best?.scoreCp) && !best.isBound && (best.terminal || best.depth >= 12); }

  async reference(current) {
    if (this.referenceResult) return this.referenceResult;
    const best = await this.app.stockfish.evaluate(this.item.fenBefore, 14, 6000, 1);
    if (current() && this.referenceReady(best)) this.referenceResult = best;
    return best;
  }

  hint() { return this.assist(false); }
  reveal() { return this.assist(true); }

  async assist(reveal) {
    if (!this.active || this.busy || this.leadInTimer || !this.allowed() || this.epoch !== this.app.gameEpoch) return;
    const generation = ++this.generation;
    const current = () => this.active && generation === this.generation && this.epoch === this.app.gameEpoch && this.allowed();
    this.busy = true; this.message.textContent = t('retryChecking'); this.syncControls();
    try {
      const best = await this.reference(current);
      if (!current()) return;
      const uci = best?.bestMove?.uci, san = best?.bestMove?.san || uci;
      if (!this.referenceReady(best) || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci || '')) { this.message.textContent = t('practiceNoHint'); return; }
      if (reveal) {
        this.revealed = true; this.answering = false; this.record('revealed');
        this.message.textContent = t('practiceAnswer', { move: san });
        this.feedback(best, this.submittedMove);
        const pv = best.pv?.[0] === best.bestMove.uci ? best.pv : [best.bestMove.uci];
        this.loadVariation({
          baseFen: this.item.fenBefore,
          baseMove: this.triggerLastMove(),
          pv,
          label: t('practiceVariationBest')
        });
        this.syncBoardToVariation();
      } else {
        this.hinted = true; this.record(this.revealed ? 'revealed' : 'hint_used');
        this.message.textContent = t('practiceHintFrom', { square: uci.slice(0, 2) });
      }
    } catch { if (current()) this.message.textContent = t('practiceNoHint'); }
    finally { if (generation === this.generation) { this.busy = false; this.syncControls(); } }
  }

  next(skip = false) {
    if (!this.active || this.busy || this.leadInTimer) return;
    if (!this.allowed() || this.epoch !== this.app.gameEpoch) { this.stop(); return; }
    if (!skip && !this.canAdvance()) return;
    const key = this.itemKey(this.item);
    if (skip && !this.results.has(key)) this.record('skipped');
    if (++this.index >= this.queue.length) this.finish(); else this.showItem();
  }

  finish() {
    if (!this.active || !this.allowed() || this.epoch !== this.app.gameEpoch) { this.stop(); return; }
    this.stopVariationTimer();
    const results = this.results, queue = this.queue, mode = this.mode;
    this.generation++;
    this.active = false;
    this.finished = true;
    if (this.app.el?.boardContainer) this.app.el.boardContainer.inert = true;
    const mobileContext = document.getElementById('practice-context');
    if (mobileContext) mobileContext.textContent = t('practiceSummary');
    this.panel.hidden = false; this.panel.replaceChildren();
    const title = document.createElement('h2'); title.textContent = t('practiceSummary'); this.panel.append(title);
    const counts = Object.fromEntries(['independent', 'hinted', 'revealed'].map(status => [status, [...results.values()].filter(record => record.status === status).length]));
    counts.remaining = queue.length - counts.independent - counts.hinted - counts.revealed;
    const summary = document.createElement('p'); summary.setAttribute('role', 'status'); summary.textContent = t('practiceSummaryCounts', counts); this.panel.append(summary);
    const note = document.createElement('p'); note.className = 'review-count-note'; note.textContent = t(mode === 'bank' ? 'bankPracticeSavedNote' : 'practiceSessionNote'); this.panel.append(note);
    const list = document.createElement('ul'); list.className = 'practice-summary-list';
    for (const move of queue) {
      const key = mode === 'bank' ? (move.id || move.fenBefore) : move.ply;
      const status = results.get(key)?.status || 'skipped';
      const entry = document.createElement('li');
      const jump = document.createElement('button'); jump.type = 'button'; jump.className = 'btn-header';
      jump.textContent = mode === 'bank'
        ? `${move.moveNumber || 1}${move.turn === 'w' ? '. ' : '… '}${move.playedSan || move.san || ''}`.trim()
        : t('reviewInspectRound', { round: move.moveNumber });
      jump.setAttribute('aria-label', `${jump.textContent} · ${t(move.turn === 'w' ? 'reviewWhite' : 'reviewBlack')}`);
      jump.onclick = () => this.returnToWorkbench(move);
      entry.append(jump, document.createTextNode(t(`practiceStatus_${status}`)));
      list.append(entry);
    }
    this.panel.append(list);
    const back = document.createElement('button'); back.type = 'button'; back.className = 'btn-header btn-primary'; back.textContent = t(mode === 'bank' ? 'bankBackToBank' : 'practiceBack');
    const actions = document.createElement('div'); actions.className = 'practice-controls';
    back.onclick = () => this.returnToWorkbench(); actions.append(back);
    const bankReport = this.bankReport;
    const origin = this.origin;
    if (bankReport) {
      const report = document.createElement('button');
      report.type = 'button'; report.className = 'btn-header'; report.textContent = t('checkupReplayBack');
      report.onclick = () => {
        if (!this.finished || this.bankReport !== bankReport || !this.allowed() || this.epoch !== this.app.gameEpoch) return;
        this.stop();
        this.app.restorePracticeOrigin?.(origin);
        void bankReport.onReturn();
      };
      actions.append(report);
    }
    this.panel.append(actions);
    back.focus({ preventScroll: true });
  }

  returnToWorkbench(move) {
    const origin = this.origin;
    const mode = this.mode;
    const bankReport = this.bankReport;
    this.stop();
    if (mode === 'bank') {
      if (move?.fenBefore) {
        this.app.enterTemporaryPositionAnalysis?.(move, { returnTo: 'bank', bankReport });
      } else {
        this.app.restorePracticeOrigin?.(origin);
        this.app.mistakeBank?.open?.({ report: bankReport });
      }
      return;
    }
    this.app.restorePracticeOrigin?.(origin, move);
  }

  stop() {
    if (!this.inProgress) return;
    this.stopVariationTimer();
    this.stopLeadIn();
    if (this.mode === 'bank') {
      this.app.setBankStudyContext?.(null);
      this.app.boardUI?.clearArrows?.();
    }
    this.generation++;
    this.active = this.finished = this.suspended = false;
    if (this.busy) this.app.stockfish?.stop?.();
    this.busy = false;
    document.body.classList.remove('practice-active');
    if (this.app.el?.boardContainer) this.app.el.boardContainer.inert = false;
    this.origin = null;
    this.mode = 'game';
    this.bankReport = null;
    this.onItemResult = null;
    if (this.panel) this.panel.hidden = true;
    if (this.app.reviewResult) this.app.renderBlunderCards?.();
  }

  async submit(move, fenAfter) {
    const app = this.app;
    if (this.leadInTimer) return;
    if (this.busy) { app.boardUI.setPosition(this.submittedFen); return; }
    if (!this.active || !this.allowed() || this.epoch !== app.gameEpoch) { this.stop(); return; }
    this.stopVariationTimer();
    this.branchMoves = [];
    this.branchCursor = 0;
    const generation = ++this.generation;
    this.busy = true; this.answering = false; this.hasAttempt = true; this.submittedFen = fenAfter; this.submittedMove = move;
    this.attempts = (this.attempts || 0) + 1;
    const isBank = this.mode === 'bank';
    const sameTrap = isBank && this.item.divergenceStatus === 'confirmed' && move.uci === (this.item.playedUci || this.item.uci);
    this.message.textContent = t(sameTrap ? 'bankRepeatedTrap' : 'retryChecking');
    if (sameTrap) {
      this.trapEvidence.classList.add('is-repeat');
      this.showTrapEvidence();
    }
    this.syncControls();
    let playReply = false;
    const current = () => this.active && generation === this.generation && this.epoch === app.gameEpoch && this.allowed();
    try {
      const best = await this.reference(current);
      if (!current()) return;
      if (!this.referenceReady(best)) {
        this.verdict = 'retryUncertain'; this.record('uncertain'); this.message.textContent = t('retryUncertain');
        return;
      }
      const played = await app.stockfish.evaluate(fenAfter, 13, 6000, 1);
      if (!current()) return;
      this.verdict = played?.isBound ? 'retryUncertain' : retryVerdict(best, played);
      this.message.textContent = t(this.verdict === 'retryAgain' && sameTrap ? 'bankRepeatedTrap' : this.verdict);
      this.record(this.revealed ? 'revealed' : this.verdict === 'retryGood' ? this.hinted ? 'hinted' : 'independent' : this.verdict === 'retryUncertain' ? 'uncertain' : 'attempted');
      if (this.verdict === 'retryGood' && best?.bestMove?.uci) {
        const pv = best.pv?.[0] === best.bestMove.uci ? best.pv : [best.bestMove.uci];
        this.loadVariation({
          baseFen: this.item.fenBefore,
          baseMove: this.triggerLastMove(),
          pv,
          color: isBank ? 'green' : null,
          label: t('practiceVariationBest')
        });
        if (isBank) this.syncBoardToVariation();
      } else if (this.verdict === 'retryAgain') {
        const archived = this.item.verifiedPlayedPv || this.item.playedPv;
        const verifiedReply = sameTrap && archived?.[0] === move.uci ? archived.slice(1) : [];
        const pv = verifiedReply.length ? verifiedReply : played?.pv || [];
        this.loadVariation({
          baseFen: this.submittedFen,
          baseMove: move ? { from: move.fromSq, to: move.toSq } : null,
          pv,
          color: isBank ? 'red' : null,
          limit: isBank ? 3 : 4,
          label: t('practiceVariationReply')
        });
        playReply = sameTrap && this.variationSteps.length > 0;
        if (isBank) this.syncBoardToVariation();
      } else {
        this.loadVariation({ baseFen: this.submittedFen, pv: [] });
      }
      this.feedback(best, move, played);
    } catch {
      if (current()) { this.verdict = 'retryUncertain'; this.record('uncertain'); this.message.textContent = t('retryUncertain'); }
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.syncControls();
        if (playReply && current() && !document.hidden &&
            !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
          this.toggleVariationPlay({ sound: false });
        }
      }
    }
  }
}
