const MAIN_HOST = 'chessdiff.com';
const PAGES_HOST = '4chess-review.pages.dev';
const DB = 'https://chessdb.aigclabs.cc';
const legacyRoot = new Set(['/', '/index.html']);
const legacyData = /^\/(?:api\/v1\/(?:manifest\.json|players\.json|search\.json|leaderboards\.json|players\/fide-\d+\.json|player-buckets\/[\w-]+\.json|brilliancies(?:\/[-\w]+\.(?:json|pgn))?)|data\/pgn\/by-player\/[\w./-]+\.pgn)$/;

export async function onRequest({request, next}) {
  if (!['GET', 'HEAD'].includes(request.method)) return next();
  const url = new URL(request.url);
  const legacyHost = ['4chess.cc', 'www.4chess.cc', MAIN_HOST, PAGES_HOST].includes(url.hostname);
  const params = url.searchParams;
  const ids = [...params.getAll('fideID'), ...params.getAll('event')];

  if (legacyHost && legacyData.test(url.pathname)) {
    return new Response(null, { status: 308, headers: {
      Location: `${DB}${url.pathname}${url.search}`,
      'Access-Control-Allow-Origin': '*'
    } });
  }
  if (legacyHost && legacyRoot.has(url.pathname) && ids.length === 1 && /^\d{1,14}$/.test(ids[0])
      && !['pgn', 'fen', 'scan', 'checkup', 'text', 'url'].some(key => params.has(key))) {
    const original = new URL(`/${url.search}`, DB);
    try {
      // ChessDB's published route manifest decides which entities have static pages.
      const resolved = await fetch(original, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(1500) });
      const location = resolved.headers.get('location');
      if ([301, 308].includes(resolved.status) && location) {
        const target = new URL(location, DB);
        if (target.origin === DB && /^\/(?:players|events)\/[\w-]+$/.test(target.pathname)) {
          params.delete('fideID');
          params.delete('event');
          target.search = params.toString();
          return Response.redirect(target.href, 301);
        }
      }
    } catch { /* ChessDB still provides an interactive fallback for old links. */ }
    return Response.redirect(original.href, 302);
  }

  if (legacyHost && /^\/guide(?:\/index\.html|\/)?$/.test(url.pathname)) {
    const lang = /^zh(?:-|$)/i.test(params.get('lang') || '') ? 'zh' : 'en';
    params.delete('lang');
    return Response.redirect(`https://${MAIN_HOST}/${lang}/guide/${url.search}`, 301);
  }
  if (['4chess.cc', 'www.4chess.cc'].includes(url.hostname) && legacyRoot.has(url.pathname)) {
    return Response.redirect(`https://${MAIN_HOST}/${url.search}`, 301);
  }
  if (url.hostname === PAGES_HOST && legacyRoot.has(url.pathname)) {
    // The edge rule bypasses legacy query links, including those that fail validation here.
    return Response.redirect(`https://${MAIN_HOST}${url.pathname}${url.search}`, 301);
  }
  return next();
}
