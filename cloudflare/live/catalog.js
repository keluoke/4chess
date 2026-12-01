import { teamKey } from '../../engine/live-team-identity.js';

export const eventIdPattern = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const roundIdPattern = /^[a-zA-Z0-9]{8}$/;
export const gameIdPattern = /^[a-zA-Z0-9_-]{1,28}$/;
export const MAX_ROUND_GAMES = 60;
export const DAY = 86400000;

function date(value) {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)) value = Date.parse(value);
  return Number.isSafeInteger(value) && value > 0 && value < 4102444800000 ? value : null;
}

function https(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.port ? url : null;
  } catch {
    return null;
  }
}

const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export async function authorized(header, secret) {
  if (!secret || !header?.startsWith('Bearer ') || header.length > 512) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([secret, header.slice(7)].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value)).then(digest => new Uint8Array(digest))));
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

export function validateEvent(input, pgnOrigins = []) {
  if (!input || typeof input !== 'object') throw new Error('Event configuration required');
  const { eventId, provider = 'lichess' } = input;
  const title = text(input.title, 100), titleEn = text(input.titleEn || input.title, 100);
  const startsAt = date(input.startsAt), endsAt = date(input.endsAt);
  const showFrom = date(input.showFrom) ?? (startsAt ? startsAt - 3 * DAY : null);
  const finishedAt = date(input.finishedAt);
  const retentionDays = input.retentionDays ?? 3;
  const hideAfter = date(input.hideAfter) ?? (endsAt ? endsAt + 10 * DAY : null);
  if (!eventIdPattern.test(eventId ?? '') || !title || !titleEn || !startsAt || !endsAt || endsAt < startsAt ||
      !showFrom || showFrom > startsAt || (input.showFrom != null && !date(input.showFrom)) ||
      (input.finishedAt != null && (!finishedAt || finishedAt < startsAt || finishedAt > Date.now())) ||
      (input.hideAfter != null && (!date(input.hideAfter) || hideAfter <= startsAt || (finishedAt && hideAfter <= finishedAt))) ||
      !Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 14) {
    throw new Error('Invalid event identity or dates');
  }
  const timeZone = input.timeZone || 'UTC';
  try { new Intl.DateTimeFormat('en', { timeZone }); }
  catch { throw new Error('Invalid event time zone'); }
  const tournamentId = input.tournamentId;
  const tournamentSlug = text(input.tournamentSlug, 120);
  const sourceUrl = https(input.source || (provider === 'lichess' && roundIdPattern.test(tournamentId ?? '') ?
    'https://lichess.org/broadcast/' + tournamentId : ''));
  if (!sourceUrl || (provider === 'lichess' && (sourceUrl.hostname !== 'lichess.org' ||
      !roundIdPattern.test(tournamentId ?? '') || (tournamentSlug && !/^[a-z\d-]+$/.test(tournamentSlug))))) {
    throw new Error('Invalid broadcast source');
  }
  if (!['lichess', 'pgn', 'schedule'].includes(provider)) throw new Error('Unknown broadcast provider');
  const rounds = input.rounds ?? [];
  if (!Array.isArray(rounds) || rounds.length > 64 || (provider !== 'lichess' && !rounds.length)) {
    throw new Error('Invalid round list');
  }
  const schedule = rounds.map((round, index) => {
    const startsAt = date(round?.startsAt);
    const name = text(round?.name, 80);
    const expectedBoards = round?.expectedBoards;
    if (expectedBoards != null && (!Number.isSafeInteger(expectedBoards) || expectedBoards < 1 || expectedBoards > MAX_ROUND_GAMES)) {
      throw new Error('Invalid number of boards');
    }
    const pgn = https(round?.pgn);
    if (!roundIdPattern.test(round?.id ?? '') || !name || (round.startsAt != null && !startsAt) ||
        (provider === 'pgn' && (!pgn || !pgnOrigins.includes(pgn.origin) || pgn.search))) {
      throw new Error('Invalid round or PGN origin');
    }
    return { id: round.id, startsAt, name, number: index + 1, expectedBoards, cancelled: round.cancelled === true,
      ...(provider === 'pgn' ? { pgn: pgn.href } : {}) };
  });
  if (new Set(schedule.map(round => round.id)).size !== schedule.length) throw new Error('Duplicate round identity');
  const teamNames = Object.create(null);
  const names = input.teamNames ?? {};
  if (typeof names !== 'object' || Array.isArray(names) || Object.keys(names).length > 40) throw new Error('Invalid team names');
  const aliases = new Map();
  for (const [key, value] of Object.entries(names)) {
    const identity = teamKey(key);
    const label = text(value, 100);
    if (!identity || key.length > 100 || !label) throw new Error('Invalid team name');
    if (aliases.has(identity) && aliases.get(identity) !== label) throw new Error('Conflicting team names');
    aliases.set(identity, label);
    teamNames[key] = label;
  }
  const matchups = input.teamMatchups ?? [];
  if (!Array.isArray(matchups) || matchups.length > 30) throw new Error('Invalid team matchups');
  const roundBoards = new Map();
  const matchKeys = new Set();
  const teamMatchups = matchups.map(matchup => {
    const { rounds, teams, boards, role } = matchup ?? {};
    if (!Array.isArray(rounds) || !rounds.length || rounds.length > 64 ||
        rounds.some(id => typeof id !== 'string' || !roundIdPattern.test(id)) ||
        !Array.isArray(teams) || teams.length !== 2 || teams.some(name => typeof name !== 'string' || !name.trim() || name.length > 100) ||
        teamKey(teams[0]) === teamKey(teams[1]) || !Number.isInteger(boards) || boards < 1 || boards > MAX_ROUND_GAMES ||
        (role != null && !['championship', 'thirdPlace'].includes(role))) throw new Error('Invalid team matchup');
    const names = teams.map(name => name.trim());
    const ids = [...new Set(rounds)];
    for (const id of ids) {
      const key = JSON.stringify([id, ...names.map(teamKey).sort()]);
      const total = (roundBoards.get(id) ?? 0) + boards;
      if (matchKeys.has(key) || total > MAX_ROUND_GAMES) throw new Error('Conflicting team matchups');
      matchKeys.add(key);
      roundBoards.set(id, total);
    }
    return { rounds: ids, teams: names, boards, role: role ?? null };
  });
  const featured = Number.isSafeInteger(input.priority) ? Math.max(-100, Math.min(100, input.priority)) : 0;
  return {
    eventId, enabled: input.enabled !== false, title, titleEn, startsAt, endsAt, showFrom, finishedAt, hideAfter,
    retentionDays, timeZone, source: sourceUrl.href, provider, priority: featured, schedule, players: [],
    ...(provider === 'lichess' ? { tournamentId, tournamentSlug } : {}),
    ...(Object.keys(teamNames).length ? { teamNames } : {}),
    ...(teamMatchups.length ? { teamMatchups } : {}),
    precompute: provider !== 'schedule' && input.precompute === true
  };
}

export function expiresAt(event, lifecycle) {
  const end = event.finishedAt ?? lifecycle?.finishedAt;
  return end ? Math.min(end + (event.retentionDays ?? 3) * DAY, event.hideAfter ?? Infinity) : event.hideAfter ?? null;
}

export function visibleEvent(event, lifecycle, now) {
  return event.enabled && now >= (event.showFrom ?? 0) && now < (expiresAt(event, lifecycle) ?? Infinity);
}
