import { LIVE_EVENTS } from './events.js';
import { activeRound, broadcastDetails, completeSnapshot, eventView, fallbackRounds, gameStatus, gameSummary, gameTeams, normalizeRounds,
  parseFinishedRounds, parseRoundPgn, roundSource, roundStatus } from './model.js';
import { authorized, eventIdPattern, expiresAt, validateEvent, visibleEvent } from './catalog.js';
import { FairPlayGuard } from '../../content/fair-play-guard.js';
import { createAnalysisService } from './analysis.js';

const META_INTERVAL = 60_000;
const ROUND_INTERVAL = 12_000;
const CLOSED_INTERVAL = 3_600_000;
const MAX_BODY = 512 * 1024;
const retrySeconds = until => Math.max(0, Math.ceil((until - Date.now()) / 1000));
function roundRefreshDue(round, snapshot, now) {
  const status = roundStatus(round, snapshot, now);
  const interval = status === 'finished' && completeSnapshot(snapshot, round) ? CLOSED_INTERVAL : ROUND_INTERVAL;
  return status !== 'cancelled' && (status !== 'scheduled' || round.startsAt - now <= 30_000) &&
    (!snapshot || now - snapshot.checkedAt >= interval);
}
const selectedGame = (snapshot, id) => id ? snapshot?.games.find(game => game.id === id)
  : snapshot?.games.find(game => gameStatus(game) === 'live') || snapshot?.games[0];
const isVerified = game => !!game?.moves.length && FairPlayGuard.verifyConcludedGame(game.pgn).ok;

export class LiveCollector {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.catalog = new Map(Object.entries(LIVE_EVENTS));
    this.lifecycle = new Map();
    this.retired = new Map();
    this.snapshots = new Map();
    this.meta = new Map();
    this.backfillAfter = new Map();
    this.roundRetryAfter = new Map();
    this.retryUntil = 0;
    this.sourceRetryUntil = new Map();
    this.upstream = env.LICHESS_TEST_ORIGIN || 'https://lichess.org';
    this.catalogToken = env.LIVE_CATALOG_TOKEN;
    this.pgnOrigins = (env.LIVE_PGN_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean);
    this.pending = Promise.resolve();
    this.inflight = new Map();
    ctx.blockConcurrencyWhile(async () => {
      this.retryUntil = await this.storage.get('retryUntil') || 0;
      for (const [prefix, map] of [
        ['catalog:', this.catalog], ['retired:', this.retired], ['lifecycle:', this.lifecycle], ['meta:', this.meta],
        ['source-retry:', this.sourceRetryUntil]
      ]) {
        for (const [key, value] of await this.storage.list({ prefix })) {
          if (key.startsWith(prefix)) map.set(key.slice(prefix.length), value);
        }
      }
      for (const [id, item] of this.retired) if (item.purged) this.catalog.delete(id);
      for (const [key, value] of await this.storage.list({ prefix: 'round:' })) {
        if (!key.startsWith('round:')) continue;
        const roundKey = key.slice(6);
        const event = this.catalog.get(roundKey.split('/')[0]);
        if (!event) continue;
        try {
          const games = value.games.every(game => game.id) ? value.games.map(game =>
            Object.hasOwn(game, 'whiteTeam') ? game : { ...game, ...gameTeams(game.pgn) })
            : parseRoundPgn(value.games.map(game => game.pgn).join('\n\n'), event);
          this.snapshots.set(roundKey, { ...value, games });
        } catch { /* A prior snapshot without usable game identity will be fetched again. */ }
      }
    });
    const getGame = (event, round, id) => selectedGame(this.snapshots.get(this.roundKey(event, round)), id);
    this.analysis = createAnalysisService({
      storage: this.storage, secret: env.LIVE_ANALYSIS_TOKEN,
      getGame, isVerified,
      ensureGame: async (eventId, id, gameId) => {
        const event = this.catalog.get(eventId);
        const round = (this.meta.get(eventId)?.rounds || fallbackRounds(event)).find(round => round.id === id);
        if (round && !this.finished(eventId, event)) {
          try { await this.refreshRound(eventId, event, round); }
          catch { /* Use the last accepted official snapshot. */ }
        }
        return getGame(eventId, id, gameId);
      }
    });
  }

  finished(eventId, event) {
    return event.finishedAt ?? this.lifecycle.get(eventId)?.finishedAt;
  }

  async manageCatalog(request) {
    if (!await authorized(request.headers.get('Authorization'), this.catalogToken)) {
      return Response.json({ error: 'Authorization required' }, { status: 401 });
    }
    try {
      if (Number(request.headers.get('Content-Length')) > 65536) throw new Error('Event configuration is too large');
      const body = await request.text();
      if (body.length > 65536) throw new Error('Event configuration is too large');
      const input = JSON.parse(body);
      let event = validateEvent(input, this.pgnOrigins);
      const id = event.eventId;
      const previous = this.catalog.get(id);
      if (this.retired.has(id)) throw new Error('This event identity has expired');
      if (!previous && this.catalog.size >= 8) throw new Error('Too many configured events');
      if (previous && (previous.provider !== event.provider || previous.tournamentId !== event.tournamentId ||
          previous.schedule?.some(old => {
            const updated = event.schedule.find(round => round.id === old.id);
            return updated && updated.pgn !== old.pgn;
          }))) throw new Error('Use a new event ID for a different data source');
      if (previous?.winPoints) {
        event = { ...event, roundIds: previous.roundIds, offsets: previous.offsets,
          schedule: input.rounds?.length ? event.schedule : undefined,
          players: previous.players, winPoints: previous.winPoints, precompute: previous.precompute };
      }
      if (input.preview === true) {
        let probe;
        let origin = this.upstream;
        try {
          if (event.provider === 'lichess') {
            const data = JSON.parse(await this.readSource('/api/broadcast/' + event.tournamentId, 'application/json'));
            const rounds = normalizeRounds(data, event);
            probe = { ok: true, rounds: rounds.length, ...broadcastDetails(data) };
          } else if (event.provider === 'pgn') {
            const url = new URL(event.schedule.find(round => !round.cancelled)?.pgn ?? event.schedule[0].pgn);
            origin = url.origin;
            const pgn = await this.readSource(url.pathname, 'application/x-chess-pgn', origin);
            probe = { ok: true, boards: parseRoundPgn(pgn, event).length };
          }
        } catch (error) {
          const wait = retrySeconds(this.sourceRetryAt(origin));
          probe = { ok: false, message: error.message, ...(wait ? { retryAfter: wait } : {}) };
        }
        return Response.json({ eventId: id, preview: true, showFrom: event.showFrom,
          expiresAt: expiresAt(event, this.lifecycle.get(id)), event, ...(probe ? { probe } : {}) });
      }
      await this.storage.put('catalog:' + id, event);
      this.catalog.set(id, event);
      if (previous && !this.finished(id, event)) {
        await this.storage.delete('meta:' + id);
        this.meta.delete(id);
      }
      await this.scheduleAlarm();
      return Response.json({ eventId: id, preview: false,
        showFrom: event.showFrom, expiresAt: expiresAt(event, this.lifecycle.get(id)), event });
    } catch (error) {
      return Response.json({ error: error.message }, { status: 400 });
    }
  }

  async retire(eventId, event) {
    // Keep only enough to resolve old links. Write this before deleting any snapshots.
    const tombstone = { source: event.source, title: event.title, titleEn: event.titleEn };
    await this.storage.put('retired:' + eventId, tombstone);
    this.retired.set(eventId, tombstone);
    for (const prefix of ['round:' + eventId + '/', 'analysis:' + eventId + '/', 'analysis-lease:' + eventId + '/', 'analysis-retry:' + eventId + '/',
      ...(eventId === 'wcc2026' ? event.roundIds.flatMap(id =>
        ['analysis:' + id + ':', 'analysis-retry:' + id + ':', 'analysis-lease:' + id]) : [])]) {
      // Durable Object delete accepts at most 128 keys at a time.
      for (;;) {
        const keys = [...(await this.storage.list({ prefix, limit: 128 })).keys()].filter(key => key.startsWith(prefix));
        if (!keys.length) break;
        await this.storage.delete(keys);
      }
    }
    // Keep the tombstone readable during cleanup. Mark it complete after removing all event data.
    for (const prefix of ['meta:', 'lifecycle:', 'catalog:']) await this.storage.delete(prefix + eventId);
    await this.storage.put('retired:' + eventId, { ...tombstone, purged: true });
    this.retired.set(eventId, { ...tombstone, purged: true });
    this.catalog.delete(eventId);
    this.meta.delete(eventId);
    this.lifecycle.delete(eventId);
    this.backfillAfter.delete(eventId);
    for (const map of [this.snapshots, this.roundRetryAfter]) {
      for (const key of map.keys()) if (key.startsWith(eventId + '/')) map.delete(key);
    }
  }

  async scheduleAlarm() {
    if (!this.storage.setAlarm) return;
    const now = Date.now();
    const deadlines = [...this.catalog].flatMap(([id, event]) => {
      if (this.retired.has(id)) return [now + 300000];
      const expiry = expiresAt(event, this.lifecycle.get(id));
      if (!event.enabled || this.finished(id, event)) return expiry ? [expiry] : [];
      if (event.showFrom > now) return [event.showFrom];
      return [Math.min(now + 300000, expiry ?? Infinity)];
    });
    if (!deadlines.length) return;
    const next = Math.max(now + 1000, Math.min(...deadlines));
    const current = await this.storage.getAlarm();
    if (!current || current > next) await this.storage.setAlarm(next);
  }

  async alarm() {
    return this.serialize(async () => {
      for (const [id, event] of this.catalog) {
        const now = Date.now();
        if (this.retired.has(id) || now >= (expiresAt(event, this.lifecycle.get(id)) ?? Infinity)) {
          await this.retire(id, event);
        } else if (visibleEvent(event, this.lifecycle.get(id), now) && !this.finished(id, event) &&
                   event.provider !== 'schedule') {
          await this.eventSnapshot(id, event, now, { includeArchive: true });
        }
      }
      await this.scheduleAlarm();
    });
  }

  sourceRetryAt(origin = this.upstream) {
    return origin === this.upstream ? this.retryUntil : this.sourceRetryUntil.get(origin) ?? 0;
  }

  roundRetryAt(eventId, round) {
    const origin = round.pgn ? new URL(round.pgn).origin : this.upstream;
    return Math.max(this.sourceRetryAt(origin), this.roundRetryAfter.get(this.roundKey(eventId, round.id)) ?? 0);
  }

  async readSource(path, accept, origin = this.upstream) {
    const lichess = origin === this.upstream;
    const coolDown = until => {
      if (lichess) this.retryUntil = until;
      else this.sourceRetryUntil.set(origin, until);
    };
    if (Date.now() < this.sourceRetryAt(origin)) throw new Error('Broadcast source cooling down');
    try {
      const response = await fetch(origin + path, {
        headers: { Accept: accept, 'User-Agent': 'ChessDiff Live (+https://chessdiff.com)' },
        signal: AbortSignal.timeout(6000),
        redirect: 'manual'
      });
      if (response.status === 429) {
        const header = response.headers.get('Retry-After');
        const retryAfter = /^\d+$/.test(header || '') ? Date.now() + Number(header) * 1000 : Date.parse(header);
        coolDown(Math.max(Date.now() + 60_000, retryAfter || 0));
        await this.storage.put(lichess ? 'retryUntil' : 'source-retry:' + origin, this.sourceRetryAt(origin));
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Broadcast source HTTP ' + response.status);
      }

      if (!response.body) return '';
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let size = 0, body = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY) {
          await reader.cancel();
          throw new Error('Broadcast response too large');
        }
        body += decoder.decode(value, { stream: true });
      }
      return body + decoder.decode();
    } catch (error) {
      coolDown(Math.max(this.sourceRetryAt(origin), Date.now() + ROUND_INTERVAL));
      throw error;
    }
  }

  roundKey(eventId, roundId) {
    return eventId + '/' + roundId;
  }

  async refreshRound(eventId, event, round) {
    const key = this.roundKey(eventId, round.id);
    const old = this.snapshots.get(key);
    const now = Date.now();
    if (event.provider === 'schedule' || !roundRefreshDue(round, old, now)) return false;
    if (now < this.roundRetryAt(eventId, round)) throw new Error('Round PGN cooling down');

    const external = round.pgn ? new URL(round.pgn) : null;
    if (external && !this.pgnOrigins.includes(external.origin)) throw new Error('PGN source is not configured');
    let games;
    try {
      const pgn = await this.readSource(external?.pathname ?? '/api/broadcast/round/' + round.id + '.pgn?clocks=true&comments=true',
        'application/x-chess-pgn', external?.origin);
      games = parseRoundPgn(pgn, event);
      if (old?.games.some(game => (game.moves.length || game.result !== '*') &&
        !games.some(next => next.id === game.id && (next.moves.length || next.result !== '*')))) {
        throw new Error('Broadcast dropped its published moves');
      }
    } catch (error) {
      this.roundRetryAfter.set(key, Date.now() + ROUND_INTERVAL);
      throw error;
    }
    await this.saveRound(key, games.length ? games : old?.games ?? []);
  }

  async saveRound(key, games) {
    const old = this.snapshots.get(key);
    const changed = old?.games.map(game => game.pgn).join('\n\n') !== games.map(game => game.pgn).join('\n\n');
    const record = { games, updatedAt: games.length && changed ? Date.now() : old?.updatedAt ?? null, checkedAt: Date.now() };
    await this.storage.put('round:' + key, record);
    this.snapshots.set(key, record);
  }

  async refreshFinishedRounds(eventId, event, rounds) {
    this.backfillAfter.set(eventId, Date.now() + META_INTERVAL);
    const pgn = await this.readSource('/api/broadcast/' + event.tournamentId + '.pgn?clocks=true&comments=true', 'application/x-chess-pgn');
    for (const [id, games] of parseFinishedRounds(pgn, event, rounds)) {
      await this.saveRound(this.roundKey(eventId, id), games);
    }
  }

  forEvent(eventId, rounds) {
    return new Map(rounds.map(({ id }) => [id, this.snapshots.get(this.roundKey(eventId, id))]));
  }

  async eventSnapshot(eventId, event, now, { includeArchive = false } = {}) {
    let retryAt = null;
    let meta = this.meta.get(eventId);
    const visible = visibleEvent(event, this.lifecycle.get(eventId), now);
    const fetching = visible && !this.finished(eventId, event);
    if (visible && event.provider === 'lichess' && (!meta || fetching &&
        (!Object.hasOwn(meta, 'teamTable') || now - meta.checkedAt >= META_INTERVAL))) {
      try {
        const data = JSON.parse(await this.readSource('/api/broadcast/' + event.tournamentId, 'application/json'));
        meta = { ...broadcastDetails(data), rounds: normalizeRounds(data, event), checkedAt: Date.now() };
        await this.storage.put('meta:' + eventId, meta);
        this.meta.set(eventId, meta);
      } catch (error) {
        retryAt = this.sourceRetryAt();
        if (!meta && error.message !== 'Broadcast source cooling down') console.warn('Broadcast metadata unavailable:', error.message);
      }
    }

    const rounds = meta?.rounds || fallbackRounds(event);
    if (fetching && event.provider !== 'schedule') {
      const snapshots = this.forEvent(eventId, rounds);
      const active = activeRound(rounds, snapshots, now);
      const due = round => roundRefreshDue(round, snapshots.get(round.id), now);
      const activeDue = active && due(active);
      const activeRetryAt = activeDue ? this.roundRetryAt(eventId, active) : 0;
      const refreshActive = activeDue && activeRetryAt <= now;
      if (activeRetryAt > now) retryAt = Math.max(retryAt ?? 0, activeRetryAt);
      if (refreshActive) {
        try { await this.refreshRound(eventId, event, active); }
        catch { retryAt = Math.max(retryAt ?? 0, this.roundRetryAt(eventId, active)); }
      }
      // The alarm advances archives even when every foreground poll finds live moves due again.
      if (!refreshActive || includeArchive && retryAt === null) {
        const pending = rounds.filter(round => round !== active && due(round) && !completeSnapshot(snapshots.get(round.id), round) &&
          (round.finished || (event.provider === 'pgn' && now >= event.endsAt && round.startsAt != null && round.startsAt <= now)));
        const lastAttempt = round => Math.max(snapshots.get(round.id)?.checkedAt ?? 0,
          (this.roundRetryAfter.get(this.roundKey(eventId, round.id)) ?? 0) - ROUND_INTERVAL);
        const ready = pending.filter(round => this.roundRetryAt(eventId, round) <= Date.now()).sort((a, b) =>
          lastAttempt(a) - lastAttempt(b));
        const archive = ready[0];
        // Team tournament exports can exceed the per-request time and size bounds. Backfill one round at a time.
        const backfill = event.provider === 'lichess' && !meta?.teamTable && !event.teamMatchups?.length &&
          ready.length > 1 && now >= (this.backfillAfter.get(eventId) ?? 0);
        if (archive) {
          try {
            if (backfill) await this.refreshFinishedRounds(eventId, event, ready);
            else await this.refreshRound(eventId, event, archive);
          } catch {
            if (!active) retryAt = Math.max(retryAt ?? 0, this.roundRetryAt(eventId, archive));
          }
        } else if (!active && pending.length) {
          retryAt = Math.max(retryAt ?? 0, Math.min(...pending.map(round => this.roundRetryAt(eventId, round))));
        }
      }
    }

    const snapshots = this.forEvent(eventId, rounds);
    let view = eventView(eventId, event, rounds, snapshots, now, this.lifecycle.get(eventId), meta);
    const resultsReady = rounds.filter(round => view.rounds.find(row => row.id === round.id)?.finished)
      .every(round => completeSnapshot(snapshots.get(round.id), round));
    if (retryAt === null && resultsReady && view.status === 'finished' && !this.finished(eventId, event)) {
      const lifecycle = { finishedAt: now };
      await this.storage.put('lifecycle:' + eventId, lifecycle);
      this.lifecycle.set(eventId, lifecycle);
      view = eventView(eventId, event, rounds, snapshots, now, lifecycle, meta);
    }
    return { view, retryAt };
  }

  async channel(now) {
    const events = [];
    for (const [id, event] of this.catalog) {
      if (this.retired.has(id) || !visibleEvent(event, this.lifecycle.get(id), now)) continue;
      const meta = this.meta.get(id);
      const rounds = meta?.rounds || fallbackRounds(event);
      const view = eventView(id, event, rounds, this.forEvent(id, rounds), now, this.lifecycle.get(id), meta, false);
      const { eventId, title, titleEn, status, startsAt, expiresAt, precompute, timeZone, teamTable } = view;
      const summary = round => round ? { name: round.name, number: round.number, startsAt: round.startsAt } : null;
      events.push({ eventId, title, titleEn, status, startsAt, expiresAt, precompute, timeZone, teamTable, priority: event.priority ?? 0,
        activeRound: summary(view.rounds.find(round => round.id === view.activeRoundId)),
        nextRound: summary(view.rounds.find(round => round.id === view.nextRoundId)) });
    }
    const order = { live: 0, waiting: 1, intermission: 2, finished: 3, scheduled: 4 };
    events.sort((a, b) => order[a.status] - order[b.status] || b.priority - a.priority || a.startsAt - b.startsAt);
    const [current, ...others] = events;
    return this.response({ body: { current: current ?? null, events: others },
      expiresAt: Math.min(...events.map(event => event.expiresAt ?? Infinity), Infinity) });
  }

  async dispatch(url, request) {
    const now = Date.now();
    if (url.pathname === '/catalog' && request.method === 'POST') return this.manageCatalog(request);
    if (url.pathname === '/channel') {
      await this.scheduleAlarm();
      return this.channel(now);
    }
    const eventId = url.searchParams.get('event');
    if (!eventIdPattern.test(eventId ?? '')) return new Response(null, { status: 404 });
    const event = this.catalog.get(eventId);
    const expiry = event ? expiresAt(event, this.lifecycle.get(eventId)) : null;
    if (this.retired.has(eventId) || (expiry && now >= expiry)) {
      if (event) await this.scheduleAlarm();
      return Response.json({ error: 'Broadcast has expired', source: this.retired.get(eventId)?.source ?? event?.source }, { status: 410 });
    }
    if (!event || !event.enabled) return new Response(null, { status: 404 });
    await this.scheduleAlarm();
    const roundId = url.searchParams.get('round');
    const gameId = url.searchParams.get('game');
    const isVisible = visibleEvent(event, this.lifecycle.get(eventId), now);
    if (url.pathname === '/event') {
      const { view, retryAt } = await this.eventSnapshot(eventId, event, now);
      return this.response({ body: view, retryAt, expiresAt: view.expiresAt });
    }

    const known = this.meta.get(eventId)?.rounds || fallbackRounds(event);
    let round = known.find(item => item.id === roundId);
    if (!round && isVisible && event.provider === 'lichess' && !event.roundIds) {
      await this.eventSnapshot(eventId, event, now);
      round = this.meta.get(eventId)?.rounds.find(item => item.id === roundId);
    }
    if (!round) return new Response(null, { status: 404 });
    if (['/analysis', '/analysis-work', '/analysis-result', '/review'].includes(url.pathname)) {
      return isVisible ? this.analysis(request, url, eventId, roundId, gameId, event, expiry)
        : new Response(null, { status: 404 });
    }

    const key = this.roundKey(eventId, roundId);
    let retryAt = null;
    if (isVisible && (!this.finished(eventId, event) || !completeSnapshot(this.snapshots.get(key), round))) {
      try { await this.refreshRound(eventId, event, round); }
      catch { retryAt = this.roundRetryAt(eventId, round); }
    }
    const snapshot = this.snapshots.get(key);
    const roundState = roundStatus(round, snapshot, now);
    if (!snapshot && retryAt !== null) return this.response({ retryAt }, 503);
    const game = selectedGame(snapshot, gameId);
    if (gameId && !game) return new Response(null, { status: 404 });
    const status = game && snapshot.games.length > 1 && roundState !== 'cancelled' ? gameStatus(game) : roundState;
    if (url.searchParams.get('format') === 'pgn') {
      const pgn = gameId ? (game?.pgn ?? '') : snapshot?.games.map(game => game.pgn).join('\n\n') ?? '';
      return this.response({ retryAt, status, pgn, expiresAt: expiry });
    }
    return this.response({
      retryAt, status, expiresAt: expiry, body: {
        eventId, roundId, roundName: round.name, status, roundStatus: roundState, gameId: game?.id ?? null,
        games: (snapshot?.games ?? []).map(gameSummary),
        updatedAt: snapshot?.updatedAt ?? null, source: roundSource(event, round),
        white: game?.white ?? null, black: game?.black ?? null, result: game?.result ?? '*',
        initialFen: game?.initialFen ?? null, fen: game?.fen ?? null,
        moves: game?.moves ?? [], pgn: game?.pgn ?? ''
      }
    });
  }

  response({ retryAt = null, ...payload }, status = 200) {
    const stale = retryAt !== null;
    return Response.json({ ...payload, stale, retryAfter: stale ? Math.max(1, retrySeconds(retryAt)) : null }, { status });
  }

  serialize(operation) {
    const response = this.pending.then(operation);
    this.pending = response.catch(() => {});
    return response;
  }

  fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'GET') return this.serialize(() => this.dispatch(url, request));
    let response = this.inflight.get(url.href);
    if (!response) {
      response = this.serialize(() => this.dispatch(url, request));
      this.inflight.set(url.href, response);
      const remove = () => this.inflight.delete(url.href);
      void response.then(remove, remove);
    }
    return response.then(result => result.clone());
  }
}

export default { fetch: () => new Response(null, { status: 404 }) };
