const anchors = [...document.querySelectorAll('[data-live-entry]')];
if (anchors.length && /^https?:$/.test(location.protocol)) {
  let current = null;
  let timer;
  let busy = false;
  function paint() {
    const raw = (document.documentElement.lang || 'en').toLowerCase();
    const zh = raw.startsWith('zh');
    const lang = zh ? 'zh' : raw.startsWith('pt') ? 'pt-BR' : (raw.split('-')[0] || 'en');
    const available = current && (!current.expiresAt || Date.now() < current.expiresAt);
    for (const anchor of anchors) {
      anchor.hidden = !available;
      if (!available) continue;
      anchor.href = '/live/?lang=' + encodeURIComponent(lang);
      anchor.textContent = zh ? current.title : current.titleEn;
    }
  }

  async function refresh() {
    clearTimeout(timer);
    if (busy || document.hidden) return;
    busy = true;
    try {
      const response = await fetch('/api/live/channel', { cache: 'no-cache', signal: AbortSignal.timeout(5000) });
      if (response.ok) {
        current = (await response.json()).current;
      } else if (response.status === 404) {
        const legacy = await fetch('/api/live/event?id=wcc2026', { signal: AbortSignal.timeout(4000) });
        const event = legacy.ok ? await legacy.json() : null;
        current = event?.enabled ? event : null;
      }
    } catch { /* Retain the current listing through temporary network errors. */ }
    finally {
      busy = false;
      paint();
      if (!document.hidden) {
        const expiresIn = current?.expiresAt > Date.now() ? current.expiresAt - Date.now() : Infinity;
        timer = setTimeout(refresh, Math.min(expiresIn, 60000));
      }
    }
  }

  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  document.addEventListener('visibilitychange', refresh);
  void refresh();
}
