import assert from 'node:assert/strict';
import { LiveCollector } from '../cloudflare/live/collector.js';
import { DAY } from '../cloudflare/live/catalog.js';
import { livePositionKey } from '../engine/live-analysis-position.js';
import { onRequest as channelRequest } from '../functions/api/live/channel.js';
import { onRequest as eventRequest } from '../functions/api/live/event.js';
import { onRequest as roundRequest } from '../functions/api/live/round.js';
import { onRequest as catalogRequest } from '../functions/api/live/catalog.js';
import { onRequest as reviewRequest } from '../functions/api/live/review.js';
import { onRequest as analysisRequest } from '../functions/api/live/analysis.js';
import { onRequest as analysisWorkRequest } from '../functions/api/live/analysis-work.js';

const start = Date.UTC(2027, 0, 10, 14);
const base = {
  eventId: 'finals-test', title: '年终总决赛', titleEn: 'Year-end finals', startsAt: start, endsAt: start + 3600000,
  timeZone: 'Asia/Shanghai', provider: 'pgn', source: 'https://boards.example/finals', precompute: true,
  rounds: [{ id: 'Final001', name: '决赛', startsAt: start, expectedBoards: 2, pgn: 'https://boards.example/final.pgn' }]
};
const board = (number, players, moves, result = '*') => [
  '[Event "Finals"]', '[Board "' + number + '"]', '[White "' + players[0] + '"]',
  '[Black "' + players[1] + '"]', '[Result "' + result + '"]', '', moves + ' ' + result
].join('\n');
const first = board(1, ['White One', 'Black One'], '1. e4 e5', '1-0');
const second = board(2, ['White Two', 'Black Two'], '1. d4 d5');
const resultSecond = board(2, ['White Two', 'Black Two'], '1. d4 d5 2. c4', '1/2-1/2');
const clock = Date.now;
const fetchSource = fetch;
let now = start - 4 * DAY, alarm = null, calls = 0, contents = first + '\n\n' + second;
Date.now = () => now;
globalThis.fetch = async url => {
  calls++;
  assert.equal(url, 'https://boards.example/final.pgn');
  return new Response(contents);
};

const db = new Map([['retired:wcc2026', { purged: true }]]);
const storage = {
  list: async ({ prefix, limit }) => new Map([...db].filter(([key]) => key.startsWith(prefix)).slice(0, limit ?? Infinity)),
  get: async key => Array.isArray(key) ? new Map(key.filter(item => db.has(item)).map(item => [item, db.get(item)])) : db.get(key),
  put: async (key, value) => db.set(key, structuredClone(value)),
  delete: async key => Array.isArray(key) ? key.forEach(item => db.delete(item)) : db.delete(key),
  getAlarm: async () => alarm,
  setAlarm: async time => { alarm = time; }
};
async function restart() {
  let ready;
  const collector = new LiveCollector({ storage, blockConcurrencyWhile: fn => { ready = fn(); } }, {
    LIVE_PGN_ORIGINS: 'https://boards.example', LIVE_CATALOG_TOKEN: 'catalog-test', LIVE_ANALYSIS_TOKEN: 'engine-test'
  });
  await ready;
  return collector;
}
let collector = await restart();
const env = { LIVE_COLLECTOR: { idFromName: name => name, get: () => ({
  fetch: (url, init) => collector.fetch(new Request(url, init))
}) } };
const routes = { channel: channelRequest, event: eventRequest, round: roundRequest, catalog: catalogRequest,
  review: reviewRequest, analysis: analysisRequest, 'analysis-work': analysisWorkRequest };
const hit = (path, init) => routes[path.split('?')[0]]({
  env, request: new Request('https://4chess.cc/api/live/' + path, init), waitUntil: promise => void promise
});
const publish = (value = base, token = 'catalog-test') => hit('catalog', {
  method: 'POST', body: JSON.stringify(value), headers: { Authorization: 'Bearer ' + token }
});
const roundQuery = 'round?event=finals-test&id=Final001';
const eventQuery = 'event?id=finals-test';
const channel = () => hit('channel').then(response => response.json());

try {
  assert.equal((await publish(base, 'engine-test')).status, 401);
  const preview = await (await publish({ ...base, preview: true })).json();
  assert.equal(preview.showFrom, start - 3 * DAY);
  assert.equal(preview.preview, true);
  assert.deepEqual(preview.probe, { ok: true, boards: 2 });
  const callsAfterPreview = calls;
  assert.equal((await hit(eventQuery)).status, 404);
  assert.equal((await publish({
    ...base, rounds: [{ ...base.rounds[0], pgn: 'https://unapproved.example/final.pgn' }]
  })).status, 400);
  assert.equal((await publish()).status, 200);
  assert.equal((await channel()).current, null);
  assert.equal(alarm, start - 3 * DAY);

  now = start - 2 * DAY;
  const announced = await (await hit(eventQuery)).json();
  assert.equal(announced.nextRoundId, 'Final001');
  assert.equal((await channel()).current.eventId, 'finals-test');
  assert.equal(calls, callsAfterPreview, 'Announcements do not fetch rounds days before play');

  now = start + 1000;
  const view = await (await hit(eventQuery)).json();
  assert.equal(view.status, 'live');
  assert.equal(view.rounds[0].result, '*', 'The round must not borrow a board result');
  const [gameOne, gameTwo] = view.rounds[0].games;
  let selected = await (await hit(roundQuery)).json();
  assert.equal(selected.gameId, gameTwo.id, 'Pick the ongoing game by default');
  assert.equal(selected.white.name, 'White Two');
  assert.equal(selected.result, '*');
  assert.equal((await hit('review?event=finals-test&round=Final001&game=' + gameTwo.id)).status, 404);
  assert.equal((await hit('analysis?event=finals-test&round=Final001&game=' + gameTwo.id)).status, 404);
  const claim = game => hit('analysis-work?event=finals-test&round=Final001&op=claim&game=' + game, {
    method: 'POST', headers: { Authorization: 'Bearer engine-test' }
  });
  assert.equal((await claim(gameTwo.id)).status, 404);
  assert.equal((await (await claim(gameOne.id)).json()).gameId, gameOne.id);

  contents = second + '\n\n' + first;
  now += 13000;
  selected = await (await hit(roundQuery + '&game=' + gameOne.id)).json();
  assert.equal(selected.white.name, 'White One');
  assert.equal(selected.result, '1-0');
  assert.equal(selected.status, 'finished');
  assert.equal(selected.roundStatus, 'live');
  assert.match(await (await hit(roundQuery + '&format=pgn&game=' + gameOne.id)).text(), /White One/);
  assert.doesNotMatch(await (await hit(roundQuery + '&format=pgn&game=' + gameOne.id)).text(), /White Two/);
  assert.equal((await hit(roundQuery + '&game=unknown')).status, 404);

  const pk = ply => livePositionKey(selected.initialFen, selected.moves, ply);
  const keyPrefix = 'analysis:finals-test/Final001/' + gameOne.id + ':';
  for (let i = 0; i < 3; i++) {
    const cp = [250, -400, 40][i];
    await storage.put(keyPrefix + await pk(i), { lines: [{ cp, depth: 24, uci: i ? 'e7e5' : 'e2e4' }] });
  }
  const report = await (await hit('review?event=finals-test&round=Final001&game=' + gameOne.id)).json();
  assert.equal(report.gameId, gameOne.id);
  assert.equal(report.covered, 2);
  assert.equal(report.moments[0].ply, 1);
  assert.equal(report.revision, await pk(2));

  // Restart and finish from a reordered feed, then let an alarm run with no page open.
  collector = await restart();
  contents = resultSecond + '\n\n' + first;
  now = start + 3600000 + 1000;
  const finished = await (await hit(eventQuery)).json();
  assert.equal(finished.status, 'finished');
  assert.equal(finished.expiresAt, now + 3 * DAY);
  const expiry = finished.expiresAt;
  db.set('round:another-event/Another1', { games: [], checkedAt: now });
  db.set('analysis:another-event/Another1/board:result', {});
  now = expiry + 1;
  assert.equal((await hit(roundQuery)).status, 410);
  assert.equal((await hit('review?event=finals-test&round=Final001&game=' + gameOne.id)).status, 410);
  await collector.alarm();
  assert.equal((await channel()).current, null);
  assert.equal((await hit(eventQuery)).status, 410);
  assert.ok([...db.keys()].every(key => !key.includes('finals-test') || key === 'retired:finals-test'));
  assert.ok(db.has('round:another-event/Another1'));
  assert.ok(db.has('analysis:another-event/Another1/board:result'));
  collector = await restart();
  assert.equal((await hit(eventQuery)).status, 410);
  console.log('PASS live channel: configuration, visibility, selection, verified post-game analysis, expiry and isolated purge.');
} finally {
  Date.now = clock;
  globalThis.fetch = fetchSource;
}
