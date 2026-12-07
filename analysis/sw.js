/**
 * ChessDiff PWA Service Worker (v1.3.0)
 * Provides offline capabilities, versioned caching for Stockfish WASM, app shell, and UI assets.
 * Implements Network-First for entry HTML and Cache-First for static assets.
 */

const CACHE_NAME = 'chessdiff-review-20261207-offline-preferences';

// Exact URLs used by the workbench and its local workers. The Pages build validates this list.
const STATIC_ASSETS = [
  "./",
  "./shared.html",
  "./challenge.html",
  "./live-entry.js?v=20261201-team-r4",
  "./shared-review.js?v=20261207-offline-preferences",
  "./review-share.css?v=20261125-poster-focus",
  "./review-share.js?v=20261206-v130",
  "./review-snapshot.js?v=20261130-ux-r2",
  "./manifest.webmanifest",
  "./favicon.svg?v=2",
  "../icons/icon48.png?v=2",
  "../icons/icon128.png?v=2",
  "../icons/icon48.png",
  "../icons/icon128.png",
  "../ui/theme.css?v=20261130-ux-brilliant",
  "./analysis.css?v=20261125-position-poster",
  "../ui/chessboard.css?v=20261025-v115",
  "../ui/fonts/InterVariable.woff2?v=4.1",
  "./workbench.css?v=20261205-trap-practice",
  "../ui/theme.js?v=20261207-offline-preferences",
  "./analysis.js?v=20261207-offline-preferences",
  "./recent-games.js?v=20261130-i18n-r2",
  "./board-controls.js?v=20261130-navbar-r2",
  "../ui/studio-controls.svg",
  "./commentary-text.js?v=20261118-recap-reset",
  "./built-in-ai.js?v=20261118-summary-ai",
  "./review-commentary.js?v=20261124-intuition-labels",
  "./study-store.js?v=20261124-checkup-cards-r2",
  "./consequence-player.js?v=20261205-trap-practice",
  "./mistake-bank.js?v=20261205-trap-practice",
  "./checkup-runner.js?v=20261206-v130",
  "./checkup-archives.js?v=20261130-ux-r2",
  "./checkup-analysis.js?v=20261204-perf-r3",
  "./checkup-insights.js?v=20261130-ux-r2",
  "./checkup-fit.js?v=20261124-checkup-cards-r2",
  "./checkup-fit-view.js?v=20261206-v130",
  "./checkup-overview.js?v=20261124-intuition-labels",
  "./checkup-share.js?v=20261206-v130",
  "./share-export.js?v=20261124-divergence-cards",
  "./challenge-link.js?v=20261124-checkup-cards-r2",
  "./challenge.js?v=20261130-i18n-r2",
  "./checkup-reminders.js?v=20261125-checkup-polish",
  "./study-profile-controls.js?v=20261130-navbar-r2",
  "../engine/checkup-watch.js?v=20261124-checkup-cards-r2",
  "./share-card.js?v=20261206-v130",
  "./position-poster.js?v=20261206-v130",
  "./position-poster-dialog.js?v=20261130-i18n-r2",
  "../engine/chess-facts.js?v=20261118-summary-ai",
  "./board-ui.js?v=20261124-divergence-cards",
  "./chess-pieces.js",
  "./eval-chart.js?v=20261130-ux-brilliant",
  "./i18n.js?v=20261130-lang-dock",
  "./intuition-review.js?v=20261204-perf-r3",
  "./maia-elo-trend.js?v=20261204-perf-r3",
  "./maia-trend-geometry.js",
  "./position-analysis.js?v=20261204-perf-r3",
  "./review-explorer.js?v=20261130-ux-brilliant",
  "./review-practice.js?v=20261205-trap-practice",
  "./review-overview.js?v=20261130-ux-brilliant",
  "./scan-authorization.js?v=20261121-study-reminders",
  "./sound-effects.js?v=20261025-v115",
  "./workbench-layout.js?v=20261124-intuition-labels",
  "./workbench-motion.js?v=20261103-jade",
  "../ui/board-visuals.js?v=20261124-divergence-cards",
  "../content/fair-play-guard.js",
  "../content/fair-play-guard.js?v=20261025-v115",
  "../engine/chess-core.js",
  "../engine/chess-core.js?v=20261025-v115",
  "../engine/chess-notation.js",
  "../engine/chess-notation.js?v=20261120-import",
  "../engine/engine-preferences.js?v=20261207-offline-preferences",
  "../engine/engine-variants.js",
  "../engine/engine-variants.js?v=20261025-v115",
  "../engine/game-analyzer.js?v=20261205-pgn-glyphs",
  "../engine/maia-engine.js?v=20261204-perf-r3",
  "../engine/maia-inbrowser.js?v=20261204-perf-r3",
  "../engine/maia-webgpu.js?v=20261204-perf-r3",
  "../engine/maia-worker.js?v=20261204-ux10x-r2",
  "../engine/maia-gemm.wasm?v=20261204-perf-r3",
  "../engine/model-cache.js",
  "../engine/model-cache-client.js?v=20261124-mobile",
  "../engine/model-loader.js?v=20261124-mobile",
  "../engine/model-sources.js",
  "../engine/opening-book.js",
  "../engine/position-lines.js",
  "../engine/review-policy.js?v=20261130-ux-brilliant",
  "../engine/stockfish-inbrowser.js?v=20261204-perf-r3",
  "../engine/stockfish-sandbox.html?v=20261124-checkup-cards-r2",
  "../engine/stockfish-sandbox.js?v=20261124-checkup-cards-r2",
  "../engine/stockfish-standard-web.js",
  "../lib/review-qr.js?v=20261124-checkup-cards-r2",
  "../lib/stockfish-19.js",
  "../i18n/registry.js?v=20261130-i18n-r2",
  "../i18n/loader.js?v=20261130-i18n-r2",
  "../locales/de/common.json",
  "../locales/de/studio.json",
  "../locales/en/common.json",
  "../locales/en/studio.json",
  "../locales/es/common.json",
  "../locales/es/studio.json",
  "../locales/fr/common.json",
  "../locales/fr/studio.json",
  "../locales/it/common.json",
  "../locales/it/studio.json",
  "../locales/pl/common.json",
  "../locales/pl/studio.json",
  "../locales/pt-BR/common.json",
  "../locales/pt-BR/studio.json",
  "../locales/ru/common.json",
  "../locales/ru/studio.json",
  "../locales/zh/common.json",
  "../locales/zh/studio.json",
  "../lib/stockfish-19-standard.js",
  "../lib/stockfish.wasm"
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        STATIC_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: 'no-cache' })).catch((err) => {
            console.debug('[SW] Cache add skipped for:', url, err.message);
          })
        )
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if ((key.startsWith('4chess-review-') || key.startsWith('chessdiff-review-')) && key !== CACHE_NAME) {
            console.log('[SW] Purging outdated cache:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Bypass non-GET requests or external dynamic APIs (e.g. Lichess API / CDN model weights which use IndexedDB)
  if (req.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  if (url.hostname.includes('lichess.org') || url.hostname.includes('chess.com') || url.pathname.endsWith('.bin')) {
    return;
  }

  // 1. Navigation, HTML Entry & App Scripts/Styles: Network-First (ensures fresh deploys, falls back to cache offline)
  const isCodeOrHtml = req.mode === 'navigate' || 
                       url.pathname.endsWith('/') || 
                       url.pathname.endsWith('.html') || 
                       url.pathname.endsWith('.js') || 
                       url.pathname.endsWith('.css');
  if (isCodeOrHtml) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' }).then((freshRes) => {
        if (freshRes && freshRes.status === 200 && (url.protocol === 'http:' || url.protocol === 'https:')) {
          const clone = freshRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return freshRes;
      }).catch(() => {
        return caches.match(req).then((cached) =>
          cached || (req.mode === 'navigate'
            ? caches.match(url.pathname).then((byPath) => byPath || caches.match('./'))
            : null)
        );
      })
    );
    return;
  }

  // 2. Static Heavy Assets (WASM, Images, Manifest): Cache-First with Background Revalidation
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) {
        fetch(req).then((fresh) => {
          if (fresh && fresh.status === 200 && (url.protocol === 'http:' || url.protocol === 'https:')) {
            caches.open(CACHE_NAME).then((cache) => cache.put(req, fresh));
          }
        }).catch(() => {});
        return cached;
      }

      return fetch(req).then((res) => {
        if (res && res.status === 200 && (url.protocol === 'http:' || url.protocol === 'https:')) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      });
    })
  );
});
