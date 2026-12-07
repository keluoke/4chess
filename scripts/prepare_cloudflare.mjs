import { cpSync, mkdirSync, rmSync, readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve, relative } from 'node:path';
import { JSDOM } from 'jsdom';
import { english } from '../guide/copy.js';
const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(root, 'dist/site');
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
// Deploy only the public website. Local service, popup experiments, releases and secrets never enter this output.
const entries = ['index.html','404.html','favicon.svg','robots.txt','sitemap.xml','llms.txt','site','en','zh','i18n','locales','analysis','live','engine','content/fair-play-guard.js','lib','models','ui','icons','guide','privacy','migrate','LICENSE','LICENSES','THIRD_PARTY_NOTICES.md'];
for (const entry of entries) {
  mkdirSync(resolve(output, entry, '..'), { recursive: true });
  cpSync(resolve(root, entry), resolve(output, entry), { recursive: true });
}
cpSync(resolve(root, 'cloudflare/headers'), resolve(output, '_headers'));
cpSync(resolve(root, 'cloudflare/redirects'), resolve(output, '_redirects'));
cpSync(resolve(root, 'cloudflare/routes.json'), resolve(output, '_routes.json'));

for (const lang of ['en', 'zh']) {
  const origin = 'https://chessdiff.com';
  const dom = new JSDOM(readFileSync(join(root, 'guide/index.html'), 'utf8'));
  const { document } = dom.window;
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  document.documentElement.dataset.guideLocale = lang;
  if (lang === 'en') {
    document.title = 'Chess diagram scanner and game review guide | ChessDiff';
    document.querySelector('meta[name="description"]').content = 'Scan chess diagrams, review finished games, and compare Stockfish analysis with Maia move predictions.';
    document.querySelector('.guide-toc').setAttribute('aria-label', 'Table of contents');
    for (const node of document.querySelectorAll('[data-copy]')) {
      if (!english[node.dataset.copy]) throw new Error(`Missing English Guide translation: ${node.dataset.copy}`);
      node.textContent = english[node.dataset.copy];
    }
  }
  for (const node of document.querySelectorAll('[href], [src]')) {
    const attribute = node.hasAttribute('href') ? 'href' : 'src';
    const value = node.getAttribute(attribute);
    if (!value || /^(?:#|[a-z]+:)/i.test(value)) continue;
    const url = new URL(value, `${origin}/guide/`);
    if (url.pathname === '/') url.pathname = `/${lang}/`;
    if (url.pathname === '/analysis/') url.searchParams.set('lang', lang);
    node.setAttribute(attribute, url.pathname + url.search + url.hash);
  }
  const other = lang === 'en' ? 'zh' : 'en';
  const switchLanguage = document.createElement('a');
  switchLanguage.href = `/${other}/guide/`;
  switchLanguage.lang = other === 'en' ? 'en' : 'zh-CN';
  switchLanguage.textContent = other === 'en' ? 'English' : '简体中文';
  document.getElementById('language-toggle').replaceWith(switchLanguage);
  for (const [code, localized] of [['', lang], ['en', 'en'], ['zh-Hans', 'zh'], ['x-default', 'en']]) {
    const link = document.createElement('link');
    link.href = `${origin}/${localized}/guide/`;
    link.rel = code ? 'alternate' : 'canonical';
    if (code) link.hreflang = code;
    document.head.append(link);
  }
  const out = resolve(output, lang, 'guide');
  mkdirSync(out, {recursive: true});
  writeFileSync(join(out, 'index.html'), dom.serialize());
  dom.window.close();
}
function verify(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, item.name), path = relative(output, file).replaceAll('\\', '/');
    if (item.isDirectory()) { verify(file); continue; }
    if (statSync(file).size > 25 * 1024 * 1024) throw new Error(`Pages size limit exceeded: ${path}`);
    if (path.startsWith('models/') && statSync(file).size > 1024 * 1024) throw new Error(`Large model forbidden: ${path}`);
  }
}
verify(output);
const swPath = join(output, 'analysis/sw.js');
const assets = JSON.parse(readFileSync(swPath, 'utf8').match(/const STATIC_ASSETS = (\[[^;]+\]);/)[1]);
const urls = new Set();
for (const asset of assets) {
  const url = new URL(asset, pathToFileURL(swPath));
  const path = fileURLToPath(url);
  const file = url.pathname.endsWith('/') ? join(path, 'index.html') : path;
  if (!file.startsWith(`${output}/`) || url.hash || urls.has(url.href)) throw new Error(`Invalid or duplicate precache URL: ${asset}`);
  if (!statSync(file).isFile()) throw new Error(`Precache URL is not a file: ${asset}`);
  urls.add(url.href);
}
const visitedAssets = new Set();
const missingAssets = [];
const assetRefPattern = /(?:from\s+|import\s*\(|src=|href=)["']([^"'#]+)["']/g;
function auditImports(entryPath, baseUrl) {
  if (visitedAssets.has(baseUrl)) return;
  visitedAssets.add(baseUrl);
  const full = join(output, entryPath);
  if (!statSync(full, { throwIfNoEntry: false })?.isFile()) return;
  const text = readFileSync(full, 'utf8');
  for (const match of text.matchAll(assetRefPattern)) {
    const raw = match[1];
    if (/^(https?:|mailto:|data:|javascript:|blob:)/.test(raw)) continue;
    const clean = raw.split('?')[0];
    if (!/\.(js|css|wasm)$/.test(clean)) continue;
    const resolved = new URL(raw, baseUrl);
    const resolvedFile = fileURLToPath(resolved);
    if (!resolvedFile.startsWith(`${output}/`) || !statSync(resolvedFile, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing local asset referenced by ${entryPath}: ${raw}`);
    }
    if (!urls.has(resolved.href)) missingAssets.push(`${entryPath} -> ${raw}`);
    if (clean.endsWith('.js')) auditImports(relative(output, resolvedFile).replaceAll('\\', '/'), resolved.href);
  }
}
for (const entry of ['analysis/index.html', 'analysis/shared.html', 'analysis/challenge.html']) {
  auditImports(entry, pathToFileURL(join(output, entry)).href);
}
if (missingAssets.length) {
  throw new Error(`Assets missing from analysis/sw.js STATIC_ASSETS:\n${missingAssets.join('\n')}`);
}
// Pages Functions are bundled by Pages from the repository functions/ directory.
console.log(`Website ready: ${output}; ${urls.size} precache URLs verified.`);
