import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_ROUND_GAMES, validateEvent, visibleEvent } from '../cloudflare/live/catalog.js';
import { LiveCollector } from '../cloudflare/live/collector.js';
import { LIVE_EVENTS } from '../cloudflare/live/events.js';
import { broadcastDetails, completeSnapshot, parseRoundPgn, eventView, fallbackRounds, normalizeRounds } from '../cloudflare/live/model.js';
import { summarizeMatches } from '../live/team-matches.js';
import { onRequest as eventApi } from '../functions/api/live/event.js';
import { onRequest as roundApi } from '../functions/api/live/round.js';

const event = LIVE_EVENTS.wcc2026;
const round = event.roundIds[0];
const second = event.roundIds[1];
const pgn = (mainline, result = '*', swap = false) => [
  '[Event "Game 1"]',
  swap ? '[White "Gukesh"]' : '[White "Sindarov"]',
  swap ? '[WhiteFideId "46616543"]' : '[WhiteFideId "14205483"]',
  swap ? '[Black "Sindarov"]' : '[Black "Gukesh"]',
  swap ? '[BlackFideId "14205483"]' : '[BlackFideId "46616543"]',
  '[WhiteElo "2780"]',
  '[Result "' + result + '"]', '', mainline + ' ' + result
].join('\n');

const moves = '1. e4 { [%clk 1:59:58.25] } (1. d4 { [%clk 0:00:10] }) e5 { [%clk 1:59:57] }';
const parsed = parseRoundPgn(pgn(moves), event);
assert.equal(parsed[0].moves[0].clk, 7198.25);
assert.equal(parsed[0].moves[1].clk, 7197);
assert.deepEqual(parsed[0].moves.map(move => move.uci), ['e2e4', 'e7e5']);
assert.equal(parsed[0].moves[1].fen, parsed[0].fen);
assert.equal(parseRoundPgn(pgn(''), event)[0].moves.length, 0);
assert.deepEqual(parseRoundPgn(' \r\n', event), []);
assert.deepEqual(parseRoundPgn('[Event "Waiting"]\n[Result "*"]\n\n*', event), []);
assert.equal(parsed[0].white.rating, 2780);
assert.equal(parsed[0].black.rating, null);
assert.throws(() => parseRoundPgn(pgn('1. e6'), event), /Illegal/);
const first = parseRoundPgn(pgn('1. e4', '1-0'), event);
const other = parseRoundPgn(pgn('1. d4', '0-1', true), event);
const score = eventView('wcc2026', event, fallbackRounds(event),
  new Map([[round, { games: first }], [second, { games: other }]]), event.startsAt);
assert.deepEqual(score.score, { '14205483': 2, '46616543': 0 });
assert.equal(score.activeRoundId, null);

const teamConfig = { ...JSON.parse(readFileSync(new URL('../cloudflare/live/config/ccl-2026-finals.json', import.meta.url))), finishedAt: null };
const team = validateEvent(teamConfig);
const teamMetadata = { tour: { id: team.tournamentId, teamTable: true, info: { standings: 'https://example.org/results' } },
  rounds: [{ id: 'TpHLHlZZ', name: 'Finals | Game 3', startsAt: team.startsAt, ongoing: true }] };
const teamRounds = normalizeRounds(teamMetadata, team);
const teams = parseRoundPgn(pgn('1. e4', '1-0').replace('[Result', '[WhiteTeam "Hangzhou Bank"]\n[BlackTeam "Shenzhen Pengcheng"]\n[Result'), team);
const teamSnapshot = { games: teams };
const teamView = eventView(team.eventId, team, teamRounds, new Map([['TpHLHlZZ', teamSnapshot]]),
  team.startsAt + 1000, null, broadcastDetails(teamMetadata));
assert.equal(teamRounds[0].expectedBoards, 10);
assert.equal(completeSnapshot(teamSnapshot, teamRounds[0]), false, 'A single uploaded board does not complete a ten-board round');
assert.equal(teamView.teamTable, true);
assert.equal(teamView.standings, 'https://example.org/results');
assert.equal(teamView.rounds[0].games[0].whiteTeam, 'Hangzhou Bank');
assert.equal(teamView.rounds[0].matches[1].role, 'thirdPlace');
assert.equal(visibleEvent(team, null, team.showFrom - 1), false);
assert.equal(visibleEvent(team, null, team.showFrom), true);
assert.equal(visibleEvent(team, null, team.hideAfter - 1), true);
assert.equal(visibleEvent(team, null, team.hideAfter), false);
assert.throws(() => validateEvent({ ...teamConfig, teamMatchups: [...teamConfig.teamMatchups, teamConfig.teamMatchups[0]] }), /Conflicting/);

const fullRoundPgn = Array.from({ length: 60 }, (_, index) => [
  '[Event "Regular Round"]', `[Board "${index + 1}"]`,
  `[White "Player W${index + 1}"]`, `[Black "Player B${index + 1}"]`,
  '[Result "*"]', '', '1. e4 *'
].join('\n')).join('\n\n');
assert.equal(MAX_ROUND_GAMES, 60);
assert.equal(parseRoundPgn(fullRoundPgn, team).length, 60);
assert.equal(validateEvent({ ...teamConfig, rounds: [{ id: 'TpHLHlZZ', name: 'Full round', expectedBoards: 60 }] }).schedule[0].expectedBoards, 60);
assert.throws(() => validateEvent({ ...teamConfig, rounds: [{ id: 'TpHLHlZZ', name: 'Full round', expectedBoards: 61 }] }), /Invalid number of boards/);
assert.throws(() => parseRoundPgn(Array.from({ length: 61 }, (_, index) =>
  `[Event "Too Big"]\n[Board "${index + 1}"]\n[White "W${index}"]\n[Black "B${index}"]\n[Result "*"]\n\n1. e4 *`
).join('\n\n'), team), /Too many broadcast games/);
const grouped = summarizeMatches([
  { id: 'b1', whiteTeam: 'hangzhou \t bank ', blackTeam: 'Shenzhen Pengcheng', result: '1-0' },
  { id: 'b2', whiteTeam: 'SHENZHEN PENGCHENG', blackTeam: 'Hangzhou Bank', result: '1/2-1/2' }
], [{ teams: ['Hangzhou Bank', 'Shenzhen Pengcheng'], boards: 5, role: 'championship' }]);
assert.equal(grouped.length, 1, 'Case/whitespace differences must merge into the planned matchup');
assert.deepEqual(grouped[0].scores, [1.5, 0.5]);
assert.equal(grouped[0].finished, 2);
assert.throws(() => validateEvent({ ...teamConfig, teamMatchups: [...teamConfig.teamMatchups,
  { ...teamConfig.teamMatchups[0], teams: ['HANGZHOU  BANK', 'shenzhen pengcheng'] }
] }), /Conflicting team matchups/);
assert.throws(() => validateEvent({ ...teamConfig, teamNames: { 'Hangzhou Bank': '杭州银行队', 'hangzhou  bank': '另一个名称' } }), /Conflicting team names/);

let now = event.startsAt - 60_000;
const originalNow = Date.now;
const originalFetch = fetch;
Date.now = () => now;
let calls = [], active = 0, maximum = 0;
let answer = pgn('');
let override = null;
let metadata = fallbackRounds(event);
let tournamentPgn = '';
globalThis.fetch = async url => {
  calls.push(url);
  active++;
  maximum = Math.max(maximum, active);
  await new Promise(resolve => setTimeout(resolve, 1));
  active--;
  if (url.includes('/round/')) return override?.(url) || new Response(answer);
  if (url.includes('.pgn?')) return new Response(tournamentPgn);
  return Response.json({ tour: { id: event.tournamentId }, rounds: metadata });
};
const storage = new Map();
async function collector() {
  let initialization;
  const instance = new LiveCollector({
    blockConcurrencyWhile: callback => { initialization = callback(); },
    storage: {
      list: async () => storage.entries(),
      get: async key => storage.get(key),
      put: async (key, value) => storage.set(key, structuredClone(value))
    }
  }, {});
  await initialization;
  return instance;
}
let instance = await collector();
const env = {
  LIVE_COLLECTOR: {
    idFromName: id => id,
    get: () => ({ fetch: url => instance.fetch(new Request(url)) })
  }
};
const hit = (type, params, etag) => (type === 'event' ? eventApi : roundApi)({
  env, waitUntil: promise => void promise,
  request: new Request('https://chessdiff.com/api/live/' + type + '?' + params, {
    headers: etag ? { 'If-None-Match': etag } : {}
  })
});

try {
  const scheduled = await hit('event', 'id=wcc2026');
  assert.equal((await scheduled.json()).rounds.length, 14);
  assert.equal(calls.length, 1);
  const unknown = await hit('round', 'id=unknownx');
  assert.equal(unknown.status, 404);
  assert.equal(calls.length, 1);

  now = event.startsAt + 100;
  answer = ' \n';
  const waiting = await hit('round', 'id=' + round);
  assert.equal(waiting.status, 200);
  assert.equal(waiting.headers.get('X-Stale'), null);
  assert.equal((await waiting.json()).status, 'waiting');
  assert.equal(await (await hit('round', 'id=' + round + '&format=pgn')).text(), '');
  assert.equal(instance.retryUntil, 0);
  calls = [];
  now += 12_100;
  answer = pgn(moves);
  const initial = await Promise.all(Array.from({ length: 30 }, () => hit('round', 'id=' + round)));
  const etag = initial[0].headers.get('ETag');
  assert.ok(etag);
  for (const response of initial) {
    assert.equal(response.headers.get('ETag'), etag);
    assert.equal((await response.json()).moves.length, 2);
  }
  assert.equal(calls.filter(url => url.includes('/round/')).length, 1);
  const unchanged = await hit('round', 'id=' + round, 'W/' + etag);
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), '');
  const raw = await hit('round', 'id=' + round + '&format=pgn');
  assert.equal(await raw.text(), answer);
  assert.notEqual(raw.headers.get('ETag'), etag);
  assert.equal(calls.filter(url => url.includes('/round/')).length, 1);

  now += 12_100;
  answer = pgn('1. e4 e6 { [%clk 1:57:22] }');
  const correction = await hit('round', 'id=' + round, etag);
  const correctedTag = correction.headers.get('ETag');
  assert.equal(correction.status, 200);
  assert.notEqual(correctedTag, etag);
  assert.equal((await correction.json()).moves[1].uci, 'e7e6');

  now += 12_100;
  answer = '';
  const dropped = await hit('round', 'id=' + round);
  assert.equal(dropped.headers.get('X-Stale'), '1');
  assert.equal(dropped.headers.get('ETag'), correctedTag);
  assert.equal((await dropped.json()).moves.length, 2);
  assert.equal(instance.retryUntil, 0, 'A malformed round does not cool down unrelated upstream calls');

  now += 12_100;
  override = () => new Response(null, { status: 429, headers: { 'Retry-After': '70' } });
  const stale = await hit('round', 'id=' + round);
  assert.equal(stale.headers.get('X-Stale'), '1');
  assert.equal(stale.headers.get('Retry-After'), '70');
  assert.equal(stale.headers.get('ETag'), correctedTag);
  const count = calls.length;
  instance = await collector();
  now += 60_100;
  assert.equal((await hit('round', 'id=' + round, correctedTag)).status, 304);
  assert.equal(calls.length, count, 'Cold restart honors the same Lichess cooldown');

  override = null;
  answer = pgn('1. e4 e6', '1/2-1/2');
  now += 10_100;
  const conclusion = await hit('round', 'id=' + round);
  assert.equal((await conclusion.json()).status, 'finished');
  const total = await hit('event', 'id=wcc2026');
  assert.equal((await total.json()).score['14205483'], .5);
  assert.equal(maximum, 1);

  storage.clear();
  instance = await collector();
  calls = [];
  now += 86_400_000;
  metadata = fallbackRounds(event).map((item, index) => ({ ...item, finished: index < 2 }));
  tournamentPgn = [
    pgn('1. e4', '1-0'), pgn('1. d4', '0-1', true)
  ].map((game, index) => game.replace('\n\n', '\n[BroadcastURL "https://lichess.org/broadcast/' + event.tournamentSlug + '/game/' + metadata[index].id + '"]\n\n')).join('\n\n');
  const backfilled = await (await hit('event', 'id=wcc2026')).json();
  assert.deepEqual(backfilled.score, { '14205483': 2, '46616543': 0 });
  assert.equal(backfilled.scoreIncomplete, false);
  assert.equal(calls.filter(url => url.includes('.pgn?')).length, 1);

  // Active live round due for refresh must take priority over an incomplete historical round.
  storage.clear();
  calls = [];
  now = event.startsAt + 3 * 86_400_000;
  metadata = fallbackRounds(event).map((item, index) => ({
    ...item, finished: index === 0, ongoing: index === 1
  }));
  storage.set('round:wcc2026/' + second, { games: parseRoundPgn(pgn('1. e4'), event), updatedAt: now - 15_000, checkedAt: now - 15_000 });
  instance = await collector();
  answer = pgn('1. e4 e5');
  await hit('event', 'id=wcc2026');
  const roundCalls = calls.filter(url => url.includes('/round/'));
  assert.equal(roundCalls.length, 1);
  assert.ok(roundCalls[0].includes('/round/' + second + '.pgn'), 'Live active round must refresh before incomplete historical pending[0]');

  calls = [];
  now += 30_000;
  override = url => new Response(url.includes('/round/' + round + '.pgn') ? pgn('1. d4', '1-0') : pgn('1. e4 e5'));
  await instance.alarm();
  assert.deepEqual(calls.filter(url => url.includes('/round/')).map(url => url.match(/\/round\/(\w+)\.pgn/)[1]), [second, round]);
  assert.equal(storage.get('round:wcc2026/' + round).games[0].result, '1-0', 'The alarm also advances older rounds during live play');

  instance.snapshots.delete('wcc2026/' + round);
  override = () => new Response(pgn('1. e6'));
  const liveWithBrokenArchive = await hit('event', 'id=wcc2026');
  assert.equal(liveWithBrokenArchive.headers.get('X-Stale'), null, 'A historical PGN failure does not mark fresh live moves stale');

  const nextArchive = instance.meta.get('wcc2026').rounds[2];
  nextArchive.finished = true;
  instance.meta.get('wcc2026').teamTable = true;
  override = url => new Response(url.includes(nextArchive.id) ? pgn('1. d4', '1-0') : pgn('1. e4 e5'));
  calls = [];
  now += 13_000;
  await instance.alarm();
  assert.deepEqual(calls.filter(url => url.includes('/round/')).map(url => url.match(/\/round\/(\w+)\.pgn/)[1]), [second, nextArchive.id]);
  assert.equal(storage.get('round:wcc2026/' + nextArchive.id).games[0].result, '1-0', 'A failed archive does not monopolize later refreshes');
} finally {
  Date.now = originalNow;
  globalThis.fetch = originalFetch;
}
console.log('PASS live broadcast: real legal replay, FIDE IDs, coalescing, ETag/304, corrected moves, persisted 429, final score.');
