import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { GameAnalyzer } from '../engine/game-analyzer.js';
import { ChessBoard } from '../engine/chess-core.js';
import { gameLinkInput } from '../engine/chess-notation.js';
import { BoardDetector } from '../content/board-detector.js';

const pgn = fs.readFileSync(new URL('./fixtures/dorocha-clarkyan-20261102.pgn', import.meta.url), 'utf8');
const reference = JSON.parse(fs.readFileSync(new URL('./fixtures/dorocha-clarkyan-20261102.positions.json', import.meta.url)));
const moves = GameAnalyzer.parsePgn(pgn);
assert.equal(moves.length, 58);
// Chess.com annotations, black move numbers and URL encoding must preserve the same main line.
const annotated = '[Result "0-1"]\n' + moves.map((m, i) => `${m.moveNumber}${i % 2 ? '...' : '.'} ${m.san} {[%clk 0:03:01.9][%timestamp\n44]}`).join('\n') + '\n{[%c_effect\nh8;square;h8;type;Winner;animated;true,a1;square;a1;type;CheckmateWhite]}\n0-1';
const roundTrip = new URLSearchParams(new URLSearchParams({pgn: annotated}).toString()).get('pgn');
for (const input of [pgn, annotated, roundTrip]) {
  const chain = GameAnalyzer.buildPositionChain(GameAnalyzer.parsePgn(input));
  assert.equal(chain.isPartial, false);
  assert.deepEqual(chain.map(p => p.fen), reference.positions, 'Every halfmove matches independent python-chess reference');
  assert.equal(chain[17].uci, 'd2c3', '9.Bxc3 moves the bishop, not the b-pawn');
  assert.equal(chain.at(-1).san, 'Qxc1#');
  const board = new ChessBoard(); board.load(chain.at(-1).fen);
  assert.equal(board.turn, 'w'); assert.equal(board.isCheck(), true); assert.equal(board.getLegalMoves().length, 0);
}
for (const example of reference.collisions) {
  for (const notation of [example.san, example.san + '?!', example.uci]) {
    const chain = GameAnalyzer.buildPositionChain(GameAnalyzer.parsePgn(`[FEN "${example.fen}"]\n${notation}`));
    assert.equal(chain.isPartial, false);
    assert.equal(chain[1].uci, example.uci, notation);
    assert.equal(chain[1].fen, example.after, notation);
  }
}
assert.equal(GameAnalyzer.buildPositionChain(GameAnalyzer.parsePgn('1. nf3')).isPartial, true, 'Invalid piece casing must not be guessed');

// Exercise both website move-list reconstruction paths, not only PGN import.
for (const platform of ['chesscom', 'lichess']) {
  const dom = new JSDOM('<body></body>');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const list = document.createElement('div');
  list.className = platform === 'chesscom' ? 'vertical-move-list' : 'analyse__moves';
  document.body.append(list);
  const detector = new BoardDetector(() => {}); detector.platform = platform;
  for (const [i, move] of moves.entries()) {
    list.querySelector('.selected,.active')?.classList.remove('selected', 'active');
    const el = document.createElement(platform === 'chesscom' ? 'div' : 'move');
    el.className = platform === 'chesscom' ? 'node selected' : 'active';
    el.textContent = move.san; list.append(el);
    assert.equal(detector.getReplayedPositionFromMoves()?.fen, reference.positions[i + 1], `${platform} ply ${i + 1}`);
  }
  dom.window.close();
}

// Chess.com board.game.getPGN() outputs $9 (Miss) as standalone " ☒" (U+2612) and DOM renders "Bxc3☒".
const chesscomGlyphPgn = `[Event "2026上海市学生智力运动会"]
[Site "九亭二小"]
[Date "2026.12.05"]
[Round "2"]
[White "周寒晨"]
[Black "seanyan"]
[Result "1-0"]

1. e4 c5 2. Nf3 d6 3. d4 Nf6 4. Nc3 cxd4 5. Nxd4 g6 6. Be3 Bg7 7. f3 Nc6 8. Qd2
h5?! {[%c_effect
h5;square;h5;type;Inaccuracy;size;100%2525;animated;false;persistent;true]} 9.
Be2 a6 10. h3 h4 11. O-O-O Bd7 12. f4 Nh5?! {[%c_effect
h5;square;h5;type;Inaccuracy;size;100%2525;animated;false;persistent;true]} 13.
f5? {[%c_effect
f5;square;f5;type;Mistake;size;100%2525;animated;false;persistent;true]} 13...
Ng3 14. Rhg1? {[%c_effect
g1;square;g1;type;Mistake;size;100%2525;animated;false;persistent;true]} 14...
gxf5! {[%c_effect
f5;square;f5;type;GreatFind;size;100%2525;animated;true;persistent;true]} 15.
exf5 Rc8 16. Bg4 Rg8?! {[%c_effect
g8;square;g8;type;Inaccuracy;size;100%2525;animated;false;persistent;true]} 17.
Ne6?? {[%c_effect
e6;square;e6;type;Blunder;size;100%2525;animated;false;persistent;true]} 17...
Bxe6 ☒ {[%c_effect
e6;square;e6;type;Miss;size;100%25;animated;false;persistent;true]} 18. fxe6 f5!
{[%c_effect
f5;square;f5;type;GreatFind;size;100%2525;animated;true;persistent;true]} 19.
Bf3? {[%c_effect
f3;square;f3;type;Mistake;size;100%2525;animated;false;persistent;true]} 19...
Bxc3? ☒ {[%c_effect
c3;square;c3;type;Mistake;size;100%2525;animated;false;persistent;true]} 20.
Qxc3 Ne5 21. Qb3 Nxf3 22. Bb6? {[%c_effect
b6;square;b6;type;Mistake;size;100%2525;animated;false;persistent;true]} 22...
Ne2+? {[%c_effect
e2;square;e2;type;Mistake;size;100%2525;animated;false;persistent;true]} 23. Kb1
Nexg1? {[%c_effect
g1;square;g1;type;Mistake;size;100%2525;animated;false;persistent;true]} 24.
Bxd8 Rxd8 25. Qxb7?! ☒ {[%c_effect
b7;square;b7;type;Inaccuracy;size;100%2525;animated;false;persistent;true]}
25... Rg6? {[%c_effect
g6;square;g6;type;Mistake;size;100%2525;animated;false;persistent;true]} 26. Qd5
Rf6? {[%c_effect
f6;square;f6;type;Mistake;size;100%2525;animated;false;persistent;true]} 27.
Qc6+ Kf8 28. Qd7!! {[%c_effect
d7;square;d7;type;Brilliant;size;100%2525;animated;true;persistent;true]} 28...
Re8 29. Rf1?? {[%c_effect
f1;square;f1;type;Blunder;size;100%2525;animated;false;persistent;true]} 29...
f4 ☒ 30. a3?? {[%c_effect
b1;square;b1;type;Winner;animated;true;keyPressed;undefined,a3;square;a3;type;Blunder;keyPressed;undefined;persistent;true]}
1-0`;

const expectedFinalFen = '4rk2/3Qp3/p2pPr2/8/5p1p/P4n1P/1PP3P1/1K3Rn1 b - - 0 30';
const glyphRoundTrip = new URLSearchParams(gameLinkInput(chesscomGlyphPgn).toString()).get('pgn');
for (const input of [chesscomGlyphPgn, glyphRoundTrip]) {
  const parsed = GameAnalyzer.parsePgn(input);
  assert.equal(parsed.length, 59);
  const chain = GameAnalyzer.buildPositionChain(parsed);
  assert.equal(chain.isPartial, false);
  assert.equal(chain.length, 60);
  assert.equal(chain.at(-1).fen, expectedFinalFen);
}

// Nested RAVs + symbolic NAGs + traditional annotations + 0-0 / 0-0-0
const nestedRavGlyphPgn = `[Result "1/2-1/2"]
1. e4 c5 2. c3 d5 3. exd5 Qxd5 4. d4 Nf6 5. Nf3 e6 6. Be3 cxd4 7. cxd4 Nc6 8.
Nc3 Bb4 9. Bd3 Qd8?! 10. 0-0 0-0 11. a3 Ba5 12. Bg5 Bb6? 13. Ne4! 13... Kh8 ☒
(13... Nxd4 14. Nxf6+ gxf6 ±) 14. Nxf6 gxf6 15. Bh6? (15. Bh4 Rg8 (15... e5 ∞)
16. Qc1?) 15... Rg8! 16. Qc2 Nxd4 17. Nxd4 Qxd4 18. Bxh7 Rxg2+!! (18... Bd7?!)
19. Kxg2 Qg4+! 20. Kh1 Qf3+! 21. Kg1 Qg4+ 1/2-1/2`;
const nestedChain = GameAnalyzer.buildPositionChain(GameAnalyzer.parsePgn(nestedRavGlyphPgn));
assert.equal(nestedChain.isPartial, false);
assert.equal(nestedChain.length, 43);

const symbolicNagMoves = GameAnalyzer.parsePgn('1. e4 ± e5 ∓ 2. Nf3 +- Nc6 -+ 3. Bb5 = a6 ∞ 4. Ba4 ⩲ b5 ⩱ 5. Bb3 □ Nf6 N 6. O-O D Be7 e.p. ... 7. Re1');
const symbolicNagChain = GameAnalyzer.buildPositionChain(symbolicNagMoves);
assert.equal(symbolicNagChain.isPartial, false);
assert.equal(symbolicNagChain.length, 14);
assert.equal(symbolicNagChain[11].san, 'O-O');

const compactGlyphChain = GameAnalyzer.buildPositionChain(GameAnalyzer.parsePgn('1. e4 e5 2. Nf3☒ Nc6$2 3. Bb5‼ a6⁉ 1-0'));
assert.equal(compactGlyphChain.isPartial, false);
assert.equal(compactGlyphChain.length, 7);

// DOM fallback + BoardDetector with Chess.com inline ☒ glyph (Bxc3☒, Qxb7☒, figurine xc3☒)
{
  const dom = new JSDOM('<body><div class="vertical-move-list"><div class="main-line-row"></div></div></body>');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const row = document.querySelector('.main-line-row');
  const parsedMoves = GameAnalyzer.parsePgn(chesscomGlyphPgn);
  const detector = new BoardDetector(() => {}); detector.platform = 'chesscom';

  for (let i = 0; i < parsedMoves.length; i++) {
    const m = parsedMoves[i];
    const sanText = m.san.replace(/[?!]+$/, '');
    const suffix = (i === 37 || i === 48) ? '☒' : '';

    row.querySelector('.selected')?.classList.remove('selected');
    const rowNode = document.createElement('div');
    rowNode.className = 'node main-line-ply selected';
    if (i === 37) {
      rowNode.innerHTML = '<span class="icon-font-chess bishop" data-piece="b"></span><span>xc3☒</span>';
    } else {
      rowNode.textContent = sanText + suffix;
    }
    row.append(rowNode);

    if (i === 37 || i === 48 || i === parsedMoves.length - 1) {
      assert.ok(detector.getReplayedPositionFromMoves(), `BoardDetector replay must succeed at ply ${i + 1}`);
    }
  }
  assert.equal(detector.getReplayedPositionFromMoves()?.fen, expectedFinalFen);

  const domMoves = await GameAnalyzer.extractPageMoves();
  assert.equal(domMoves.length, 59);
  const domChain = GameAnalyzer.buildPositionChain(domMoves);
  assert.equal(domChain.isPartial, false);
  assert.equal(domChain.at(-1).fen, expectedFinalFen);
  dom.window.close();
}

// Genuine illegal moves must still fail with isPartial = true
const illegalChain = GameAnalyzer.buildPositionChain(GameAnalyzer.parsePgn('1. e4 e5 2. Qh5 Ke2??'));
assert.equal(illegalChain.isPartial, true);
assert.equal(illegalChain.stoppedAtPly, 4);

console.log('PASS SAN case: 58-ply independent reference, both colours bishop/b-pawn collisions, annotations, Chess.com ☒/symbolic NAGs, URL round-trip, mate and both website replay paths');
