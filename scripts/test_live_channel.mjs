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
let limited = false;
const forwardedLengths = [];
Date.now = () => now;
globalThis.fetch = async url => {
  calls++;
  assert.equal(url, 'https://boards.example/final.pgn');
  return limited ? new Response(null, { status: 429, headers: { 'Retry-After': '180' } }) : new Response(contents);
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
  fetch: (url, init) => {
    const request = new Request(url, init);
    if (request.method === 'POST' && new URL(url).pathname === '/catalog') {
      forwardedLengths.push(request.headers.get('Content-Length'));
    }
    return collector.fetch(request);
  }
}) } };
const routes = { channel: channelRequest, event: eventRequest, round: roundRequest, catalog: catalogRequest,
  review: reviewRequest, analysis: analysisRequest, 'analysis-work': analysisWorkRequest };
const hit = (path, init) => routes[path.split('?')[0]]({
  env, request: new Request('https://chessdiff.com/api/live/' + path, init), waitUntil: promise => void promise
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
  const chunks = JSON.stringify({ ...base, preview: true }).match(/.{1,40}/gu);
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    }
  });
  const streamed = await hit('catalog', {
    method: 'POST', headers: { Authorization: 'Bearer catalog-test' }, body, duplex: 'half'
  });
  assert.equal(streamed.status, 200);
  assert.equal((await streamed.json()).eventId, base.eventId);
  assert.deepEqual(forwardedLengths, [null, null, null], 'Requests without a length must preserve that framing');
  const json = JSON.stringify({ ...base, preview: true });
  const bytes = encoder.encode(json).length;
  const fixed = await hit('catalog', {
    method: 'POST', headers: { Authorization: 'Bearer catalog-test', 'Content-Length': String(bytes) }, body: json
  });
  assert.equal(fixed.status, 200);
  assert.equal(forwardedLengths.at(-1), String(bytes));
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
  limited = true;
  const empty = await hit(roundQuery);
  assert.equal(empty.status, 503);
  assert.equal(empty.headers.get('Retry-After'), '180');
  assert.equal(collector.retryUntil, 0, 'External PGN cooldown does not affect Lichess');
  assert.equal((await hit(eventQuery)).headers.get('Retry-After'), '180');
  const throttledPreview = await (await publish({ ...base, preview: true })).json();
  assert.equal(throttledPreview.probe.retryAfter, 180);
  const callsBeforeRestart = calls;
  collector = await restart();
  now += 20000;
  assert.equal((await hit(roundQuery)).headers.get('Retry-After'), '160');
  assert.equal(calls, callsBeforeRestart, 'A cold collector honors the source-specific backoff');
  limited = false;
  now += 160000;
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

  now += 13000;
  limited = true;
  const staleRound = await hit(roundQuery + '&game=' + gameOne.id);
  assert.equal(staleRound.status, 200);
  assert.equal(staleRound.headers.get('X-Stale'), '1');
  assert.equal(staleRound.headers.get('Retry-After'), '180');
  assert.equal((await staleRound.json()).gameId, gameOne.id);
  limited = false;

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

  // An official early finish keeps the discovered rounds and their replays, including across a restart.
  const early = { eventId: 'early-finish', title: 'Team finals', provider: 'lichess', tournamentId: 'Tour0001',
    startsAt: now, endsAt: now + DAY, retentionDays: 3 };
  const earlyQuery = 'event?id=' + early.eventId;
  const earlyRound = 'round?event=' + early.eventId + '&id=Final003';
  globalThis.fetch = async url => {
    calls++;
    if (url === 'https://lichess.org/api/broadcast/Tour0001') {
      return Response.json({ tour: { id: early.tournamentId, teamTable: true },
        rounds: [{ id: 'Final003', name: 'Finals | Game 3', finished: true, startsAt: early.startsAt }] });
    }
    assert.match(url, /^https:\/\/lichess\.org\/api\/broadcast\/round\/Final003\.pgn\?/);
    return new Response(first + '\n\n' + resultSecond);
  };
  assert.equal((await publish(early)).status, 200);
  now += 3600000;
  const beforeFinish = await (await hit(earlyQuery)).json();
  assert.equal(beforeFinish.status, 'intermission');
  assert.equal(beforeFinish.nextRoundId, null);
  assert.equal(beforeFinish.rounds[0].gameCount, 2);
  const closedAt = now - 60000;
  const readCount = calls;
  assert.equal((await publish({ ...early, finishedAt: closedAt })).status, 200);
  collector = await restart();
  const afterFinish = await (await hit(earlyQuery)).json();
  assert.equal((await channel()).current.status, 'finished');
  assert.equal(afterFinish.status, 'finished');
  assert.equal(afterFinish.finishedAt, closedAt);
  assert.equal(afterFinish.expiresAt, closedAt + 3 * DAY);
  assert.equal(afterFinish.rounds[0].gameCount, 2);
  assert.match(await (await hit(earlyRound + '&format=pgn')).text(), /White Two/);
  assert.equal(calls, readCount, 'An early finish can reuse the captured metadata and PGN');
  now = afterFinish.expiresAt;
  assert.equal((await channel()).current, null);
  assert.equal((await hit(earlyRound)).status, 410);
  const deleteKey = storage.delete;
  storage.delete = async key => {
    if (key === 'catalog:early-finish') throw new Error('Interrupted cleanup');
    return deleteKey(key);
  };
  try {
    await assert.rejects(collector.alarm(), /Interrupted cleanup/);
    assert.equal(db.get('retired:early-finish').purged, undefined);
  } finally {
    storage.delete = deleteKey;
  }
  collector = await restart();
  await collector.alarm();
  assert.equal(db.get('retired:early-finish').purged, true);
  assert.ok([...db.keys()].every(key => !key.includes('early-finish') || key === 'retired:early-finish'));
  console.log('PASS live channel: configuration, visibility, selection, verified post-game analysis, expiry and isolated purge.');
} finally {
  Date.now = clock;
  globalThis.fetch = fetchSource;
}
