import { DEFAULT_LOCALE, intlLocaleFor, normalizeLocale } from '../i18n/registry.js?v=20261130-i18n-r2';

const anchors = [...document.querySelectorAll('[data-live-entry]')];
const list = document.querySelector('[data-live-list]');
if ((anchors.length || list) && /^https?:$/.test(location.protocol)) {
  let current = null;
  let events = [];
  let timer;
  let busy = false;
  let listKey;
  const available = event => event && (!event.expiresAt || Date.now() < event.expiresAt);
  function paint() {
    const lang = normalizeLocale(document.documentElement.lang) || DEFAULT_LOCALE;
    const zh = lang === 'zh';
    for (const anchor of anchors) {
      anchor.hidden = !available(current);
      if (anchor.hidden) continue;
      anchor.href = '/live/?lang=' + encodeURIComponent(lang);
      anchor.textContent = list ? (zh ? '直播频道' : 'Chess Live') : zh ? current.title : current.titleEn;
    }
    if (!list) return;
    const shown = [current, ...events].filter(available);
    const key = JSON.stringify([lang, shown]);
    if (listKey === key) return;
    listKey = key;
    list.hidden = !shown.length;
    const labels = zh ? { live: '直播中', waiting: '等待开赛', intermission: '下一场', scheduled: '即将开赛', finished: '完赛回看' } :
      { live: 'Live now', waiting: 'Starting soon', intermission: 'Next round', scheduled: 'Upcoming', finished: 'Replay' };
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.event;
    const cards = list.querySelector('[data-live-cards]');
    cards.replaceChildren(...shown.map(event => {
      const link = document.createElement('a');
      link.href = '/live/?' + new URLSearchParams({ event: event.eventId, lang });
      link.dataset.event = event.eventId;
      link.dataset.status = event.status;
      const title = Object.assign(document.createElement('strong'), { textContent: zh ? event.title : event.titleEn });
      const detail = Object.assign(document.createElement('span'), { textContent: labels[event.status] ?? '' });
      const next = event.nextRound?.startsAt ?? (event.status === 'scheduled' ? event.startsAt : null);
      if (next && ['intermission', 'scheduled'].includes(event.status)) {
        const time = document.createElement('time');
        time.dateTime = new Date(next).toISOString();
        time.textContent = new Intl.DateTimeFormat(intlLocaleFor(lang), {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
          ...(zh ? { timeZone: 'Asia/Shanghai' } : { timeZoneName: 'short' })
        }).format(next) + (zh ? '（北京时间）' : '');
        detail.append(' · ', time);
      }
      link.append(title, detail);
      return link;
    }));
    if (focused) [...cards.children].find(link => link.dataset.event === focused)?.focus({ preventScroll: true });
  }

  async function refresh() {
    clearTimeout(timer);
    if (busy || document.hidden) return;
    busy = true;
    try {
      const response = await fetch('/api/live/channel', { cache: 'no-cache', signal: AbortSignal.timeout(5000) });
      if (response.ok) {
        ({ current, events = [] } = await response.json());
      } else if (response.status === 404) {
        const legacy = await fetch('/api/live/event?id=wcc2026', { signal: AbortSignal.timeout(4000) });
        const event = legacy.ok ? await legacy.json() : null;
        current = event?.enabled ? event : null;
        events = [];
      }
    } catch { /* Retain the current listing through temporary network errors. */ }
    finally {
      busy = false;
      paint();
      if (!document.hidden) {
        const now = Date.now();
        const expiryTimes = (list ? [current, ...events] : [current]).map(event => event?.expiresAt).filter(expiry => expiry > now);
        timer = setTimeout(refresh, Math.min(60000, ...expiryTimes.map(expiry => expiry - now)));
      }
    }
  }

  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  document.addEventListener('visibilitychange', refresh);
  void refresh();
}
