// First-party analysis and broadcast pages receive UI preferences only.
(() => {
  if (location.origin !== 'https://chessdiff.com' || !/^\/(?:analysis|live)(?:\/|$)/.test(location.pathname)) return;
  let requestId = null;
  const moduleReady = import(chrome.runtime.getURL('engine/engine-preferences.js'));
  const variantsReady = import(chrome.runtime.getURL('engine/engine-variants.js'));
  let pendingUpdate = Promise.resolve();
  let snapshotNumber = 0;
  const engineWriteAcks = {};
  const send = async () => {
    if (!requestId) return;
    const number = ++snapshotNumber;
    const { SHARED_PREFERENCE_KEYS, SUPPORTED_LOCALE_CODES, storedPreferencePatch } = await moduleReady;
    const raw = await chrome.storage.local.get([...SHARED_PREFERENCE_KEYS, 'cloudflareCdnUrl']);
    if (number !== snapshotNumber) return;
    window.postMessage({
      type: 'DIVERGE_PREFS_SNAPSHOT',
      requestId,
      supportedLocales: SUPPORTED_LOCALE_CODES,
      preferences: storedPreferencePatch(raw),
      supportsEngineWriteAcks: true,
      engineWriteAcks,
    }, location.origin);
  };
  window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== location.origin || !['DIVERGE_PREFS_READ', 'DIVERGE_PREFS_WRITE'].includes(event.data?.type) || typeof event.data.requestId !== 'string' || event.data.requestId.length > 64) return;
    if (event.data.type === 'DIVERGE_PREFS_READ') { requestId = event.data.requestId; await send(); return; }
    if (event.data.requestId !== requestId) return;
    pendingUpdate = pendingUpdate.then(async () => {
      const [{ preferencePatch, hasPendingEngineWrite }, { MAIA_VARIANTS }] = await Promise.all([moduleReady, variantsReady]);
      const patch = preferencePatch(event.data.patch);
      for (const key of ['maiaVariant', 'stockfishVariant']) {
        const id = event.data.engineWriteIds?.[key];
        if (id && !hasPendingEngineWrite(key, id)) delete patch[key];
      }
      if (!Object.keys(patch).length) return;
      // Canonical model URLs are resolved in the extension, not supplied by page messages.
      if (patch.maiaVariant) patch.cloudflareCdnUrl = MAIA_VARIANTS[patch.maiaVariant].url;
      await chrome.storage.local.set(patch);
      for (const key of ['maiaVariant', 'stockfishVariant']) {
        const id = event.data.engineWriteIds?.[key];
        if (patch[key] && typeof id === 'string' && id.length <= 64) engineWriteAcks[key] = id;
      }
      await send();
    }).catch(() => { /* A disconnected tab can retry the pending write at the next handshake. */ });
  });
  chrome.storage.onChanged.addListener((_changes, area) => { if (area === 'local') send(); });
})();
