import { teamKey } from '../engine/live-team-identity.js?v=20261201-team-r5';

const matchKey = teams => JSON.stringify([...teams].sort());

export function summarizeMatches(games, planned = []) {
  const matches = new Map(planned.map(({ teams, boards, role }) => [matchKey(teams.map(teamKey)), {
    teams, boards, role, games: [], scores: [0, 0], finished: 0
  }]));
  for (const game of games) {
    const { whiteTeam, blackTeam, result } = game;
    const whiteNorm = teamKey(whiteTeam);
    const blackNorm = teamKey(blackTeam);
    if (!whiteNorm || !blackNorm || whiteNorm === blackNorm) continue;
    const key = matchKey([whiteNorm, blackNorm]);
    if (!matches.has(key)) matches.set(key, {
      teams: [whiteTeam.trim(), blackTeam.trim()], boards: 0, role: null, games: [], scores: [0, 0], finished: 0
    });
    const match = matches.get(key);
    match.games.push(game);
    if (!['1-0', '0-1', '1/2-1/2'].includes(result)) continue;
    const white = match.teams.findIndex(team => teamKey(team) === whiteNorm);
    if (white < 0) continue;
    const whitePoints = { '1-0': 1, '0-1': 0, '1/2-1/2': 0.5 }[result];
    match.scores[white] += whitePoints;
    match.scores[1 - white] += 1 - whitePoints;
    match.finished++;
  }
  return [...matches.values()].map(match => ({ ...match, boards: Math.max(match.boards, match.games.length) }));
}

const phaseKeys = {
  'Round 1': 'teamRound1', 'Round 2': 'teamRound2', Semifinals: 'teamSemifinals', Finals: 'teamFinals'
};

export function teamRoundParts(name, translate) {
  const [phase, session] = name.split(/\s+\|\s+(.+)/);
  if (!session) return ['', name];
  const game = session.match(/^Game (\d+)$/i);
  const tie = session.match(/^Tiebreak(?:s| (\d+))?$/i);
  const label = game ? translate('teamSession').replace('{n}', game[1]) :
    tie ? translate('teamTiebreak') + (tie[1] ? ' ' + tie[1] : '') : session;
  return [Object.hasOwn(phaseKeys, phase) ? translate(phaseKeys[phase]) : phase, label];
}

export const conditionalRound = round => round.startsAt == null && round.status === 'waiting' &&
  !round.ongoing && /\b(?:tiebreaks?|armageddon)\b/i.test(round.name);
