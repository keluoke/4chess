import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright';

const root = path.resolve(import.meta.dirname, '..');
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let file = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chromium', headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 930 }, permissions: ['clipboard-read','clipboard-write'] });
  await context.route('https://weights.chessdiff.com/**', route => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/analysis/?lang=en');
  await page.waitForFunction(() => window.__maiaStudioApp?.positions.length);

  const expected = await page.evaluate(async () => {
    const app = window.__maiaStudioApp;
    app.maiaEngine.initialize = async () => false;
    app.maiaEngine.predict = async () => ({ moves: [] });
    const pgn = '[Event "Private practice room"]\n[Site "https://lichess.org/AbCd1234"]\n[White "Sample White"]\n[Black "Sample Black"]\n[Opening "Damiano Defence"]\n[Result "1-0"]\n1. e4 e5 {private notes} 2. Nf3 f6 3. Nxe5 fxe5 4. Qh5+ Ke7 1-0';
    app.startNewSession({ pgn, autoReview: false });
    await app.runFullReview();
    app.intuitionReview.dispose();
    const result = app.reviewResult = app.coreReview;
    const move = result.allMoves[3];
    Object.assign(move, {
      divergenceType: 'intuition_trap', divergenceStatus: 'confirmed', isHumanTrap: true,
      verifiedBestUci: 'b8c6', verifiedBestSan: 'Nc6', verifiedBestPv: ['b8c6', 'f1b5'],
      verifiedPlayedPv: ['f7f6', 'f3e5'], maiaTopUci: 'f7f6', maiaTopProb: 61.1, humanProbability: 61.1,
      verifiedExpectedScoreLoss: 25, verifiedLossCp: 180
    });
    app.applyReviewResult(result);
    app.reviewOverview.show('overview');
    document.body.dataset.theme = 'dark';
    app.boardUI.container.style.setProperty('--board-light', 'light-dark(#d4e5d3, #223e30)');
    const canvas = document.getElementById('review-share-preview');
    const ctx = canvas.getContext('2d');
    const fillText = ctx.fillText.bind(ctx);
    window.reportCoordinates = [];
    window.reportText = [];
    ctx.fillText = (text, x, y, maxWidth) => {
      if (x === 274 && /^[1-8]$/.test(text)) window.reportCoordinates.push(text);
      window.reportText.push(String(text));
      fillText(text, x, y, maxWidth);
    };
    return { accuracy: [result.accuracyWhite, result.accuracyBlack], path: app.evalChart.linePath.getAttribute('d') };
  });
  await page.locator('#review-share-open').click();
  await page.locator('#review-share-png:not([disabled])').waitFor();
  assert.equal(await page.locator('#review-share-preview').evaluate(canvas => canvas.width), 1080);
  const pixel = (canvas, x, y) => canvas.evaluate((element, [left, top]) =>
    Array.from(element.getContext('2d').getImageData(left, top, 1, 1).data), [x, y]);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).colorScheme), 'dark');
  assert.deepEqual(await pixel(page.locator('#review-share-preview'), 303, 790), [212, 229, 211, 255], 'Empty h3 square keeps the light board palette in dark mode');
  assert.deepEqual(await pixel(page.locator('#review-share-preview'), 75, 840), [255, 255, 255, 255]);
  assert.deepEqual(await page.evaluate(() => reportCoordinates), ['1', '2', '3', '4', '5', '6', '7', '8'], 'The black move is drawn from Black’s side');
  const download = page.waitForEvent('download');
  await page.locator('#review-share-png').click();
  const png = await download;
  assert.equal(png.suggestedFilename(), 'chessdiff-game-review.png');
  const bytes = fs.readFileSync(await png.path());
  assert.equal(bytes.readUInt32BE(16), 1080);
  assert(bytes.readUInt32BE(20) >= 1000, 'The report uses a vertical layout');
  await page.locator('#review-share-image').click();
  await page.locator('#review-share-status').getByText('Copied to the clipboard.', { exact: true }).waitFor();
  assert(await page.evaluate(async () => (await navigator.clipboard.read()).some(item => item.types.includes('image/png'))));
  await page.locator('#review-share-text').click();
  const textSummary = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(textSummary, /Sample White 1-0 Sample Black/);
  assert.equal(textSummary.split('\n').length, 3);
  await page.locator('#review-share-copy').click();
  const shared = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  assert.equal(shared.origin, 'https://chessdiff.com');
  assert.equal(shared.pathname, '/analysis/shared.html');
  assert.match(shared.hash, /review=/);

  await page.evaluate(async () => {
    const { ChessBoard } = await import('/engine/chess-core.js');
    const app = window.__maiaStudioApp;
    const report = app.reviewResult;
    report.elo = 2600;
    Object.assign(report.allMoves[0], { reviewStoryBestUci: report.allMoves[0].uci, humanProbability: 2.8,
      maiaTopUci: 'd2d4', maiaTopProb: 41 });
    Object.assign(report.allMoves[3], { narrowChoice: { narrow: true, found: false } });
    Object.assign(report.allMoves[4], { narrowChoice: { narrow: true, found: true }, isBeyondIntuition: true,
      divergenceType: 'beyond_intuition', divergenceStatus: 'confirmed', reviewStoryBestUci: report.allMoves[4].uci,
      maiaTopUci: 'f1c4', maiaLossCp: 85, maiaESL: 5 });
    Object.assign(report.allMoves[5], { narrowChoice: { narrow: false, found: false } });
    app.maiaEngine.isReady = true;
    let stalled = true;
    window.compareRequests = [];
    window.reportText = [];
    window.reportCoordinates = [];
    app.maiaEngine.predict = async (fen, elo, _, cancelled, history) => {
      if (stalled) {
        stalled = false;
        await new Promise(resolve => { window.releaseComparison = resolve; });
        if (cancelled()) return null;
      }
      const ply = report.allMoves.findIndex(move => move.fenBefore === fen);
      window.compareRequests.push({ ply, elo, history });
      const played = report.allMoves[ply].uci;
      const alternative = new ChessBoard(fen).getLegalMoves().find(move => move.uci !== played)?.uci;
      return { moves: [{ uci: elo === 1500 || elo === 1900 && ply >= 2 ? alternative : played }] };
    };
  });
  await page.locator('#review-share-compare').click();
  await page.waitForFunction(() => window.releaseComparison);
  await page.getByRole('button', { name: 'Stop comparing' }).click();
  await page.evaluate(() => window.releaseComparison());
  assert.equal(await page.locator('#review-share-copy').isEnabled(), true);
  await page.getByRole('button', { name: 'Compare 1500 / 1900 / 2600 Elo' }).click();
  await page.locator('#review-share-compare-status').getByText('Rating comparison added', { exact: true }).waitFor();
  await page.locator('#review-share-text:enabled').click();
  const storyText = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(storyText, /1\. e4 · Maia predicts 2\.8% of 2600 Elo players/);
  assert.match(storyText, /3\/8 plies checked · 2 narrow positions · 1 correct replies/);
  assert.match(storyText, /1500 · 1\. e4 +\/ +1900 · 2\. Nf3 +\/ +2600 · No streak/);
  await page.locator('#review-share-details[open]').getByText(/first run of 4 consecutive plies/).waitFor();
  const firstFocus = await page.evaluate(() => ({ text: window.reportText, board: window.reportCoordinates }));
  assert.ok(firstFocus.text.includes('Intuition trap'));
  assert.equal(firstFocus.board.length, 8, 'Only one board is drawn even with two confirmed candidates');
  assert.doesNotMatch(firstFocus.text.join(' '), /Brilliant move|Least expected|narrow positions|first run|Where each rating|checked|0 precise/);
  assert.deepEqual(await page.evaluate(() => window.compareRequests.find(request => request.elo === 1900 && request.ply === 2)?.history.length), 2);
  await page.locator('#review-share-copy').click();
  const withStory = new URL(await page.evaluate(() => navigator.clipboard.readText()));

  const recipient = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const engineAssets = [];
  recipient.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('.wasm') || /maia-worker|stockfish-inbrowser|weights\.(?:chessdiff|4chess)/.test(request.url())) engineAssets.push(request.url());
  });
  const view = await recipient.newPage();
  view.on('pageerror', error => errors.push(error.message));
  await view.goto(origin + withStory.pathname + withStory.hash);
  await view.locator('#snapshot-report').waitFor();
  assert.match(await view.locator('#snapshot-title').innerText(), /Sample White.*Sample Black/);
  assert.deepEqual(await view.locator('#snapshot-scores dd').allTextContents(), expected.accuracy.map(value => value.toFixed(1) + '%'));
  assert.equal(await view.locator('#eval-line-path').getAttribute('d'), expected.path, 'Receive the exact chart without a scoring run');
  await view.locator('#snapshot-turns button', { hasText: '2… f6' }).click();
  assert.match(await view.locator('#snapshot-evidence').innerText(), /Stockfish · Nc6/);
  assert.match(await view.locator('#snapshot-evidence').innerText(), /Played move lost 1.80 pawns/);
  await view.locator('#snapshot-lines button', { hasText: 'Bb5' }).click();
  assert.match(await view.locator('#snapshot-position').innerText(), /Variation.*Bb5/);
  assert.match(await view.locator('#snapshot-analyze').getAttribute('href'), /#fen=/);
  await view.locator('#snapshot-flip').click();
  await view.locator('#snapshot-lang').selectOption('zh');
  await view.waitForFunction(() => document.documentElement.lang === 'zh-CN');
  assert.equal(await view.locator('#snapshot-lang').inputValue(), 'zh');
  assert.match(await view.locator('#snapshot-position').innerText(), /变例.*Bb5/);
  assert.equal(await view.locator('#snapshot-board [data-square="h1"]').evaluate(sq => sq.getBoundingClientRect().top < document.querySelector('#snapshot-board [data-square="h8"]').getBoundingClientRect().top), true, 'Language switch preserves flipped black orientation');
  await view.locator('#snapshot-lang').selectOption('es');
  await view.waitForFunction(() => document.documentElement.lang === 'es');
  await view.locator('#snapshot-lang').selectOption('en');
  await view.waitForFunction(() => document.documentElement.lang === 'en');
  assert.equal(await view.locator('#snapshot-lang').inputValue(), 'en');
  assert.match(await view.locator('#snapshot-position').innerText(), /Variation.*Bb5/);
  await view.locator('#snapshot-next').click();
  assert.equal(await view.locator('#snapshot-position').innerText(), '2… f6');
  await view.locator('#snapshot-story').getByRole('button', { name: '2. Nf3', exact: true }).click();
  assert.equal(await view.locator('#snapshot-position').innerText(), '1… e5');
  assert.equal(await view.evaluate(() => document.documentElement.scrollWidth), 390);
  await view.locator('#snapshot-lang').selectOption('es');
  await view.waitForFunction(() => document.documentElement.lang === 'es');
  await view.reload();
  await view.locator('#snapshot-report').waitFor();
  await view.waitForFunction(() => document.documentElement.lang === 'es');
  assert.equal(await view.locator('#snapshot-lang').inputValue(), 'es');
  assert.deepEqual(engineAssets, [], 'Viewing and replaying a snapshot must never start an engine');
  if (process.env.TEST_SHARE_SCREENSHOT) {
    await view.screenshot({ path: process.env.TEST_SHARE_SCREENSHOT, fullPage: true });
    await png.saveAs(process.env.TEST_SHARE_SCREENSHOT.replace(/\.png$/, '-report.png'));
  }

  await page.locator('#review-share-anonymize').check();
  await page.locator('#review-share-copy:not([disabled])').waitFor();
  await page.locator('#review-share-text').click();
  assert.doesNotMatch(await page.evaluate(() => navigator.clipboard.readText()), /Sample White|Sample Black|AbCd1234/);
  await page.locator('#review-share-copy').click();
  const anonymous = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  const data = await view.evaluate(async hash => {
    const { decodeReviewSnapshot } = await import('./review-snapshot.js?v=20261130-ux-r2');
    return decodeReviewSnapshot(new URLSearchParams(hash.slice(1)).get('review'));
  }, anonymous.hash);
  assert.deepEqual([data.white, data.black, data.source], ['', '', null]);
  assert.equal(anonymous.hash.includes('secret'), false);
  await view.goto(origin + shared.pathname + '?lang=zh#review=invalid');
  await view.getByText('无法打开这份复盘，请让分享者重新复制链接。', { exact: true }).waitFor();
  assert(await view.locator('#snapshot-report').isHidden());

  // Shared review defaults to global preference when URL has no lang, and switches locally without mutating global preference.
  const localShareCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const localShare = await localShareCtx.newPage();
  await localShare.addInitScript(() => {
    if (!sessionStorage.getItem('seeded_it')) {
      sessionStorage.setItem('seeded_it', '1');
      localStorage.setItem('maia3_lang', 'it');
      localStorage.setItem('diverge_preferences', JSON.stringify({ maia3_lang: 'it' }));
    }
  });
  const noLangUrl = new URL(shared.href);
  noLangUrl.searchParams.delete('lang');
  const hp = new URLSearchParams(noLangUrl.hash.slice(1));
  hp.delete('lang');
  noLangUrl.hash = hp.toString();
  await localShare.goto(origin + noLangUrl.pathname + noLangUrl.hash);
  await localShare.locator('#snapshot-report').waitFor();
  await localShare.waitForFunction(() => document.documentElement.lang === 'it');
  await localShare.locator('#snapshot-lang').selectOption('ru');
  await localShare.waitForFunction(() => document.documentElement.lang === 'ru');
  assert.equal(await localShare.evaluate(() => localStorage.getItem('maia3_lang')), 'it', 'Shared review local switch must not mutate global maia3_lang');
  await localShare.reload();
  await localShare.waitForFunction(() => document.documentElement.lang === 'ru');
  assert.equal(await localShare.evaluate(() => localStorage.getItem('maia3_lang')), 'it');
  await localShareCtx.close();

  // Verify unsorted keyPlies navigation order + brilliant sacrifice display in shared.html
  const brilliantUrl = await view.evaluate(async basePath => {
    const { encodeReviewSnapshot } = await import('./review-snapshot.js?v=20261130-ux-r2');
    const token = await encodeReviewSnapshot({
      v: 1,
      g: [null, '1-0', 'W', 'B', '', null],
      r: [950, 820, 'sf19lite', 'maia3-5m', 1500, 12, 12, 0, 0, null, 2],
      e: 20,
      m: [
        ['e2e4', 25, 2, 'e2e4', 'e2e4', 4000, 4000, 0, 0, 0, 12],
        ['e7e5', 25, 2, 'e7e5', 'e7e5', 4000, 4000, 0, 0, 0, 12],
        ['g1f3', 30, 2, 'g1f3', 'g1f3', 4000, 4000, 0, 0, 0, 12],
        ['b8c6', 30, 2, 'b8c6', 'b8c6', 4000, 4000, 0, 0, 0, 12],
        ['f1c4', 35, 2, 'f1c4', 'f1c4', 4000, 4000, 0, 0, 0, 12],
        ['f8c5', 35, 2, 'f8c5', 'f8c5', 4000, 4000, 0, 0, 0, 12],
        ['c4f7', 120, 2, 'c4f7', 'd2d3', 3500, 800, 0, 0, 40, 12, ['c4f7', 'e8f7', 'f3e5'], ['c4f7', 'e8f7', 'f3e5'], 3]
      ],
      k: [7, 3, 5]
    });
    return `${basePath}?lang=en#review=${token}`;
  }, shared.pathname);
  await view.goto(origin + brilliantUrl);
  await view.locator('#snapshot-report').waitFor();
  assert.equal(await view.locator('#snapshot-chart [data-marker="brilliant"]').count(), 1);
  // Initial cursor is keyPlies[0] - 1 = 6; Home jumps to 0, then ] visits 2 -> 4 -> 6 in ascending ply order
  await view.keyboard.press('Home');
  const forwardOrder = [];
  for (let i = 0; i < 3; i++) {
    await view.keyboard.press(']');
    forwardOrder.push(Number(await view.locator('#snapshot-range').inputValue()));
  }
  assert.deepEqual(forwardOrder, [2, 4, 6], 'Key-moment shortcut ] visits sorted key plies without skipping');
  const backwardOrder = [];
  for (let i = 0; i < 2; i++) {
    await view.keyboard.press('[');
    backwardOrder.push(Number(await view.locator('#snapshot-range').inputValue()));
  }
  assert.deepEqual(backwardOrder, [4, 2], 'Key-moment shortcut [ visits sorted key plies backward');
  await view.keyboard.press(']');
  await view.keyboard.press(']');
  assert.match(await view.locator('#snapshot-evidence-title').innerText(), /Brilliant sacrifice/);
  assert.match(await view.locator('#snapshot-evidence').innerText(), /Sacrifices a bishop/);

  const alternativeFocuses = await page.evaluate(async () => {
    const app = window.__maiaStudioApp;
    const original = app.reviewResult;
    const rare = original.allMoves.map(move => ({
      ...move, divergenceType: null, isHumanTrap: false, isBeyondIntuition: false,
      severity: 'good', lossCp: 0, accuracy: 98
    }));
    const shot = async allMoves => {
      window.reportText = [];
      window.reportCoordinates = [];
      app.reviewResult = { ...original, accuracyWhite: 98.3, accuracyBlack: 97.6, allMoves };
      await app.reviewShare.prepare();
      return { text: window.reportText, board: window.reportCoordinates, height: app.reviewShare.canvas.height };
    };
    const rareFocus = await shot(rare);
    const narrowFocus = await shot(rare.map(move => ({ ...move, humanProbability: null })));
    const blunderFocus = await shot(rare.map((move, index) => index === 2 ? { ...move, severity: 'blunder', lossCp: 250 } : move));
    app.reviewResult = original;
    return { rareFocus, narrowFocus, blunderFocus };
  });
  assert.ok(alternativeFocuses.rareFocus.text.includes('Least expected engine pick'));
  assert.ok(alternativeFocuses.rareFocus.text.includes('Human instinct d4'));
  assert.ok(alternativeFocuses.rareFocus.text.includes('Engine pick e4'));
  assert.ok(alternativeFocuses.rareFocus.text.some(text => text.includes('98.3%') && text.includes('No blunders')));
  assert.equal(alternativeFocuses.rareFocus.board.length, 8);
  assert.doesNotMatch(alternativeFocuses.rareFocus.text.join(' '), /only correct|unique|tightrope|Where each rating/);
  assert.ok(alternativeFocuses.narrowFocus.text.includes('Found the best move in 1 of 2 confirmed tightrope positions'));
  assert.equal(alternativeFocuses.narrowFocus.board.length, 0);
  assert.ok(alternativeFocuses.narrowFocus.height < alternativeFocuses.rareFocus.height);
  assert.ok(!alternativeFocuses.blunderFocus.text.some(text => text.includes('No blunders')));
  const broadcastFooter = await page.evaluate(async () => {
    const app = window.__maiaStudioApp;
    app.reviewShare.anonymize.checked = false;
    app.pgnTags.gameurl = 'https://lichess.org/broadcast/fide-world-chess-championship-2026/game-1/xLgOJ6cb/j7pdr7s2';
    window.reportText = [];
    await app.reviewShare.prepare();
    delete app.pgnTags.gameurl;
    return window.reportText;
  });
  assert.ok(broadcastFooter.includes('Scan to replay the game'));
  await page.locator('#review-share-status').getByText(/QR code opens the broadcast replay/).waitFor();

  await page.locator('#review-share-close').click();
  await page.locator('#review-report-workbench').click();
  await page.evaluate(() => __maiaStudioApp.boardUI.setOrientation('black'));
  await page.locator('.review-side-controls [data-review-side="all"]').click();
  await page.locator('.review-list-modes [data-filter="moves"]').click();
  await page.evaluate(async () => {
    const { ChessBoard } = await import('/engine/chess-core.js');
    const app = window.__maiaStudioApp;
    window.positionPosterRequests = [];
    window.positionPosterText = [];
    const preview = document.getElementById('share-card-canvas').getContext('2d');
    const draw = preview.fillText.bind(preview);
    preview.fillText = (value, ...args) => {
      window.positionPosterText.push(String(value));
      draw(value, ...args);
    };
    app.maiaEngine.predict = async (fen, elo, _, canceled) => {
      window.positionPosterRequests.push([fen, elo]);
      if (elo === 1000 && !window.releasePositionPoster) {
        await new Promise(resolve => { window.releasePositionPoster = resolve; });
      }
      if (canceled()) return null;
      const moves = new ChessBoard(fen).getLegalMoves();
      return { moves: moves.map((move, index) => ({ ...move, rawProb: index < 3 ? (.28 - .07 * index) : .04 })) };
    };
  });
  const shareMove = page.locator('#blunder-list .blunder-card[data-ply="4"]').getByRole('button', { name: 'Share card' });
  await shareMove.click();
  await page.waitForFunction(() => typeof window.releasePositionPoster === 'function');
  await page.locator('#position-poster-placeholder:visible').waitFor();
  assert.equal(await page.locator('#btn-share-card-download').isDisabled(), true);
  await page.locator('#btn-share-card-link').click();
  const positionLink = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  const reviewedFen = await page.evaluate(() => window.__maiaStudioApp.reviewResult.allMoves[3].fenBefore);
  assert.equal(new URLSearchParams(positionLink.hash.slice(1)).get('fen'), reviewedFen);
  await page.evaluate(() => window.releasePositionPoster());
  await page.locator('#share-card-dialog[open] #btn-share-card-download:enabled').waitFor();
  const moveCard = page.locator('#share-card-canvas');
  assert.deepEqual(await moveCard.evaluate(canvas => [canvas.width, canvas.height]), [1080, 1560]);
  const positionPoster = await page.evaluate(() => ({ text: window.positionPosterText, requests: window.positionPosterRequests }));
  assert.ok(positionPoster.text.includes('2… f6 · Sample Black'));
  assert.ok(positionPoster.text.includes('Human perspective · Moves by rating'));
  assert.ok(positionPoster.text.filter(text => text.includes('% → ')).length >= 3);
  assert.ok(positionPoster.requests.every(([fen]) => fen === reviewedFen));
  assert.deepEqual(positionPoster.requests.map(([, elo]) => elo).sort((a, b) => a - b), [600, 1000, 1400, 1800, 2200, 2600]);
  await page.locator('#btn-close-share-card').click();
  await shareMove.click();
  await page.locator('#btn-share-card-download:enabled').waitFor();
  assert.equal(await page.evaluate(() => window.positionPosterRequests.length), 6);
  const legendRows = await page.evaluate(async () => {
    const { buildShareCardSpec, readStudioShareBoard, renderShareCardCanvas } =
      await import('/analysis/share-card.js?v=20261124-intuition-labels');
    const host = document.getElementById('board-container');
    const theme = readStudioShareBoard(host);
    const move = __maiaStudioApp.reviewResult.allMoves[3];
    const spec = buildShareCardSpec(move, { lang: 'en', theme });
    spec.arrows.forEach(arrow => { arrow.label = arrow.label.repeat(14); });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const rows = [];
    const badges = [];
    const roundRect = ctx.roundRect.bind(ctx);
    ctx.roundRect = (x, y, w, h, radius) => {
      if (h === 34) rows.push({ y, bottom: y + h });
      return roundRect(x, y, w, h, radius);
    };
    const fillText = ctx.fillText.bind(ctx);
    ctx.fillText = (text, x, y, width) => {
      if (y === 64 || y === 46) badges.push([text, ctx.fillStyle]);
      fillText(text, x, y, width);
    };
    await renderShareCardCanvas(spec, canvas);
    const legendRows = rows.slice();
    const { loadNamespace } = await import('/i18n/loader.js?v=20261130-i18n-r2');
    await loadNamespace('studio', 'zh');
    const highlight = { ...move, divergenceType: 'beyond_intuition', severity: 'good', lossCp: 0 };
    await renderShareCardCanvas(buildShareCardSpec(highlight, { lang: 'zh', theme, format: 'portrait' }), canvas);
    return { rows: legendRows, theme, badges };
  });
  assert.deepEqual(legendRows.badges, [['Intuition trap', '#b94950'], ['神之一手', '#2e6086']]);
  assert.equal(legendRows.rows.length, 2);
  assert(legendRows.rows[1].y > legendRows.rows[0].bottom, 'Long labels use two separate rows');
  assert(legendRows.rows[1].bottom < 410, 'The second legend row ends above the QR quiet zone');
  assert.equal(legendRows.theme.stockfish, 'rgb(46, 96, 134)');
  assert.equal(legendRows.theme.played, 'rgb(185, 73, 80)');
  const exported = page.waitForEvent('download');
  await page.locator('#btn-share-card-download').click();
  const positionPng = await exported;
  const positionPngBytes = fs.readFileSync(await positionPng.path());
  assert.deepEqual([positionPngBytes.readUInt32BE(16), positionPngBytes.readUInt32BE(20)], [1080, 1560]);
  if (process.env.TEST_SHARE_SCREENSHOT) await positionPng.saveAs(process.env.TEST_SHARE_SCREENSHOT.replace(/\.png$/, '-position.png'));
  await page.locator('#btn-share-card-copy').click();
  await page.locator('#share-card-status').getByText('Copied PNG image to clipboard.', { exact: true }).waitFor();
  assert.deepEqual(errors, []);

  const version = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'))).version;
  const extension = path.resolve(root, process.env.DIVERGE_RELEASE_DIR || 'releases', 'chessdiff-extension-v' + version);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'diverge-review-share-'));
  const installed = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
  });
  try {
    await installed.route('https://weights.chessdiff.com/**', request => request.abort());
    const sw = installed.serviceWorkers()[0] || await installed.waitForEvent('serviceworker');
    const studio = await installed.newPage();
    const pgn = '[Result "1-0"]\n1. e4 e5 2. Nf3 Nc6 1-0';
    await studio.goto('chrome-extension://' + new URL(sw.url()).host + '/analysis/index.html#' + new URLSearchParams({ pgn, lang: 'en' }));
    await studio.waitForFunction(() => window.__maiaStudioApp?.reviewResult?.totalMoves === 4);
    await studio.locator('#review-report-entry').click();
    await studio.locator('#review-share-open').click();
    await studio.locator('#review-share-png:not([disabled])').waitFor();
    assert.equal(await studio.locator('#review-share-preview').evaluate(canvas => canvas.width), 1080);
    assert.match(await studio.evaluate(() => window.__maiaStudioApp.reviewShare.url), /^https:\/\/chessdiff\.com\/analysis\/shared\.html#review=/);
    const brilliantTexts = await studio.evaluate(async () => {
      const app = window.__maiaStudioApp;
      const canvas = document.getElementById('review-share-preview');
      const ctx = canvas.getContext('2d');
      const texts = [];
      const origFill = ctx.fillText.bind(ctx);
      ctx.fillText = (text, x, y, w) => { texts.push(String(text)); origFill(text, x, y, w); };
      const base = app.reviewResult;
      const move0 = base.allMoves[0];
      app.reviewResult = {
        ...base,
        keyMomentPlies: [move0.ply],
        allMoves: base.allMoves.map((m, i) => i === 0 ? {
          ...m,
          divergenceType: 'normal',
          isBrilliantSacrifice: true,
          sacrificePiece: 'q',
          sacrificeNetGainCp: 320,
          bestUci: m.uci,
          verifiedBestUci: m.uci,
          maiaTopUci: m.uci
        } : { ...m, divergenceType: 'normal', isBrilliantSacrifice: false })
      };
      await app.reviewShare.prepare();
      return texts;
    });
    assert.ok(brilliantTexts.some(t => t.includes('Brilliant sacrifice')), 'Whole-game share poster includes brilliant sacrifice title');
    assert.ok(brilliantTexts.some(t => t.includes('!!')), 'Whole-game share poster renders !! for brilliant sacrifice');
  } finally {
    await installed.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  console.log('PASS whole-game share: PNG download and clipboard, anonymous text, exact snapshot and variations, no engine requests, mobile layout.', shared.href.length + ' URL chars');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
