/**
 * Stockfish In-Browser Runner (Scheme 0: Pure Client-Side WebAssembly)
 * Supports dual-mode execution:
 * 1. Direct WebAssembly Worker (Extension Pages / Standalone Studio): 0ms bridge overhead, ~70ms ready.
 * 2. Sandboxed WebAssembly Bridge Iframe (Chess.com / Lichess host pages): Bypasses third-party page CSP.
 * 100% offline, zero local server, zero external dependency.
 */

import { ChessBoard } from './chess-core.js';
import { STOCKFISH_VARIANTS } from './engine-variants.js';

export class StockfishInBrowser {
  constructor({ variant = 'lite' } = {}) {
    this.variant = STOCKFISH_VARIANTS[variant] ? variant : 'lite';
    this.engineKey = STOCKFISH_VARIANTS[this.variant].key;
    this.lifecycleEpoch = 0;
    this.searchEpoch = 0;
    this.scriptBlobUrl = null;
    this.wasmBlobUrl = null;
    this.isReady = false;
    this.engineName = this.variant === 'standard' ? 'Stockfish 19 WASM' : 'Stockfish 19 Lite WASM';
    this.worker = null;
    this.iframe = null;
    this.pendingRequests = new Map();
    this.reqCounter = 0;
    this.initPromise = null;
    this._hasListener = false;
    this._readyResolve = null;
    this._initTimeout = null;

    // Worker state machine for direct worker mode
    this.multiPvMap = new Map();
    this.lastInfo = null;
    this.isSearching = false;
    this.isStopping = false;
    this.activeRequest = null;
    this.queuedRequest = null;
    this.port = null;
    this._lastMultiPv = 1;
  }

  static _liteBlobPromise = null;
  static _liteBlobKey = null;

  async initialize() {
    if (this.isReady) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise((resolve) => {
      // In Node.js environment (e.g. CLI testing)
      if (typeof window === 'undefined' || typeof document === 'undefined') {
        this.isReady = true;
        resolve(true);
        return;
      }

      this._readyResolve = resolve;

      if (this.variant === 'standard') {
        const epoch = this.lifecycleEpoch;
        this.initStandardWorker(epoch).catch(err => {
          if (this.lifecycleEpoch !== epoch) return;
          this.lastError = err.message;
          const done = this._readyResolve;
          this._readyResolve = null;
          this.initPromise = null;
          done?.(false);
        });
        return;
      }

      // Mode A: Direct Dedicated Worker
      // Applicable on extension pages (chrome-extension://) or standalone pages not subject to host CSP
      const isExtensionPage = typeof chrome !== 'undefined' && chrome.runtime?.getURL && window.location.protocol === 'chrome-extension:';
      const isHostPage = window.location.hostname.includes('chess.com') || window.location.hostname.includes('lichess.org');

      if (typeof Worker !== 'undefined' && (isExtensionPage || !isHostPage)) {
        const epoch = this.lifecycleEpoch;
        const wasmUrl = isExtensionPage
          ? chrome.runtime.getURL('lib/stockfish.wasm')
          : (typeof import.meta !== 'undefined' && import.meta.url ? new URL('../lib/stockfish.wasm', import.meta.url).href : (window.location.pathname.includes('/analysis') ? '../lib/stockfish.wasm' : 'lib/stockfish.wasm'));
        const scriptUrl = isExtensionPage
          ? chrome.runtime.getURL('lib/stockfish-19.js')
          : (typeof import.meta !== 'undefined' && import.meta.url ? new URL('../lib/stockfish-19.js', import.meta.url).href : (window.location.pathname.includes('/analysis') ? '../lib/stockfish-19.js' : 'lib/stockfish-19.js'));
        const directUrl = `${scriptUrl}#${encodeURIComponent(wasmUrl)}`;

        if (isExtensionPage) {
          try {
            this.initDirectWorker(directUrl);
            return;
          } catch (e) {
            console.warn('[Stockfish In-Browser] Direct worker fallback to iframe bridge:', e);
          }
        } else {
          // Fetch through the controlled /analysis/ page so /analysis/sw.js serves both assets offline.
          this.initControlledLiteWorker(scriptUrl, wasmUrl, directUrl, epoch);
          return;
        }
      }

      // Mode B: Sandboxed Iframe Bridge (for host pages)
      this.initIframeBridge();
    });

    return this.initPromise;
  }

  async initStandardWorker(epoch) {
    if (globalThis.chrome?.runtime?.id || location.protocol === 'chrome-extension:') throw new Error('Standard Stockfish is available in the web studio');
    const { loadStandardWorker } = await import('./stockfish-standard-web.js');
    return loadStandardWorker(this, epoch);
  }

  async initControlledLiteWorker(scriptUrl, wasmUrl, fallbackDirectUrl, epoch) {
    try {
      if (typeof fetch === 'function' && typeof URL?.createObjectURL === 'function' && typeof Blob !== 'undefined') {
        const cacheKey = `${scriptUrl}|${wasmUrl}`;
        if (!StockfishInBrowser._liteBlobPromise || StockfishInBrowser._liteBlobKey !== cacheKey) {
          StockfishInBrowser._liteBlobKey = cacheKey;
          StockfishInBrowser._liteBlobPromise = (async () => {
            const [scriptRes, wasmRes] = await Promise.all([fetch(scriptUrl), fetch(wasmUrl)]);
            if (!scriptRes.ok || !wasmRes.ok) throw new Error('Stockfish asset fetch failed');
            const [scriptBuf, wasmBuf] = await Promise.all([scriptRes.arrayBuffer(), wasmRes.arrayBuffer()]);
            const scriptBlobUrl = URL.createObjectURL(new Blob([scriptBuf], { type: 'application/javascript' }));
            const wasmBlobUrl = URL.createObjectURL(new Blob([wasmBuf], { type: 'application/wasm' }));
            return `${scriptBlobUrl}#${encodeURIComponent(wasmBlobUrl)}`;
          })().catch(err => {
            if (StockfishInBrowser._liteBlobKey === cacheKey) {
              StockfishInBrowser._liteBlobPromise = null;
              StockfishInBrowser._liteBlobKey = null;
            }
            throw err;
          });
        }
        const sharedDirectUrl = await StockfishInBrowser._liteBlobPromise;
        if (epoch !== this.lifecycleEpoch) return;
        this.initDirectWorker(sharedDirectUrl);
        return;
      }
    } catch (e) {
      console.warn('[Stockfish In-Browser] Controlled Blob worker load failed, trying direct URL:', e);
    }
    if (epoch !== this.lifecycleEpoch) return;
    this.initDirectWorker(fallbackDirectUrl);
  }

  initDirectWorker(scriptUrl) {
    try {
      this._lastMultiPv = 1;
      this.worker = new Worker(scriptUrl);

      const owner = this.worker;
      this.worker.onerror = (err) => {
        if (this.worker !== owner) return;
        console.error('[Stockfish In-Browser] Direct Worker error:', err);
        if (!this.isReady && this._readyResolve) {
          const r = this._readyResolve;
          this._readyResolve = null;
          r(false);
        }
      };

      this.worker.onmessage = (e) => {
        if (this.worker !== owner) return;
        const line = typeof e.data === 'string' ? e.data : '';
        if (!line) return;

        if (line.startsWith('id name ')) {
          this.engineName = line.replace('id name ', '').trim();
        }

        if (line === 'readyok') {
          if (this._initTimeout) {
            clearTimeout(this._initTimeout);
            this._initTimeout = null;
          }
          this.isReady = true;
          console.log(`[Stockfish In-Browser] ✅ WebAssembly 引擎已就绪 (${this.engineName})!`);
          if (this.onReadyCallback) this.onReadyCallback(this.engineName);
          if (this._readyResolve) {
            const r = this._readyResolve;
            this._readyResolve = null;
            r(true);
          }
          return;
        }

        // Parse evaluation info lines
        if (line.startsWith('info') && line.includes('score')) {
          const depthMatch = line.match(/\bdepth (\d+)/);
          const multipvMatch = line.match(/\bmultipv (\d+)/);
          const cpMatch = line.match(/\bscore cp (-?\d+)/);
          const mateMatch = line.match(/\bscore mate (-?\d+)/);
          const pvMatch = line.match(/\bpv (.+)$/);

          const depth = depthMatch ? parseInt(depthMatch[1], 10) : 0;
          const multipv = multipvMatch ? parseInt(multipvMatch[1], 10) : 1;
          const isBound = /\b(?:upperbound|lowerbound)\b/.test(line);
          let scoreText = '0.00';
          let scoreCp = 0;
          let isMate = false;

          if (mateMatch) {
            const m = parseInt(mateMatch[1], 10);
            scoreText = `M${m > 0 ? '+' : ''}${m}`;
            scoreCp = m > 0 ? 10000 - m * 100 : -10000 - m * 100;
            isMate = true;
          } else if (cpMatch) {
            scoreCp = parseInt(cpMatch[1], 10);
            const pawns = (scoreCp / 100).toFixed(2);
            scoreText = scoreCp > 0 ? `+${pawns}` : pawns;
          }

          const pv = pvMatch ? pvMatch[1].trim().split(/\s+/) : [];
          const moveUci = pv[0] || null;

          this.multiPvMap.set(multipv, {
            multipv,
            uci: moveUci,
            scoreText,
            scoreCp,
            isMate,
            isBound,
            depth,
            pv
          });

          if (multipv === 1) {
            this.lastInfo = { depth, scoreText, scoreCp, isMate, isBound, pv };
          }
          if (!this.isStopping && this.activeRequest) {
            this.pendingRequests.get(this.activeRequest.id)?.info?.(this.multiPvMap.get(multipv));
          }
        }

        // Parse bestmove line
        if (line.startsWith('bestmove')) {
          const parts = line.split(/\s+/);
          const bestMove = parts[1] && parts[1] !== '(none)' ? parts[1] : null;

          if (this.isStopping) {
            this.isStopping = false;
            this.isSearching = false;
            this.activeRequest = null;
            this.multiPvMap.clear();
            this.lastInfo = null;

            if (this.queuedRequest) {
              const next = this.queuedRequest;
              this.queuedRequest = null;
              this.executeDirectSearch(next);
            }
            return;
          }

          if (this.isSearching && this.activeRequest) {
            const best = this.multiPvMap.get(1) || this.lastInfo;
            const req = this.activeRequest;
            this.activeRequest = null;
            this.isSearching = false;

            const lines = [];
            for (const [idx, item] of this.multiPvMap.entries()) {
              if (item.uci) {
                const deltaCp = best ? (item.scoreCp - best.scoreCp) : 0;
                const deltaText = (deltaCp / 100).toFixed(2);
                lines.push({
                  multipv: idx,
                  uci: item.uci,
                  scoreText: item.scoreText,
                  scoreCp: item.scoreCp,
                  deltaCp,
                  deltaText,
                  isMate: item.isMate,
                  isBound: item.isBound,
                  depth: item.depth,
                  pv: item.pv || []
                });
              }
            }

            const rawResult = {
              type: 'STOCKFISH_RESULT',
              id: req.id,
              fen: req.fen,
              bestMove,
              scoreText: best ? best.scoreText : (this.lastInfo ? this.lastInfo.scoreText : '0.00'),
              scoreCp: best ? best.scoreCp : (this.lastInfo ? this.lastInfo.scoreCp : 0),
              isMate: best ? best.isMate : (this.lastInfo ? this.lastInfo.isMate : false),
              isBound: !!best?.isBound,
              depth: best ? best.depth : (this.lastInfo ? this.lastInfo.depth : 0),
              pv: best ? best.pv : (this.lastInfo ? this.lastInfo.pv : []),
              lines
            };

            this.multiPvMap.clear();

            const pending = this.pendingRequests.get(req.id);
            if (pending) {
              this.pendingRequests.delete(req.id);
              pending.resolve(rawResult);
            }

            if (this.queuedRequest) {
              const next = this.queuedRequest;
              this.queuedRequest = null;
              this.executeDirectSearch(next);
            }
          }
        }
      };

      this.worker.postMessage('uci');
      this.worker.postMessage('setoption name MultiPV value 1');
      this.worker.postMessage('isready');

      this._initTimeout = setTimeout(() => {
        if (!this.isReady) {
          if (this.variant === 'standard') {
            this.lastError = 'Standard Stockfish initialization timed out';
            this.worker?.terminate();
            const done = this._readyResolve;
            this._readyResolve = null;
            this.initPromise = null;
            done?.(false);
          } else {
            console.warn('[Stockfish In-Browser] Direct worker init timeout, falling back to iframe');
            this.initIframeBridge();
          }
        }
      }, this.variant === 'standard' ? 30000 : 5000);
    } catch (e) {
      console.warn('[Stockfish In-Browser] Failed to spawn direct worker:', e);
      if (this.variant === 'standard') throw e;
      this.initIframeBridge();
    }
  }

  prepareNewGame() {
    this._needsNewGame = true;
  }

  executeDirectSearch(req) {
    if (!this.worker) return;
    this.isSearching = true;
    this.isStopping = false;
    this.activeRequest = req;
    this.lastInfo = null;
    this.multiPvMap.clear();

    if (this._needsNewGame) {
      this._needsNewGame = false;
      this.worker.postMessage('ucinewgame');
    }

    const targetPv = req.multipv > 1 ? req.multipv : 1;
    if (targetPv !== this._lastMultiPv) {
      this.worker.postMessage(`setoption name MultiPV value ${targetPv}`);
      this._lastMultiPv = targetPv;
    }
    this.worker.postMessage(`position fen ${req.fen}`);
    this.worker.postMessage(`go depth ${req.depth}${req.moveTime ? ` movetime ${req.moveTime}` : ''}`);
  }

  initIframeBridge() {
    if (this.iframe && !document.contains(this.iframe)) {
      this.iframe = null;
    }

    let frame = document.getElementById('maia3-stockfish-frame');
    if (!frame) {
      frame = document.createElement('iframe');
      frame.id = 'maia3-stockfish-frame';
      frame.style.position = 'fixed';
      frame.style.left = '-9999px';
      frame.style.top = '-9999px';
      frame.style.width = '1px';
      frame.style.height = '1px';
      frame.style.opacity = '0.01';
      frame.style.border = 'none';
      frame.style.pointerEvents = 'none';
      frame.setAttribute('credentialless', '');

      const url = (typeof chrome !== 'undefined' && chrome.runtime?.getURL)
        ? chrome.runtime.getURL('engine/stockfish-sandbox.html')
        : (window.location.pathname.includes('/analysis/') ? '../engine/stockfish-sandbox.html?v=20261124-checkup-cards-r2' : 'engine/stockfish-sandbox.html');
      frame.src = url;

      const mountFrame = () => {
        const parent = document.body || document.documentElement;
        if (parent && !parent.contains(frame)) {
          parent.appendChild(frame);
        }
      };
      mountFrame();
      if (!document.body) {
        window.addEventListener('DOMContentLoaded', mountFrame);
      }
    }
    this.iframe = frame;

    // Establish private MessageChannel for strict sandbox boundary
    if (this.port) {
      try { this.port.close(); } catch (e) {}
      this.port = null;
    }
    const channel = new MessageChannel();
    this.port = channel.port1;

    let portConfirmed = false;
    let isTransferring = false;
    let pingInterval = null;
    let ackWatchdog = null;
    let onWindowMsg = null;

    const cleanupHandshake = () => {
      if (pingInterval) {
        clearInterval(pingInterval);
        pingInterval = null;
      }
      if (ackWatchdog) {
        clearTimeout(ackWatchdog);
        ackWatchdog = null;
      }
      if (onWindowMsg) {
        window.removeEventListener('message', onWindowMsg);
        onWindowMsg = null;
      }
    };

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!data) return;

      if (data.type === 'PORT_ACK') {
        portConfirmed = true;
        cleanupHandshake();
        if (data.engineName) this.engineName = data.engineName;
      } else if (data.type === 'STOCKFISH_READY') {
        portConfirmed = true;
        cleanupHandshake();
        if (this._initTimeout) {
          clearTimeout(this._initTimeout);
          this._initTimeout = null;
        }
        this.isReady = true;
        if (data.engineName) this.engineName = data.engineName;
        console.log(`[Stockfish In-Browser] ✅ WebAssembly 引擎已就绪 (${this.engineName})!`);
        if (this.onReadyCallback) this.onReadyCallback(this.engineName);
        if (this._readyResolve) {
          const r = this._readyResolve;
          this._readyResolve = null;
          r(true);
        }
      } else if (data.type === 'STOCKFISH_INFO') {
        this.pendingRequests.get(data.id)?.info?.(data.line);
      } else if (data.type === 'STOCKFISH_RESULT') {
        const req = this.pendingRequests.get(data.id);
        if (req) {
          this.pendingRequests.delete(data.id);
          req.resolve(data);
        }
      } else if (data.type === 'STOCKFISH_ERROR') {
        console.warn('[Stockfish In-Browser] ⚠️ Error:', data.error);
        cleanupHandshake();
        if (this._initTimeout) {
          clearTimeout(this._initTimeout);
          this._initTimeout = null;
        }
        if (!this.isReady && this._readyResolve) {
          if (this.iframe && this.iframe.parentNode) {
            try { this.iframe.parentNode.removeChild(this.iframe); } catch (e) {}
          }
          this.iframe = null;
          this.initPromise = null;
          const r = this._readyResolve;
          this._readyResolve = null;
          r(false);
        }
      }
    };

    const acquireToken = () => {
      return new Promise((resolve) => {
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({ type: 'ACQUIRE_SANDBOX_TOKEN' }, (res) => {
            if (chrome.runtime?.lastError) {
              console.warn('[Stockfish In-Browser] Token acquisition notice:', chrome.runtime.lastError.message);
            }
            resolve(res?.ok ? res.token : 'fallback_session_token');
          });
        } else {
          resolve('standalone_token');
        }
      });
    };

    const sendPort = async () => {
      if (portConfirmed || isTransferring) return;
      isTransferring = true;
      try {
        if (this.iframe && this.iframe.contentWindow) {
          const token = await acquireToken();
          if (portConfirmed) return;
          this.iframe.contentWindow.postMessage({ type: 'INIT_AUTH_PORT', token }, '*', [channel.port2]);

          if (ackWatchdog) clearTimeout(ackWatchdog);
          ackWatchdog = setTimeout(() => {
            if (!portConfirmed && !this.isReady) {
              console.warn('[Stockfish In-Browser] Port ACK timeout, retrying handshake...');
              cleanupHandshake();
              this.initIframeBridge();
            }
          }, 3000);
        }
      } catch (e) {
        console.warn('[Stockfish In-Browser] Failed to post INIT_AUTH_PORT:', e);
        isTransferring = false;
      }
    };

    onWindowMsg = (e) => {
      if (!e.data) return;
      if (e.data.type === 'SANDBOX_READY_FOR_PORT' || e.data.type === 'SANDBOX_PONG') {
        if (pingInterval) {
          clearInterval(pingInterval);
          pingInterval = null;
        }
        sendPort();
      } else if (e.data.type === 'SANDBOX_PORT_REJECTED') {
        console.warn('[Stockfish In-Browser] Sandbox rejected port token, retrying...');
        isTransferring = false;
        sendPort();
      }
    };
    window.addEventListener('message', onWindowMsg);

    const pingSandbox = () => {
      if (portConfirmed) {
        if (pingInterval) {
          clearInterval(pingInterval);
          pingInterval = null;
        }
        return;
      }
      try {
        if (this.iframe && this.iframe.contentWindow) {
          this.iframe.contentWindow.postMessage({ type: 'PING_SANDBOX' }, '*');
        }
      } catch (e) {}
    };

    pingInterval = setInterval(pingSandbox, 80);
    pingSandbox();

    if (this._initTimeout) {
      clearTimeout(this._initTimeout);
      this._initTimeout = null;
    }
    this._initTimeout = setTimeout(() => {
      this._initTimeout = null;
      cleanupHandshake();
      if (!this.isReady) {
        console.warn('[Stockfish In-Browser] ⚠️ 引擎初始化就绪等待超时 (Stockfish init timeout)');
        if (this.iframe && this.iframe.parentNode) {
          try { this.iframe.parentNode.removeChild(this.iframe); } catch (e) {}
        }
        this.iframe = null;
        this.initPromise = null;
        if (this._readyResolve) {
          const r = this._readyResolve;
          this._readyResolve = null;
          r(false);
        }
      }
    }, 15000);
  }

  async evaluate(fen, depth = 8, timeoutMs = 2000, multipv = 1, moveTime = null, onProgress = null) {
    if (!(Number.isSafeInteger(moveTime) && moveTime > 0)) moveTime = null;
    const epoch = this.searchEpoch;
    if (!this.isReady) {
      await this.initialize();
    }
    if (epoch !== this.searchEpoch) return null;

    if (!this.isReady) {
      return null;
    }

    const board = new ChessBoard(fen);
    const legalMoves = board.isValid ? board.getLegalMoves({ includeSan: false }) : [];
    if (board.isValid && !legalMoves.length) {
      const isMate = board.inCheck(board.turn);
      return { available: true, terminal: true, bestMove: null, score: isMate ? 'M0' : '0.00', scoreCp: isMate ? -10000 : 0, isMate, depth: 0, pv: [], lines: [] };
    }
    const reqId = ++this.reqCounter;

    const formatResult = raw => {
      if (!raw?.bestMove) return null;
      const uci = raw.bestMove;
      const fromSq = uci.slice(0, 2), toSq = uci.slice(2, 4);
      const matched = legalMoves.find(move => move.uci === uci);
      const san = matched ? (matched.san || (matched.san = board.moveToSan(matched, legalMoves))) : uci;
      return {
        available: true,
        bestMove: {
          uci, san,
          from: ChessBoard.squareToIndex(fromSq), to: ChessBoard.squareToIndex(toSq),
          fromSq, toSq
        },
        score: raw.scoreText,
        scoreCp: raw.scoreCp,
        isMate: raw.isMate,
        isBound: !!raw.isBound,
        depth: raw.depth,
        pv: raw.pv || [],
        lines: raw.lines || []
      };
    };

    const lineCount = Math.min(multipv, legalMoves.length);
    const latestLines = new Map();
    let publishedDepth = 0;
    const info = onProgress && lineCount ? line => {
      if (!line?.uci || line.multipv < 1 || line.multipv > lineCount || epoch !== this.searchEpoch) return;
      latestLines.set(line.multipv, line);
      if (line.depth <= publishedDepth || latestLines.size < lineCount) return;
      const lines = Array.from(latestLines.values()).sort((a, b) => a.multipv - b.multipv);
      if (!lines.every(candidate => candidate.depth === line.depth && !candidate.isBound)) return;
      const best = lines[0];
      publishedDepth = best.depth;
      onProgress(formatResult({ ...best, bestMove: best.uci, lines: lines.map(candidate => {
        const deltaCp = candidate.scoreCp - best.scoreCp;
        return { ...candidate, deltaCp, deltaText: (deltaCp / 100).toFixed(2) };
      }) }));
    } : null;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingRequests.delete(reqId)) resolve(null);
      }, timeoutMs);

      this.pendingRequests.set(reqId, {
        info,
        resolve: rawResult => { clearTimeout(timer); resolve(formatResult(rawResult)); }
      });

      if (this.worker) {
        const req = { id: reqId, fen, depth, multipv, moveTime };
        if (!this.isSearching && !this.isStopping) {
          this.executeDirectSearch(req);
        } else {
          if (this.queuedRequest) {
            this.pendingRequests.get(this.queuedRequest.id)?.resolve(null);
            this.pendingRequests.delete(this.queuedRequest.id);
          }
          this.queuedRequest = req;
          this.stop({ preserveQueue: true });
        }
      } else if (this.port) {
        this.port.postMessage({
          type: 'EVALUATE',
          id: reqId,
          fen,
          depth,
          multipv,
          moveTime,
          stream: !!info
        });
      } else {
        clearTimeout(timer);
        this.pendingRequests.delete(reqId);
        resolve(null);
      }
    });
  }

  stop({ preserveQueue = false } = {}) {
    if (!preserveQueue) {
      this.searchEpoch++;
      this.queuedRequest = null;
      for (const pending of this.pendingRequests.values()) pending.resolve(null);
      this.pendingRequests.clear();
    }
    if (this.worker) {
      if (this.isSearching && !this.isStopping) {
        this.isStopping = true;
        this.worker.postMessage('stop');
      }
    } else if (this.port) {
      this.port.postMessage({ type: 'STOP' });
    }
  }

  reset() {
    this.lifecycleEpoch++;
    this.searchEpoch++;
    this.downloadController?.abort();
    this._readyResolve?.(false);
    for (const pending of this.pendingRequests.values()) pending.resolve(null);
    this.pendingRequests.clear();
    this.activeRequest = null;
    this.queuedRequest = null;
    this.isSearching = false;
    this.isStopping = false;
    this.multiPvMap.clear();
    this.lastInfo = null;
    if (this.scriptBlobUrl) URL.revokeObjectURL(this.scriptBlobUrl);
    this.scriptBlobUrl = null;
    if (this.wasmBlobUrl) URL.revokeObjectURL(this.wasmBlobUrl);
    this.wasmBlobUrl = null;
    if (this._initTimeout) {
      clearTimeout(this._initTimeout);
      this._initTimeout = null;
    }
    this.isReady = false;
    this.initPromise = null;
    this._readyResolve = null;

    if (this.port) {
      try { this.port.close(); } catch (e) {}
      this.port = null;
    }
    if (this.worker) {
      try { this.worker.terminate(); } catch (e) {}
      this.worker = null;
    }
    if (this.iframe && this.iframe.parentNode) {
      try { this.iframe.parentNode.removeChild(this.iframe); } catch (e) {}
    }
    this.iframe = null;
  }
}

export class StockfishPool {
  constructor({ variant = 'lite', maxWorkers = 6, idleMs = 60000 } = {}) {
    this.variant = variant;
    this.maxWorkers = maxWorkers;
    this.idleMs = idleMs;
    this.helpers = [];
    this._idleTimer = null;
    this._activeLeases = 0;
  }

  _touchIdleTimer() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    if (this._activeLeases > 0) return;
    if (this.idleMs > 0 && this.helpers.length > 0) {
      this._idleTimer = setTimeout(() => {
        this._idleTimer = null;
        if (this._activeLeases > 0 || this.helpers.some(h => h?.isSearching || h?.activeRequest || (h?.queue?.length > 0))) {
          this._touchIdleTimer();
          return;
        }
        this.disposeAll();
      }, this.idleMs);
      if (typeof this._idleTimer.unref === 'function') this._idleTimer.unref();
    }
  }

  async acquire(count, primaryEngine = null) {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    this._activeLeases++;
    const targetTotal = Math.min(this.maxWorkers, Math.max(1, count));
    const neededHelpers = Math.max(0, targetTotal - (primaryEngine ? 1 : 0));
    while (this.helpers.length < neededHelpers) {
      this.helpers.push(new StockfishInBrowser({ variant: this.variant }));
    }
    const selected = this.helpers.slice(0, neededHelpers);
    const all = primaryEngine ? [primaryEngine, ...selected] : selected;
    await Promise.allSettled(all.map(w => (w.isReady ? Promise.resolve(true) : w.initialize())));
    return all.filter(w => w?.isReady);
  }

  release() {
    this._activeLeases = Math.max(0, this._activeLeases - 1);
    if (this._activeLeases === 0) {
      this._touchIdleTimer();
    }
  }

  stopAll() {
    for (const helper of this.helpers) {
      try { helper.stop?.(); } catch {}
    }
    if (this._activeLeases === 0) {
      this._touchIdleTimer();
    }
  }

  disposeAll() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    this._activeLeases = 0;
    for (const helper of this.helpers) {
      try { helper.reset?.(); } catch {}
    }
    this.helpers = [];
  }
}
