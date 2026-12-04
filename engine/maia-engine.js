/**
 * Unified Maia-3 Inference Coordinator (Scheme 0: Cloudflare CDN + Standalone WebAssembly Architecture)
 * 100% In-Browser Execution with High-Speed CDN & IndexedDB Persistent Caching:
 * 1. Maia-3 Chessformer Neural Engine loaded via Cloudflare CDN / IndexedDB cache
 * 2. Stockfish WebAssembly Engine (lib/stockfish.js) via sandboxed Web Worker bridge
 * Zero external servers, zero Python runtime, zero localhost bridges.
 * Clear independent dual-engine status tracking and concurrent evaluation.
 */

import { ChessBoard } from './chess-core.js';
import { MaiaInBrowserEngine } from './maia-inbrowser.js?v=20261204-perf-r3';
import { StockfishInBrowser } from './stockfish-inbrowser.js?v=20261204-perf-r3';
import { MAIA_VARIANTS } from './engine-variants.js';
import { ModelCache } from './model-cache.js';

export { modelSourceCandidates } from './model-sources.js';
import { modelSourceCandidates } from './model-sources.js';
import { connectModelCache } from './model-cache-client.js?v=20261124-mobile';
import { modelCacheKeys } from './model-loader.js?v=20261124-mobile';

export class MaiaEngine {
  constructor(onStatusChange = null, stockfishInstance = null, { variant = '5m', cacheOnly = false } = {}) {
    this.variant = MAIA_VARIANTS[variant] ? variant : '5m';
    this.modelKey = MAIA_VARIANTS[this.variant].key;
    this.disposed = false;
    this.lifecycleEpoch = 0;
    this.fairPlaySuspended = false;
    this.maiaInBrowser = new MaiaInBrowserEngine();
    this.maiaInBrowser.onBackendChange = (backend) => this._handleBackendChange(backend);
    this.cacheOnly = cacheOnly;
    this.stockfishInBrowser = stockfishInstance || new StockfishInBrowser();
    this.targetElo = 1900;
    this.onStatusChange = onStatusChange;
    this.isReady = false;
    this.isLoading = false;
    this.initPromise = null;
    this.backendName = '浏览器端 Float32 JS + Stockfish WASM';
    this.modelName = MAIA_VARIANTS[this.variant].name;
    this.lruCache = new Map();
    this.MAX_CACHE_SIZE = 512;
    this._inFlight = new Map();

    // Web Worker state
    this.worker = null;
    this.workerReqId = 0;
    this.workerPending = new Map();
    this._abortWatchers = new Map();
    this._abortTimer = null;
    this._workerProgress = null;
    this._workerLoadResolve = null;
    this._workerLoadReject = null;
    this.initWorker();

    // Independent status tracking for both engines
    this.status = {
      maia: {
        modelKey: this.modelKey,
        state: 'uninitialized',
        percent: 0,
        speed: '',
        loadedMB: '0',
        totalMB: '--',
        source: '未启动',
        error: null
      },
      stockfish: {
        state: this.stockfishInBrowser.isReady ? 'ready' : 'uninitialized',
        error: null
      }
    };

    // Forward Stockfish ready callback
    if (this.stockfishInBrowser.isReady) {
      this.status.stockfish.state = 'ready';
    } else {
      const existingCb = this.stockfishInBrowser.onReadyCallback;
      this.stockfishInBrowser.onReadyCallback = () => {
        if (existingCb) {
          try { existingCb(); } catch (e) {}
        }
        this.status.stockfish.state = 'ready';
        this.notifyStatus();
      };
    }
  }

  initWorker() {
    if (typeof Worker === 'undefined' || typeof window === 'undefined') {
      return;
    }
    try {
      const isExtension = typeof chrome !== 'undefined' && chrome.runtime?.getURL && window.location.protocol === 'chrome-extension:';
      const workerUrl = isExtension
        ? chrome.runtime.getURL('engine/maia-worker.js')
        : new URL('./maia-worker.js?v=20261204-ux10x-r2', import.meta.url).href;

      this.worker = new Worker(workerUrl, { type: 'module' });
      this.backendName = '浏览器端 Web Worker + Stockfish WASM';
      const owner = this.worker;
      this.worker.onmessage = (e) => { if (this.worker === owner) this.handleWorkerMessage(e.data); };
      this.worker.onerror = (err) => {
        if (this.worker !== owner) return;
        const failure = new Error(err?.message || 'Maia Worker failed; retry loading the model');
        failure.name = 'MaiaWorkerError';
        this.worker?.terminate();
        this.worker = null;
        this._workerLoadReject?.(failure);
        this._workerLoadResolve = this._workerLoadReject = null;
        for (const pending of this.workerPending.values()) pending.reject(failure);
        this.workerPending.clear();
        this.isReady = false;
        this.isLoading = false;
        this.initPromise = null;
        this.status.maia.state = 'error';
        this.status.maia.error = failure.message;
        this.notifyStatus();
      };
    } catch (err) {
      console.warn('[Maia Engine] Worker creation failed, using direct in-thread:', err);
      this.worker = null;
    }
  }

  _handleBackendChange(backend) {
    if (!backend) return;
    if (this.modelMetadata) {
      this.modelMetadata.backend = backend;
    } else {
      this.modelMetadata = { backend };
    }
    if (backend === 'webgpu') {
      this.backendName = '浏览器端 WebGPU + Stockfish WASM';
    } else if (backend === 'wasm-simd') {
      this.backendName = '浏览器端 Web Worker (WASM SIMD) + Stockfish WASM';
    } else {
      this.backendName = '浏览器端 Float32 JS + Stockfish WASM';
    }
    this.notifyStatus();
  }

  handleWorkerMessage(msg) {
    const { type, id, data, prog, result, error, success } = msg || {};
    if (type === 'progress') {
      const progressData = data || prog;
      if (this._workerProgress && progressData) {
        this._workerProgress(progressData);
      }
    } else if (type === 'backend_change') {
      this._handleBackendChange(msg.backend);
    } else if (type === 'loadModel_result') {
      if (this._workerLoadResolve) {
        if (success) {
          this.modelMetadata = data;
          this._handleBackendChange(data?.backend);
          this._workerLoadResolve(true);
        } else {
          this._workerLoadReject(new Error(error || 'Worker model loading failed'));
        }
        this._workerLoadResolve = null;
        this._workerLoadReject = null;
      }
    } else if (type === 'predict_result') {
      if (this.workerPending.has(id)) {
        const { resolve, reject } = this.workerPending.get(id);
        this.workerPending.delete(id);
        this._abortWatchers.delete(id);
        if (msg.cancelled) resolve(null);
        else if (error) reject(new Error(error));
        else {
          if (result?.backend) this._handleBackendChange(result.backend);
          resolve(result);
        }
      }
    } else if (type === 'predictBatch_result') {
      if (this.workerPending.has(id)) {
        const { resolve, reject } = this.workerPending.get(id);
        this.workerPending.delete(id);
        this._abortWatchers.delete(id);
        if (msg.cancelled) resolve(null);
        else if (error) reject(new Error(error));
        else {
          if (msg.backend) this._handleBackendChange(msg.backend);
          resolve(msg.results);
        }
      }
    }
  }

  notifyStatus() {
    if (!this.disposed && this.onStatusChange) {
      this.onStatusChange({ ...this.status });
    }
  }

  suspendForFairPlay() {
    if (this.fairPlaySuspended) return;
    this.fairPlaySuspended = true;
    this.lifecycleEpoch++;
    this.worker?.terminate();
    this.worker = null;
    this._workerLoadReject?.(new Error('Analysis suspended for fair play'));
    this._workerLoadResolve = this._workerLoadReject = null;
    for (const pending of this.workerPending.values()) pending.resolve(null);
    this.workerPending.clear();
    this.maiaInBrowser.reset();
    this.stockfishInBrowser.reset?.();
    this.isReady = this.isLoading = false;
    this.initPromise = null;
    this.status.maia = { ...this.status.maia, state: 'uninitialized', stage: 'idle', source: '未启动', error: null };
    this.status.stockfish = { state: 'uninitialized', error: null };
    this.notifyStatus();
  }

  dispose() {
    this.lifecycleEpoch++;
    this.disposed = true;
    this.onStatusChange = null;
    this.worker?.terminate();
    this.worker = null;
    this._workerLoadReject?.(new Error('Model selection changed'));
    this._workerLoadResolve = this._workerLoadReject = null;
    for (const pending of this.workerPending.values()) pending.resolve(null);
    this.workerPending.clear();
    this._abortWatchers.clear();
    if (this._abortTimer) { clearInterval(this._abortTimer); this._abortTimer = null; }
    this.lruCache.clear();
    this.maiaInBrowser.reset();
    this.isReady = false;
  }

  async reinitialize(overrideUrl = null) {
    this.isReady = false;
    this.isLoading = false;
    this.initPromise = null;
    this.lruCache.clear();
    if (this.worker) {
      this.worker.postMessage({ type: 'reset' });
    }
    this.maiaInBrowser.reset();
    return this.initialize(overrideUrl);
  }

  async isCachedLocally(overrideUrl = null) {
    if (this.isReady || this.isLoading) return true;
    let customCdn = overrideUrl || '';
    if (!customCdn && typeof chrome !== 'undefined' && chrome.storage?.local) {
      try {
        const stored = await chrome.storage.local.get(['cloudflareCdnUrl']);
        customCdn = stored?.cloudflareCdnUrl || '';
      } catch {}
    }
    const primaryUrl = modelSourceCandidates(this.variant, customCdn)[0];
    const found = await ModelCache.findModelKeys(modelCacheKeys(primaryUrl));
    return found.length > 0;
  }

  async initialize(overrideUrl = null) {
    if (this.disposed) throw new Error('Model selection changed');
    if (this.isReady) return this.backendName;
    if (this.initPromise) return this.initPromise;
    this.fairPlaySuspended = false;
    if (!this.worker) this.initWorker();

    this.initPromise = this._doInitialize(overrideUrl, this.lifecycleEpoch);
    return this.initPromise;
  }

  async _doInitialize(overrideUrl = null, epoch = this.lifecycleEpoch) {
    const current = () => !this.disposed && epoch === this.lifecycleEpoch;
    this.isLoading = true;
    this.status.maia.state = 'loading';
    this.status.maia.stage = 'cache';
    this.status.maia.source = '检测缓存中...';
    this.status.maia.error = null;
    this.status.maia.percent = 0;
    this.status.maia.loadedMB = '0';
    if (!this.stockfishInBrowser.isReady) {
      this.status.stockfish.state = 'initializing';
    }
    this.notifyStatus();
    console.log('[Maia Engine] 🚀 正在初始化双引擎 (Cloudflare CDN + WebAssembly)...');

    // 1. Initialize Stockfish WebAssembly in parallel
    this.stockfishInBrowser.initialize().then((isReady) => {
      if (!current()) return;
      if (isReady || this.stockfishInBrowser.isReady) {
        this.status.stockfish.state = 'ready';
        this.status.stockfish.error = null;
      } else {
        if (!this.stockfishInBrowser.isReady) {
          this.status.stockfish.state = 'error';
          this.status.stockfish.error = 'WebAssembly 初始化超时';
        }
      }
      this.notifyStatus();
    }).catch(err => {
      if (!current()) return;
      if (!this.stockfishInBrowser.isReady) {
        console.warn('[Maia Engine] Stockfish 初始化提示:', err);
        this.status.stockfish.state = 'error';
        this.status.stockfish.error = err?.message || String(err);
        this.notifyStatus();
      }
    });

    // 2. Resolve Model Source: Dedicated Cloudflare CDN / R2 Bucket (with browser IndexedDB persistent cache)
    let customCdn = overrideUrl || '';
    if (!customCdn && typeof chrome !== 'undefined' && chrome.storage?.local) {
      try {
        const stored = await chrome.storage.local.get(['cloudflareCdnUrl']);
        customCdn = stored?.cloudflareCdnUrl || '';
      } catch (e) {}
    }

    // The floating panel supplies an override, so normalize it just like stored preferences.
    const candidates = modelSourceCandidates(this.variant, customCdn);

    let loaded = false;
    let lastErr = null;

    for (const url of candidates) {
      if (!current()) throw new Error('Analysis session changed');
      try {
        const onProgress = (prog) => {
          if (!current()) return;
          this.status.maia.state = prog.percent === 100 ? 'loading' : 'downloading';
          this.status.maia.stage = prog.percent === 100 ? 'preparing' : 'download';
          this.status.maia.percent = prog.percent;
          this.status.maia.speed = prog.speedMBps;
          this.status.maia.loadedMB = prog.receivedMB;
          this.status.maia.totalMB = prog.totalMB;
          this.status.maia.source = prog.source === 'cache' ? 'IndexedDB 缓存' : 'Cloudflare CDN';
          this.notifyStatus();
        };

        if (this.worker) {
          if (!this.cacheOnly && this._cacheWorker !== this.worker) {
            const owner = this.worker;
            const port = await connectModelCache();
            if (!current() || this.worker !== owner) { port?.close(); throw new Error('Analysis session changed'); }
            owner.postMessage({ type: 'cache-connect', port }, port ? [port] : []);
            this._cacheWorker = owner;
          }
          await new Promise((resolve, reject) => {
            this._workerProgress = onProgress;
            this._workerLoadResolve = resolve;
            this._workerLoadReject = reject;
            this.worker.postMessage({
              type: 'loadModel',
              data: { url, expected: MAIA_VARIANTS[this.variant].expected, cacheOnly: this.cacheOnly }
            });
          });
        } else {
          await this.maiaInBrowser.loadModel(url, onProgress, MAIA_VARIANTS[this.variant].expected, { cacheOnly: this.cacheOnly });
          this.modelMetadata = this.maiaInBrowser.meta;
          this._handleBackendChange(this.maiaInBrowser.backend);
        }
        if (!current()) throw new Error('Analysis session changed');
        loaded = true;
        break;
      } catch (err) {
        lastErr = err;
        if (err?.name === 'MaiaWorkerError' || !current()) break;
        console.warn(`[Maia Engine] Candidate source ${url} failed, trying next...:`, err);
      }
    }

    if (!current()) throw lastErr || new Error('Analysis session changed');
    if (loaded) {
      this.isReady = true;
      this.isLoading = false;
      this.status.maia.state = 'ready';
      this.status.maia.stage = 'ready';
      this.notifyStatus();
      if (this.stockfishInBrowser?.isReady) {
        console.log('[Maia Engine] ✅ Maia-3 与 Stockfish 双引擎均已就绪！');
      } else {
        console.log(`[Maia Engine] ✅ Maia-3 模型已就绪 (Stockfish 状态: ${this.status.stockfish.state})`);
      }
      return this.backendName;
    } else {
      this.isLoading = false;
      this.initPromise = null;
      this.status.maia.state = 'error';
      this.status.maia.error = lastErr?.message || '载入失败';
      this.notifyStatus();
      throw lastErr;
    }
  }

  setElo(elo) {
    this.targetElo = Math.max(600, Math.min(2600, elo));
  }

  getElo() {
    return this.targetElo;
  }

  getBackend() {
    return this.isReady ? this.backendName : (this.isLoading ? '引擎载入中...' : '未就绪');
  }

  isRealOnnxLoaded() {
    return this.isReady;
  }

  isEmbeddedReady() {
    return this.isReady;
  }

  getModelName() {
    return this.modelName;
  }

  _registerAbortWatcher(reqId, abortCheck, onAbort) {
    if (!abortCheck) return;
    this._abortWatchers.set(reqId, { abortCheck, onAbort });
    if (!this._abortTimer) {
      this._abortTimer = setInterval(() => {
        for (const [id, entry] of this._abortWatchers.entries()) {
          if (entry.abortCheck()) {
            this._abortWatchers.delete(id);
            entry.onAbort();
          }
        }
        if (this._abortWatchers.size === 0 && this._abortTimer) {
          clearInterval(this._abortTimer);
          this._abortTimer = null;
        }
      }, 20);
    }
  }

  _clearAbortWatcher(reqId) {
    this._abortWatchers.delete(reqId);
    if (this._abortWatchers.size === 0 && this._abortTimer) {
      clearInterval(this._abortTimer);
      this._abortTimer = null;
    }
  }

  _buildCacheKey(fen, elo, history) {
    let histKey = 'nohist';
    if (history && Array.isArray(history) && history.length > 0) {
      histKey = history.map(h => {
        if (typeof h === 'string') return h;
        if (h && typeof h.fen === 'string') return h.fen;
        return String(h);
      }).join(';');
    } else if (typeof history === 'string' && history.length > 0) {
      histKey = history;
    }
    const modelTag = this.modelKey || this.modelName || 'maia3';
    return `${fen}_${elo}_${modelTag}_v2h_${histKey}`;
  }

  _formatPrediction(fen, elo, chess, maiaRes, sfRes, tStart) {
    const topMove = maiaRes.moves[0] || null;
    const comparison = this.buildComparison(topMove, sfRes, elo, chess.turn);
    const enrichedMoves = this.enrichMovesWithDelta(maiaRes.moves, sfRes);
    const totalLatency = Math.round(performance.now() - tStart);
    return {
      isAvailable: true,
      isMaiaReady: true,
      isStockfishReady: this.stockfishInBrowser.isReady,
      fen,
      elo,
      turn: chess.turn,
      backend: `${this.backendName} (${totalLatency}ms)`,
      modelName: this.modelName,
      status: this.status,
      heatmap: maiaRes.heatmap,
      moves: enrichedMoves,
      stockfish: sfRes,
      comparison,
      analysis: {
        topMove: topMove?.uci,
        commentary: comparison?.summary || '',
        isTacticalTrap: false
      },
      latencyMs: totalLatency
    };
  }

  async predictBatch(requests, abortCheck = null, priority = 2) {
    if (abortCheck?.()) return null;
    if (!requests || requests.length === 0) return [];

    // Preserve monkey-patched predict() in tests
    if (this.predict !== MaiaEngine.prototype.predict) {
      const out = new Array(requests.length);
      for (let i = 0; i < requests.length; i++) {
        if (abortCheck?.()) return null;
        const r = requests[i];
        out[i] = await this.predict(r.fen, r.elo ?? this.targetElo, r.sfRes ?? null, abortCheck, r.history ?? null);
      }
      return out;
    }

    if (!this.isReady && this.initPromise) {
      try { await this.initPromise; } catch {}
    }
    if (abortCheck?.()) return null;
    if (!this.isReady) {
      const out = new Array(requests.length);
      for (let i = 0; i < requests.length; i++) {
        const r = requests[i];
        out[i] = await this.predict(r.fen, r.elo ?? this.targetElo, r.sfRes ?? null, abortCheck, r.history ?? null);
      }
      return out;
    }

    const tStart = performance.now();
    const out = new Array(requests.length);
    const missIndices = [];
    const missItems = [];
    const missChess = [];
    const missKeys = [];

    for (let i = 0; i < requests.length; i++) {
      const r = requests[i];
      const fen = r.fen;
      const elo = r.elo ?? this.targetElo;
      const history = r.history ?? null;
      const sfRes = r.sfRes ?? null;
      const cacheKey = this._buildCacheKey(fen, elo, history);

      if (this.lruCache.has(cacheKey)) {
        const cached = this.lruCache.get(cacheKey);
        out[i] = sfRes ? this.attachStockfishResult(cached, sfRes, elo) : cached;
        continue;
      }

      const chess = new ChessBoard(fen);
      if (!chess.isValid) {
        out[i] = null;
        continue;
      }
      const legalMoves = chess.getLegalMoves({ includeSan: false });
      if (legalMoves.length === 0) {
        out[i] = {
          isAvailable: true,
          isMaiaReady: this.isReady,
          isStockfishReady: this.stockfishInBrowser.isReady,
          fen,
          elo,
          turn: chess.turn,
          status: this.status,
          backend: this.getBackend(),
          modelName: this.getModelName(),
          heatmap: new Float32Array(64),
          moves: [],
          stockfish: null,
          comparison: null,
          analysis: {
            topMove: null,
            commentary: chess.inCheck() ? '局面处于绝杀 (Checkmate)' : '局面处于逼和 (Stalemate)'
          }
        };
        continue;
      }

      missIndices.push(i);
      missItems.push({ fen, elo, history, sfRes, chessBoard: chess, targetElo: elo });
      missChess.push(chess);
      missKeys.push(cacheKey);
    }

    if (missIndices.length === 0) return out;

    let rawResults = null;
    if (this.worker) {
      const reqId = ++this.workerReqId;
      rawResults = await new Promise((resolve, reject) => {
        this.workerPending.set(reqId, { resolve, reject });
        this._registerAbortWatcher(reqId, abortCheck, () => {
          this.worker?.postMessage({ type: 'abort', id: reqId });
          this.workerPending.delete(reqId);
          resolve(null);
        });
        this.worker.postMessage({
          type: 'predictBatch',
          id: reqId,
          data: { items: missItems.map(m => ({ fen: m.fen, elo: m.elo, history: m.history })), priority }
        });
      });
      this._clearAbortWatcher(reqId);
    } else {
      rawResults = await this.maiaInBrowser.predictBatch(
        missItems.map(m => ({ chessBoard: m.chessBoard, targetElo: m.elo, history: m.history })),
        abortCheck
      );
    }

    if (!rawResults || abortCheck?.()) return null;

    for (let k = 0; k < missIndices.length; k++) {
      const maiaRes = rawResults[k];
      if (!maiaRes) continue;
      const r = missItems[k];
      const formatted = this._formatPrediction(r.fen, r.elo, missChess[k], maiaRes, r.sfRes, tStart);
      if (this.lruCache.size >= this.MAX_CACHE_SIZE) {
        this.lruCache.delete(this.lruCache.keys().next().value);
      }
      this.lruCache.set(missKeys[k], formatted);
      out[missIndices[k]] = formatted;
    }

    return out;
  }

  /**
   * Evaluates position using both Maia 3 and Stockfish
   * Supports both FEN-only and real history sequence modes.
   */
  async predict(fen, elo = this.targetElo, sfRes = null, abortCheck = null, history = null, priority = 0) {
    if (abortCheck?.()) return null;
    const cacheKey = this._buildCacheKey(fen, elo, history);

    if (this.lruCache.has(cacheKey)) {
      const cached = this.lruCache.get(cacheKey);
      if (sfRes) {
        return this.attachStockfishResult(cached, sfRes, elo);
      }
      return cached;
    }

    const chess = new ChessBoard(fen);
    if (!chess.isValid) {
      console.warn(`[Maia Engine] Invalid FEN rejected: "${fen}"`);
      return null;
    }
    const legalMoves = chess.getLegalMoves({ includeSan: false });

    if (legalMoves.length === 0) {
      return {
        isAvailable: true,
        isMaiaReady: this.isReady,
        isStockfishReady: this.stockfishInBrowser.isReady,
        fen,
        elo,
        turn: chess.turn,
        status: this.status,
        backend: this.getBackend(),
        modelName: this.getModelName(),
        heatmap: new Float32Array(64),
        moves: [],
        stockfish: null,
        comparison: null,
        analysis: {
          topMove: null,
          commentary: chess.inCheck() ? '局面处于绝杀 (Checkmate)' : '局面处于逼和 (Stalemate)'
        }
      };
    }


    // 1. If Maia-3 model is loading, await initialization promise
    if (!this.isReady && this.initPromise) {
      try {
        await this.initPromise;
      } catch (e) {}
    }

    if (abortCheck?.()) return null;
    // If still not ready: return Stockfish evaluation and download progress
    if (!this.isReady) {
      return {
        isAvailable: false,
        isMaiaReady: false,
        isStockfishReady: this.stockfishInBrowser.isReady,
        loading: this.isLoading,
        fen,
        elo,
        turn: chess.turn,
        status: this.status,
        backend: this.stockfishInBrowser.isReady ? 'Stockfish (WASM) 运行中 · Maia-3 载入中' : '双引擎初始化中...',
        modelName: this.modelName,
        moves: [],
        heatmap: new Float32Array(64),
        stockfish: sfRes,
        comparison: null,
        analysis: sfRes?.bestMove ? {
          topMove: sfRes.bestMove.uci,
          commentary: `🐟 Stockfish 建议 ${sfRes.bestMove.san} (${sfRes.score}) · Maia-3 人类直觉权重传输中...`,
          isTacticalTrap: false
        } : null
      };
    }

    const tStart = performance.now();

    // 3. Run Maia-3 prediction (with in-flight coalescing for identical requests)
    let entry = this._inFlight.get(cacheKey);
    if (!entry) {
      entry = { waiters: 1, promise: null };
      entry.promise = (async () => {
        let maiaRes = null;
        if (this.worker) {
          const reqId = ++this.workerReqId;
          const allWaitersAborted = () => entry.waiters <= 0;
          maiaRes = await new Promise((resolve, reject) => {
            this.workerPending.set(reqId, { resolve, reject });
            this._registerAbortWatcher(reqId, allWaitersAborted, () => {
              this.worker?.postMessage({ type: 'abort', id: reqId, data: { id: reqId } });
              this.workerPending.delete(reqId);
              resolve(null);
            });
            this.worker.postMessage({
              type: 'predict',
              id: reqId,
              data: { fen, elo, history, priority }
            });
          });
          this._clearAbortWatcher(reqId);
        } else {
          maiaRes = await this.maiaInBrowser.predict(chess, elo, () => entry.waiters <= 0, history);
        }
        if (!maiaRes) return null;
        const formatted = this._formatPrediction(fen, elo, chess, maiaRes, null, tStart);
        if (this.lruCache.size >= this.MAX_CACHE_SIZE) {
          const firstKey = this.lruCache.keys().next().value;
          this.lruCache.delete(firstKey);
        }
        this.lruCache.set(cacheKey, formatted);
        return formatted;
      })().finally(() => {
        if (this._inFlight.get(cacheKey) === entry) {
          this._inFlight.delete(cacheKey);
        }
      });
      this._inFlight.set(cacheKey, entry);
    } else {
      entry.waiters++;
    }

    let aborted = false;
    let pollTimer = null;
    if (abortCheck) {
      pollTimer = setInterval(() => {
        if (!aborted && abortCheck()) {
          aborted = true;
          entry.waiters = Math.max(0, entry.waiters - 1);
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }, 10);
    }

    try {
      const baseResult = await entry.promise;
      if (!baseResult || aborted || abortCheck?.()) return null;
      return sfRes ? this.attachStockfishResult(baseResult, sfRes, elo) : baseResult;
    } finally {
      if (pollTimer) clearInterval(pollTimer);
      if (!aborted) {
        entry.waiters = Math.max(0, entry.waiters - 1);
      }
    }
  }

  buildComparison(topMove, sfRes, elo, turn = 'w') {
    if (!topMove) return null;
    if (!sfRes || !sfRes.bestMove) {
      return {
        agreed: true,
        badge: '🫤 人类直觉首选',
        badgeEn: '🫤 Human Intuition',
        summary: `Maia 预测 · ${elo} 分段：首选 <strong>${topMove.san}</strong>，预测选择率 ${topMove.prob}%；暂无引擎质量评分。`,
        summaryEn: `Maia prediction at ${elo}: <strong>${topMove.san}</strong>, predicted choice ${topMove.prob}%; engine quality score unavailable.`,
        delta: null,
        deltaText: null,
        evalScore: null
      };
    }

    // Convert eval score to standard White-centric format (+ for White, - for Black)
    let evalScore = sfRes.score;
    if (sfRes && sfRes.score) {
      const isBlack = turn === 'b';
      if (sfRes.isMate || String(sfRes.score).startsWith('M') || String(sfRes.score).startsWith('#')) {
        const match = String(sfRes.score).match(/[-+]?\d+/);
        if (match) {
          let m = parseInt(match[0], 10);
          if (isBlack) m = -m;
          evalScore = `M${m > 0 ? '+' : ''}${m}`;
        }
      } else if (typeof sfRes.scoreCp === 'number') {
        const whiteCp = isBlack ? -sfRes.scoreCp : sfRes.scoreCp;
        const pawns = (whiteCp / 100).toFixed(2);
        evalScore = whiteCp > 0 ? `+${pawns}` : pawns;
      }
    }

    const isConsensus = topMove.uci === sfRes.bestMove.uci;
    if (isConsensus) {
      return {
        agreed: true,
        badge: '🎯 人机高度共识',
        badgeEn: '🎯 High Consensus',
        summary: `Maia 与引擎首选一致：<strong>${topMove.san}</strong>。Maia 在 ${elo} 分段预测选择率 ${topMove.prob}%。`,
        summaryEn: `Maia and the engine both favor <strong>${topMove.san}</strong>. Maia predicts ${topMove.prob}% choice at ${elo}.`,
        delta: 0,
        deltaText: '0.00',
        evalScore
      };
    }

    let deltaText = null;
    let deltaCp = null;
    if (sfRes.lines && sfRes.lines.length > 0) {
      const match = sfRes.lines.find(l => l.uci === topMove.uci);
      if (match) {
        deltaCp = match.deltaCp;
        deltaText = match.deltaText;
      }
    }

    const lossStrZh = deltaText ? `，直觉损耗 Δ: ${deltaText} 兵` : '';
    const lossStrEn = deltaText ? `, intuition loss Δ: ${deltaText} pawn` : '';

    return {
      agreed: false,
      badge: '⚠️ 人机着法分歧',
      badgeEn: '⚠️ Engine Divergence',
      summary: `Maia 预测 · ${elo} 分段：<strong>${topMove.san}</strong> 的预测选择率 ${topMove.prob}%；引擎首选 <strong>${sfRes.bestMove.san}</strong>${lossStrZh}。`,
      summaryEn: `Maia prediction at ${elo}: <strong>${topMove.san}</strong> has ${topMove.prob}% predicted choice; the engine favors <strong>${sfRes.bestMove.san}</strong>${lossStrEn}.`,
      delta: deltaCp !== null ? deltaCp / 100 : null,
      deltaText,
      evalScore
    };
  }

  enrichMovesWithDelta(moves, sfRes) {
    if (!moves || !sfRes?.bestMove) return moves;
    return moves.map(m => {
      const copy = { ...m };
      if (copy.uci === sfRes.bestMove.uci) {
        copy.deltaText = '0.00';
        copy.isBest = true;
      } else if (sfRes.lines) {
        const line = sfRes.lines.find(l => l.uci === copy.uci);
        if (line) {
          copy.deltaText = line.deltaText;
        }
      }
      return copy;
    });
  }

  async evaluateStockfishAsync(fen) {
    if (!this.stockfishInBrowser.isReady) return null;
    return this.stockfishInBrowser.evaluate(fen, 8, 800, 3);
  }

  attachStockfishResult(predictionResult, sfRes, elo = this.targetElo) {
    if (!predictionResult || !sfRes) return predictionResult;
    const turn = predictionResult.turn || 'w';
    const topMove = predictionResult.moves?.[0] || null;
    const comparison = this.buildComparison(topMove, sfRes, elo, turn);
    const enrichedMoves = this.enrichMovesWithDelta(predictionResult.moves, sfRes);

    return {
      ...predictionResult,
      moves: enrichedMoves,
      stockfish: sfRes,
      comparison,
      analysis: {
        topMove: topMove?.uci,
        commentary: comparison?.summary || predictionResult.analysis?.commentary || '',
        isTacticalTrap: false
      }
    };
  }
}

