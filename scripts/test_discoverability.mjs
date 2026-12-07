import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { onRequest } from '../functions/_middleware.js';

const site = 'https://chessdiff.com';
const db = 'https://chessdb.aigclabs.cc';
const build = new URL('../dist/site/', import.meta.url);
const read = path => readFileSync(new URL(path, build), 'utf8');
const routes = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);
const middlewareRoutes = JSON.parse(read('_routes.json'));
assert.deepEqual(middlewareRoutes.include, ['/', '/index.html', '/guide', '/guide/*', '/api/*', '/data/pgn/by-player/*']);

for (const url of routes) {
  assert.equal(new URL(url).origin, site);
  const path = new URL(url).pathname;
  const { document } = new JSDOM(read(`${path.slice(1)}index.html`)).window;
  const canonical = document.querySelector('link[rel="canonical"]');
  assert.doesNotMatch(document.querySelector('meta[name="robots"]')?.content || '', /noindex/);
  if (/^\/(?:en|zh)\//.test(path)) {
    assert.equal(canonical?.href, url);
    assert.equal(document.querySelectorAll('link[rel="alternate"][hreflang]').length, 3);
    for (const alternate of document.querySelectorAll('link[hreflang]')) assert(routes.includes(alternate.href));
  }
  if (path.includes('/guide/')) {
    assert.equal(document.documentElement.lang, path.startsWith('/en/') ? 'en' : 'zh-CN');
    assert.match(document.querySelector('h1').textContent, path.startsWith('/en/') ? /engine and intuition/i : /直觉/);
  }
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async request => {
  const url = new URL(request);
  assert.equal(url.origin, db);
  if (url.searchParams.has('round')) return new Response('interactive fallback');
  if (url.searchParams.get('fideID') === '8602980') return Response.redirect(`${db}/players/fide-8602980`, 308);
  if (url.searchParams.get('event') === '1533745') return Response.redirect(`${db}/events/1533745`, 308);
  return new Response(null, { status: 404 });
};

const request = (url, method = 'GET') => onRequest({
  request: new Request(url, { method }), next: () => new Response('original Pages route')
});
try {
  for (const [url, target, status] of [
    ['https://4chess.cc/?fideID=8602980&utm_source=archive', `${db}/players/fide-8602980?utm_source=archive`, 301],
    [`${site}/?event=1533745`, `${db}/events/1533745`, 301],
    [`${site}/?event=1533745&round=4`, `${db}/?event=1533745&round=4`, 302],
    [`${site}/?fideID=999`, `${db}/?fideID=999`, 302],
    ['https://4chess.cc/api/v1/manifest.json', `${db}/api/v1/manifest.json`, 308],
    ['https://4chess.cc/?fideID=invalid', `${site}/?fideID=invalid`, 301],
    [`${site}/guide/?lang=zh&v=3`, `${site}/zh/guide/?v=3`, 301],
    [`${site}/guide/`, `${site}/en/guide/`, 301],
    ['https://4chess-review.pages.dev/guide/?lang=zh', `${site}/zh/guide/`, 301],
    ['https://4chess-review.pages.dev/?fideID=8602980', `${db}/players/fide-8602980`, 301],
    ['https://4chess-review.pages.dev/?fideID=invalid', `${site}/?fideID=invalid`, 301]
  ]) {
    const response = await request(url);
    assert.equal(response.status, status, url);
    assert.equal(response.headers.get('location'), target, url);
  }
  for (const url of [
    'https://4chess.cc/api/live/channel', 'https://4chess.cc/migrate/', `${site}/?fen=x&event=1533745`,
    `${site}/?event=wcc2026`, `${site}/?event=1533745&fideID=8602980`, 'https://4chess-review.pages.dev/api/live/channel'
  ]) assert.equal(await (await request(url)).text(), 'original Pages route', url);
  assert.match(read('llms.txt'), /Diverge/);
} finally {
  globalThis.fetch = originalFetch;
}
console.log(`PASS discoverability: ${routes.length} sitemap URLs, localized guides, scoped Functions and legacy ChessDB links`);
