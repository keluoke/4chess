import { english } from './copy.js';
const nodes = [...document.querySelectorAll('[data-copy]')];
const chinese = Object.fromEntries(nodes.map(node => [node.dataset.copy, node.textContent]));
const staticLocale = document.documentElement.dataset.guideLocale;
let lang = staticLocale || new URLSearchParams(location.search).get('lang') || localStorage.getItem('diverge_guide_lang') || (navigator.language.startsWith('zh') ? 'zh' : 'en');
function translate() {
  lang = String(lang || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  nodes.forEach(node => { node.textContent = (lang === 'en' ? english : chinese)[node.dataset.copy] || chinese[node.dataset.copy]; });
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  document.title = lang === 'en' ? 'ChessDiff · Chess Scanner & Analysis Guide' : 'ChessDiff · 棋图扫描、分析指南与关于';
  document.querySelector('meta[name=description]').content = lang === 'en' ? 'Learn to scan webpage chess diagrams and compare Stockfish engine analysis with Maia human intuition. Position study, game review, settings and credits.' : '学习扫描网页棋图，对比 Stockfish 引擎分析与 Maia 人类直觉；了解局面探索、完赛复盘、设置、署名与许可。';
  document.getElementById('language-toggle').textContent = lang === 'en' ? '中文' : 'English';
  document.querySelector('.guide-toc')?.setAttribute('aria-label', lang === 'en' ? 'Table of contents' : '目录');
  const brand = document.querySelector('header .brand');
  if (brand && /^https?:$/.test(location.protocol)) brand.href = lang === 'en' ? '../en/' : '../zh/';
  document.querySelectorAll('a[href^="../analysis/"]').forEach(link => { link.href = '../analysis/?lang=' + lang; });
  localStorage.setItem('diverge_guide_lang', lang);
}
if (!staticLocale) {
  document.getElementById('language-toggle').addEventListener('click', () => { lang = lang === 'en' ? 'zh' : 'en'; translate(); });
  translate();
}
for (const [label, file] of [['LICENSE', '../LICENSE'], ['THIRD-PARTY NOTICES', '../THIRD_PARTY_NOTICES.md'], ['AGPL-3.0', '../LICENSES/AGPL-3.0.txt'], ['GPL-3.0', '../LICENSES/GPL-3.0.txt'], ['GPL-2.0', '../LICENSES/GPL-2.0.txt'], ['chessimg2pos · MIT', '../LICENSES/chessimg2pos-MIT.txt'], ['chess.js · BSD-2-Clause', '../LICENSES/chess-js-BSD-2-Clause.txt']]) {
  const details = document.createElement('details');
  const summary = document.createElement('summary'); summary.textContent = label;
  const pre = document.createElement('pre'); pre.textContent = '…';
  const link = document.createElement('a'); link.href = new URL(file, import.meta.url); link.textContent = file.split('/').pop();
  details.append(summary, link, pre); document.getElementById('license-documents').append(details);
  details.addEventListener('toggle', async () => {
    if (!details.open || details.dataset.loaded) return;
    try {
      const response = await fetch(link.href + '?v=20261025-v115');
      if (!response.ok) throw new Error(String(response.status));
      pre.textContent = await response.text(); details.dataset.loaded = 'true';
    } catch { pre.textContent = lang === 'en' ? 'Unable to load this document. Use the source link above.' : '文档暂时无法加载，请使用上方的原文链接。'; }
  });
}

const mobileToc = document.querySelector('.guide-toc-mobile');
mobileToc?.addEventListener('click', event => {
  if (event.target.closest('a[href^="#"]')) mobileToc.open = false;
});

const tocLinks = [...document.querySelectorAll('.guide-toc a[href^="#"]')];
const tocTargets = tocLinks.map(a => document.querySelector(a.getAttribute('href'))).filter(Boolean);
if (tocLinks.length && tocTargets.length && 'IntersectionObserver' in window) {
  const visible = new Set();
  const setActive = id => tocLinks.forEach(link => {
    if (link.hash === '#' + id) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  });
  const io = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) visible.add(target);
      else visible.delete(target);
    }
    const active = tocTargets.find(target => visible.has(target));
    if (active) setActive(active.id);
  }, { rootMargin: '-72px 0px 0px 0px' });
  tocTargets.forEach(el => io.observe(el));
}
