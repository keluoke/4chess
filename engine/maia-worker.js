/**
 * maia-worker.js — Dedicated Web Worker for Maia-3 In-Browser Inference
 *
 * Strict serial priority queue:
 *   priority 0: foreground predict (preempts older queued priority-0 requests and
 *               pauses lower-priority batches between chunks)
 *   priority 1: medium-priority batch (e.g. Elo trend)
 *   priority 2: background batch (e.g. full-game intuition review)
 *
 * Every request is guaranteed to settle exactly once with result, cancelled: true, or error.
 */

import { setModelCachePort } from './model-cache-client.js?v=20261124-mobile';
import { ChessBoard } from './chess-core.js';
import { MaiaInBrowserEngine } from './maia-inbrowser.js?v=20261204-perf-r3';

const engine = new MaiaInBrowserEngine();
engine.onBackendChange = (backend) => {
  self.postMessage({ type: 'backend_change', backend });
};

const yieldChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
let yieldWaiters = [];
if (yieldChannel) {
  yieldChannel.port1.onmessage = () => {
    const waiters = yieldWaiters;
    yieldWaiters = [];
    for (const w of waiters) w();
  };
}
function yieldToEventLoop() {
  if (yieldChannel) {
    return new Promise((resolve) => {
      yieldWaiters.push(resolve);
      if (yieldWaiters.length === 1) yieldChannel.port2.postMessage(null);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const taskQueue = [];
const cancelledIds = new Set();
let running = false;
let currentTask = null;
let latestForegroundId = 0;

function enqueueTask(task) {
  let insertAt = taskQueue.length;
  for (let i = 0; i < taskQueue.length; i++) {
    if (taskQueue[i].priority > task.priority) {
      insertAt = i;
      break;
    }
  }
  taskQueue.splice(insertAt, 0, task);
}

function postCancelled(task) {
  cancelledIds.delete(task.id);
  if (task.kind === 'predict') {
    self.postMessage({
      type: 'predict_result',
      id: task.id,
      success: false,
      cancelled: true,
    });
  } else {
    self.postMessage({
      type: 'predictBatch_result',
      id: task.id,
      results: null,
      cancelled: true,
    });
  }
}

function cancelTaskById(targetId) {
  cancelledIds.add(targetId);
  if (currentTask && currentTask.id === targetId) {
    currentTask.cancelled = true;
  }
  for (let i = taskQueue.length - 1; i >= 0; i--) {
    if (taskQueue[i].id === targetId) {
      const [removed] = taskQueue.splice(i, 1);
      postCancelled(removed);
    }
  }
}

function cancelAllForeground() {
  if (currentTask && currentTask.priority === 0) {
    currentTask.cancelled = true;
    cancelledIds.add(currentTask.id);
  }
  for (let i = taskQueue.length - 1; i >= 0; i--) {
    if (taskQueue[i].priority === 0) {
      const [removed] = taskQueue.splice(i, 1);
      postCancelled(removed);
    }
  }
}

function hasHigherPriorityWaiting(priority) {
  return taskQueue.length > 0 && taskQueue[0].priority < priority;
}

async function runPredictTask(task) {
  const { fen, elo, history } = task.data || {};
  const isCancelled = () => task.cancelled || cancelledIds.has(task.id) || (task.priority === 0 && task.id < latestForegroundId);
  if (isCancelled()) {
    postCancelled(task);
    return;
  }
  let chess;
  try {
    chess = new ChessBoard(fen);
  } catch (_) {
    chess = null;
  }
  if (!chess || !chess.isValid) {
    self.postMessage({
      type: 'predict_result',
      id: task.id,
      result: null,
      error: 'Invalid FEN',
    });
    return;
  }

  try {
    const res = await engine.predict(chess, elo, isCancelled, history || null);
    if (!res || isCancelled()) {
      postCancelled(task);
      return;
    }
    const transfers = res.heatmap?.buffer ? [res.heatmap.buffer] : [];
    self.postMessage({
      type: 'predict_result',
      id: task.id,
      result: {
        moves: res.moves,
        heatmap: res.heatmap,
        latencyMs: res.latencyMs,
        backend: engine.backend,
      },
    }, transfers);
  } catch (err) {
    if (isCancelled()) {
      postCancelled(task);
    } else {
      self.postMessage({
        type: 'predict_result',
        id: task.id,
        result: null,
        error: err?.message || String(err),
      });
    }
  }
}

async function runPredictBatchTask(task) {
  const isCancelled = () => task.cancelled || cancelledIds.has(task.id);
  if (isCancelled()) {
    postCancelled(task);
    return;
  }

  if (!task.boardCache) {
    task.boardCache = new Map();
  }

  const dimVit = engine.meta?.dim_vit || 256;
  const chunkSize = engine.backend === 'webgpu'
    ? (task.priority <= 1
      ? (dimVit <= 512 ? 16 : 6)
      : (dimVit <= 256 ? 12 : (dimVit <= 512 ? 9 : 4)))
    : (dimVit <= 256 ? 2 : 1);

  try {
    while (task.cursor < task.items.length) {
      if (isCancelled()) {
        postCancelled(task);
        return;
      }

      if (task.cursor > 0 && hasHigherPriorityWaiting(task.priority)) {
        // Yield back to the queue so foreground requests preempt between chunks
        enqueueTask(task);
        return;
      }

      const end = Math.min(task.cursor + chunkSize, task.items.length);
      const chunkInputs = [];
      const chunkIndices = [];

      for (let i = task.cursor; i < end; i++) {
        const item = task.items[i];
        let chess = task.boardCache.get(item.fen);
        if (chess === undefined) {
          try {
            chess = new ChessBoard(item.fen);
          } catch (_) {
            chess = null;
          }
          task.boardCache.set(item.fen, chess);
        }
        if (!chess || !chess.isValid) {
          self.postMessage({
            type: 'predictBatch_result',
            id: task.id,
            results: null,
            error: 'Invalid FEN',
          });
          return;
        }
        chunkInputs.push({
          chessBoard: chess,
          fen: item.fen,
          targetElo: item.elo,
          history: item.history || null,
        });
        chunkIndices.push(i);
      }

      if (chunkInputs.length > 0) {
        const chunkRes = await engine.predictBatch(chunkInputs, isCancelled, { maxChunk: chunkInputs.length });
        if (!chunkRes || isCancelled()) {
          postCancelled(task);
          return;
        }
        for (let k = 0; k < chunkIndices.length; k++) {
          task.results[chunkIndices[k]] = chunkRes[k] || null;
        }
      }

      task.cursor = end;
      if (task.cursor < task.items.length && engine.backend !== 'webgpu') {
        await yieldToEventLoop();
      }
    }

    if (isCancelled()) {
      postCancelled(task);
      return;
    }

    const transfers = [];
    const payload = task.results.map((r) => {
      if (!r) return null;
      if (r.heatmap?.buffer) transfers.push(r.heatmap.buffer);
      return { moves: r.moves, heatmap: r.heatmap, latencyMs: r.latencyMs };
    });
    self.postMessage({
      type: 'predictBatch_result',
      id: task.id,
      results: payload,
      backend: engine.backend,
    }, transfers);
  } catch (err) {
    if (isCancelled()) {
      postCancelled(task);
    } else {
      self.postMessage({
        type: 'predictBatch_result',
        id: task.id,
        results: null,
        error: err?.message || String(err),
      });
    }
  }
}

async function drainQueue() {
  if (running) return;
  running = true;
  try {
    while (taskQueue.length > 0) {
      const task = taskQueue.shift();
      if (cancelledIds.has(task.id) || (task.kind === 'predict' && task.priority === 0 && task.id < latestForegroundId)) {
        postCancelled(task);
        continue;
      }
      currentTask = task;
      if (task.kind === 'predict') {
        await runPredictTask(task);
      } else {
        await runPredictBatchTask(task);
      }
      currentTask = null;
      cancelledIds.delete(task.id);
    }
  } finally {
    currentTask = null;
    running = false;
  }
}

self.onmessage = async (e) => {
  const { type, id, data } = e.data;

  switch (type) {
    case 'cache-connect':
      setModelCachePort(e.data.port);
      break;

    case 'loadModel': {
      try {
        if (data?.disableWebGpu) {
          engine._useWebGpu = false;
        }
        await engine.loadModel(data?.url, (prog) => {
          self.postMessage({ type: 'progress', data: prog });
        }, data?.expected, { cacheOnly: data?.cacheOnly });
        const { dim_vit, num_heads, num_blocks, total_params } = engine.meta || {};
        self.postMessage({
          type: 'loadModel_result',
          success: true,
          data: { dim_vit, num_heads, num_blocks, total_params, backend: engine.backend },
        });
      } catch (err) {
        self.postMessage({
          type: 'loadModel_result',
          success: false,
          error: err?.message || String(err),
        });
      }
      break;
    }

    case 'reset': {
      cancelAllForeground();
      for (let i = taskQueue.length - 1; i >= 0; i--) {
        const [removed] = taskQueue.splice(i, 1);
        postCancelled(removed);
      }
      if (currentTask) {
        currentTask.cancelled = true;
        cancelledIds.add(currentTask.id);
      }
      engine.reset();
      self.postMessage({ type: 'reset_result', success: true });
      break;
    }

    case 'predict': {
      const priority = typeof data?.priority === 'number' ? data.priority : 0;
      if (priority === 0) {
        latestForegroundId = Math.max(latestForegroundId, id);
        cancelAllForeground();
      }
      enqueueTask({
        id,
        kind: 'predict',
        priority,
        data,
        cancelled: false,
      });
      drainQueue();
      break;
    }

    case 'predictBatch': {
      const items = Array.isArray(data?.items) ? data.items : [];
      if (items.length === 0) {
        self.postMessage({ type: 'predictBatch_result', id, results: [], backend: engine.backend });
        break;
      }
      const priority = typeof data?.priority === 'number' ? data.priority : 2;
      enqueueTask({
        id,
        kind: 'predictBatch',
        priority,
        items,
        results: new Array(items.length),
        cursor: 0,
        boardCache: null,
        cancelled: false,
      });
      drainQueue();
      break;
    }

    case 'abort': {
      const targetId = data?.id ?? id;
      if (targetId != null) {
        cancelTaskById(targetId);
      } else {
        cancelAllForeground();
      }
      break;
    }
  }
};
