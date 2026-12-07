import assert from 'node:assert/strict';
import { createReadStream, existsSync, statSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { LIVE_EVENTS } from '../cloudflare/live/events.js';
import { eventView, fallbackRounds, gameSummary, parseRoundPgn } from '../cloudflare/live/model.js';
import { ChessBoard } from '../engine/chess-core.js';
import { LIVE_ANALYSIS_RATINGS, LIVE_ANALYSIS_VERSION, livePositionKey } from '../engine/live-analysis-position.js';

const root = path.resolve(import.meta.dirname, '..');
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let file = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(root + path.sep) || !existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

const event = LIVE_EVENTS.wcc2026;
const rounds = fallbackRounds(event);
const current = rounds[0];
const pgn = line => '[Event "Game 1"]\n[White "Sindarov"]\n[WhiteFideId "14205483"]\n[Black "Gukesh"]\n[BlackFideId "46616543"]\n[Result "*"]\n\n' + line + ' *';
let line = '1. e4 { [%clk 1:59:32] } e5 { [%clk 1:58:52] } 2. Nf3 { [%clk 1:57:33] }';
let updatedAt = current.startsAt + 1000;
let finished = false;
async function mockBroadcast(context, firstSnapshot) {
  await context.route('**/api/live/event?*', route => {
    const raw = finished ? pgn(line).replace('[Result "*"]', '[Result "1/2-1/2"]').replace(/\*$/, '1/2-1/2') : pgn(line);
    const snapshot = { games: parseRoundPgn(raw, event) };
    return route.fulfill({ json: eventView('wcc2026', event, rounds, new Map([[current.id, snapshot]]), current.startsAt + 1000) });
  });
  await context.route('**/api/live/round?*', async route => {
    await firstSnapshot;
    const roundId = new URL(route.request().url()).searchParams.get('id');
    const isCurrent = roundId === current.id;
    const raw = pgn(isCurrent ? line : '');
    const game = parseRoundPgn(isCurrent && finished ? raw.replace('[Result "*"]', '[Result "1/2-1/2"]').replace(/\*$/, '1/2-1/2') : raw, event)[0];
    return route.fulfill({ json: {
      ...game, roundId, updatedAt, roundName: 'Game 1', status: isCurrent ? (finished ? 'finished' : 'live') : 'scheduled'
    } });
  });
}

async function mockEngines(context) {
  await context.route('**/live/engines.js?*', route => route.fulfill({
    contentType: 'application/javascript',
    body: `import { ChessBoard } from '/engine/chess-core.js';
    import { maiaTrendSeries } from '/analysis/maia-elo-trend.js?v=20261125-position-poster';
    export class LiveEngines {
      constructor({ maiaVariant, maiaMode, stockfishVariant, depth, elo }) {
        this.mode = maiaMode;
        window.liveMaiaMode = maiaMode;
        window.liveEngineSettings = { maiaVariant, stockfishVariant, depth, elo };
      }
      cancel() {}
      dispose() {}
      status() {
        return {
          sf: { state: 'ready', source: 'bundled' },
          maia: this.mode === 'off' ? null : this.mode === 'cache' ? { state: 'ready', source: 'cache' }
            : { state: 'downloading', source: 'cdn', percent: 46 }
        };
      }
      async sampleMaia(position, elo) {
        (window.sampleMaiaRequests ||= []).push(elo);
        if (elo === 600 && window.missingTrendSample) return [];
        if (elo === window.heldTrendBand) {
          window.heldTrendBand = null;
          await new Promise(resolve => { window.releaseTrendBand = resolve; });
        }
        const moves = position.series.map(move => ({
          uci: move.uci, rawProb: move.role === 'sf' ? (window.nonBlind ? .2 : .01)
            : move.role === 'maia' || move.role === 'consensus' ? (window.lowCurve ? .24 : .55)
              : move.role === 'neutral' ? .12 : .06
        }));
        if (elo === window.partialTrendBand) {
          window.partialTrendBand = null;
          return moves.slice(0, 1);
        }
        return moves;
      }
      async inspect(position) {
        const chess = new ChessBoard(position.fen);
        const legal = chess.getLegalMoves();
        const stockfish = legal.find(move => move.uci === (chess.turn === 'w' ? 'f1b5' : 'b8c6')) || legal[0];
        const evaluation = chess.turn === 'w' ? { cp: 35, text: '+0.35' } : { cp: -35, text: '-0.35' };
        const stockfishLines = [stockfish, ...legal.filter(move => move.uci !== stockfish.uci).slice(0, 2)]
          .map(move => ({ uci: move.uci, evaluation, variation: [{ san: move.san, label: move.san }] }));
        const maiaLines = legal.filter(move => move.uci !== stockfish.uci).slice(0, 3)
          .map((move, index) => ({ ...move, rawProb: index ? .12 : .55 }));
        if (Number.isInteger(window.sharedCandidateRank)) {
          const index = window.sharedCandidateRank;
          maiaLines[index] = { ...stockfish, rawProb: index ? .12 : .55 };
        }
        const maia = maiaLines[0];
        const series = maiaTrendSeries(maiaLines, stockfish);
        const moves = maiaLines.some(move => move.uci === stockfish.uci) ? maiaLines
          : [...maiaLines, { uci: stockfish.uci, rawProb: window.nonBlind ? .2 : .016 }];
        (window.positionRequests ||= []).push(position.fen);
        if (window.holdAssessment) {
          window.holdAssessment = false;
          await new Promise(resolve => { window.finishAssessment = resolve; });
        }
        if (this.mode === 'off') return { evaluation, stockfish, stockfishLines, depth: 18 };
        const maiaEvaluations = new Map(stockfishLines.filter(line => maiaLines.some(move => line.uci === move.uci)).map(line => [line.uci, evaluation]));
        return { evaluation, stockfish, stockfishLines, maia, maiaLines, maiaEvaluations, depth: 18, maiaReady: true, trend: { ...position, series, moves } };
      }
      async fillMaiaEvaluations(_position, result, obsolete, refresh) {
        if (window.holdScores) {
          window.holdScores = false;
          await new Promise(resolve => { window.releaseScores = resolve; });
        }
        for (const move of result.maiaLines) {
          await Promise.resolve();
          if (obsolete()) return;
          if (result.maiaEvaluations.has(move.uci)) continue;
          result.maiaEvaluations.set(move.uci, { text: '-0.82', approximate: true });
          refresh();
        }
      }
      async classify(move, { fen: fenBefore }) {
        if (window.holdMoment) {
          window.holdMoment = false;
          await new Promise(resolve => { window.releaseMoment = resolve; });
        }
        return {
          ...move, fenBefore, bestUci: move.uci === 'b8c6' ? 'g8f6' : move.uci,
          bestSan: move.san === 'Nc6' ? 'Nf6' : move.san, maiaTopUci: 'f1c4', maiaTopSan: 'Bc4',
          humanRawProbability: .11, lossCp: 0, severity: 'good', divergenceStatus: 'confirmed', divergenceType: 'beyond_intuition'
        };
      }
    }`
  }));
}

const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chromium', headless: true });
async function assertPosterQr(page, target) {
  assert.ok(await page.locator('#share-card-canvas').evaluate(async (canvas, url) => {
    const { shareQr } = await import('/analysis/share-export.js?v=20261124-divergence-cards');
    const qr = shareQr(url);
    const size = qr.getModuleCount();
    const scale = Math.floor(154 / (size + 8));
    if (scale < 2) return false;
    const x = 1008 - (size + 4) * scale, y = 1376 + 4 * scale;
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(x, y, size * scale, size * scale);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const offset = 4 * (row * size * scale * scale + col * scale);
        if (data[offset] !== (qr.isDark(row, col) ? 17 : 255)) return false;
      }
    }
    return true;
  }, target), 'Poster QR encodes the expected link with modules at least two pixels wide');
}
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const issues = [];
  page.on('pageerror', error => issues.push(error.message));
  await page.clock.install({ time: current.startsAt + 1000 });
  let releaseSnapshot;
  const firstSnapshot = new Promise(resolve => { releaseSnapshot = resolve; });
  await mockBroadcast(context, firstSnapshot);
  await mockEngines(context);
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.goto(origin + '/live/?lang=zh');
  await page.locator('#round-rail button[aria-current]').waitFor();
  assert.equal(await page.locator('#moment').isDisabled(), true);
  assert.equal(await page.locator('#copy-live-link').isDisabled(), true);
  await page.locator('#moment').dispatchEvent('click');
  assert.equal(await page.locator('#share-card-dialog').isVisible(), false);
  releaseSnapshot();
  await page.locator('#event-moves button[data-ply="3"]').waitFor();
  assert.equal(await page.locator('#moment').isEnabled(), true);
  assert.equal(await page.locator('#copy-live-link').isEnabled(), true);
  await page.locator('#sf-line strong').getByText('Nc6').waitFor();
  await page.locator('#analyze:not([disabled])').waitFor();
  assert.equal(await page.locator('#analyze').innerText(), '暂停双引擎');
  const expectedFen = parseRoundPgn(pgn(line), event)[0].fen;
  assert.equal(await page.evaluate(() => window.positionRequests[0]), expectedFen);
  assert.equal(await page.locator('#gauge-score-black').innerText(), '-0.35');
  assert.ok(Number.parseFloat(await page.locator('#gauge-white').evaluate(el => el.style.height)) < 50);
  assert.equal(await page.locator('#event-board [data-role="sf"]').count(), 1);
  assert.equal(await page.locator('#event-board [data-role="maia"]').count(), 1);
  assert.equal(await page.locator('#sf-candidates .candidate-line:visible').count(), 3);
  assert.equal(await page.locator('#maia-candidates .candidate-line:visible').count(), 3);
  assert.equal(await page.locator('#maia-line .candidate-probability').innerText(), '55.0%');
  assert.match(await page.locator('#maia-line .candidate-score').innerText(), /^[+-]/);
  assert.equal(await page.locator('#btn-settings use').getAttribute('href'), '../ui/studio-controls.svg#settings');
  await page.waitForFunction(() => document.querySelector('#btn-settings use').getBBox().width > 0);
  assert.ok(await page.locator('#flip-board use').evaluate(icon => icon.getBBox().width > 0));
  assert.equal(await page.locator('#workbench-game').isVisible(), false);
  for (const id of ['#event-board', '#evaluation-gauge', '#white-clock', '#black-clock']) {
    const rect = await page.locator(id).boundingBox();
    assert.ok(rect.y >= 0 && rect.y + rect.height <= 720, id + ' fits above the fold: ' + JSON.stringify(rect));
  }
  const layout = await page.locator('#round-rail button:first-child').evaluate(button => Array.from(button.children, child => child.getBoundingClientRect().y));
  assert.ok(Math.abs(layout[0] - layout[1]) < 4, 'Round number and result occupy one line');
  await page.evaluate(async () => {
    const { soundEffects } = await import('/analysis/sound-effects.js?v=20261025-v115');
    window.moveSounds = [];
    soundEffects.playSoundForMove = san => { if (soundEffects.enabled) window.moveSounds.push(san); };
  });
  await page.keyboard.press('Home');
  assert.equal(await page.locator('#ply-note').innerText(), '0 / 3');
  await page.keyboard.press('k');
  assert.equal(await page.locator('#ply-note').innerText(), '1 / 3');
  assert.deepEqual(await page.evaluate(() => window.moveSounds), ['e4']);
  await page.keyboard.press('m');
  assert.equal(await page.locator('#sound').getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#ply-note').innerText(), '2 / 3');
  assert.deepEqual(await page.evaluate(() => window.moveSounds), ['e4']);
  await page.keyboard.press('M');
  assert.equal(await page.locator('#sound').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('F');
  assert.equal(await page.locator('#board-frame').evaluate(frame => frame.previousElementSibling.id), 'white-seat');
  await page.keyboard.press('F');
  await page.keyboard.press('j');
  assert.equal(await page.locator('#ply-note').innerText(), '1 / 3');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#play').getAttribute('aria-pressed'), 'true');
  await page.clock.fastForward(1200);
  assert.equal(await page.locator('#ply-note').innerText(), '2 / 3');
  await page.keyboard.press('End');
  assert.equal(await page.locator('#ply-note').innerText(), '3 / 3');
  assert.equal(await page.locator('#play').getAttribute('aria-pressed'), 'false');
  await page.locator('#btn-settings').click();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('#ply-note').innerText(), '3 / 3');
  assert.equal(await page.locator('#event-elo').inputValue(), '2600');
  assert.equal(await page.locator('#live-maia').inputValue(), '23m');
  assert.equal(await page.locator('#live-sf').inputValue(), 'lite');
  await page.locator('#setting-sf-arrows').uncheck();
  await page.waitForFunction(() => !document.querySelector('#event-board [data-role="sf"]'));
  assert.equal(await page.locator('#event-board [data-role="maia"]').count(), 1);
  await page.locator('#setting-sf-arrows').check();
  await page.locator('#live-settings button').click();
  assert.equal(await page.locator('#round-rail button').count(), 14);
  assert.equal(await page.locator('#round-rail button[aria-current]').getAttribute('data-round'), current.id);
  assert.match(await page.locator('#white-seat').innerText(), /辛达罗夫/);
  assert.match(await page.locator('#black-seat').innerText(), /古克什/);
  await page.locator('#copy-live-link').click();
  const copied = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  assert.equal(copied.searchParams.get('round'), current.id);
  assert.equal(copied.searchParams.get('ply'), '3');
  assert.equal(copied.searchParams.get('orientation'), 'white');
  await page.locator('#moment').click();
  await page.locator('#share-card-dialog[open]').waitFor();
  await page.locator('#share-card-canvas:visible').waitFor();
  assert.equal(await page.locator('#share-card-canvas').evaluate(el => el.width), 1080);
  await page.locator('#btn-close-share-card').click();
  assert.equal(await page.locator('#event-board .maia-square').count(), 64);
  await page.evaluate(() => {
    window.holdMoment = window.holdScores = window.nonBlind = true;
    window.raceLabels = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.raceLabels.push(String(text));
      return fillText.call(this, text, ...args);
    };
  });
  await page.locator('#previous').click();
  await page.locator('#maia-line .candidate-probability').getByText('55.0%').waitFor();
  await page.locator('#moment').click();
  await page.locator('#share-card-dialog[open]').waitFor();
  assert.equal(await page.locator('#btn-share-card-link').isEnabled(), true);
  assert.equal(await page.locator('#btn-share-card-download').isDisabled(), true);
  await page.waitForFunction(() => !!window.releaseMoment);
  assert.equal(await page.evaluate(() => !!window.releaseScores), false, 'Classification starts before the supplementary search');
  await page.evaluate(() => window.releaseMoment());
  await page.waitForFunction(() => !!window.releaseScores);
  assert.equal(await page.locator('#share-card-canvas').isVisible(), false);
  await page.evaluate(() => window.releaseScores());
  await page.locator('#share-card-canvas:visible').waitFor();
  assert.ok(await page.evaluate(() => window.raceLabels.includes('神之一手') && !window.raceLabels.includes('全分段盲区')));
  await page.locator('#btn-close-share-card').click();
  await page.evaluate(() => { window.nonBlind = false; });
  await page.locator('#latest').click();
  assert.equal(await page.locator('#white-clock').innerText(), '1:57:33');
  const blackBefore = await page.locator('#black-clock').innerText();
  await page.clock.fastForward(2000);
  assert.notEqual(await page.locator('#black-clock').innerText(), blackBefore);
  assert.equal(await page.locator('#black-seat').getAttribute('data-to-move'), 'true');
  assert.equal(await page.locator('#white-clock').innerText(), '1:57:33');
  await page.locator('#previous').click();
  assert.equal(await page.locator('#black-clock').innerText(), '1:58:52');
  assert.equal(await page.locator('#white-clock').innerText(), '1:59:32');
  assert.equal(await page.locator('#black-seat').getAttribute('data-to-move'), 'false');
  const square = name => page.locator('#event-board [data-square="' + name + '"]');
  const drag = async (from, to, button, shift = false) => {
    const a = await square(from).boundingBox(), b = await square(to).boundingBox();
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down({ button });
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up({ button });
    if (shift) await page.keyboard.up('Shift');
  };
  await drag('g1', 'f3', 'right');
  assert.equal(await page.locator('.study-annotations line').count(), 1);
  await drag('g1', 'f3', 'right', true);
  assert.equal(await page.locator('#ply-note').innerText(), '试走变化');
  assert.match(await page.locator('.study-annotations').textContent(), /!!/);
  await page.locator('#sf-line strong').getByText('Nc6').waitFor();
  await page.locator('#flip-board').click();
  assert.equal(await page.locator('#board-frame').evaluate(element => element.previousElementSibling.id), 'white-seat');
  assert.ok(await page.locator('#evaluation-gauge').evaluate(el => el.classList.contains('flipped')));
  assert.equal(await page.locator('#workbench-game').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => window.liveEngineSettings), { maiaVariant: '23m', stockfishVariant: 'lite', depth: 18, elo: 2600 });
  assert.equal(await page.locator('#maia-progress').evaluate(el => el.value), 46);
  await page.locator('#moment').click();
  await page.locator('#share-card-dialog[open]').waitFor();
  await page.locator('#btn-share-card-link:not([disabled])').waitFor();
  await page.locator('#btn-share-card-link').click();
  const branchLink = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  assert.equal(branchLink.searchParams.get('ply'), '2');
  assert.equal(branchLink.searchParams.get('line'), 'g1f3');
  assert.equal(branchLink.searchParams.get('orientation'), 'black');
  await page.locator('#share-card-canvas:visible').waitFor();
  assert.equal(await page.locator('#share-card-qr-note').isHidden(), true);
  await assertPosterQr(page, branchLink.href);
  const recipient = await context.newPage();
  await recipient.goto(origin + '/live/' + branchLink.search);
  await recipient.locator('#ply-note').getByText('试走变化').waitFor();
  assert.equal(await recipient.locator('#event-board [data-square="f3"] .maia-piece').count(), 1);
  assert.equal(await recipient.locator('#board-frame').evaluate(frame => frame.previousElementSibling.id), 'white-seat');
  assert.equal(await recipient.locator('#evaluation-gauge').evaluate(el => el.classList.contains('flipped')), true);
  const legalBranch = new URL(branchLink);
  legalBranch.searchParams.delete('orientation');
  await recipient.goto(origin + '/live/' + legalBranch.search);
  await recipient.locator('#ply-note').getByText('试走变化').waitFor();
  assert.equal(await recipient.locator('#board-frame').evaluate(frame => frame.previousElementSibling.id), 'black-seat');
  branchLink.searchParams.set('line', 'g1g6');
  await recipient.goto(origin + '/live/' + branchLink.search);
  await recipient.locator('#live-link-status').getByText('此链接中的试走变化无法在当前棋谱上重现。').waitFor();
  assert.equal(await recipient.locator('#event-board [data-square="g1"] .maia-piece').count(), 1);
  await recipient.close();
  await page.locator('#btn-close-share-card').click();

  const longBranch = await context.newPage();
  await longBranch.addInitScript(() => {
    window.partialTrendBand = 1800;
    window.heldTrendBand = 600;
  });
  const gameQuery = new URLSearchParams({ event: 'wcc2026', round: current.id, lang: 'en', ply: '0', orientation: 'black' });
  const gameLink = 'https://chessdiff.com/live/?' + gameQuery;
  const line128 = Array.from({ length: 32 }, () => 'g1f3.g8f6.f3g1.f6g8').join('.');
  gameQuery.set('line', line128);
  gameQuery.set('base', ChessBoard.INITIAL_FEN);
  await longBranch.goto(origin + '/live/?' + gameQuery);
  await longBranch.locator('#ply-note').getByText('Variation', { exact: true }).waitFor();
  await longBranch.locator('#maia-line strong').filter({ hasNotText: '—' }).waitFor();
  await longBranch.locator('#trend-toggle').click();
  await longBranch.waitForFunction(() => typeof window.releaseTrendBand === 'function');
  assert.equal(await longBranch.evaluate(() => window.sampleMaiaRequests.filter(elo => elo === 1800).length), 1);
  await longBranch.locator('#live-trend form button').click();
  await longBranch.locator('#moment').click();
  await longBranch.locator('#share-card-qr-note').getByText(/Copy the link to share the full variation/).waitFor();
  await longBranch.locator('#btn-share-card-link').click();
  const fullLink = await longBranch.evaluate(() => navigator.clipboard.readText());
  assert.equal(fullLink, 'https://chessdiff.com/live/?' + gameQuery);
  assert.ok(fullLink.length > 600);
  await longBranch.evaluate(() => window.releaseTrendBand());
  await longBranch.locator('#share-card-canvas:visible').waitFor();
  assert.deepEqual(await longBranch.evaluate(() => window.sampleMaiaRequests), [2200, 1800, 1400, 1000, 600, 1800]);
  await assertPosterQr(longBranch, gameLink);
  if (process.env.LIVE_SCREENSHOTS) {
    mkdirSync(process.env.LIVE_SCREENSHOTS, { recursive: true });
    const download = longBranch.waitForEvent('download');
    await longBranch.locator('#btn-share-card-download').click();
    await (await download).saveAs(path.join(process.env.LIVE_SCREENSHOTS, 'long-variation.png'));
  }
  await longBranch.close();

  line += ' Nc6 { [%clk 0:04:59] }';
  updatedAt = await page.evaluate(() => Date.now() + 11000);
  await page.clock.fastForward(11000);
  await page.locator('#new-move').waitFor();
  assert.equal(await page.locator('#ply-note').innerText(), '试走变化');
  assert.equal(await page.locator('#event-board [data-square="f3"] .maia-piece').count(), 1);
  await page.locator('#new-move').click();
  assert.equal(await page.locator('#ply-note').innerText(), '4 / 4');
  await page.locator('#intuition-tag').getByText('Nc6 · 神之一手').waitFor();
  assert.equal(await page.locator('#sf-line strong').innerText(), 'Bb5');
  assert.equal(await page.locator('#sf-line .candidate-score').innerText(), '+0.35');
  assert.equal(await page.locator('#black-clock').innerText(), '4:59');
  assert.equal(await page.locator('#black-clock').getAttribute('data-low'), 'true');
  assert.equal(await page.locator('#white-seat').getAttribute('data-to-move'), 'true');
  await page.evaluate(() => { window.missingTrendSample = window.lowCurve = true; });
  await page.locator('#moment').click();
  await page.locator('#share-card-retry').waitFor();
  assert.equal(await page.locator('#share-card-canvas').isVisible(), false);
  assert.equal(await page.locator('#btn-share-card-copy').isDisabled(), true);
  assert.match(await page.locator('#share-card-status').innerText(), /再试一次/);
  await page.locator('#btn-close-share-card').click();
  await page.locator('#trend-toggle').click();
  assert.equal(await page.locator('#trend-board .maia-square').count(), 64);
  assert.equal(await page.locator('#trend-board [data-role="sf"]').count(), 1);
  await page.locator('#trend-status').getByText('已完成 5/6 档', { exact: false }).waitFor();
  assert.equal(await page.locator('#trend-conclusion').isVisible(), false);
  await page.evaluate(() => { window.missingTrendSample = false; });
  await page.locator('#trend-retry').click();
  await page.locator('#trend-status').getByText('已完成 6/6 档', { exact: false }).waitFor();
  assert.equal(await page.locator('#trend-chart circle').count(), 24);
  assert.equal(await page.locator('#trend-legend button').count(), 4);
  const sfLegend = page.locator('#trend-legend').getByRole('button', { name: '★ Bb5' });
  await sfLegend.click();
  assert.equal(await page.locator('#trend-legend button[aria-pressed="true"]').innerText(), '★ Bb5');
  assert.equal(await page.locator('#trend-chart .trend-muted').count(), 3);
  assert.equal(await page.locator('#trend-chart .trend-sf.trend-muted').count(), 0);
  await page.locator('#trend-data-view').click();
  assert.equal(await page.locator('#trend-data tbody tr').count(), 6);
  assert.equal(await page.locator('#trend-data tbody tr:first-child td[data-uci="f1b5"]').innerText(), '1.0%');
  assert.equal(await page.locator('#trend-data tbody tr:first-child td.trend-muted').count(), 3);
  await sfLegend.click();
  assert.match(await page.locator('#trend-conclusion').innerText(), /全分段盲区.*Bb5/);
  await page.locator('#trend-chart-view').click();
  assert.equal(await page.locator('#trend-chart').isVisible(), true);
  await page.locator('#live-trend form button').click();
  await page.evaluate(() => {
    window.cardText = [];
    window.cardNoteY = null;
    window.chartTitleInk = null;
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.cardText.push(String(text));
      if (text === 'Almost nobody finds it') window.cardNoteY = args[1];
      if (text === 'Human perspective · Moves by rating') window.chartTitleInk = this.fillStyle;
      return fillText.call(this, text, ...args);
    };
  });
  await page.locator('#language').selectOption('en');
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  const cachedSamples = await page.evaluate(() => window.sampleMaiaRequests.length);
  await page.locator('#moment').click();
  await page.locator('#share-card-dialog[open]').waitFor();
  await page.locator('#share-card-canvas:visible').waitFor();
  assert.equal(await page.locator('#share-card-canvas').evaluate(el => el.height), 1560);
  assert.equal(await page.evaluate(() => window.sampleMaiaRequests.length), cachedSamples);
  await page.locator('#btn-share-card-link').click();
  assert.equal(new URL(await page.evaluate(() => navigator.clipboard.readText())).searchParams.get('ply'), '4');
  await page.locator('#btn-share-card-copy').click();
  await page.locator('#share-card-status').getByText('Poster copied', { exact: true }).waitFor();
  assert.ok(await page.evaluate(async () => (await navigator.clipboard.read()).some(item => item.types.includes('image/png'))));
  assert.equal(await page.locator('[data-share-format], [data-share-content]').count(), 0);
  const posterText = await page.evaluate(() => window.cardText);
  assert.ok(posterText.some(text => /^2… .* · /.test(text)), 'The headline names the played move and Black');
  assert.ok(posterText.includes('Across-rating blind spot'));
  assert.ok(posterText.includes('Almost nobody finds it'));
  assert.ok(posterText.some(text => text.startsWith('Engine pick ')) && posterText.some(text => text.startsWith('Human instinct ')));
  const chartLegend = posterText.filter(text => text.includes('% → '));
  assert.equal(chartLegend.length, 4);
  assert.ok(chartLegend.some(text => text.startsWith('★ Bb5  1.0% → ')));
  assert.ok(chartLegend.some(text => text.startsWith('M ')));
  assert.ok(posterText.includes('Human perspective · Moves by rating'));
  assert.equal(await page.evaluate(() => window.chartTitleInk), '#193129', 'Chart title has dark ink against the light chart card');
  assert.ok(posterText.includes('Scan to try this move on chessdiff.com'));
  assert.ok(!posterText.some(text => text.startsWith('At 2600 Elo')));
  assert.ok(await page.evaluate(() => window.cardText.includes('600') && window.cardText.includes('2600')));
  const noteY = await page.evaluate(() => window.cardNoteY);
  const lowMaiaLineY = 1144 + (100 - 24) * 1.16 * 1.2;
  assert.ok(noteY !== null && noteY + 23 < lowMaiaLineY, 'Blind-spot note stays above the low Maia curve');
  if (process.env.LIVE_SCREENSHOTS) {
    mkdirSync(process.env.LIVE_SCREENSHOTS, { recursive: true });
    await page.locator('#share-card-canvas').screenshot({ path: path.join(process.env.LIVE_SCREENSHOTS, 'poster.png') });
  }
  const perspectiveDownload = page.waitForEvent('download');
  await page.locator('#btn-share-card-download').click();
  const posterFile = await perspectiveDownload;
  assert.equal(posterFile.suggestedFilename(), 'chessdiff-wcc-' + current.id + '-4-poster.png');
  if (process.env.LIVE_SCREENSHOTS) await posterFile.saveAs(path.join(process.env.LIVE_SCREENSHOTS, 'poster-full.png'));
  await page.locator('#btn-close-share-card').click();
  await page.locator('#language').selectOption('zh');
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
  await page.evaluate(() => { window.holdAssessment = true; });
  await page.locator('#previous').click();
  assert.equal(await page.locator('#live-trend').isVisible(), false);
  await page.waitForFunction(() => !!window.finishAssessment);
  await page.evaluate(() => {
    for (const hidden of [true, false]) {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }
    window.finishAssessment();
  });
  await page.locator('#sf-line strong').getByText('Nc6').waitFor();
  assert.ok(await page.evaluate(fen => window.positionRequests.filter(request => request === fen).length >= 4, expectedFen));
  await drag('b8', 'c6', 'left');
  assert.equal(await page.locator('#ply-note').innerText(), '试走变化');
  await page.locator('#event-moves button[data-ply="2"]').click();
  await square('g1').click();
  await square('f3').click();
  assert.equal(await page.locator('#ply-note').innerText(), '试走变化');
  await page.evaluate(() => { window.cardText = []; });
  await page.locator('#moment').click();
  await page.locator('#share-card-canvas:visible').waitFor();
  assert.ok(await page.evaluate(() => window.cardText.includes('如果改走 Nf3？')));
  await page.locator('#btn-close-share-card').click();
  if (process.env.LIVE_SCREENSHOTS) {
    mkdirSync(process.env.LIVE_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.LIVE_SCREENSHOTS, 'desktop.png'), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 710 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Mobile page stays within the viewport');
  const board = await page.locator('#event-board').boundingBox();
  assert.equal(board.width, board.height);
  assert.equal(board.width, 390);
  assert.equal(await page.locator('#sf-candidates .candidate-line:visible').count(), 1);
  await page.locator('#show-lines').click();
  assert.equal(await page.locator('#sf-candidates .candidate-line:visible').count(), 3);
  assert.equal(await page.locator('#maia-candidates .candidate-line:visible').count(), 3);
  assert.equal(await page.locator('#sf-candidates .candidate-line').first().evaluate(row => getComputedStyle(row).gridTemplateColumns.split(' ')[0]), '52px');
  await page.locator('#show-lines').click();
  if (process.env.LIVE_SCREENSHOTS) {
    await page.screenshot({ path: path.join(process.env.LIVE_SCREENSHOTS, 'mobile.png'), fullPage: true });
  }
  await page.setViewportSize({ width: 360, height: 710 });
  await page.locator('#round-rail button[data-round="' + rounds[1].id + '"]').click();
  await page.locator('#round-countdown').waitFor();
  assert.equal(await page.locator('#event-status').isVisible(), false);
  assert.ok(await page.locator('#round-countdown').evaluate(element => element.getBoundingClientRect().right <= innerWidth));
  const countdown = await page.locator('#round-countdown').innerText();
  assert.match(countdown, /距开赛 \d{2,}:\d{2}:\d{2}/);
  await page.clock.fastForward(1100);
  assert.notEqual(await page.locator('#round-countdown').innerText(), countdown);
  assert.equal(await page.locator('#event-moves button').count(), 0);
  await page.locator('#analyze').click();
  assert.equal(await page.locator('#sf-line strong').innerText(), '—');
  await page.locator('#moment').click();
  await page.locator('#share-card-dialog[open]').waitFor();
  await page.locator('#share-card-retry').click();
  await page.locator('#share-card-canvas:visible').waitFor();
  assert.ok(await page.evaluate(() => window.cardText.includes('第 2 局 · 即将开战')));
  await page.locator('#btn-share-card-link:not([disabled])').waitFor();
  await page.locator('#btn-share-card-link').click();
  assert.equal(new URL(await page.evaluate(() => navigator.clipboard.readText())).searchParams.get('ply'), '0');
  await page.locator('#btn-close-share-card').click();
  finished = true;
  await page.locator('#round-rail button[data-round="' + current.id + '"]').click();
  await page.locator('#workbench-game').getByText('查看免费完整分析报告').waitFor();
  assert.equal(await page.locator('#event-status').isVisible(), true);
  assert.match(await page.locator('#round-rail button[aria-current]').innerText(), /½–½/);
  assert.match(await page.locator('#workbench-game').getAttribute('href'), /^\/analysis\/#pgn=/);
  assert.deepEqual(issues, []);
  await page.locator('#btn-settings').click();
  await page.locator('#live-maia').selectOption('79m');
  await page.locator('#live-sf').selectOption('standard');
  const other = await page.context().newPage();
  await other.goto(origin + '/analysis/');
  const synced = await other.evaluate(async () => (await import('/engine/engine-preferences.js')).getSavedPreferences());
  assert.equal(synced.maiaVariant, '79m');
  assert.equal(synced.stockfishVariant, 'standard');
  await other.evaluate(async () => (await import('/engine/engine-preferences.js')).savePreferences({ maiaVariant: '5m' }));
  await page.waitForFunction(() => document.querySelector('#live-maia').value === '5m');

  finished = false;
  line += ' 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. c4 c6 12. Nc3 Bb7';
  const mobile = await browser.newContext({ viewport: { width: 390, height: 710 }, hasTouch: true, isMobile: true });
  await mockBroadcast(mobile);
  await mockEngines(mobile);
  const phone = await mobile.newPage();
  phone.on('pageerror', error => issues.push(error.message));
  await phone.goto(origin + '/live/?lang=en');
  await phone.locator('#event-moves [data-ply="24"]').waitFor({ state: 'attached' });
  await phone.locator('#load-maia:not([disabled])').waitFor();
  await phone.waitForFunction(() => window.liveMaiaMode === 'off');
  assert.equal(await phone.evaluate(() => window.liveMaiaMode), 'off');
  assert.deepEqual(await phone.evaluate(() => window.liveEngineSettings),
    { maiaVariant: '5m', stockfishVariant: 'lite', depth: 18, elo: 2600 });
  assert.match(await phone.locator('#load-maia').getAttribute('aria-label'), /5M.*28 MiB/);
  assert.match(await phone.locator('#match-score').innerText(), /SIN\s+0 – 0\s+GUK/);
  assert.equal(await phone.locator('#event-board').evaluate(element => getComputedStyle(element).touchAction), 'pan-y pinch-zoom');
  assert.equal(await phone.locator('#event-board .maia-chessboard').evaluate(element => getComputedStyle(element).touchAction), 'pan-y pinch-zoom');
  for (const selector of ['body', '#previous', '#next', '#event-moves', '#round-rail']) {
    assert.equal(await phone.locator(selector).evaluate(element => getComputedStyle(element).touchAction), 'manipulation');
  }
  const phoneLayout = await phone.evaluate(() => Object.fromEntries([
    'event-moves', 'event-board', 'black-clock', 'white-clock', 'engine-lines', 'round-controls'
  ].map(id => {
    const element = id === 'round-controls' ? document.querySelector('.round-controls') : document.getElementById(id);
    const { x, y, width, height, bottom } = element.getBoundingClientRect();
    return [id, { x, y, width, height, bottom }];
  })));
  assert.equal(phoneLayout['event-board'].x, 0);
  assert.equal(phoneLayout['event-board'].width, 390);
  assert.ok(phoneLayout['event-moves'].height <= 34);
  assert.ok(Object.values(phoneLayout).every(rect => rect.y >= 0 && rect.bottom <= 710), JSON.stringify(phoneLayout));
  assert.equal(await phone.locator('#copy-live-link').isVisible(), false);
  assert.equal(await phone.locator('#event-moves').evaluate(element => element.scrollLeft > 0), true);
  assert.equal(await phone.locator('#trend-mobile-slot #trend-toggle').isVisible(), true);
  assert.equal(await phone.locator('#first').isVisible(), false);
  const initialPly = await phone.locator('#ply-note').innerText();
  const previous = await phone.locator('#previous').boundingBox();
  for (let count = 0; count < 2; count++) {
    await phone.touchscreen.tap(previous.x + previous.width / 2, previous.y + previous.height / 2);
  }
  assert.equal(Number.parseInt(await phone.locator('#ply-note').innerText(), 10), Number.parseInt(initialPly, 10) - 2);
  assert.equal(await phone.evaluate(() => visualViewport.scale), 1);
  await phone.keyboard.press('Home');
  const touch = await mobile.newCDPSession(phone);
  const center = async square => {
    const box = await phone.locator('#event-board [data-square="' + square + '"]').boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await center('d2')] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [await center('d3')] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [await center('d4')] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await touch.detach();
  await phone.waitForFunction(() => scrollY > 0);
  assert.equal(await phone.locator('#event-board [data-square="d2"] .maia-piece:visible').count(), 1);
  assert.equal(await phone.locator('#event-board [data-square="d4"] .maia-piece:visible').count(), 0);
  await phone.evaluate(() => scrollTo(0, 0));
  await phone.locator('#event-board [data-square="d2"]').tap();
  await phone.locator('#event-board [data-square="d4"]').tap();
  await phone.locator('#ply-note').getByText('Variation').waitFor();
  await phone.locator('#moment').click();
  await phone.locator('#share-card-dialog[open]').waitFor();
  assert.equal(await phone.locator('#share-card-canvas').isVisible(), false);
  assert.equal(await phone.locator('#btn-share-card-download').isDisabled(), true);
  assert.match(await phone.locator('#share-card-retry').innerText(), /5M.*28 MiB/);
  await phone.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('Clipboard unavailable'); };
  });
  await phone.locator('#btn-share-card-link').click();
  const manual = phone.locator('#share-card-link-field');
  await manual.waitFor();
  const copiedVariation = new URL(await manual.inputValue());
  assert.equal(copiedVariation.searchParams.get('line'), 'd2d4');
  assert.match(await phone.locator('#share-card-retry').innerText(), /5M.*28 MiB/);
  assert.equal(await phone.evaluate(() => window.liveMaiaMode), 'off');
  await phone.locator('#btn-close-share-card').click();
  await phone.locator('#return-game').tap();
  assert.equal(await phone.locator('#ply-note').innerText(), '0 / 24');
  assert.equal(await phone.locator('#return-game').isVisible(), false);
  assert.equal(await phone.locator('#event-board [data-square="d2"] .maia-piece:visible').count(), 1);
  await phone.locator('#trend-toggle').tap();
  await phone.locator('#live-trend[open]').waitFor();
  assert.match(await phone.locator('#trend-enable').innerText(), /5M.*28 MiB/);
  assert.equal(await phone.evaluate(() => window.liveMaiaMode), 'off');
  await phone.locator('#trend-enable').click();
  await phone.locator('#trend-status').getByText('6/6 rating bands', { exact: false }).waitFor();
  assert.equal(await phone.locator('#trend-chart').isVisible(), true);
  await phone.locator('#live-trend form button').click();
  await phone.locator('#moment').click();
  await phone.locator('#share-card-canvas:visible').waitFor();
  assert.equal(await phone.locator('#share-card-canvas').evaluate(element => element.height), 1560);
  await phone.locator('#btn-close-share-card').click();
  await phone.locator('#trend-toggle:not([disabled])').waitFor();
  assert.equal(await phone.evaluate(() => window.liveMaiaMode), 'download');

  await phone.evaluate(async () => {
    const { ModelCache } = await import('/engine/model-cache.js');
    const { getModelCacheKey } = await import('/engine/model-loader.js');
    await ModelCache.saveModel(getModelCacheKey('https://weights.chessdiff.com/maia3_23m.bin'), new ArrayBuffer(8));
    await (await import('/engine/engine-preferences.js')).savePreferences({ stockfishVariant: 'standard' });
  });
  await phone.reload();
  await phone.waitForFunction(() => window.liveMaiaMode === 'cache');
  await phone.locator('#maia-line .candidate-probability').getByText('55.0%').waitFor();
  assert.equal(await phone.evaluate(() => window.liveMaiaMode), 'cache');
  assert.deepEqual(await phone.evaluate(() => window.liveEngineSettings),
    { maiaVariant: '23m', stockfishVariant: 'lite', depth: 18, elo: 2600 });
  assert.equal(await phone.locator('#load-maia').isVisible(), false);
  const coldShared = await browser.newContext({ viewport: { width: 390, height: 710 }, isMobile: true, hasTouch: true });
  const cold = await coldShared.newPage();
  const downloads = [];
  cold.on('request', request => {
    if (/weights\.(?:chessdiff|4chess)|engines\.js|stockfish.*wasm|maia-worker/.test(request.url())) downloads.push(request.url());
  });
  await mockBroadcast(coldShared);
  let sharedReady = false;
  const mockShared = async route => {
    const params = new URL(route.request().url()).searchParams;
    const round = params.get('round');
    if (!sharedReady) return route.fulfill({ status: 202, json: { status: 'pending' } });
    const { initialFen, moves } = parseRoundPgn(pgn(round === current.id ? line : ''), event)[0];
    const ply = Number(params.get('ply'));
    const fen = moves[ply - 1]?.fen ?? initialFen;
    const legal = new ChessBoard(fen).getLegalMoves();
    const policies = Object.fromEntries(LIVE_ANALYSIS_RATINGS.map(elo => [elo,
      Object.fromEntries(legal.map(({ uci }) => [uci, 1 / legal.length]))
    ]));
    return route.fulfill({ json: { status: 'ready', round, ply, fen, version: LIVE_ANALYSIS_VERSION,
      key: await livePositionKey(initialFen, moves, ply),
      result: { engine: 'Stockfish 19', model: 'maia3-79m', policies,
        lines: legal.slice(0, 3).map(({ uci }) => ({ cp: 10, mate: null, depth: 24, uci, pv: [uci] })) }
    } });
  };
  await coldShared.route('**/api/live/analysis?*', mockShared);
  await cold.clock.install();
  await cold.goto(origin + '/live/?lang=en&ply=3');
  await cold.locator('#engine-note').getByText('Waiting for shared analysis.').waitFor();
  assert.equal(await cold.locator('#load-maia').isHidden(), true);
  await cold.locator('#moment').click();
  await cold.locator('#share-card-status').getByText('Waiting for shared analysis.').waitFor();
  assert.equal(await cold.locator('#btn-share-card-link').isEnabled(), true);
  sharedReady = true;
  await cold.clock.fastForward(9000);
  await cold.locator('#share-card-canvas:visible').waitFor();
  assert.equal(await cold.locator('#engine-note').getByText(/Cloud Stockfish D24/).count(), 1);
  assert.deepEqual(downloads, [], 'Shared result, six-band curve and poster load no browser engine assets');
  await coldShared.close();

  sharedReady = false;
  await phone.context().route('**/api/live/analysis?*', mockShared);
  await phone.clock.install();
  await phone.goto(origin + '/live/?lang=en&round=' + rounds[1].id + '&ply=0');
  await phone.locator('#maia-line .candidate-probability').getByText('55.0%').waitFor();
  assert.equal(await phone.evaluate(() => window.liveMaiaMode), 'cache');
  sharedReady = true;
  await phone.clock.fastForward(9000);
  await phone.locator('#engine-note').getByText(/Cloud Stockfish D24/).waitFor();
  await phone.context().unroute('**/api/live/analysis?*', mockShared);
  for (const [rank, label, role] of [[0, '★ M Nc6', 'consensus'], [1, '★ Nc6', 'sf']]) {
    const duplicate = await context.newPage();
    await duplicate.addInitScript(rank => {
      window.sharedCandidateRank = rank;
      window.nonBlind = true;
      window.posterMoves = [];
      const original = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        if (String(text).includes('% → ')) window.posterMoves.push(String(text));
        return original.call(this, text, ...args);
      };
    }, rank);
    await duplicate.goto(origin + '/live/?lang=en&ply=3');
    await duplicate.locator('#maia-line .candidate-probability').getByText('55.0%').waitFor();
    await duplicate.locator('#trend-toggle').click();
    await duplicate.locator('#trend-status').getByText('6/6 rating bands', { exact: false }).waitFor();
    assert.equal(await duplicate.locator('#trend-chart g[data-uci]').count(), 3);
    assert.equal(await duplicate.locator('#trend-chart g[data-uci="b8c6"]').count(), 1);
    assert.equal(await duplicate.locator('#trend-chart g[data-uci="b8c6"].trend-' + role).count(), 1);
    assert.equal(await duplicate.locator('#trend-legend button[data-uci="b8c6"]').innerText(), label);
    await duplicate.locator('#live-trend form button').click();
    await duplicate.locator('#moment').click();
    await duplicate.locator('#share-card-canvas:visible').waitFor();
    const labels = await duplicate.evaluate(() => window.posterMoves);
    assert.equal(labels.length, 3);
    assert.ok(labels.some(text => text.startsWith(label + ' ')));
    await duplicate.close();
  }
  await phone.setViewportSize({ width: 320, height: 710 });
  const narrow = await phone.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > innerWidth,
    titleWidth: document.getElementById('title').getBoundingClientRect().width
  }));
  assert.equal(narrow.overflow, false, '320px English header has no horizontal overflow');
  assert.ok(narrow.titleWidth > 20, '320px English header keeps event title visible: ' + narrow.titleWidth);

  for (const locale of ['ru', 'pt-BR']) {
    await phone.locator('#language').selectOption(locale);
    await phone.waitForFunction(expected => document.documentElement.lang.toLowerCase().startsWith(expected.toLowerCase().split('-')[0]), locale);
    const reflow = await phone.evaluate(() => {
      const btn = document.getElementById('load-maia');
      const group = btn?.closest('.maia-group');
      const btnRect = btn?.getBoundingClientRect();
      const groupRect = group?.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth,
        btnFits: !btn || btn.hidden || !groupRect || btnRect.right <= groupRect.right + 1
      };
    });
    assert.ok(reflow.scrollWidth <= reflow.innerWidth, `320px ${locale} /live/ must not overflow (${reflow.scrollWidth} > ${reflow.innerWidth})`);
    assert.equal(reflow.btnFits, true, `320px ${locale} #load-maia must fit inside .maia-group`);
  }

  // Language continuity from localStorage + rapid de->fr switch race guard
  const langCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await mockEngines(langCtx);
  await langCtx.route('**/api/live/event?*', route => route.fulfill({ json: eventView('wcc2026', event, rounds, new Map([[current.id, { games: parseRoundPgn(pgn(line), event) }]]), updatedAt) }));
  await langCtx.route('**/api/live/round?*', route => {
    const roundId = new URL(route.request().url()).searchParams.get('id');
    return route.fulfill({ json: { ...parseRoundPgn(pgn(line), event)[0], roundId, updatedAt, roundName: 'Game 1', status: 'live' } });
  });
  let releaseDelayedDe = null;
  const waitForDelayedDe = () => new Promise(resolve => {
    const check = () => (releaseDelayedDe ? resolve() : setTimeout(check, 20));
    check();
  });
  await langCtx.route('**/locales/de/live.json*', async route => {
    await new Promise(resolve => { releaseDelayedDe = resolve; });
    await route.continue();
  });
  const langPage = await langCtx.newPage();
  langPage.on('pageerror', error => issues.push(error.message));
  await langPage.addInitScript(() => localStorage.setItem('maia3_lang', 'es'));
  await langPage.goto(origin + '/live/');
  await langPage.waitForFunction(() => document.documentElement.lang === 'es');
  // Now trigger rapid de -> fr while de live.json is delayed
  const deSelectPromise = langPage.locator('#language').selectOption('de');
  await waitForDelayedDe();
  await langPage.locator('#language').selectOption('fr');
  await langPage.waitForFunction(() => document.documentElement.lang === 'fr');
  releaseDelayedDe();
  releaseDelayedDe = null;
  await deSelectPromise;
  await langPage.waitForTimeout(100);
  assert.equal(await langPage.evaluate(() => document.documentElement.lang), 'fr');
  assert.equal(await langPage.evaluate(() => new URLSearchParams(location.search).get('lang')), 'fr');
  assert.equal(await langPage.evaluate(() => localStorage.getItem('maia3_lang')), 'fr');
  // After manual switch to pl, external preference change to it still syncs the live page.
  await langPage.locator('#language').selectOption('pl');
  await langPage.waitForFunction(() => document.documentElement.lang === 'pl');
  await langPage.evaluate(() => {
    const next = JSON.stringify({ ...JSON.parse(localStorage.getItem('diverge_preferences') || '{}'), maia3_lang: 'it' });
    localStorage.setItem('diverge_preferences', next);
    localStorage.setItem('maia3_lang', 'it');
    window.dispatchEvent(new StorageEvent('storage', { key: 'diverge_preferences', newValue: next }));
  });
  await langPage.waitForFunction(() => document.documentElement.lang === 'it');
  // Explicit ?lang=fr stays locked without overwriting global preference.
  const lockedLangPage = await langCtx.newPage();
  await lockedLangPage.goto(origin + '/live/?lang=fr');
  await lockedLangPage.waitForFunction(() => document.documentElement.lang === 'fr');
  await lockedLangPage.waitForTimeout(100);
  assert.equal(await lockedLangPage.evaluate(() => document.documentElement.lang), 'fr');
  assert.equal(await lockedLangPage.evaluate(() => localStorage.getItem('maia3_lang')), 'it');
  await lockedLangPage.close();
  await langCtx.close();

  let phase = 'intermission';
  const intermissionRounds = rounds.map((round, index) => ({
    ...round,
    startsAt: index === 0 ? current.startsAt - 3600_000 : current.startsAt + 3600_000
  }));
  const autoCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const autoPage = await autoCtx.newPage();
  autoPage.on('pageerror', error => issues.push(error.message));
  await autoPage.clock.install({ time: current.startsAt });
  await autoCtx.route('**/api/live/event?*', route => {
    const g1Raw = pgn(line).replace('[Result "*"]', '[Result "1/2-1/2"]').replace(/\*$/, '1/2-1/2');
    const g1 = { games: parseRoundPgn(g1Raw, event) };
    const map = new Map([[intermissionRounds[0].id, g1]]);
    if (phase === 'live') map.set(intermissionRounds[1].id, { games: parseRoundPgn(pgn('1. d4'), event) });
    return route.fulfill({ json: eventView('wcc2026', event, intermissionRounds, map, phase === 'live' ? intermissionRounds[1].startsAt + 1000 : current.startsAt) });
  });
  await autoCtx.route('**/api/live/round?*', route => {
    const roundId = new URL(route.request().url()).searchParams.get('id');
    const isFirst = roundId === intermissionRounds[0].id;
    const raw = isFirst ? pgn(line).replace('[Result "*"]', '[Result "1/2-1/2"]').replace(/\*$/, '1/2-1/2')
      : pgn(phase === 'live' ? '1. d4' : '');
    const game = parseRoundPgn(raw, event)[0];
    return route.fulfill({ json: {
      ...game, roundId, updatedAt, roundName: isFirst ? 'Game 1' : 'Game 2',
      status: isFirst ? 'finished' : phase === 'live' ? 'live' : 'scheduled'
    } });
  });
  await mockEngines(autoCtx);
  await autoPage.goto(origin + '/live/?lang=en');
  await autoPage.locator(`#round-rail button[data-round="${intermissionRounds[1].id}"][aria-current="true"]`).waitFor();
  await autoPage.locator('#channel-countdown:visible').waitFor();
  assert.match(await autoPage.locator('#channel-countdown').innerText(), /\d{2}:\d{2}:\d{2}/);
  assert.ok(await autoPage.locator('#channel-countdown').evaluate(element => parseFloat(getComputedStyle(element).fontSize) >= 24));
  assert.equal(await autoPage.locator('#workbench-game').isVisible(), false);
  assert.equal(await autoPage.locator('.engine-summary').isVisible(), false);
  phase = 'live';
  await autoPage.clock.fastForward(35_000);
  await autoPage.locator('#event-moves [data-ply="1"][aria-current="step"]').waitFor();
  assert.equal(new URL(autoPage.url()).searchParams.has('round'), false, 'Auto-follow leaves the channel URL unpinned');
  await autoPage.locator(`#round-rail button[data-round="${intermissionRounds[0].id}"]`).click();
  await autoPage.locator(`#round-rail button[data-round="${intermissionRounds[0].id}"][aria-current="true"]`).waitFor();
  await autoPage.clock.fastForward(35_000);
  assert.equal(await autoPage.locator('#round-rail button[aria-current="true"]').getAttribute('data-round'), intermissionRounds[0].id, 'Manual round selection stays pinned');
  let selection = new URL(autoPage.url()).searchParams;
  assert.equal(selection.get('event'), 'wcc2026');
  assert.equal(selection.get('round'), intermissionRounds[0].id);
  await autoPage.reload();
  await autoPage.locator(`#round-rail button[data-round="${intermissionRounds[0].id}"][aria-current="true"]`).waitFor();
  await autoPage.locator('#workbench-game').waitFor();
  assert.ok(await autoPage.locator('#event-moves').evaluate(element => element.scrollHeight > element.clientHeight));
  await autoPage.locator('#previous').focus();
  const verifyActiveMoveVisible = () => autoPage.locator('#event-moves').evaluate(element => {
    const active = element.querySelector('[aria-current="step"]');
    const viewport = element.getBoundingClientRect();
    const item = active?.getBoundingClientRect();
    return item && item.top >= viewport.top + element.clientTop - 1 &&
      item.bottom <= viewport.top + element.clientTop + element.clientHeight + 1;
  });
  const scoreSheet = autoPage.locator('#event-moves');
  const initialScroll = await scoreSheet.evaluate(element => element.scrollTop);
  const pageY = await autoPage.evaluate(() => scrollY);
  for (let i = 0; i < 14; i++) {
    await autoPage.keyboard.press('ArrowLeft');
    assert.ok(await verifyActiveMoveVisible(), 'Keyboard backtracking keeps the current move visible');
  }
  assert.ok(await scoreSheet.evaluate(element => element.scrollTop) < initialScroll);
  assert.equal(await autoPage.evaluate(() => scrollY), pageY, 'Only the score sheet should scroll');
  await autoPage.keyboard.press('Home');
  assert.equal(await scoreSheet.evaluate(element => element.scrollTop), 0);
  await autoPage.keyboard.press('ArrowRight');
  assert.ok(await verifyActiveMoveVisible());
  phase = 'intermission';
  await autoPage.goto(origin + '/live/?lang=en');
  await autoPage.locator('#channel-countdown:visible').waitFor();
  await autoPage.setViewportSize({ width: 360, height: 710 });
  await autoPage.locator('#channel-calendar').waitFor();
  assert.match(await autoPage.locator('#channel-detail').innerText(), /Game 2/);
  await autoPage.evaluate(() => scrollTo(0, 0));
  const nextRoundPosition = await autoPage.locator('#channel-detail').boundingBox();
  assert.ok(nextRoundPosition.y >= 0 && nextRoundPosition.y + nextRoundPosition.height < 200,
    JSON.stringify(nextRoundPosition));
  await autoPage.locator(`#round-rail button[data-round="${intermissionRounds[0].id}"]`).click();
  await autoPage.locator('#workbench-game').waitFor();
  assert.equal(await autoPage.locator('#channel-countdown').isVisible(), false);
  const navPly = await autoPage.locator('#ply-note').innerText();
  await autoPage.locator('#round-rail button[aria-current="true"]').focus();
  await autoPage.keyboard.press('ArrowLeft');
  assert.equal(await autoPage.locator('#ply-note').innerText(), navPly, 'Schedule keyboard navigation stays in the rail');
  await autoPage.locator('#previous').click();
  const replayPly = await autoPage.locator('#ply-note').innerText();
  phase = 'live';
  await autoPage.clock.fastForward(35000);
  await autoPage.locator('#channel-follow').waitFor();
  assert.equal(await autoPage.locator('#ply-note').innerText(), replayPly, 'A new round cannot interrupt replay');
  await autoPage.locator('#channel-follow').click();
  assert.equal(new URL(autoPage.url()).searchParams.has('round'), false);
  await autoPage.locator('#round-rail button[data-round="' + intermissionRounds[1].id + '"][aria-current="true"]').waitFor();

  await autoPage.goto(origin + '/live/?event=wcc2026&lang=en&round=Missing1&ply=2');
  await autoPage.getByText('This game or round is unavailable', { exact: true }).waitFor();
  assert.equal(await autoPage.locator('#event-layout').isVisible(), false);
  await autoCtx.close();

  const multi = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const multiPage = await multi.newPage();
  multiPage.on('pageerror', error => issues.push(error.message));
  const finalId = 'final-test';
  const finalRound = 'Final001';
  const firstBoard = parseRoundPgn(pgn('1. e4 e5', '1-0').replace('[Result "*"]', '[Result "1-0"]').replace(/\*$/, '1-0'), event)[0];
  const secondBoard = parseRoundPgn(pgn('1. d4 d5').replace(/Sindarov|Gukesh/g, name => name + ' Two')
    .replace(/14205483|46616543/g, id => '3' + id), event)[0];
  firstBoard.board = '1';
  secondBoard.board = '2';
  const gameList = [{ ...firstBoard, status: 'finished' }, { ...secondBoard, status: 'live' }];
  const roundList = [{
    id: finalRound, name: 'Final', status: 'live', startsAt: current.startsAt, result: '*', gameCount: 2, games: gameList
  }];
  const channelEvent = { eventId: finalId, title: '年度总决赛', titleEn: 'Year-end finals', status: 'live', provider: 'pgn', precompute: true };
  await multi.route('**/api/live/channel', route => route.fulfill({ json: { current: channelEvent, events: [] } }));
  await multi.route('**/api/live/event?*', route => route.fulfill({ json: {
    ...channelEvent, enabled: true, score: {}, players: [], activeRoundId: finalRound, rounds: roundList
  } }));
  await multi.route('**/api/live/round?*', route => {
    const game = new URL(route.request().url()).searchParams.get('game') === firstBoard.id ? firstBoard : secondBoard;
    return route.fulfill({ json: {
      ...game, gameId: game.id, status: game === firstBoard ? 'finished' : 'live', roundStatus: 'live',
      roundId: finalRound, games: gameList, updatedAt: Date.now()
    } });
  });
  await multi.route('**/api/live/analysis?*', async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('game') !== firstBoard.id) return route.fulfill({ status: 404 });
    const ply = Number(query.get('ply'));
    const fen = firstBoard.moves[ply - 1]?.fen || firstBoard.initialFen;
    const choices = new ChessBoard(fen).getLegalMoves();
    const distribution = Object.fromEntries(choices.map(({ uci }) => [uci, 1 / choices.length]));
    return route.fulfill({ json: {
      status: 'ready', round: finalRound, gameId: firstBoard.id, ply, fen, version: LIVE_ANALYSIS_VERSION,
      key: await livePositionKey(firstBoard.initialFen, firstBoard.moves, ply),
      result: { engine: 'Stockfish 19', model: 'maia3-79m',
        policies: Object.fromEntries(LIVE_ANALYSIS_RATINGS.map(elo => [elo, distribution])),
        lines: choices.slice(0, 3).map(({ uci }) => ({ cp: 10, mate: null, depth: 24, uci, pv: [uci] })) }
    } });
  });
  await multi.route('**/api/live/review?*', async route => route.fulfill({ json: {
    round: finalRound, gameId: firstBoard.id, length: firstBoard.moves.length, covered: 2,
    revision: await livePositionKey(firstBoard.initialFen, firstBoard.moves, firstBoard.moves.length),
    moments: [{ ply: 1, moveNumber: 1, turn: 'w', san: 'e4', kind: 'turning_point', best: 'd2d4', depth: 24,
      maia: { uci: 'e2e4', chance: .56, elo: 2600 } }]
  } }));
  await mockEngines(multi);
  await multiPage.addInitScript(() => {
    window.posterLabels = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.posterLabels.push(String(text));
      return fillText.call(this, text, ...args);
    };
  });
  await multiPage.goto(origin + '/live/?lang=en');
  await multiPage.getByRole('heading', { name: 'Year-end finals' }).waitFor();
  await multiPage.locator('#channel-board-select').waitFor();
  assert.equal(await multiPage.locator('#channel-board-select').inputValue(), secondBoard.id);
  assert.equal(await multiPage.locator('#workbench-game').isVisible(), false);
  assert.equal(await multiPage.locator('#analyze').isDisabled(), true);
  assert.equal(await multiPage.evaluate(() => window.positionRequests?.length || 0), 0);
  await multiPage.locator('#channel-board-select').selectOption(firstBoard.id);
  selection = new URL(multiPage.url()).searchParams;
  assert.equal(selection.get('event'), finalId);
  assert.equal(selection.get('round'), finalRound);
  assert.equal(selection.get('game'), firstBoard.id);
  await multiPage.reload();
  await multiPage.locator('#workbench-game').waitFor();
  assert.equal(await multiPage.locator('#channel-board-select').inputValue(), firstBoard.id);
  assert.equal(await multiPage.locator('#workbench-game').innerText(), 'View free full game analysis');
  assert.match(await multiPage.locator('#channel-title').innerText(), /^Final.*Game finished/);
  assert.equal(await multiPage.locator('#live-review').evaluate(element => element.open), false);
  assert.equal(await multiPage.locator('#review-downloads').isVisible(), true);
  const { readFile } = await import('node:fs/promises');
  const [pgnDownload] = await Promise.all([multiPage.waitForEvent('download'), multiPage.locator('#review-pgn').click()]);
  assert.match(pgnDownload.suggestedFilename(), /\.pgn$/);
  assert.equal(await readFile(await pgnDownload.path(), 'utf8'), firstBoard.pgn);
  const [animation] = await Promise.all([multiPage.waitForEvent('download'), multiPage.locator('#review-gif').click()]);
  assert.match(animation.suggestedFilename(), /^final-test-Final001-.*\.gif$/);
  const gif = await readFile(await animation.path());
  assert.equal(gif.toString('ascii', 0, 6), 'GIF89a');
  const animationCheck = await multiPage.evaluate(async encoded => {
    const decoder = new ImageDecoder({ data: Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0)), type: 'image/gif' });
    await decoder.tracks.ready;
    const count = decoder.tracks.selectedTrack.frameCount;
    const canvas = document.createElement('canvas');
    canvas.width = 336;
    canvas.height = 384;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const pixel = async index => {
      const frame = (await decoder.decode({ frameIndex: index })).image;
      ctx.drawImage(frame, 0, 0);
      frame.close();
      return [...ctx.getImageData(188, 292, 1, 1).data];
    };
    const start = await pixel(0), finish = await pixel(count - 1);
    decoder.close();
    return { count, start, finish };
  }, gif.toString('base64'));
  assert.equal(animationCheck.count, firstBoard.moves.length + 1);
  assert.notDeepEqual(animationCheck.start, animationCheck.finish);
  await multiPage.locator('#live-review summary').click();
  await multiPage.getByRole('button', { name: '1. · Turning point · SF D24' }).click();
  assert.equal(await multiPage.locator('#ply-note').innerText(), '0 / 2');
  await multiPage.locator('#event-board [data-square="d2"]').tap();
  await multiPage.locator('#event-board [data-square="d4"]').tap();
  await multiPage.locator('#return-game').click();
  assert.equal(await multiPage.locator('#review-reveal').isVisible(), true, 'Undoing a guess leaves the exercise active');
  assert.equal(await multiPage.locator('#event-moves').isVisible(), false, 'The score sheet stays hidden while guessing');
  await multiPage.locator('#review-reveal').click();
  assert.match(await multiPage.locator('#review-answer').innerText(), /Played e4.*Stockfish D24 · d4.*Maia 2600 · e4 \(56%\)/);
  const workbenchHref = await multiPage.locator('#workbench-game').getAttribute('href');
  const importInfo = new URLSearchParams(workbenchHref.split('#')[1]);
  assert.equal(importInfo.get('ply'), '1');
  assert.equal(new URLSearchParams(importInfo.get('broadcast')).get('game'), firstBoard.id);
  await multiPage.locator('#moment').click();
  await multiPage.locator('#share-card-canvas:visible').waitFor();
  const labels = await multiPage.evaluate(() => window.posterLabels);
  assert.ok(labels.some(text => text.includes('Year-end finals · Stockfish D24 · Maia 79M')));
  assert.equal(labels.some(text => text.includes('Lichess Broadcast')), false);
  await multiPage.locator('#btn-close-share-card').click();
  await multiPage.locator('#channel-schedule').click();
  await multiPage.locator('#channel-game-filter').fill('Gukesh Two');
  assert.equal(await multiPage.locator('#channel-rounds li ul button').count(), 1);

  const homeEntry = multiPage.locator('header nav a[href^="/live/"]');
  const homeListing = multiPage.locator('[data-live-list]');
  await multi.route('**/api/live/channel', route => route.fulfill({ json: { current: null, events: [] } }), { times: 1 });
  const emptyListing = multiPage.waitForResponse('**/api/live/channel');
  await multiPage.goto(origin + '/en/');
  await emptyListing;
  assert.equal(await homeListing.isVisible(), false, 'The mobile home page hides an empty broadcast listing');
  assert.equal(await homeEntry.getAttribute('href'), '/live/?lang=en', 'The channel entry keeps its place before live data arrives');
  const fullListing = multiPage.waitForResponse('**/api/live/channel');
  await multiPage.goto(origin + '/en/');
  await fullListing;
  await homeListing.waitFor({ state: 'visible' });
  assert.equal(await homeEntry.getAttribute('href'), '/live/?lang=en');
  await multiPage.goto(origin + '/zh/');
  assert.equal(await homeEntry.getAttribute('href'), '/live/?lang=zh');
  await multi.close();

  const team = await browser.newContext({ viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  const teamPage = await team.newPage();
  teamPage.on('pageerror', error => issues.push(error.message));
  const withTeams = (game, whiteTeam, blackTeam) => ({ ...game, whiteTeam, blackTeam });
  const teamGames = [withTeams(firstBoard, 'Hangzhou Bank', 'Shenzhen'),
    withTeams({ ...secondBoard, id: 'reversed', result: '0-1', board: '3' }, 'SHENZHEN', 'hangzhou   BANK'),
    withTeams(secondBoard, 'Chongqing', 'Shaoxing')];
  const planned = [{ teams: ['HANGZHOU  BANK', 'Shenzhen'], role: 'championship', boards: 2 },
    { teams: ['Chongqing', 'Shaoxing'], role: 'thirdPlace', boards: 1 }];
  const nextId = 'Final002';
  const nextTime = Date.now() + 86400000;
  const teamRounds = [
    { id: 'Earlier1', name: 'Semifinals | Game 1', status: 'finished', games: [] },
    { ...roundList[0], name: 'Finals | Game 3', games: teamGames.map(gameSummary), gameCount: 3, matches: planned },
    { id: nextId, name: 'Finals | Game 4', status: 'scheduled', startsAt: nextTime, games: [], matches: planned },
    { id: 'Tiebrea1', name: 'Finals | Tiebreak 1', status: 'waiting', startsAt: null, games: [] }
  ];
  const teamEvent = { ...channelEvent, title: '甲级联赛', titleEn: 'Division A finals', teamTable: true,
    activeRound: { name: 'Finals | Game 3' }, nextRound: { name: 'Finals | Game 4', startsAt: nextTime } };
  const otherEvent = { eventId: 'wcc2026', title: '棋王战', titleEn: 'World Championship', status: 'intermission',
    nextRound: { name: 'Game 7', number: 7, startsAt: nextTime } };
  await team.route('**/api/live/channel', route => route.fulfill({ json: { current: teamEvent, events: [otherEvent] } }));
  await team.route('**/api/live/event?*', route => route.fulfill({ json: {
    ...teamEvent, enabled: true, teamNames: { 'Hangzhou Bank': '杭州队', Shenzhen: '深圳队' }, standings: 'https://example.org/standings',
    activeRoundId: finalRound, nextRoundId: nextId, score: {}, players: [], rounds: teamRounds
  } }));
  await team.route('**/api/live/round?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const roundId = params.get('id');
    const game = teamGames.find(candidate => candidate.id === params.get('game')) || teamGames[0];
    const snapshot = roundId === finalRound ? { ...game, gameId: game.id, status: gameSummary(game).status,
      roundStatus: 'live', games: teamGames.map(gameSummary) } : { status: 'scheduled', games: [], moves: [] };
    return route.fulfill({ json: { ...snapshot, roundId, updatedAt: Date.now() } });
  });
  await teamPage.goto(origin + '/zh/');
  await teamPage.locator('[data-live-cards] a[data-event="wcc2026"]').waitFor();
  assert.match(await teamPage.locator('[data-live-cards]').innerText(), /甲级联赛.*直播中.*棋王战.*下一场/s);
  assert.equal(await teamPage.locator('[data-live-cards] time').getAttribute('datetime'), new Date(nextTime).toISOString());
  assert.equal(await teamPage.evaluate(() => document.documentElement.scrollWidth), 320);
  await teamPage.locator('[data-live-cards] a[data-event="final-test"]').click();
  await teamPage.locator('#team-board-list [aria-pressed="true"]').waitFor();
  const matches = teamPage.locator('#team-matchups .team-match');
  assert.match(await matches.first().innerText(), /冠军争夺.*2\/2 台完赛.*杭州队.*2–0.*深圳队/s);
  assert.match(await matches.last().innerText(), /季军争夺.*0\/1 台完赛.*—/s);
  assert.equal(await teamPage.locator('#channel-events a').count(), 2);
  await matches.last().click();
  await teamPage.locator('#team-board-list [data-status="live"][aria-pressed="true"]').waitFor();
  assert.equal(new URL(teamPage.url()).searchParams.get('game'), secondBoard.id);
  await teamPage.reload();
  await teamPage.locator('#team-matchups .team-match[aria-pressed="true"]').filter({ hasText: '季军争夺' }).waitFor();
  assert.equal(await teamPage.locator('#workbench-game').isVisible(), false);
  assert.equal(await teamPage.evaluate(() => document.documentElement.scrollWidth), 320);
  const teamBoardBounds = await teamPage.locator('#event-board').boundingBox();
  const teamControlsBounds = await teamPage.locator('.round-controls').boundingBox();
  assert.ok(teamControlsBounds.y >= teamBoardBounds.y + teamBoardBounds.height - 1, 'Team board controls sit below the whole board');
  await teamPage.locator('#channel-schedule').click();
  assert.deepEqual(await teamPage.locator('#channel-rounds > li > details > summary').allTextContents(), ['半决赛', '决赛阶段']);
  const teamSchedule = teamPage.locator('#channel-schedule-dialog');
  assert.equal(await teamSchedule.getByRole('button', { name: /如需加赛 · 时间待定/ }).isDisabled(), true);
  await teamPage.locator('#channel-game-filter').fill('杭州队');
  assert.equal(await teamPage.locator('#channel-rounds .schedule-match').count(), 2);
  await teamSchedule.getByRole('button', { name: /第 4 回合/ }).click();
  await teamPage.locator('#team-round-title').filter({ hasText: '第 4 回合' }).waitFor();
  assert.equal(new URL(teamPage.url()).searchParams.get('round'), nextId);
  assert.match(await teamPage.locator('#team-matchups').innerText(), /杭州队.*深圳队.*季军争夺/s);

  const scheduledEvent = { eventId: 'scheduled-test', title: '待开赛赛事', titleEn: 'Upcoming event', status: 'scheduled', startsAt: nextTime };
  const listings = { current: teamEvent, events: [otherEvent, scheduledEvent] };
  await team.route('**/api/live/channel', route => route.fulfill({ json: listings }));
  await teamPage.reload();
  const scheduledCard = teamPage.locator('#channel-events a[data-event="scheduled-test"]');
  await scheduledCard.waitFor();
  const startLabel = await teamPage.evaluate(timestamp => new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai'
  }).format(timestamp), nextTime);
  assert.ok((await scheduledCard.innerText()).includes(startLabel));
  await teamPage.goto(origin + '/en/');
  const scheduledHome = teamPage.locator('[data-live-cards] a[data-event="scheduled-test"] time');
  await scheduledHome.waitFor();
  await teamPage.evaluate(() => { document.documentElement.lang = 'pt-BR'; });
  const ptDate = await teamPage.evaluate(timestamp => new Intl.DateTimeFormat('pt-BR', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short'
  }).format(timestamp), nextTime);
  assert.equal(await scheduledHome.innerText(), ptDate);
  await team.close();

  assert.deepEqual(issues, []);
  console.log('390×710 mobile layout', JSON.stringify(phoneLayout));
} finally {
  await browser.close();
  server.close();
}
console.log('PASS live browser: team schedule and selection, overlapping events, cold link sharing, analysis, mobile countdown, replay and exports.');
