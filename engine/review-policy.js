// Shared review policy: unknown evaluations never become teaching claims.
import { ChessBoard } from './chess-core.js?v=20261025-v115';

export const REVIEW_QUALITIES = ['best', 'good', 'inaccuracy', 'mistake', 'blunder', 'forced', 'unknown'];
export const INTUITION_KINDS = ['beyond', 'precise', 'trap'];
const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE_ORDER = ['q', 'r', 'b', 'n'];

export function expectedScore(cp) {
  if (!Number.isFinite(cp)) return null;
  return 1 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, cp))));
}

// Same loss bands as the analyzer; presentation never invents finer quality grades.
export function errorSeverity(lossCp) {
  if (!Number.isFinite(lossCp)) return 'unknown';
  return lossCp >= 200 ? 'blunder' : lossCp >= 100 ? 'mistake' : lossCp >= 40 ? 'inaccuracy' : 'good';
}

export function moveQuality(move) {
  if (move.isOnlyLegalMove) return 'forced';
  if (!['good', 'inaccuracy', 'mistake', 'blunder'].includes(move.severity) || !Number.isFinite(move.lossCp) || move.accuracy === null) return 'unknown';
  const severity = errorSeverity(move.lossCp);
  if (severity !== 'good') return severity;
  // UCI identity includes promotion; never equate a merely low-loss move with Best.
  return move.uci && move.uci === (move.bestUci || move.bestMove?.uci) ? 'best' : 'good';
}

export function intuitionKind(move) {
  if (['unknown', 'forced'].includes(moveQuality(move))) return null;
  if (move.divergenceStatus && move.divergenceStatus !== 'confirmed') return null;
  if (move.divergenceType === 'beyond_intuition' || move.isBeyondIntuition) return 'beyond';
  if (move.divergenceType === 'precise_intuition') return 'precise';
  if (move.divergenceType === 'intuition_trap' || move.isHumanTrap) return 'trap';
  return null;
}

function isKeyError(move) {
  const quality = moveQuality(move);
  if (['unknown', 'forced', 'best'].includes(quality)) return false;
  const before = move.evalBeforeCp, after = -move.evalAfterCp;
  const beforeMate = (move.evalBeforeIsMate || /^[M#]/i.test(move.evalBefore)) ? Math.sign(before) : 0;
  const afterMate = (move.evalAfterIsMate || /^[M#]/i.test(move.evalAfter)) ? Math.sign(after) : 0;
  if (beforeMate > afterMate) return true;
  if (!Number.isFinite(move.expectedScoreLoss)) return ['mistake', 'blunder'].includes(quality);
  const loss = move.expectedScoreLoss;
  const balanced = Math.abs(before) <= 200;
  return loss >= 10 || (balanced && loss >= 8 && move.lossCp >= 80);
}

export function isBrilliantSacrifice(move) {
  return !!move?.isBrilliantSacrifice;
}

function materialBalance(board, side) {
  let balance = 0;
  for (const sq of board.board) {
    if (!sq) continue;
    balance += (sq.color === side ? 1 : -1) * (PIECE_VALUE[sq.type] || 0);
  }
  return balance;
}

function pieceCounts(board, side) {
  const counts = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  for (const sq of board.board) {
    if (sq && sq.color === side && sq.type in counts) counts[sq.type]++;
  }
  return counts;
}

function sacrificedPieceType(boardBefore, boardAfter, side, fallbackType) {
  const before = pieceCounts(boardBefore, side);
  const after = pieceCounts(boardAfter, side);
  for (const type of PIECE_ORDER) {
    if (before[type] > after[type]) return type;
  }
  return PIECE_ORDER.includes(fallbackType) ? fallbackType : null;
}

function simulateCaptureExchange(boardAfter, targetIdx, moverSide) {
  const captures = boardAfter.getLegalMoves()
    .filter(m => m.to === targetIdx)
    .sort((a, b) => (PIECE_VALUE[a.piece.type] || 0) - (PIECE_VALUE[b.piece.type] || 0));
  if (!captures.length) return null;
  const copy = new ChessBoard(boardAfter.getFen());
  if (!copy.isValid) return null;
  const oppMove = copy.getLegalMoves().find(m => m.uci === captures[0].uci);
  if (!oppMove) return null;
  copy.makeMove(oppMove);
  const recaptures = copy.getLegalMoves()
    .filter(m => m.to === targetIdx)
    .sort((a, b) => (PIECE_VALUE[a.piece.type] || 0) - (PIECE_VALUE[b.piece.type] || 0));
  if (recaptures.length) {
    // Opponent only gets the material net of the mover's least-costly recapture (or best capture trade).
    copy.makeMove(recaptures[0]);
  }
  return materialBalance(copy, moverSide);
}

export function detectBrilliantSacrifice(move, { evalBefore, evalAfter } = {}) {
  if (!move?.fenBefore || !move?.fenAfter || !move?.uci || !['w', 'b'].includes(move?.turn)) return null;
  if (move.isOnlyLegalMove || move.isBookMove || (move.ply ?? 0) <= 6 || move.isCombinationFollowup) return null;
  const quality = moveQuality(move);
  if (quality !== 'best' && !(quality === 'good' && Number.isFinite(move.lossCp) && move.lossCp <= 15)) return null;
  if (Number.isFinite(move.expectedScoreLoss) && move.expectedScoreLoss > 3) return null;

  const moverAfterCp = Number.isFinite(move.evalAfterCp) ? -move.evalAfterCp : null;
  const moverBeforeCp = Number.isFinite(move.evalBeforeCp) ? move.evalBeforeCp : null;
  if (!Number.isFinite(moverAfterCp) || moverAfterCp < -50) return null;
  const mateWin = !!move.evalAfterIsMate && moverAfterCp > 0;
  const beyond = intuitionKind(move) === 'beyond';
  if (Number.isFinite(moverBeforeCp) && moverBeforeCp >= 450 && !mateWin && !beyond) return null;

  const boardBefore = new ChessBoard(move.fenBefore);
  const boardAfter = new ChessBoard(move.fenAfter);
  if (!boardBefore.isValid || !boardAfter.isValid) return null;
  const playedMove = boardBefore.getLegalMoves().find(m => m.uci === move.uci);
  if (!playedMove) return null;

  const matBefore = materialBalance(boardBefore, move.turn);

  // Method A: PV-confirmed accepted sacrifice
  const rawPv = Array.isArray(evalAfter?.pv) && evalAfter.pv.length
    ? evalAfter.pv
    : Array.isArray(move.verifiedPlayedPv) && move.verifiedPlayedPv[0] === move.uci
      ? move.verifiedPlayedPv.slice(1)
      : Array.isArray(move.playedPv) && move.playedPv[0] === move.uci
        ? move.playedPv.slice(1)
        : [];
  if (rawPv.length >= 1) {
    const sim = new ChessBoard(move.fenAfter);
    const states = [];
    for (const uci of rawPv.slice(0, 4)) {
      const legal = sim.getLegalMoves().find(m => m.uci === uci);
      if (!legal) break;
      sim.makeMove(legal);
      states.push({ mat: materialBalance(sim, move.turn), snap: new ChessBoard(sim.getFen()) });
    }
    if (states.length >= 1) {
      const drop1 = matBefore - states[0].mat;
      const drop2 = states.length >= 2 ? matBefore - states[1].mat : drop1;
      if (drop1 >= 2 && drop2 >= 2 && (!playedMove.promo || drop2 >= 2)) {
        const piece = sacrificedPieceType(boardBefore, states[0].snap, move.turn, playedMove.piece.type);
        if (piece) return { piece, materialLoss: drop2, accepted: true };
      }
    }
  }

  // Method B: Declined sacrifice (opponent has a legal capture costing mover >= 2 net material)
  if (playedMove.promo) return null;
  if (quality !== 'best' && !beyond) return null;

  if (PIECE_ORDER.includes(playedMove.piece.type)) {
    const afterLanding = simulateCaptureExchange(boardAfter, playedMove.to, move.turn);
    if (afterLanding !== null && matBefore - afterLanding >= 2) {
      return { piece: playedMove.piece.type, materialLoss: matBefore - afterLanding, accepted: false };
    }
  }

  const attacksHighEnemy = (() => {
    const enemy = move.turn === 'w' ? 'b' : 'w';
    for (let idx = 0; idx < 64; idx++) {
      const sq = boardAfter.board[idx];
      if (sq && sq.color === enemy && (sq.type === 'q' || sq.type === 'r') && boardAfter.isSquareAttacked(idx, move.turn)) {
        return true;
      }
    }
    return false;
  })();

  if (boardAfter.inCheck() || attacksHighEnemy || beyond) {
    for (let idx = 0; idx < 64; idx++) {
      if (idx === playedMove.to) continue;
      const sq = boardAfter.board[idx];
      if (!sq || sq.color !== move.turn || (sq.type !== 'q' && sq.type !== 'r')) continue;
      const afterHanging = simulateCaptureExchange(boardAfter, idx, move.turn);
      if (afterHanging !== null && matBefore - afterHanging >= 2) {
        return { piece: sq.type, materialLoss: matBefore - afterHanging, accepted: false };
      }
    }
  }

  return null;
}

export function annotateBrilliantSacrifices(moves, evaluations = []) {
  for (const move of moves || []) {
    const detected = detectBrilliantSacrifice(move, {
      evalBefore: evaluations[move.ply - 1],
      evalAfter: evaluations[move.ply]
    });
    move.isBrilliantSacrifice = !!detected;
    move.sacrificePiece = detected?.piece || null;
    move.sacrificeMaterial = detected?.materialLoss || 0;
  }
  return moves;
}

export function isKeyMoment(move) {
  return isKeyError(move) || isBrilliantSacrifice(move) || (!move.isCombinationFollowup && ['beyond', 'trap'].includes(intuitionKind(move)));
}

export function coreTurningPoints(moves) {
  return new Set(moves.filter(isKeyMoment).map(move => {
    const kind = intuitionKind(move);
    const probability = Number.isFinite(move.humanRawProbability) ? move.humanRawProbability : 0;
    const loss = Math.max(move.expectedScoreLoss ?? 0, kind === 'trap' ? move.verifiedExpectedScoreLoss ?? 0 : 0);
    const errorImpact = isKeyError(move) ? Math.max(loss, 8) : loss;
    const intuitionImpact = kind === 'beyond' ? (move.maiaESL ?? 0) * (1 - 0.2 * probability) : 0;
    const brilliantImpact = isBrilliantSacrifice(move) ? 14 + (move.sacrificeMaterial || 2) : 0;
    return { ply: move.ply, impact: Math.max(errorImpact * (1 + 0.2 * probability), intuitionImpact, brilliantImpact) };
  }).sort((a, b) => b.impact - a.impact || a.ply - b.ply).slice(0, 3).map(move => move.ply));
}

export function selectReviewMoves(moves, side = 'all', filter = 'all') {
  return (moves || []).filter(move => ['w', 'b'].includes(move.turn) && (side === 'all' || move.turn === side) && (
    filter === 'moves' || (filter === 'all' ? isKeyMoment(move) : filter === 'mistakes' ? ['mistake', 'blunder'].includes(moveQuality(move)) :
      filter === 'brilliant' ? isBrilliantSacrifice(move) :
      filter === 'book' ? move.isBookMove : INTUITION_KINDS.includes(filter) ? intuitionKind(move) === filter && !move.isCombinationFollowup :
        filter.startsWith('quality:') && moveQuality(move) === filter.slice(8))
  )).sort((a, b) => a.ply - b.ply);
}

export function selectReviewObservations(moves, side, evaluations) {
  const remaining = 2 - selectReviewMoves(moves, side).length;
  if (remaining <= 0 || !evaluations?.length) return [];
  const candidates = selectReviewMoves(moves, side, 'moves').filter(move => {
    const before = evaluations[move.ply - 1], after = evaluations[move.ply];
    return !isKeyMoment(move) && !move.isBookMove && !move.isCombinationFollowup &&
      !['unknown', 'forced', 'best'].includes(moveQuality(move)) && Number.isFinite(move.expectedScoreLoss) && move.expectedScoreLoss >= 1.5 &&
      !!move.bestSan && move.bestSan !== '?' && move.san !== move.bestSan &&
      Array.isArray(before?.pv) && before.pv.length >= 2 && Array.isArray(after?.pv) && after.pv.length >= 1 &&
      [before, after].every(score =>
        Number.isFinite(score.scoreCp) && !score.isMate && !score.isBound);
  }).sort((a, b) => b.expectedScoreLoss - a.expectedScoreLoss || b.lossCp - a.lossCp || a.ply - b.ply);
  const observations = [];
  for (const move of candidates) {
    if (observations.every(other => Math.abs(move.ply - other.ply) >= 4)) observations.push(move);
    if (observations.length === remaining) break;
  }
  return observations;
}

export function reviewCounts(moves) {
  const counts = {};
  for (const side of ['w', 'b']) {
    const own = (moves || []).filter(move => move.turn === side);
    counts[side] = Object.fromEntries(REVIEW_QUALITIES.map(quality => [quality, own.filter(move => moveQuality(move) === quality).length]));
    for (const filter of ['book', 'brilliant', ...INTUITION_KINDS]) counts[side][filter] = selectReviewMoves(own, side, filter).length;
    counts[side].total = own.length;
  }
  return counts;
}

export function canPractice(move) {
  return typeof move.fenBefore === 'string' && !['forced', 'unknown'].includes(moveQuality(move)) &&
    (['inaccuracy', 'mistake', 'blunder'].includes(moveQuality(move)) || !!(intuitionKind(move) && !move.isCombinationFollowup));
}

export function isLessLikelyChoice(probability, maiaProbability) {
  return Number.isFinite(probability) && probability >= 0 && Number.isFinite(maiaProbability) &&
    probability < maiaProbability && (probability <= 0.25 || probability < 0.6 * maiaProbability);
}

export function positiveIntuition({ lossCp, maiaAdvantageCp, maiaESL, probability, maiaProbability, stableBest }) {
  if (!Number.isFinite(lossCp) || lossCp > 15 || !isLessLikelyChoice(probability, maiaProbability)) return null;
  if (stableBest && probability <= 0.15 && (maiaESL >= 8 || maiaAdvantageCp >= 70)) return 'beyond_intuition';
  if (maiaESL >= 3 || maiaAdvantageCp >= 25) return 'precise_intuition';
  return null;
}

export function isHighTendency(probability, rank) {
  return Number.isFinite(probability) && (probability >= 0.20 || (rank > 0 && rank <= 2 && probability >= 0.12));
}

export function qualifiesTrap({ lossCp, scoreLoss, probability, rank, knownOpeningTrap }) {
  return lossCp >= 70 && scoreLoss >= 7 && (knownOpeningTrap || isHighTendency(probability, rank));
}

export function retryVerdict(best, played) {
  if (!Number.isFinite(best?.scoreCp) || !Number.isFinite(played?.scoreCp) ||
      (!best.terminal && !(best.depth >= 12)) || (!played.terminal && !(played.depth >= 11))) return 'retryUncertain';
  return Math.max(0, best.scoreCp + played.scoreCp) <= 30 ? 'retryGood' : 'retryAgain';
}
