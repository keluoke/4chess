import { FairPlayGuard } from '../content/fair-play-guard.js?v=20261025-v115';
import { ChessBoard } from '../engine/chess-core.js?v=20261025-v115';
import { GameAnalyzer } from '../engine/game-analyzer.js?v=20261204-perf-r3';
import { MaiaEngine } from '../engine/maia-engine.js?v=20261204-perf-r3';
import { StockfishInBrowser, StockfishPool } from '../engine/stockfish-inbrowser.js?v=20261204-perf-r3';
import { readPgnTags } from '../engine/chess-notation.js?v=20261120-import';
import { expectedScore, isLessLikelyChoice, positiveIntuition } from '../engine/review-policy.js?v=20261130-ux-brilliant';
import { buildTrapRecord, normalizeAlias } from './study-store.js?v=20261124-checkup-cards-r2';
import { MAX_LOCAL_GAMES, checkupReplayUrl, checkupSourceType, parsePgnMeta } from './checkup-archives.js?v=20261130-ux-r2';
import { FEATURED_TRAPS, checkupClockSample, summarizeCheckupGames } from './checkup-insights.js?v=20261130-ux-r2';

import { CHECKUP_ELOS, checkupFitBands, LOG_PROB_FLOOR, planCheckupSamples } from './checkup-fit.js?v=20261124-checkup-cards-r2';

const VERIFY_ROOT_MIN_DEPTH = 14;
const VERIFY_AFTER_MIN_DEPTH = 13;
const closestScreenBand = elo => CHECKUP_ELOS.reduce((best, rating) =>
  Math.abs(rating - elo) < Math.abs(best - elo) ? rating : best);

function isReliableVerificationRoot(res) {
  return !!(
    res?.bestMove?.uci &&
    Number.isFinite(res.scoreCp) &&
    (res.terminal || res.depth >= VERIFY_ROOT_MIN_DEPTH) &&
    !res.isBound &&
    res.pv?.[0] === res.bestMove.uci
  );
}

function isReliableVerificationReply(res) {
  return !!(
    res &&
    Number.isFinite(res.scoreCp) &&
    !res.isBound &&
    (res.terminal || res.depth >= VERIFY_AFTER_MIN_DEPTH)
  );
}

async function verifyCheckupHighlight(stockfish, move, fenBefore, maiaTop, probability, maiaProbability, cancelled) {
  const root = await stockfish.evaluate(fenBefore, 14, 6000, 2);
  if (cancelled() || !isReliableVerificationRoot(root) || root.bestMove.uci !== move.uci) return null;
  const board = new ChessBoard(fenBefore);
  const alternative = board.getLegalMoves().find(legal => legal.uci === maiaTop.uci);
  if (!alternative) return null;
  const alternativeSan = maiaTop.san || board.moveToSan(alternative);
  board.makeMove(alternative);
  const reply = await stockfish.evaluate(board.getFen(), 14, 6000, 1);
  if (cancelled() || !isReliableVerificationReply(reply)) return null;
  const advantage = (expectedScore(root.scoreCp) - expectedScore(-reply.scoreCp)) * 100;
  const kind = positiveIntuition({
    lossCp: 0, stableBest: true, probability, maiaProbability,
    maiaAdvantageCp: root.scoreCp + reply.scoreCp,
    maiaESL: advantage
  });
  if (!kind) return null;
  const { ply, moveNumber, turn, san, uci } = move;
  return {
    ply, moveNumber, turn, san, uci, fenBefore, kind: kind === 'beyond_intuition' ? 'beyond' : 'precise',
    evidence: { probability, maiaProbability, alternative: alternativeSan, advantage }
  };
}

async function initializeCheckupEngine(engine, signal) {
  if (!signal) return engine.initialize?.();
  if (signal.aborted) return;
  let abort;
  const cancelled = new Promise(resolve => { abort = () => resolve(); });
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([engine.initialize?.(), cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function* checkupDecisions(positions, userSide) {
  for (let mi = 0; mi < positions.length - 1; mi++) {
    const move = positions[mi + 1];
    if (move.turn !== userSide || move.ply <= 12) continue;
    const fenBefore = positions[mi].fen;
    if (new ChessBoard(fenBefore).getLegalMoves().length <= 1) continue;
    const historySlice = positions.slice(Math.max(0, mi - 7), mi).map(pos => pos.fen);
    yield { move, mi, fenBefore, historySlice };
  }
}

export function checkupEvidenceBase(stockfish, maia, fitMethod) {
  const version = fitMethod === 'fine' ? 'window-fine-v1' : 'window-v1';
  return `${version}|${stockfish?.engineKey || 'stockfish'}|${maia?.modelKey || 'maia'}`;
}

function checkupReplay(pgn, positions, result) {
  const tags = readPgnTags(pgn);
  const fen = positions[0].fen === ChessBoard.INITIAL_FEN ? '' : positions[0].fen;
  const fields = {
    White: tags.white, Black: tags.black, WhiteElo: tags.whiteelo, BlackElo: tags.blackelo,
    Date: tags.date, Result: result, Termination: tags.termination,
    SetUp: fen ? '1' : '', FEN: fen
  };
  const header = Object.entries(fields).filter(([, value]) => value)
    .map(([key, value]) => `[${key} ${JSON.stringify(value)}]`).join('\n');
  const moves = positions.slice(1).map(({ san, turn, moveNumber }, index) =>
    (turn === 'w' ? `${moveNumber}. ` : index === 0 ? `${moveNumber}... ` : '') + san);
  return `${header}\n\n${moves.join(' ')} ${result}`;
}

function classifyCheckupTrap(trap, move, bestCp, playedCp) {
  const topics = [];
  if (trap.humanProb >= 0.40) topics.push('tempting');
  const reply = trap.playedPv[1];
  if (trap.playedSan.includes('x') && reply?.slice(2, 4) === move.to &&
    new ChessBoard(move.fen).getLegalMoves().some(candidate => candidate.uci === reply && candidate.captured)) {
    topics.push('recapture');
  }
  if (trap.phase === 'endgame' && bestCp >= 200 && playedCp < 100) topics.push('endgameAdvantage');
  return topics;
}

function playedProbability(prediction, uci) {
  const candidate = prediction?.moves?.find(move => move.uci === uci);
  return candidate ? (candidate.rawProb ?? (candidate.prob / 100)) : 0;
}

export async function runIntuitionCheckup({
  games = [],
  targetPlayer = '',
  profileId = 'default',
  sourceLabel = 'local-pgn-batch',
  elo,
  reusedScreen,
  fitMethod = 'standard',
  defaultElo = 1900,
  stockfish,
  maiaEngine,
  onProgress = () => {},
  isCancelled = () => false,
  signal,
  now = Date.now()
} = {}) {
  const fitBands = checkupFitBands(fitMethod);
  const targetKey = normalizeAlias(targetPlayer);
  if (!targetKey) throw new Error('Target player name is required');
  if (!stockfish || !maiaEngine) throw new Error('Engines are required');
  const cancelled = () => signal?.aborted || isCancelled();
  const manual = Number.isFinite(elo) && elo > 0;
  if (!manual) elo = reusedScreen?.elo ?? defaultElo;
  let screenEloSource = manual ? 'manual' : reusedScreen ? 'rolling' : 'default';

  const emptyResult = (partial = true) => ({
    id: `checkup_${now}_${Math.random().toString(36).slice(2, 7)}`,
    profileId,
    sourceLabel,
    playerName: targetPlayer.trim(),
    gameCount: 0,
    analyzedGameIds: [],
    games: [],
    analyzedMoves: 0,
    fitGameCount: 0,
    eloSampleCount: 0,
    eloFit: Object.fromEntries(fitBands.map(r => [r, 0])),
    fitMethod,
    closestElo: null,
    screenElo: elo,
    screenEloSource,
    phaseTraps: { opening: 0, middlegame: 0, endgame: 0 },
    traps: [],
    topTrapIds: [],
    topTraps: [],
    partial,
    createdAt: now
  });

  const batch = games.slice(0, MAX_LOCAL_GAMES)
    .map(entry => {
      const conclusion = FairPlayGuard.verifyConcludedGame(entry.pgn);
      if (!conclusion.ok) return null;
      const meta = { ...(entry.meta || parsePgnMeta(entry.pgn)), result: conclusion.result };
      const wKey = normalizeAlias(meta.white);
      const bKey = normalizeAlias(meta.black);
      const userSide = wKey === targetKey ? 'w' : bKey === targetKey ? 'b' : null;
      if (!userSide) return null;
      const parsedMoves = GameAnalyzer.parsePgn(entry.pgn || '', { clocks: true });
      if (!parsedMoves?.length) return null;
      const positions = GameAnalyzer.buildPositionChain(parsedMoves);
      if (!positions || positions.length <= 1 || positions.isPartial) return null;
      const rating = userSide === 'w' ? parsedMoves.whiteElo : parsedMoves.blackElo;
      const decisions = [...checkupDecisions(positions, userSide)];
      const clockSample = checkupClockSample(parsedMoves, userSide, entry.clocks, meta.initialSeconds);
      return { entry, meta, userSide, positions, decisions, clockSample, rating: /^\d{3,4}$/.test(rating) ? Number(rating) : 0 };
    })
    .filter(Boolean);
  if (!batch.length) return emptyResult(false);

  const ratings = batch.map(game => game.rating).filter(Boolean).sort((a, b) => a - b);
  if (!manual && !reusedScreen && ratings.length) {
    const midpoint = Math.floor(ratings.length / 2);
    const median = (ratings[midpoint] + ratings[Math.floor((ratings.length - 1) / 2)]) / 2;
    elo = closestScreenBand(median);
    screenEloSource = 'pgn';
  }

  if (cancelled()) return emptyResult(true);
  const startupProgress = phase => onProgress({ phase, totalGames: batch.length, completedGames: 0 });
  startupProgress('stockfish');
  const stockfishReady = await initializeCheckupEngine(stockfish, signal);
  if (cancelled()) return emptyResult(true);
  if (stockfishReady === false) throw new Error(stockfish.lastError || 'Stockfish failed to start');
  startupProgress('maia');
  await initializeCheckupEngine(maiaEngine, signal);
  if (cancelled()) return emptyResult(true);

  const gameReports = [];
  const analyzedGameIds = new Set();
  let analyzedMoves = 0;
  let partial = false;
  let highlightAttempts = 0;
  let highlightCount = 0;

  const needsEarlyFit = !manual && !reusedScreen && !ratings.length;
  const fitPlan = planCheckupSamples(batch.map(game => game.decisions)).map(group => new Set(group));
  const prefit = new Map();
  const predict = (fen, rating, history) => maiaEngine.predict(fen, rating, null, cancelled, history);
  const fitScores = async ({ move, fenBefore, historySlice }, predictions) => {
    const values = [];
    for (const rating of fitBands) {
      if (!predictions.has(rating)) predictions.set(rating, await predict(fenBefore, rating, historySlice));
      if (cancelled()) return null;
      const prediction = predictions.get(rating);
      if (!prediction?.moves?.length) return null;
      values.push(Math.log(Math.max(playedProbability(prediction, move.uci), LOG_PROB_FLOOR)));
    }
    return values;
  };
  const closestRating = sums =>
    fitBands.reduce((best, rating) => sums[rating] > sums[best] ? rating : best);
  const addScores = (sums, values) => {
    fitBands.forEach((rating, index) => { sums[rating] += values[index]; });
  };

  const canBatchMaia = typeof maiaEngine.predictBatch === 'function' && maiaEngine.predict === MaiaEngine.prototype.predict;
  const batchPredictMap = async (reqs) => {
    const out = new Array(reqs.length);
    for (let s = 0; s < reqs.length; s += 16) {
      if (cancelled()) return null;
      const chunk = await maiaEngine.predictBatch(reqs.slice(s, s + 16), cancelled);
      if (!chunk || cancelled()) return null;
      for (let k = 0; k < chunk.length; k++) out[s + k] = chunk[k];
    }
    return out;
  };

  if (needsEarlyFit) {
    startupProgress('fitting');
    const sums = Object.fromEntries(fitBands.map(rating => [rating, 0]));
    let valid = 0;
    if (canBatchMaia) {
      const earlyDecisions = [];
      const reqs = [];
      for (const selection of fitPlan) {
        for (const decision of selection) {
          earlyDecisions.push(decision);
          for (const rating of fitBands) {
            reqs.push({ fen: decision.fenBefore, elo: rating, history: decision.historySlice });
          }
        }
      }
      const preds = reqs.length ? await batchPredictMap(reqs) : [];
      if (cancelled()) return emptyResult(true);
      let pIdx = 0;
      for (const decision of earlyDecisions) {
        const predictions = new Map();
        const values = [];
        let ok = true;
        for (const rating of fitBands) {
          const prediction = preds[pIdx++];
          predictions.set(rating, prediction);
          if (!prediction?.moves?.length) ok = false;
          else values.push(Math.log(Math.max(playedProbability(prediction, decision.move.uci), LOG_PROB_FLOOR)));
        }
        const scores = ok ? values : null;
        prefit.set(decision, { predictions, scores });
        if (scores) {
          addScores(sums, scores);
          valid++;
        }
      }
    } else {
      for (const selection of fitPlan) {
        for (const decision of selection) {
          if (cancelled()) return emptyResult(true);
          const predictions = new Map();
          const scores = await fitScores(decision, predictions);
          prefit.set(decision, { predictions, scores });
          if (scores) {
            addScores(sums, scores);
            valid++;
          }
        }
      }
    }
    if (cancelled()) return emptyResult(true);
    if (valid) {
      elo = closestScreenBand(closestRating(sums));
      screenEloSource = 'fit';
    }
  }

  const canParallelSf = stockfish instanceof StockfishInBrowser &&
    stockfish.variant === 'lite' &&
    stockfish.isReady &&
    stockfish.initialize === StockfishInBrowser.prototype.initialize &&
    stockfish.evaluate === StockfishInBrowser.prototype.evaluate &&
    typeof Worker === 'function';
  let sfPool = null;
  let sfWorkers = [stockfish];
  if (canParallelSf) {
    const cores = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 2) : 2;
    const poolSize = Math.min(4, Math.max(1, cores - 2));
    if (poolSize > 1) {
      sfPool = new StockfishPool({ variant: 'lite', maxWorkers: poolSize });
      sfWorkers = await sfPool.acquire(poolSize, stockfish);
      if (!sfWorkers.length) sfWorkers = [stockfish];
    }
  }

  try {
  for (let gi = 0; gi < batch.length; gi++) {
    if (cancelled()) { partial = true; break; }
    const { entry, meta, userSide, positions, decisions, rating, clockSample } = batch[gi];

    const reportProgress = (phase, decisions, checkedPlies = 0) => onProgress({
      phase, gameIndex: gi + 1, totalGames: batch.length, analyzedMoves: analyzedMoves + decisions,
      completedGames: gameReports.length, workDone: gi + checkedPlies / (positions.length - 1)
    });
    reportProgress('analyzing', 0);

    let gameMoves = 0;
    let screenedMoves = 0;
    const fitSamples = [];
    const gameTraps = [];
    const highlights = [];
    let gameCancelled = false;

    const maiaByDecision = new Map();
    const fitScoresByDecision = new Map();
    const sfScreenResults = new Array(decisions.length).fill(null);

    if (canBatchMaia && decisions.length) {
      const MICRO_BATCH = 8;
      const mainReqs = [];
      const mainTargets = [];
      const mainIndices = [];
      const sfQueue = [];
      let maiaDone = false;
      let sfWaiters = [];
      const notifySf = () => {
        const waiters = sfWaiters;
        sfWaiters = [];
        for (const w of waiters) w();
      };
      const waitSf = () => new Promise(resolve => sfWaiters.push(resolve));

      for (let di = 0; di < decisions.length; di++) {
        const decision = decisions[di];
        const pre = prefit.get(decision)?.predictions;
        if (pre?.has(elo)) {
          const pred = pre.get(elo);
          maiaByDecision.set(decision, pred);
          if (playedProbability(pred, decision.move.uci) >= 0.12) {
            sfQueue.push({ di, decision });
          }
        } else {
          mainTargets.push(decision);
          mainIndices.push(di);
          mainReqs.push({ fen: decision.fenBefore, elo, history: decision.historySlice });
        }
      }

      const maiaStreamTask = (async () => {
        try {
          for (let off = 0; off < mainReqs.length; off += MICRO_BATCH) {
            if (cancelled()) break;
            const sliceReqs = mainReqs.slice(off, off + MICRO_BATCH);
            const sliceRes = await batchPredictMap(sliceReqs);
            if (!sliceRes || cancelled()) break;
            for (let k = 0; k < sliceRes.length; k++) {
              const dec = mainTargets[off + k];
              const di = mainIndices[off + k];
              const pred = sliceRes[k];
              maiaByDecision.set(dec, pred);
              if (playedProbability(pred, dec.move.uci) >= 0.12) {
                sfQueue.push({ di, decision: dec });
              }
            }
            notifySf();
          }
        } finally {
          maiaDone = true;
          notifySf();
        }
      })();

      const sfStreamTask = (sfWorkers.length > 1 && decisions.length > 1)
        ? Promise.all(sfWorkers.map(async (worker) => {
          while (!cancelled()) {
            const job = sfQueue.shift();
            if (!job) {
              if (maiaDone) break;
              await waitSf();
              continue;
            }
            const { di, decision } = job;
            const sfBefore = await worker.evaluate(decision.fenBefore, 10, 4000, 2);
            if (cancelled()) break;
            let sfAfter = null, verifyRoot = null, verifyAfter = null;
            if (sfBefore?.bestMove && sfBefore.bestMove.uci !== decision.move.uci) {
              sfAfter = await worker.evaluate(decision.move.fen, 10, 4000, 1);
              if (cancelled()) break;
              if (sfAfter && Number.isFinite(sfAfter.scoreCp)) {
                const screenEsl = Math.max(0, expectedScore(sfBefore.scoreCp) - expectedScore(-sfAfter.scoreCp)) * 100;
                if (screenEsl >= 6) {
                  verifyRoot = await worker.evaluate(decision.fenBefore, 14, 6000, 2);
                  if (cancelled()) break;
                  if (isReliableVerificationRoot(verifyRoot) && verifyRoot.bestMove.uci !== decision.move.uci) {
                    verifyAfter = await worker.evaluate(decision.move.fen, 14, 6000, 1);
                  }
                }
              }
            }
            sfScreenResults[di] = { sfBefore, sfAfter, verifyRoot, verifyAfter };
          }
        }))
        : Promise.resolve();

      await Promise.all([maiaStreamTask, sfStreamTask]);
      if (cancelled()) { partial = true; break; }

      if (!needsEarlyFit && fitPlan[gi].size) {
        const fitReqs = [];
        const fitPairs = [];
        for (const decision of fitPlan[gi]) {
          for (const band of fitBands) {
            if (band !== elo) {
              fitPairs.push([decision, band]);
              fitReqs.push({ fen: decision.fenBefore, elo: band, history: decision.historySlice });
            }
          }
        }
        const fitRes = fitReqs.length ? await batchPredictMap(fitReqs) : [];
        if (cancelled()) { partial = true; break; }
        const predMaps = new Map();
        for (const decision of fitPlan[gi]) {
          predMaps.set(decision, new Map([[elo, maiaByDecision.get(decision)]]));
        }
        for (let k = 0; k < fitPairs.length; k++) {
          const [dec, band] = fitPairs[k];
          predMaps.get(dec).set(band, fitRes[k]);
        }
        for (const decision of fitPlan[gi]) {
          const pMap = predMaps.get(decision);
          const vals = [];
          let ok = true;
          for (const band of fitBands) {
            const p = pMap.get(band);
            if (!p?.moves?.length) { ok = false; break; }
            vals.push(Math.log(Math.max(playedProbability(p, decision.move.uci), LOG_PROB_FLOOR)));
          }
          if (ok) fitScoresByDecision.set(decision, vals);
        }
      }
    } else if (sfWorkers.length > 1 && decisions.length > 1) {
      let dIdx = 0;
      await Promise.all(sfWorkers.map(async (worker) => {
        while (!cancelled()) {
          const idx = dIdx++;
          if (idx >= decisions.length) break;
          const decision = decisions[idx];
          const maiaPred = maiaByDecision.get(decision) ?? prefit.get(decision)?.predictions?.get(elo);
          const humanRawProb = playedProbability(maiaPred, decision.move.uci);
          if (humanRawProb < 0.12) continue;
          const sfBefore = await worker.evaluate(decision.fenBefore, 10, 4000, 2);
          if (cancelled()) break;
          let sfAfter = null, verifyRoot = null, verifyAfter = null;
          if (sfBefore?.bestMove && sfBefore.bestMove.uci !== decision.move.uci) {
            sfAfter = await worker.evaluate(decision.move.fen, 10, 4000, 1);
            if (cancelled()) break;
            if (sfAfter && Number.isFinite(sfAfter.scoreCp)) {
              const screenEsl = Math.max(0, expectedScore(sfBefore.scoreCp) - expectedScore(-sfAfter.scoreCp)) * 100;
              if (screenEsl >= 6) {
                verifyRoot = await worker.evaluate(decision.fenBefore, 14, 6000, 2);
                if (cancelled()) break;
                if (isReliableVerificationRoot(verifyRoot) && verifyRoot.bestMove.uci !== decision.move.uci) {
                  verifyAfter = await worker.evaluate(decision.move.fen, 14, 6000, 1);
                }
              }
            }
          }
          sfScreenResults[idx] = { sfBefore, sfAfter, verifyRoot, verifyAfter };
        }
      }));
      if (cancelled()) { partial = true; break; }
    }

    for (let di = 0; di < decisions.length; di++) {
      const decision = decisions[di];
      if (cancelled()) { gameCancelled = true; break; }
      const { move, mi, fenBefore, historySlice } = decision;
      const { fen: fenAfter, turn, ply, moveNumber } = move;
      const predictions = prefit.get(decision)?.predictions;
      const maiaPred = maiaByDecision.has(decision)
        ? maiaByDecision.get(decision)
        : (predictions?.has(elo) ? predictions.get(elo) : await predict(fenBefore, elo, historySlice));
      if (cancelled()) { gameCancelled = true; break; }

      if (maiaPred?.moves?.length) screenedMoves++;
      const humanRawProb = playedProbability(maiaPred, move.uci);
      const maiaTop = maiaPred?.moves?.[0] || null;
      const maiaTopProbability = maiaTop ? playedProbability(maiaPred, maiaTop.uci) : 0;

      if (fitPlan[gi].has(decision)) {
        const scores = needsEarlyFit ? prefit.get(decision)?.scores
          : (fitScoresByDecision.has(decision) ? fitScoresByDecision.get(decision) : await fitScores(decision, new Map([[elo, maiaPred]])));
        if (cancelled()) { gameCancelled = true; break; }
        if (scores) fitSamples.push({ ply, moveNumber, turn, san: move.san, uci: move.uci, fenBefore, scores });
      }

      const preSf = sfScreenResults[di];
      // Positive examples reuse the trap screen's root and have a small verification budget.
      const sfBefore = preSf ? preSf.sfBefore : (humanRawProb >= 0.12 ? await stockfish.evaluate(fenBefore, 10, 4000, 2) : null);
      if (cancelled()) { gameCancelled = true; break; }
      if (highlightAttempts < 4 && highlightCount < 2 && sfBefore?.bestMove?.uci === move.uci &&
          maiaTop?.uci && maiaTop.uci !== move.uci && isLessLikelyChoice(humanRawProb, maiaTopProbability)) {
        highlightAttempts++;
        reportProgress('verifying', gameMoves, mi);
        const highlight = await verifyCheckupHighlight(stockfish, move, fenBefore, maiaTop, humanRawProb, maiaTopProbability, cancelled);
        if (cancelled()) { gameCancelled = true; break; }
        if (highlight) {
          highlights.push(highlight);
          highlightCount++;
        }
      }
      if (sfBefore?.bestMove && sfBefore.bestMove.uci !== move.uci) {
        const sfAfter = preSf ? preSf.sfAfter : await stockfish.evaluate(fenAfter, 10, 4000, 1);
        if (cancelled()) { gameCancelled = true; break; }
        if (sfAfter && Number.isFinite(sfAfter.scoreCp)) {
          const playedScoreCp = -sfAfter.scoreCp;
          const screenEsl = Math.max(0, expectedScore(sfBefore.scoreCp) - expectedScore(playedScoreCp)) * 100;
          if (screenEsl >= 6) {
            reportProgress('verifying', gameMoves, mi);
            const verifyRoot = preSf ? preSf.verifyRoot : await stockfish.evaluate(fenBefore, 14, 6000, 2);
            if (cancelled()) { gameCancelled = true; break; }
            if (isReliableVerificationRoot(verifyRoot) && verifyRoot.bestMove.uci !== move.uci) {
              const verifyAfter = preSf ? preSf.verifyAfter : await stockfish.evaluate(fenAfter, 14, 6000, 1);
              if (cancelled()) { gameCancelled = true; break; }
              if (isReliableVerificationReply(verifyAfter)) {
                const verifiedPlayedCp = -verifyAfter.scoreCp;
                const verifiedEsl = Math.max(0, expectedScore(verifyRoot.scoreCp) - expectedScore(verifiedPlayedCp)) * 100;
                const verifiedLossCp = Math.max(0, verifyRoot.scoreCp - verifiedPlayedCp);
                if (verifiedEsl >= 7 && verifiedLossCp >= 70) {
                  const enrichedMove = {
                    ply,
                    moveNumber,
                    turn,
                    fenBefore,
                    uci: move.uci,
                    san: move.san,
                    divergenceType: 'intuition_trap',
                    divergenceStatus: 'confirmed',
                    verifiedBestUci: verifyRoot.bestMove.uci,
                    verifiedBestSan: verifyRoot.bestMove.san,
                    verifiedBestPv: verifyRoot.pv?.length ? verifyRoot.pv.slice(0, 3) : [verifyRoot.bestMove.uci],
                    verifiedPlayedPv: verifyAfter.pv?.length ? [move.uci, ...verifyAfter.pv.slice(0, 2)] : [move.uci],
                    verifiedExpectedScoreLoss: Math.round(verifiedEsl * 10) / 10,
                    verifiedLossCp,
                    humanRawProbability: humanRawProb,
                    maiaTopSan: maiaTop?.san || null
                  };
                  const prevMove = mi > 0 ? positions[mi] : null;
                  const triggerMove = prevMove?.from && prevMove?.to ? { from: prevMove.from, to: prevMove.to, san: prevMove.san || '' } : null;
                  const trap = buildTrapRecord(enrichedMove, { elo }, { profileId, source: meta, triggerMove, now });
                  if (trap) {
                    gameTraps.push({
                      ...trap, gameIndex: gi,
                      topics: classifyCheckupTrap(trap, move, verifyRoot.scoreCp, verifiedPlayedCp)
                    });
                  }
                }
              }
            }
          }
        }
      }
      reportProgress('analyzing', ++gameMoves, mi + 1);
    }

    if (gameCancelled || cancelled()) {
      partial = true;
      break;
    }

    const platform = checkupSourceType(sourceLabel);
    gameReports.push({
      gameId: entry.gameId || null, platform, url: checkupReplayUrl(platform, entry.gameId),
      white: meta.white, black: meta.black, result: meta.result, date: meta.date, playedAt: meta.playedAt, clockSample,
      orientation: userSide === 'w' ? 'white' : 'black', playedRating: rating || null,
      analyzedMoves: gameMoves, screenedMoves, trapCount: gameTraps.length, timeClass: meta.timeClass || '',
      eloSampleCount: fitSamples.length, fitSamples, trapEvidence: gameTraps, highlights,
      pgn: checkupReplay(entry.pgn, positions, meta.result)
    });
    reportProgress('analyzing', gameMoves, positions.length - 1);
    if (entry.gameId) analyzedGameIds.add(entry.gameId);
    analyzedMoves += gameMoves;
  }
  } finally {
    sfPool?.disposeAll();
  }

  const summary = summarizeCheckupGames(gameReports, fitMethod);
  const topTraps = summary.traps.slice(0, FEATURED_TRAPS);
  return {
    id: `checkup_${now}_${Math.random().toString(36).slice(2, 7)}`,
    profileId,
    sourceLabel,
    playerName: targetPlayer.trim(),
    ...summary,
    analyzedGameIds: [...analyzedGameIds],
    evidenceKey: `${checkupEvidenceBase(stockfish, maiaEngine, fitMethod)}|${elo}`,
    screenElo: elo,
    screenEloSource,
    topTrapIds: topTraps.map(item => item.id),
    topTraps,
    partial,
    createdAt: now
  };
}
