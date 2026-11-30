const anchors = [...document.querySelectorAll('[data-live-entry]')];
if (anchors.length && /^https?:$/.test(location.protocol)) {
  let cachedEvent = null;
  const apply = () => {
    if (!cachedEvent?.enabled || !cachedEvent.rounds?.length) return;
    const raw = (document.documentElement.lang || 'en').toLowerCase();
    const zh = raw.startsWith('zh');
    const lang = zh ? 'zh' : raw.startsWith('pt') ? 'pt-BR' : (raw.split('-')[0] || 'en');
    const title = zh ? cachedEvent.title : cachedEvent.titleEn;
    for (const anchor of anchors) {
      anchor.href = '/live/?lang=' + encodeURIComponent(lang);
      anchor.textContent = title;
      anchor.hidden = false;
    }
  };
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  fetch('/api/live/event?id=wcc2026', { signal: AbortSignal.timeout(4000) })
    .then(response => response.ok ? response.json() : null)
    .then(event => {
      cachedEvent = event;
      apply();
    }).catch(() => {});
}
