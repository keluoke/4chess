/**
 * Maia-3 Dedicated Web Worker
 * Offloads Chessformer neural network inference from the main UI thread.
 * Keeps neural inference off the main UI thread
 * during full-game blunder review and position analysis.
 */

import { setModelCachePort } from './model-cache-client.js?v=20261124-mobile';
import { ChessBoard } from './chess-core.js';
import { MaiaInBrowserEngine } from './maia-inbrowser.js?v=20261127-maia-simd';

const engine = new MaiaInBrowserEngine();
let activeRequestId = 0;

self.onmessage = async (e) => {
  const { type, id, data } = e.data || {};

  switch (type) {
    case 'cache-connect':
      setModelCachePort(e.data.port);
      break;
    case 'loadModel': {
      try {
        await engine.loadModel(data?.url, (prog) => {
          self.postMessage({ type: 'progress', data: prog });
        }, data?.expected, { cacheOnly: data?.cacheOnly });
        const { dim_vit, num_heads, num_blocks, total_params } = engine.meta;
        self.postMessage({ type: 'loadModel_result', success: true, data: { dim_vit, num_heads, num_blocks, total_params, backend: engine.backend } });
      } catch (err) {
        self.postMessage({
          type: 'loadModel_result',
          success: false,
          error: err?.message || String(err)
        });
      }
      break;
    }

    case 'reset': {
      engine.reset();
      self.postMessage({ type: 'reset_result', success: true });
      break;
    }

    case 'predict': {
      activeRequestId = id;
      const { fen, elo, history } = data || {};

      try {
        const chess = new ChessBoard(fen);
        if (!chess.isValid) {
          self.postMessage({
            type: 'predict_result',
            id,
            result: null,
            error: 'Invalid FEN'
          });
          return;
        }

        const abortCheck = () => id !== activeRequestId;
        const res = await engine.predict(chess, elo, abortCheck, history);

        if (id !== activeRequestId) {
          // Newer request superseded this one; discard silently
          return;
        }

        if (res && res.heatmap) {
          // Transfer the Float32Array buffer with zero memory copy
          const heatmap = res.heatmap;
          self.postMessage({
            type: 'predict_result',
            id,
            result: {
              moves: res.moves,
              heatmap,
              latencyMs: res.latencyMs
            }
          }, [heatmap.buffer]);
        } else {
          self.postMessage({
            type: 'predict_result',
            id,
            result: res
          });
        }
      } catch (err) {
        if (id === activeRequestId) {
          self.postMessage({
            type: 'predict_result',
            id,
            result: null,
            error: err?.message || String(err)
          });
        }
      }
      break;
    }

    case 'predictBatch': {
      activeRequestId = id;
      const { items } = data || {};
      try {
        const mapped = (items || []).map(item => ({
          chessBoard: new ChessBoard(item.fen),
          targetElo: item.elo,
          history: item.history
        }));
        if (mapped.some(m => !m.chessBoard.isValid)) {
          self.postMessage({
            type: 'predictBatch_result',
            id,
            results: null,
            error: 'Invalid FEN'
          });
          return;
        }
        const abortCheck = () => id !== activeRequestId;
        const results = await engine.predictBatch(mapped, abortCheck);
        if (id !== activeRequestId) return;
        const transfers = [];
        const payload = (results || []).map(res => {
          if (res?.heatmap?.buffer) transfers.push(res.heatmap.buffer);
          return res ? { moves: res.moves, heatmap: res.heatmap, latencyMs: res.latencyMs } : null;
        });
        self.postMessage({ type: 'predictBatch_result', id, results: payload }, transfers);
      } catch (err) {
        if (id === activeRequestId) {
          self.postMessage({
            type: 'predictBatch_result',
            id,
            results: null,
            error: err?.message || String(err)
          });
        }
      }
      break;
    }

    case 'abort': {
      if (id === activeRequestId) {
        activeRequestId = 0;
      }
      break;
    }

    default:
      console.warn('[Maia Worker] Unrecognized message type:', type);
  }
};
