import { ChessBoard } from '../../engine/chess-core.js';
import { GameAnalyzer } from '../../engine/game-analyzer.js';
import { expiresAt, MAX_ROUND_GAMES, visibleEvent } from './catalog.js';

const finishedResults = new Set(['1-0', '0-1', '1/2-1/2']);
const officialId = /^[a-z\d]{8}$/i;
const tag = (pgn, key) => pgn.match(new RegExp(`^\\[${key} "([^"]*)"\\]$`, 'm'))?.[1];
export const gameTeams = pgn => ({
  whiteTeam: tag(pgn, 'WhiteTeam')?.trim().slice(0, 100) || null,
  blackTeam: tag(pgn, 'BlackTeam')?.trim().slice(0, 100) || null
});

export function gameSummary(game) {
  const { id, board, white, black, whiteTeam, blackTeam, result } = game;
  return { id, board, white, black, whiteTeam, blackTeam, result, status: gameStatus(game) };
}

export function broadcastDetails(data) {
  let standings = null;
  try {
    const url = new URL(data.tour?.info?.standings);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) standings = url.href;
  } catch { /* The upstream may omit a standings link. */ }
  return { teamTable: data.tour?.teamTable === true, standings };
}

const plannedMatches = (event, roundId) => (event.teamMatchups ?? []).filter(match => match.rounds.includes(roundId));

export function fallbackRounds(event) {
  return event.schedule ?? (event.roundIds ?? []).map((id, i) => ({
    id, name: 'Game ' + (i + 1), number: i + 1,
    startsAt: event.startsAt + event.offsets[i] * 86400000
  }));
}

export function normalizeRounds(data, event) {
  if (data.tour?.id !== event.tournamentId || !Array.isArray(data.rounds)) {
    throw new Error('Unexpected broadcast tournament');
  }
  const fallback = fallbackRounds(event);
  const rounds = new Map(fallback.map(round => [round.id, round]));
  const slug = /^[a-z\d-]+$/.test(data.tour.slug ?? '') ? data.tour.slug : event.tournamentSlug || '-';
  for (const round of data.rounds.slice(0, 64)) {
    if (!officialId.test(round.id || '') || typeof round.name !== 'string') continue;
    const known = rounds.get(round.id);
    rounds.set(round.id, {
      id: round.id, name: round.name.slice(0, 80),
      number: Number(round.name.match(/^Game\s+(\d+)$/i)?.[1]) || known?.number || null,
      startsAt: Number.isFinite(round.startsAt) ? round.startsAt : known?.startsAt ?? null,
      ongoing: round.ongoing === true,
      expectedBoards: known?.expectedBoards ?? (plannedMatches(event, round.id).reduce((total, match) => total + match.boards, 0) || undefined),
      fromMetadata: true,
      cancelled: round.cancelled === true || known?.cancelled === true,
      finished: round.finished === true,
      source: 'https://lichess.org/broadcast/' + slug + '/-/' + round.id
    });
  }
  return [...rounds.values()].sort((left, right) =>
    (left.number ?? Infinity) - (right.number ?? Infinity) ||
    (left.startsAt ?? Infinity) - (right.startsAt ?? Infinity));
}

function parseGame(pgn, event) {
  if (!pgn || !tag(pgn, 'White') || !tag(pgn, 'Black')) throw new Error('Incomplete broadcast PGN');
  if ((tag(pgn, 'Variant') || 'Standard') !== 'Standard') throw new Error('Unsupported broadcast variant');
  const parsed = GameAnalyzer.parsePgn(pgn, { clocks: true });
  const positions = GameAnalyzer.buildPositionChain(parsed);
  if (positions.isPartial || positions.length !== parsed.length + 1) throw new Error('Illegal broadcast move');
  const moves = positions.slice(1).map((position, i) => ({
    ply: position.ply, san: position.san, uci: position.uci,
    turn: position.turn, moveNumber: position.moveNumber, fen: position.fen,
    clk: parsed[i].clockSeconds ?? null
  }));
  const player = (side) => {
    const id = tag(pgn, side + 'FideId') || null;
    const configured = (event.players ?? []).find(candidate => candidate.id === id);
    const name = side === 'White' ? parsed.white : parsed.black;
    const rating = Number(tag(pgn, side + 'Elo'));
    return { id, name: configured?.name || name, nameEn: configured?.nameEn || name,
      rating: Number.isSafeInteger(rating) && rating > 0 ? rating : null };
  };
  const declared = tag(pgn, 'Result');
  const ending = pgn.replace(/\{[^}]*\}/g, '').trim().match(/(?:^|\s)(1-0|0-1|1\/2-1\/2|\*)$/)?.[1];
  const result = finishedResults.has(parsed.result) && (!declared || declared === parsed.result) &&
    (!ending || ending === parsed.result) ? parsed.result : '*';
  const ids = [player('White'), player('Black')];
  const url = tag(pgn, 'GameURL');
  const upstreamId = url?.startsWith('https://lichess.org/broadcast/') && url.match(/\/([a-z\d]{8})$/i)?.[1];
  const board = tag(pgn, 'Board') || tag(pgn, 'Round')?.match(/\.([0-9]+)$/)?.[1] || null;
  const pair = ids.map(({ id, nameEn }) => id || nameEn).join('|');
  const identity = JSON.stringify([board, pair]);
  let hash = 14695981039346656037n;
  for (const character of identity) hash = BigInt.asUintN(64, (hash ^ BigInt(character.codePointAt(0))) * 1099511628211n);
  // Keep the played-position identity separate from timing and PGN annotations.
  return {
    id: upstreamId || 'g' + hash.toString(36), board, white: ids[0], black: ids[1], ...gameTeams(pgn), result, moves, pgn,
    initialFen: positions[0]?.fen || ChessBoard.INITIAL_FEN,
    fen: positions.at(-1)?.fen || ChessBoard.INITIAL_FEN
  };
}

function splitGames(pgn) {
  return pgn.trim() ? pgn.trim().replaceAll('\r\n', '\n').split(/\n\s*\n(?=\[Event ")/) : [];
}

export function parseRoundPgn(pgn, event) {
  const games = splitGames(pgn).filter(game => {
    if (game === '*') return false;
    const unnamed = !tag(game, 'White') || !tag(game, 'Black');
    return !unnamed || tag(game, 'Result') !== '*' || GameAnalyzer.parsePgn(game).length > 0;
  });
  if (games.length > MAX_ROUND_GAMES) throw new Error('Too many broadcast games');
  const parsed = games.map(game => parseGame(game, event));
  if (new Set(parsed.map(game => game.id)).size !== parsed.length) throw new Error('Ambiguous broadcast game identity');
  return parsed;
}

export function parseFinishedRounds(pgn, event, rounds) {
  const byId = new Map(rounds.map(round => [round.id, round]));
  const byRound = new Map();
  for (const game of splitGames(pgn)) {
    const url = tag(game, 'BroadcastURL');
    const path = url?.match(/^https:\/\/lichess\.org\/broadcast\/[a-z\d-]+\/[a-z\d-]+\/([a-z\d]{8})\/?$/i);
    const id = path?.[1];
    if (!byId.has(id)) continue;
    if (!byRound.has(id)) byRound.set(id, []);
    byRound.get(id).push(game);
  }
  const finished = new Map();
  for (const [id, games] of byRound) {
    try {
      const parsed = parseRoundPgn(games.join('\n\n'), event);
      if (completeSnapshot({ games: parsed }, byId.get(id))) finished.set(id, parsed);
    } catch {
      // The per-round endpoint can backfill this round on a later refresh.
    }
  }
  return finished;
}

export function completeSnapshot(snapshot, round) {
  return !!snapshot?.games.length && snapshot.games.length >= (round?.expectedBoards ?? 1) && snapshot.games.every(game => finishedResults.has(game.result));
}

export function roundStatus(round, snapshot, now) {
  if (round.cancelled) return 'cancelled';
  if (round.finished || ((!round.fromMetadata || !round.ongoing) && completeSnapshot(snapshot, round))) return 'finished';
  if (snapshot?.games.some(game => game.moves.length)) return 'live';
  if (round.ongoing) return 'waiting';
  return round.startsAt != null && now < round.startsAt ? 'scheduled' : 'waiting';
}

export function activeRound(rounds, snapshots, now) {
  const available = rounds.filter(round => !['finished', 'cancelled'].includes(roundStatus(round, snapshots.get(round.id), now)));
  return available.findLast(round => round.ongoing)
    || available.findLast(round => snapshots.get(round.id)?.games.some(game => game.moves.length))
    || available.findLast(round => round.startsAt != null && round.startsAt <= now)
    || null;
}

export function gameStatus(game) {
  return finishedResults.has(game.result) ? 'finished' : game.moves.length ? 'live' : 'waiting';
}

export function roundSource(event, round) {
  return round.source ?? (event.provider === 'lichess'
    ? 'https://lichess.org/broadcast/' + (event.tournamentSlug || '-') + '/-/' + round.id : event.source);
}

export function eventView(eventId, event, rounds, snapshots, now, lifecycle, metadata, includeGames = true) {
  const score = Object.fromEntries(event.players.map(({ id }) => [id, 0]));
  let incomplete = false;
  for (const round of rounds) {
    if (!event.winPoints || !round.number || (event.roundIds && !event.roundIds.includes(round.id))) continue;
    const games = snapshots.get(round.id)?.games;
    const game = games?.length === 1 ? games[0] : null;
    if (round.finished && (!game || !finishedResults.has(game.result))) incomplete = true;
    if (!game || !finishedResults.has(game.result)) continue;
    if (!Object.hasOwn(score, game.white.id) || !Object.hasOwn(score, game.black.id)) {
      incomplete = true;
      continue;
    }
    score[game.white.id] += game.result === '1-0' ? 1 : game.result === '1/2-1/2' ? 0.5 : 0;
    score[game.black.id] += game.result === '0-1' ? 1 : game.result === '1/2-1/2' ? 0.5 : 0;
  }
  const won = event.winPoints && !incomplete && Object.values(score).some(points => points >= event.winPoints);
  const active = activeRound(rounds, snapshots, now);
  const rows = rounds.map(round => {
    const snapshot = snapshots.get(round.id);
    const games = snapshot?.games ?? [];
    let status = roundStatus(round, snapshot, now);
    if ((won || event.finishedAt || lifecycle?.finishedAt) && ['scheduled', 'waiting'].includes(status)) status = 'cancelled';
    return {
      id: round.id, name: round.name, number: round.number, startsAt: round.startsAt,
      source: roundSource(event, round), status,
      ongoing: status === 'live' || status === 'waiting' && round.ongoing === true,
      finished: status === 'finished', gameCount: games.length,
      ...(includeGames ? { games: games.map(gameSummary), matches: plannedMatches(event, round.id).map(({ teams, boards, role }) => ({ teams, boards, role })) } : {}),
      result: games.length === 1 ? games[0].result : '*'
    };
  });
  // A classical tie may add tiebreak rounds. Wait for a verified tiebreak or an official finish override.
  const tiebreak = event.winPoints && rows.some(row => row.finished && !event.roundIds?.includes(row.id));
  const allDone = rows.some(row => row.finished) && rows.every(row => row.finished || row.status === 'cancelled');
  const complete = Boolean(event.finishedAt || lifecycle?.finishedAt || won || (allDone &&
    (tiebreak || (!event.winPoints && now >= (event.endsAt ?? event.startsAt)))));
  const activeRoundId = complete ? null : active?.id ?? null;
  const nextRoundId = complete ? null : rows.filter(row => row.status === 'scheduled' && row.startsAt != null)
    .sort((a, b) => a.startsAt - b.startsAt)[0]?.id ?? null;
  const current = rows.find(row => row.id === activeRoundId);
  const waiting = current || (now >= event.startsAt && !rows.length && event.provider !== 'schedule');
  return {
    eventId, enabled: visibleEvent(event, lifecycle, now), title: event.title, titleEn: event.titleEn,
    source: event.source, startsAt: event.startsAt, timeZone: event.timeZone, provider: event.provider,
    teamTable: Boolean(metadata?.teamTable || event.teamMatchups?.length ||
      [...snapshots.values()].some(snapshot => snapshot?.games.some(game => game.whiteTeam && game.blackTeam))),
    teamNames: event.teamNames ?? {}, standings: metadata?.standings ?? null,
    precompute: event.precompute === true, score, players: event.players, scoreIncomplete: incomplete,
    status: complete ? 'finished' : current?.status === 'live' ? 'live' : waiting ? 'waiting' :
      rows.some(row => row.finished) ? 'intermission' : 'scheduled',
    finishedAt: event.finishedAt ?? lifecycle?.finishedAt ?? null, expiresAt: expiresAt(event, lifecycle),
    activeRoundId, nextRoundId, rounds: rows
  };
}
