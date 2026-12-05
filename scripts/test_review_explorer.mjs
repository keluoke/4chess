import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { REVIEW_QUALITIES, moveQuality, reviewCounts, selectReviewMoves, canPractice, intuitionKind, detectBrilliantSacrifice, isKeyMoment } from '../engine/review-policy.js';
import { ChessBoard } from '../engine/chess-core.js';
import { ReviewPractice } from '../analysis/review-practice.js';
import { intuitionTrapFacts } from '../engine/chess-facts.js';
import { bindCommentary } from '../analysis/commentary-text.js';
const move = (ply, lossCp, extra = {}) => ({ ply, turn: ply % 2 ? 'w' : 'b', severity: 'good', lossCp, uci: 'a7a8n', bestUci: 'a7a8q', fenBefore: 'fixture', bestSan: 'a8=Q', ...extra });
const moves = [move(1, 0, { uci: 'a7a8q', isBookMove: true }), move(2, 20), move(3, 40), move(4, 100, { divergenceType: 'intuition_trap', divergenceStatus: 'confirmed' }), move(5, 200), move(6, null, { severity: 'unknown' }), move(7, 0, { isOnlyLegalMove: true }), move(8, 0, { uci: 'a7a8q', divergenceType: 'beyond_intuition', divergenceStatus: 'confirmed' }), move(10, 0, { divergenceType: 'beyond_intuition', isCombinationFollowup: true }), move(11, 0, { divergenceType: 'intuition_trap', divergenceStatus: 'unconfirmed' })];
assert.equal(moveQuality(moves[1]), 'good', 'Low loss alone is not Best, including different promotions');
assert.equal(moveQuality(move(1, 0, { severity: 'unknown', uci: 'a7a8q' })), 'unknown');
assert.equal(moveQuality(move(1, 0, { severity: undefined })), 'unknown');
assert.equal(moveQuality(move(1, 0, { accuracy: null })), 'unknown', 'An explicit missing evaluation cannot be hidden by a default zero loss');
const counts = reviewCounts(moves);
for (const side of ['w', 'b']) assert.equal(REVIEW_QUALITIES.reduce((sum, key) => sum + counts[side][key], 0), counts[side].total, 'Quality counts partition each side exactly');
assert.equal(counts.w.book, 1); assert.equal(counts.b.trap, 1); assert.equal(counts.b.beyond, 1);
assert.deepEqual(selectReviewMoves(moves, 'b', 'quality:mistake').map(m => m.ply), [4]);
assert.deepEqual(selectReviewMoves(moves, 'b', 'trap').map(m => m.ply), [4]);
assert.deepEqual(selectReviewMoves(moves, 'all', 'beyond').map(m => m.ply), [8], 'Combination continuations do not inflate filters');
assert.deepEqual(selectReviewMoves(moves, 'all', 'all').map(m => m.ply), [4, 5, 8]);
assert.equal(intuitionKind(moves.at(-1)), null);
assert.equal(intuitionKind(move(1, null, { severity: 'unknown', divergenceType: 'intuition_trap', divergenceStatus: 'confirmed' })), null, 'Missing engine evidence cannot become a teaching claim');
assert(!canPractice(moves[5]) && !canPractice(moves[6]));
assert(canPractice(moves[2]) && canPractice(moves[7]));

const trap = move(1, 150, {
  fenBefore: '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2',
  uci: 'e5d6', divergenceType: 'intuition_trap', divergenceStatus: 'confirmed',
  verifiedBestSan: 'Kf2', verifiedLossCp: 150, verifiedExpectedScoreLoss: 14,
  verifiedPlayedPv: ['e5d6', 'e8e1'], humanRawProbability: .42
});
const commentaryFacts = intuitionTrapFacts(trap, { elo: 1500 });
assert.deepEqual(commentaryFacts.played, { san: 'exd6', square: 'd6', capture: 'p', check: false });
assert.equal(commentaryFacts.playedReply, null, 'An illegal reply is omitted');
assert.deepEqual(commentaryFacts.bestLine, ['Kf2'], 'Existing cache can supply verified SAN without a PV');
assert.equal(commentaryFacts.expectedScoreLossPoints, 14);
assert.equal(intuitionTrapFacts({ ...trap, divergenceStatus: 'unconfirmed' }, { elo: 1500 }), null);
assert.equal(intuitionTrapFacts(trap, { engineOnly: true }), null);
const bindings = { played: 'Nc6', cost: '13.2 percentage points of expected score', reply: 'Nxe5, taking a pawn' };
const required = ['played', 'cost'];
assert.equal(bindCommentary({ text: 'After [[played]], the opponent had [[reply]]. The choice cost [[cost]].' }, bindings, required),
  'After Nc6, the opponent had Nxe5, taking a pawn. The choice cost 13.2 percentage points of expected score.');
for (const extra of ['Qh8+', 'O–O', '12 points', '１２ points', 'a forced mate', '[[unknown]]']) {
  assert.equal(bindCommentary({ text: `The choice of [[played]] cost [[cost]]. It allowed ${extra}.` }, bindings, required), null);
}
assert.equal(bindCommentary({ text: 'With [[played]], Black loses roughly [[cost]].' }, bindings, required),
  'With Nc6, Black loses roughly 13.2 percentage points of expected score.');
assert.equal(bindCommentary({ text: 'The choice of [[played]] meant a loss of [[cost]].' }, bindings, required),
  'The choice of Nc6 meant a loss of 13.2 percentage points of expected score.');
const recap = { result: 'White won', turning: 'move 16', side: 'Black' };
assert.equal(bindCommentary({ text: '[[result]]. At [[turning]], [[side]] lost ground.' }, recap, ['result', 'turning']),
  'White won. At move 16, Black lost ground.');
assert.equal(bindCommentary({ text: '[[result]]. Before long Black lost ground.' }, recap, ['result']), null);
assert.equal(bindCommentary({ text: '[[played]] loses a queen and costs [[cost]].' }, bindings, required), null);
assert.equal(bindCommentary({ text: '[[played]] loses [[cost]]. Black lost the game.' }, bindings, required), null);

const dom = new JSDOM('<div id="practice-panel"></div>', { url: 'https://chessdiff.com/analysis/' });
globalThis.window = dom.window; globalThis.document = dom.window.document;
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
let searches = 0;
const app = { gameEpoch: 1, positionAnalysis: { cancel() {}, clearOverlays() {} }, el: { boardStatusText: document.createElement('span') }, goToPly() {}, stockfish: { async evaluate(_fen, depth) { searches++; return depth === 14 ? { scoreCp: 100, depth: 14, bestMove: { uci: 'a7a8q', san: 'a8=Q' } } : { scoreCp: -80, depth: 13 }; }, stop() {} }, boardUI: { setPosition() {}, clearArrows() {} } };
const practice = new ReviewPractice(app);
const queue = [moves[2], moves[3], moves[4]];
practice.start(queue[0], { queue });
await practice.submit({}, 'after');
assert.equal(app.practiceResults.get(3).status, 'independent');
practice.next(); await practice.hint();
assert.equal(app.practiceResults.get(4).status, 'hint_used', 'A hint alone is not a successful retry');
const afterHintSearches = searches;
await practice.submit({}, 'after');
assert.equal(searches, afterHintSearches + 1, 'Hint and grading reuse the same deep reference; only the child position is searched');
assert.equal(app.practiceResults.get(4).status, 'hinted');
practice.next(); await practice.reveal(); await practice.submit({}, 'after');
assert.equal(app.practiceResults.get(5).status, 'revealed', 'Viewing the answer permanently prevents an independent-success claim for this attempt');
practice.next();
assert(!practice.active); assert.match(document.getElementById('practice-panel').textContent, /Independent 1|独立找到 1/);
practice.stop(); assert(document.getElementById('practice-panel').hidden);
app.stockfish.evaluate = async () => ({ scoreCp: 100, depth: 2 });
practice.start(queue[0]); await practice.submit({}, 'after');
assert.equal(app.practiceResults.get(3).status, 'uncertain');
assert.equal(practice.controls.next.disabled, true, 'A shallow result cannot pass a practice question');
practice.stop();
let release, lateUpdates = 0;
app.stockfish.evaluate = () => { searches++; return new Promise(resolve => { release = resolve; }); };
app.boardUI.setPosition = () => { lateUpdates++; };
practice.start(queue[0]); const before = searches;
const pending = practice.submit({}, 'after'); app.gameEpoch++;
release({ scoreCp: 100, depth: 14 }); await pending;
assert.equal(searches, before + 1, 'Changing game cancels grading before the second search');
assert.equal(lateUpdates, 0, 'Late grade cannot replace another game board');
practice.stop(); dom.window.close();

// Brilliant sacrifice detection unit tests
{
  // 1. Opera Game 16. Qb8+!! (Queen sacrifice accepted by Nxb8, mating on Rd8#)
  const opera16Before = '3rkb1r/p2nqppp/5n2/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16';
  const ob = new ChessBoard(opera16Before);
  const qSac = ob.getLegalMoves().find(m => m.uci === 'b3b8');
  ob.makeMove(qSac);
  const opera16Res = detectBrilliantSacrifice({
    ply: 31, turn: 'w', uci: qSac.uci, bestUci: qSac.uci, severity: 'good', lossCp: 0, accuracy: 100,
    expectedScoreLoss: 0, evalBeforeCp: 350, evalAfterCp: -9900, evalAfterIsMate: true,
    fenBefore: opera16Before, fenAfter: ob.getFen()
  }, { evalAfter: { pv: ['d7b8', 'd1d8'] } });
  assert.deepEqual(opera16Res, { piece: 'q', materialLoss: 4, accepted: true });

  // 2. Declined sacrifice (bishop sac Bxf7+ where Kxf7 is legal)
  const declBefore = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 0 5';
  const db = new ChessBoard(declBefore);
  const bxf7 = db.getLegalMoves().find(m => m.uci === 'c4f7');
  db.makeMove(bxf7);
  const declRes = detectBrilliantSacrifice({
    ply: 19, turn: 'w', uci: bxf7.uci, bestUci: bxf7.uci, severity: 'good', lossCp: 0, accuracy: 100,
    expectedScoreLoss: 0, evalBeforeCp: 40, evalAfterCp: -180,
    fenBefore: declBefore, fenAfter: db.getFen()
  });
  assert.equal(declRes?.piece, 'b');
  assert.equal(declRes?.accepted, false);

  // 3. Negative: blunder hanging a bishop (-350cp) is NOT brilliant
  const blunderRes = detectBrilliantSacrifice({
    ply: 19, turn: 'w', uci: bxf7.uci, bestUci: 'c4b3', severity: 'blunder', lossCp: 390, accuracy: 20,
    expectedScoreLoss: 25, evalBeforeCp: 40, evalAfterCp: 350,
    fenBefore: declBefore, fenAfter: db.getFen()
  });
  assert.equal(blunderRes, null);

  // 4. Negative: normal equal queen trade is NOT brilliant
  const tradeBefore = '3qk3/8/8/8/8/8/8/3QK3 w - - 0 20';
  const tb = new ChessBoard(tradeBefore);
  const qxd8 = tb.getLegalMoves().find(m => m.uci === 'd1d8');
  tb.makeMove(qxd8);
  const tradeRes = detectBrilliantSacrifice({
    ply: 39, turn: 'w', uci: qxd8.uci, bestUci: qxd8.uci, severity: 'good', lossCp: 0, accuracy: 100,
    expectedScoreLoss: 0, evalBeforeCp: 0, evalAfterCp: 0,
    fenBefore: tradeBefore, fenAfter: tb.getFen()
  }, { evalAfter: { pv: ['e8d8'] } });
  assert.equal(tradeRes, null);

  // 5. Key moments & filter integration
  const brilliantMove = move(21, 0, { uci: 'c4f7', bestUci: 'c4f7', isBrilliantSacrifice: true, sacrificePiece: 'b', sacrificeMaterial: 2 });
  assert.equal(isKeyMoment(brilliantMove), true);
  assert.deepEqual(selectReviewMoves([moves[1], brilliantMove], 'all', 'brilliant').map(m => m.ply), [21]);
  assert.equal(reviewCounts([brilliantMove]).w.brilliant, 1);
}
console.log('PASS review explorer: exhaustive side counts, overlapping labels, strict unknowns, promotion identity, confirmed intuition, deduplication, practice provenance, brilliant sacrifices and stale-game isolation.');
