// Current packaged MV3 -> service worker -> local web-studio runtime. No public website is modified.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const root = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'))).version;
const extension = path.resolve(root, process.env.DIVERGE_RELEASE_DIR || 'releases', `chessdiff-extension-v${version}`);
assert(fs.existsSync(extension), 'Package the current extension first');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'diverge-handoff-'));
const server = http.createServer((req, res) => {
  let f = path.join(root, new URL(req.url, 'http://localhost').pathname);
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', ({ '.js':'application/javascript', '.css':'text/css', '.html':'text/html', '.wasm':'application/wasm', '.json':'application/json' })[path.extname(f)] || 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const context = await chromium.launchPersistentContext(path.join(temp, 'profile'), { channel: 'chromium', headless: true, serviceWorkers: 'block', locale: 'zh-CN', args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
const pageErrors = [];
context.on('page', page => page.on('pageerror', error => { pageErrors.push(error.message); console.error('Handoff page error:', page.url(), error.stack); }));
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  await worker.evaluate(async () => {
    for (let n = 0; n < 50; n++) { if ((await chrome.storage.local.get('defaultElo')).defaultElo !== undefined) return; await new Promise(r => setTimeout(r, 20)); }
    throw new Error('Installation defaults did not initialize');
  });
  await context.route('https://weights.chessdiff.com/**', r => r.abort());
  await context.route('https://chessdiff.com/**', async r => { const u = new URL(r.request().url()); const response = await r.fetch({ url: origin + u.pathname + u.search }); await r.fulfill({ response }); });
  // Observe the new target before navigating: Chromium can otherwise bypass routing
  // for an extension-created tab's initial document and mix production HTML with local modules.
  await worker.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = (options, callback) => { globalThis.handoffTargetUrl = options.url; return create({ ...options, url: 'about:blank' }, callback); };
  });
  await worker.evaluate(() => chrome.storage.local.set({ maiaVariant: '5m', stockfishVariant: 'lite', defaultElo: 2050, maia3_lang: 'en', useWebReview: true }));
  const popup = await context.newPage();
  for (const locale of ['zh', 'en']) {
    await worker.evaluate(maia3_lang => chrome.storage.local.set({ maia3_lang }), locale);
    await popup.goto(`chrome-extension://${id}/popup/popup.html`);
    const guideUrl = `https://chessdiff.com/${locale}/guide/`;
    await popup.waitForFunction(url => document.querySelector('#guide-link')?.href === url, guideUrl);
    assert.equal(await popup.locator('.popup-footer a').getAttribute('href'), guideUrl + '#about');
  }
  const send = data => popup.evaluate(gameData => new Promise(resolve => chrome.runtime.sendMessage({ type: 'OPEN_ANALYSIS_TAB', gameData }, resolve)), data);
  const open = async data => {
    const pagePromise = context.waitForEvent('page'); const response = await send(data); assert.equal(response.ok, true);
    const page = await pagePromise; await page.goto(response.targetUrl);
    try { await page.waitForFunction(() => window.__maiaStudioApp?.positions.length); }
    catch (error) { console.error('Handoff DOM diagnostics', await page.evaluate(() => ({ title: document.title, overview: !!document.getElementById('review-overview'), scripts: [...document.scripts].map(script => script.src) }))); throw error; }
    return { page, response };
  };
  const fen = '8/8/8/4k3/8/4K3/8/8 b - - 0 42';
  const position = await open({ fen, orientation: 'black', lang: 'en' });
  console.log('Position handoff URL', position.response.targetUrl);
  assert.match(position.response.targetUrl, /#fen=/);
  const loadedPosition = await position.page.evaluate(() => ({ fen: __maiaStudioApp.positions[0].fen, elo: __maiaStudioApp.currentElo, orientation: __maiaStudioApp.boardUI.orientation, language: document.documentElement.lang, model: __maiaStudioApp.modelVariant, engine: __maiaStudioApp.engineVariant, positionInput: __maiaStudioApp.hasAnalysisInput }));
  assert.equal(loadedPosition.fen, fen); assert.equal(loadedPosition.elo, 2050); assert.equal(loadedPosition.orientation, 'black'); assert.equal(loadedPosition.language, 'en'); assert.equal(loadedPosition.model, '5m'); assert.equal(loadedPosition.engine, 'lite');
  await position.page.close();
  const pgn = '[White "UX White"]\n[Black "UX Black"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0';
  await worker.evaluate(() => chrome.storage.local.set({ studio_orientation: 'white' }));
  const game = await open({ pgn, orientation: 'black', white: 'UX White', black: 'UX Black', result: '1-0', lang: 'en' });
  assert.match(game.response.targetUrl, /#pgn=/);
  assert.doesNotMatch(game.response.targetUrl, /&(?:white|black|result|elo)=/);
  assert.equal(new URLSearchParams(new URL(game.response.targetUrl).hash.slice(1)).get('orientation'), 'black');
  assert.equal(await game.page.evaluate(() => __maiaStudioApp.boardUI.orientation), 'black');
  assert.equal(await game.page.locator('#setting-orientation').inputValue(), 'black');
  const loadedGame = await game.page.evaluate(() => ({ moves: __maiaStudioApp.moves.length, white: document.querySelector('#meta-white').textContent, black: document.querySelector('#meta-black').textContent, result: document.querySelector('#meta-result').textContent, elo: __maiaStudioApp.currentElo }));
  assert.equal(loadedGame.moves, 4); assert.match(loadedGame.white, /UX White/); assert.match(loadedGame.black, /UX Black/); assert.match(loadedGame.result, /1-0/); assert.equal(loadedGame.elo, 2050);
  await game.page.close();
  const whiteGame = await open({ pgn, orientation: 'white' });
  assert.equal(await whiteGame.page.evaluate(() => __maiaStudioApp.boardUI.orientation), 'white', 'Explicit white overrides the previously used black view');
  await whiteGame.page.close();
  // Actual panel click: read a DOM flip synchronously, then preserve that snapshot while PGN extraction yields.
  for (const platform of ['chesscom', 'lichess']) {
    const sourceUrl = platform === 'chesscom' ? 'https://www.chess.com/analysis/orientation-fixture' : 'https://lichess.org/analysis/orientation-fixture';
    const board = platform === 'chesscom' ? '<wc-chess-board style="display:block;width:320px;height:320px"></wc-chess-board>' : '<div class="cg-wrap"><cg-board style="display:block;width:320px;height:320px"></cg-board></div>';
    await context.route(sourceUrl, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + board + '</body>' }));
    const host = await context.newPage(); await host.goto(sourceUrl);
    await host.waitForFunction(() => document.querySelector('#maia3-intuition-panel')?.dataset.fairPlayLocked === 'false');
    assert.equal(await host.locator('[data-dg-guide][data-dg-text="about"]').getAttribute('href'), 'https://chessdiff.com/en/guide/#about');
    const tabId = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url).id, sourceUrl);
    const openedPage = context.waitForEvent('page');
    await worker.evaluate(async ({ tabId, id, platform, pgn }) => {
      await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: async ({ id, platform, pgn }) => {
        const { GameAnalyzer } = await import(`chrome-extension://${id}/engine/game-analyzer.js`);
        let release;
        GameAnalyzer.extractPageMoves = () => new Promise(resolve => { release = () => {
          const moves = [{ san: 'e4', ply: 1 }, { san: 'e5', ply: 2 }, { san: 'Nf3', ply: 3 }, { san: 'Nc6', ply: 4 }];
          moves.result = '1-0'; moves.rawPgn = pgn; resolve(moves);
        }; });
        const board = document.querySelector(platform === 'chesscom' ? 'wc-chess-board' : '.cg-wrap');
        const flipped = platform === 'chesscom' ? 'flipped' : 'orientation-black';
        board.classList.add(flipped);
        const button = document.querySelector('#btn-trigger-standalone');
        if (button.disabled) throw new Error('Analysis action must be unlocked');
        button.click();
        if (!release) throw new Error('Click did not start game extraction');
        board.classList.remove(flipped); // The view changes during async extraction.
        release();
      }, args: [{ id, platform, pgn }] });
    }, { tabId, id, platform, pgn: pgn.replace('UX White', 'UX-White').replace('UX Black', 'UX-Black') });
    const opened = await openedPage;
    const handoff = await worker.evaluate(() => globalThis.handoffTargetUrl);
    assert.equal(new URLSearchParams(new URL(handoff).hash.slice(1)).get('overview'), '1', 'The explicit completed-game action requests an overview');
    await opened.goto(handoff);
    await opened.waitForFunction(() => window.__maiaStudioApp?.moves.length === 4);
    assert.equal(await opened.evaluate(() => __maiaStudioApp.boardUI.orientation), 'black', `${platform}: preserve the direction at click time, before the flip observer/PGN completion`);
    assert.equal(await opened.evaluate(() => __maiaStudioApp.checkupGame?.platform), platform);
    await opened.locator('#btn-intuition-checkup').click();
    await opened.locator('#checkup-dialog').waitFor();
    assert.equal(await opened.locator(`[data-checkup-source="${platform}"]`).getAttribute('aria-pressed'), 'true');
    assert.equal(await opened.locator('#checkup-username').inputValue(), 'UX-Black');
    await opened.close(); await host.close();
  }

  // Game Review can have a readable board before it mounts any notation.
  const chessReviewUrl = 'https://www.chess.com/analysis/game/live/12345678/review?flip=false';
  const lichessGameUrl = 'https://lichess.org/game/AbCd1234wxyz';
  const chessReview = '<wc-chess-board style="display:block;width:320px;height:320px"><div class="piece wk square-11"></div><div class="piece bk square-88"></div></wc-chess-board><h1>Game Review</h1>';
  const lichessRound = '<div class="cg-wrap"><cg-board style="display:block;position:relative;width:320px;height:320px"><piece class="white king" style="position:absolute;left:0;top:280px;width:40px;height:40px"></piece><piece class="black king" style="position:absolute;left:280px;top:0;width:40px;height:40px"></piece></cg-board></div><div class="result-wrap">1-0 White is victorious</div>';
  await context.route(chessReviewUrl, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + chessReview }));
  await context.route(lichessGameUrl, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + lichessRound }));
  await context.route('https://www.chess.com/callback/live/game/12345678', route => route.fulfill({ status: 403 }));
  await context.route('https://chessdiff.com/api/chesscom?id=12345678&type=live', route => route.fulfill({
    json: { game: { isFinished: true, moveList: 'mC0Kgv5Q', pgnHeaders: { White: 'UX White', Black: 'UX Black', Result: '1-0' } } }
  }));
  const lichessExports = [];
  let lichessStatus = 'started';
  await context.route('https://lichess.org/game/export/**', route => {
    lichessExports.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { status: lichessStatus, pgn } });
  });
  for (const source of [chessReviewUrl, lichessGameUrl]) {
    const host = await context.newPage();
    await host.goto(source);
    const action = host.getByRole('button', { name: 'Free Full Game Analysis', exact: true });
    await action.waitFor();
    assert.equal(await action.isEnabled(), true);
    if (source === lichessGameUrl) {
      const openBefore = context.pages().length;
      await action.click();
      await host.getByText('Could not load the complete finished game.', { exact: false }).waitFor();
      assert.equal(context.pages().length, openBefore, 'An unverified game must not silently open a position');
      assert.equal(await action.isEnabled(), true);
      assert.equal(await host.getByRole('button', { name: 'Open position in studio' }).isVisible(), true);
      lichessStatus = 'mate';
    }
    const openedPage = context.waitForEvent('page');
    await (source === lichessGameUrl ? host.getByRole('button', { name: 'Retry', exact: true }) : action).click();
    const opened = await openedPage;
    await opened.goto(await worker.evaluate(() => globalThis.handoffTargetUrl));
    await opened.waitForFunction(() => window.__maiaStudioApp?.moves.length === 4);
    assert.match(await opened.locator('#meta-result').innerText(), /1-0/);
    await opened.close();
    await host.close();
  }
  assert.deepEqual(lichessExports, ['/game/export/AbCd1234', '/game/export/AbCd1234'], 'Only the public game ID reaches the export endpoint');

  const invalid = await send({ fen: 'invalid-fen' }); assert.equal(invalid.ok, false);
  await worker.evaluate(() => { globalThis.savedTabsCreate = chrome.tabs.create; chrome.tabs.create = (_options, callback) => callback(undefined); });
  const failedOpen = await send({ empty: true }); assert.equal(failedOpen.ok, false, 'A failed tab creation must never report success');
  await worker.evaluate(() => { chrome.tabs.create = globalThis.savedTabsCreate; delete globalThis.savedTabsCreate; });
  const empty = await open({ empty: true, lang: 'en' }); assert.equal(await empty.page.evaluate(() => __maiaStudioApp.moves.length), 0); await empty.page.close();
  // Local/offline studio must receive the same FEN and preferences, without relying on the public web.
  await worker.evaluate(() => chrome.storage.local.set({ useWebReview: false, maia3_lang: 'zh' }));
  const local = await open({ fen, orientation: 'black', lang: 'zh' });
  assert.match(local.response.targetUrl, /^chrome-extension:/);
  assert.equal(await local.page.evaluate(() => __maiaStudioApp.positions[0].fen), fen);
  assert.equal(await local.page.evaluate(() => __maiaStudioApp.currentElo), 2050);
  assert.equal(await local.page.locator('html').getAttribute('lang'), 'zh-CN'); await local.page.close();
  await worker.evaluate(() => chrome.storage.local.set({ studio_orientation: 'white' }));
  const localGame = await open({ pgn, orientation: 'black' });
  assert.equal(await localGame.page.evaluate(() => __maiaStudioApp.boardUI.orientation), 'black');
  assert.equal(await localGame.page.locator('#setting-orientation').inputValue(), 'black');
  assert.equal(await localGame.page.evaluate(() => __maiaStudioApp.currentPly), 4);
  const replacement = '[White "New Local Game"]\n[BlackElo "1412"]\n[Result "1-0"]\n1. d4 f5 1-0';
  assert(await localGame.page.evaluate(pgn => __maiaStudioApp.smartLoadInput(pgn), replacement));
  assert.match(await localGame.page.locator('#meta-white').innerText(), /New Local Game/);
  await localGame.page.reload();
  await localGame.page.waitForFunction(() => window.__maiaStudioApp?.positions.length === 3);
  assert.equal(await localGame.page.evaluate(() => __maiaStudioApp.currentElo), 1400);
  assert.match(await localGame.page.locator('#meta-white').innerText(), /New Local Game/, 'The current local session supersedes the previous shared-storage handoff after reload');
  await localGame.page.close();
  // Storage-only launch (legacy/offline): a stored game can carry its own view without URL intent.
  await worker.evaluate(() => chrome.storage.local.set({ studio_orientation: 'white' }));
  const storedGame = await context.newPage();
  await storedGame.goto(`chrome-extension://${id}/analysis/index.html`);
  await storedGame.waitForFunction(() => window.__maiaStudioApp?.moves.length === 4);
  assert.equal(await storedGame.evaluate(() => __maiaStudioApp.boardUI.orientation), 'black');
  await storedGame.close();

  // Real Chrome bridge and alarm, with both platform responses supplied as local fixtures.
  const archiveUser = 'https://lichess.org/api/games/user/backgrounduser';
  const archiveEntry = id => JSON.stringify({ id, variant: 'standard', status: 'mate', lastMoveAt: Date.now() - 1000 });
  await context.route(url => url.href.startsWith(archiveUser + '?'), route => route.fulfill({
    contentType: 'application/x-ndjson', body: archiveEntry('Older001')
  }));
  const studioUrl = 'https://chessdiff.com/analysis/?lang=en';
  const reminders = await context.newPage();
  const finished = pgn.replace('UX White', 'BackgroundUser').replace('UX Black', 'OtherPlayer');
  await reminders.goto(studioUrl + '#' + new URLSearchParams({ pgn: finished, checkupSource: 'lichess' }));
  await reminders.waitForFunction(() => window.__maiaStudioApp?.checkupReminders.extensionAvailable);
  await reminders.evaluate(async () => {
    const bank = window.__maiaStudioApp.mistakeBank;
    await bank.ready;
    await bank.store.saveProfile({ id: 'reminder-child', displayName: 'Child' });
    await bank.selectProfile('reminder-child');
  });
  await reminders.locator('#study-link-guide').getByRole('button', { name: /I played .*BackgroundUser/ }).click();
  await reminders.locator('#checkup-background-offer').waitFor();
  assert.equal(await worker.evaluate(async () =>
    (await chrome.storage.local.get('divergeCheckupBackground')).divergeCheckupBackground?.length || 0), 0,
  'Binding alone does not enable background reminders');
  await reminders.waitForFunction(() => __maiaStudioApp.checkupReminders.profile?.checkupReminders?.['lichess:backgrounduser']?.checkedAt > 0);
  await reminders.locator('#checkup-background-enable').click();
  await reminders.waitForFunction(() => __maiaStudioApp.checkupReminders.profile?.backgroundCheckup === true &&
    !__maiaStudioApp.checkupReminders.toggling);
  await reminders.evaluate(() => __maiaStudioApp.checkupReminders.backgroundQueue);
  const subscription = await worker.evaluate(async () => {
    const { divergeCheckupBackground } = await chrome.storage.local.get('divergeCheckupBackground');
    const alarm = await chrome.alarms.get('diverge-checkup-archives');
    return { accounts: divergeCheckupBackground, period: alarm?.periodInMinutes };
  });
  assert.equal(subscription.period, 360);
  assert.equal(subscription.accounts.length, 1);
  assert.equal(subscription.accounts[0].username, 'backgrounduser');
  assert.equal(subscription.accounts[0].profileId, 'reminder-child');
  await reminders.evaluate(() => __maiaStudioApp.mistakeBank.selectProfile('default'));
  await reminders.close();

  const badge = await worker.evaluate(async ({ archiveUser, line }) => {
    const { divergeCheckupBackground } = await chrome.storage.local.get('divergeCheckupBackground');
    const normalFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => String(url).startsWith(archiveUser + '?')
      ? Promise.resolve(new Response(line)) : normalFetch(url, options);
    divergeCheckupBackground[0].state.checkedAt = Date.now() - 7 * 3600_000;
    await chrome.storage.local.set({ divergeCheckupBackground });
    await chrome.alarms.create('diverge-checkup-archives', { when: Date.now() + 250, periodInMinutes: 360 });
    try {
      for (let attempt = 0; attempt < 80; attempt++) {
        const text = await chrome.action.getBadgeText({});
        if (text) return text;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      return '';
    } finally {
      globalThis.fetch = normalFetch;
    }
  }, { archiveUser, line: archiveEntry('Newer001') });
  assert.equal(badge, '•', 'The alarm raises a badge while the workbench is closed');

  await popup.reload();
  const reminderLink = popup.locator('#popup-checkup').getByRole('link', { name: /backgrounduser/i });
  await reminderLink.waitFor();
  const reminderHref = await reminderLink.getAttribute('href');
  assert.doesNotMatch(reminderHref, /backgrounduser|reminder-child/i, 'The link carries an opaque token');
  const newStudio = context.waitForEvent('page');
  await reminderLink.click();
  const reopened = await newStudio;
  await reopened.locator('#checkup-dialog').waitFor();
  assert.equal(await reopened.locator('#checkup-profile-select').inputValue(), 'reminder-child');
  assert.equal(await reopened.locator('#checkup-username').inputValue(), 'BackgroundUser');
  assert.equal(await reopened.locator('#checkup-accounts [data-selected="true"]').count(), 1);
  assert.equal(await reopened.evaluate(() => __maiaStudioApp.checkup.running || __maiaStudioApp.checkup.fetching), false);
  await reopened.locator('#checkup-new-dot').waitFor();
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '•');
  await reopened.locator('#checkup-background-toggle').uncheck();
  await reopened.waitForFunction(() => __maiaStudioApp.checkupReminders.profile?.backgroundCheckup === false &&
    !__maiaStudioApp.checkupReminders.toggling);
  const cleared = await worker.evaluate(async () => ({
    badge: await chrome.action.getBadgeText({}),
    alarm: !!await chrome.alarms.get('diverge-checkup-archives')
  }));
  assert.deepEqual(cleared, { badge: '', alarm: false });
  await popup.locator('#popup-checkup').waitFor({ state: 'hidden' });
  await reopened.close();
  console.log('PASS packaged Chrome reminders: first-link offer and opt-in, real alarm without a studio tab, Popup deep link to the right profile, and subscription removal.');

  // Engine preference persistence across floating handoff, legacy ?sf=lite&maia=5m URLs, and uninitialized extension storage.
  await worker.evaluate(() => chrome.storage.local.set({ useWebReview: true }));
  const prefsPage = await context.newPage();
  await prefsPage.goto('https://chessdiff.com/analysis/');
  await prefsPage.waitForFunction(() => window.__maiaStudioApp?.positions.length);
  await prefsPage.evaluate(() => {
    const post = window.postMessage.bind(window);
    window.postMessage = (data, ...args) => {
      if (data?.type === 'DIVERGE_PREFS_WRITE' && (data.patch.stockfishVariant || data.patch.maiaVariant)) return;
      return post(data, ...args);
    };
  });
  await prefsPage.locator('#btn-settings').click();
  await prefsPage.locator('#engine-edition').selectOption('standard');
  await prefsPage.locator('#intuition-edition').selectOption('23m');
  await prefsPage.locator('#intuition-edition').selectOption('79m');
  await prefsPage.waitForFunction(() => window.__maiaStudioApp.engineVariant === 'standard' && window.__maiaStudioApp.modelVariant === '79m');
  await prefsPage.close();
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(['stockfishVariant', 'maiaVariant'])), { stockfishVariant: 'lite', maiaVariant: '5m' });

  const secondGame = await open({ pgn, orientation: 'white' });
  assert.equal(await secondGame.page.evaluate(() => __maiaStudioApp.engineVariant), 'standard');
  assert.equal(await secondGame.page.evaluate(() => __maiaStudioApp.modelVariant), '79m');
  await secondGame.page.waitForFunction(() => !localStorage.getItem('diverge_pending_engine_preferences'));
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(['stockfishVariant', 'maiaVariant'])), { stockfishVariant: 'standard', maiaVariant: '79m' });
  await secondGame.page.close();

  const legacyHandoff = await context.newPage();
  await legacyHandoff.goto('https://chessdiff.com/analysis/?sf=lite&maia=5m#' + new URLSearchParams({ pgn }));
  await legacyHandoff.waitForFunction(() => window.__maiaStudioApp?.moves.length === 4);
  assert.equal(await legacyHandoff.evaluate(() => __maiaStudioApp.engineVariant), 'standard');
  assert.equal(await legacyHandoff.evaluate(() => __maiaStudioApp.modelVariant), '79m');
  assert.equal(await legacyHandoff.evaluate(() => new URL(location.href).searchParams.has('sf') || new URL(location.href).searchParams.has('maia')), false);
  assert.deepEqual(await legacyHandoff.evaluate(() => {
    const p = JSON.parse(localStorage.getItem('diverge_preferences') || '{}');
    return { sf: p.stockfishVariant, maia: p.maiaVariant };
  }), { sf: 'standard', maia: '79m' });
  await legacyHandoff.close();

  const unbridgedBrowser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const unbridgedContext = await unbridgedBrowser.newContext();
    await unbridgedContext.route('https://weights.chessdiff.com/**', r => r.abort());
    await unbridgedContext.route('https://chessdiff.com/**', async r => { const u = new URL(r.request().url()); const response = await r.fetch({ url: origin + u.pathname + u.search }); await r.fulfill({ response }); });
    const unbridgedPage = await unbridgedContext.newPage();
    await unbridgedPage.goto('https://chessdiff.com/analysis/');
    await unbridgedPage.waitForFunction(() => window.__maiaStudioApp?.positions.length);
    await unbridgedPage.locator('#btn-settings').click();
    await unbridgedPage.locator('#engine-edition').selectOption('standard');
    await unbridgedPage.locator('#intuition-edition').selectOption('79m');
    await unbridgedPage.goto('https://chessdiff.com/analysis/?sf=lite&maia=5m#' + new URLSearchParams({ pgn }));
    await unbridgedPage.waitForFunction(() => window.__maiaStudioApp?.moves.length === 4);
    assert.equal(await unbridgedPage.evaluate(() => __maiaStudioApp.engineVariant), 'standard');
    assert.equal(await unbridgedPage.evaluate(() => __maiaStudioApp.modelVariant), '79m');
    assert.deepEqual(await unbridgedPage.evaluate(() => {
      const p = JSON.parse(localStorage.getItem('diverge_preferences') || '{}');
      return { sf: p.stockfishVariant, maia: p.maiaVariant };
    }), { sf: 'standard', maia: '79m' });
    await unbridgedPage.close();
  } finally {
    await unbridgedBrowser.close();
  }

  await worker.evaluate(() => chrome.storage.local.remove(['maiaVariant', 'stockfishVariant', 'cloudflareCdnUrl']));
  const emptyStorageHandoff = await open({ pgn, orientation: 'white' });
  assert.equal(new URL(emptyStorageHandoff.response.targetUrl).searchParams.has('sf'), false);
  assert.equal(new URL(emptyStorageHandoff.response.targetUrl).searchParams.has('maia'), false);
  assert.equal(await emptyStorageHandoff.page.evaluate(() => __maiaStudioApp.engineVariant), 'standard');
  assert.equal(await emptyStorageHandoff.page.evaluate(() => __maiaStudioApp.modelVariant), '79m');
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(['stockfishVariant', 'maiaVariant'])), { stockfishVariant: 'standard', maiaVariant: '79m' });
  await emptyStorageHandoff.page.close();

  // A change made after losing the bridge must supersede an unconfirmed write from another tab.
  const pendingPage = await context.newPage();
  await pendingPage.goto('https://chessdiff.com/analysis/');
  await pendingPage.waitForFunction(() => window.__maiaStudioApp?.positions.length);
  await pendingPage.evaluate(() => {
    const post = window.postMessage.bind(window);
    window.postMessage = (data, ...args) => {
      if (data?.type === 'DIVERGE_PREFS_WRITE' && data.patch.maiaVariant) return;
      return post(data, ...args);
    };
  });
  await pendingPage.locator('#btn-settings').click();
  await pendingPage.locator('#intuition-edition').selectOption('23m');
  await pendingPage.waitForFunction(() => JSON.parse(localStorage.getItem('diverge_pending_engine_preferences') || '{}').maiaVariant?.value === '23m');
  await pendingPage.close();

  const offlinePage = await context.newPage();
  await offlinePage.addInitScript(() => {
    const post = window.postMessage.bind(window);
    window.postMessage = (data, ...args) => {
      if (data?.type === 'DIVERGE_PREFS_READ') return;
      return post(data, ...args);
    };
  });
  await offlinePage.goto('https://chessdiff.com/analysis/');
  await offlinePage.waitForFunction(() => window.__maiaStudioApp?.modelVariant === '23m');
  await offlinePage.locator('#btn-settings').click();
  await offlinePage.locator('#intuition-edition').selectOption('5m');
  await offlinePage.close();
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('maiaVariant')).maiaVariant), '79m');

  const restored = await open({ pgn, orientation: 'white' });
  assert.deepEqual(await restored.page.evaluate(() => [__maiaStudioApp.engineVariant, __maiaStudioApp.modelVariant]), ['standard', '5m']);
  await restored.page.waitForFunction(() => !localStorage.getItem('diverge_pending_engine_preferences'));
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(['stockfishVariant', 'maiaVariant'])), { stockfishVariant: 'standard', maiaVariant: '5m' });
  await restored.page.close();

  assert.deepEqual(pageErrors, [], 'Handoff pages must not contain uncaught application errors');
  console.log('PASS packaged MV3 handoff: web/local FEN and PGN orientation, both platform panel clicks and delayed extraction snapshots, white/black preference overrides, storage-only view, rating/language/model preferences and invalid-input recovery');
} finally { await context.close(); server.close(); fs.rmSync(temp, { recursive: true, force: true }); }
