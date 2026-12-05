/**
 * Maia-3 In-Browser Neural Engine (Scheme 0: Pure Client-Side Zero-Dependency)
 * Executes the authentic Maia-3 Chessformer model directly in JavaScript Float32.
 * 100% offline, zero external server, zero Python, zero configuration.
 */

import { loadModelBytes } from './model-cache-client.js?v=20261124-mobile';
import { ChessBoard } from './chess-core.js';

const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const IS_MAIN_THREAD = typeof window !== 'undefined' && typeof document !== 'undefined';
const PIECE_MAP = { p: 1, n: 2, b: 3, r: 4, q: 5, k: 6 };
const PROMO_MAP = { q: 0, r: 1, b: 2, n: 3 };
const MIRROR_RANK = { '1': '8', '2': '7', '3': '6', '4': '5', '5': '4', '6': '3', '7': '2', '8': '1' };
const MAX_WASM_BATCH = 8;
const MAX_WEBGPU_BATCH = 16;

const SHARED_VOCAB = (() => {
  const moves = [];
  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const sqName = String.fromCharCode(97 + file) + (rank + 1);
      for (let tRank = 0; tRank < 8; tRank++) {
        for (let tFile = 0; tFile < 8; tFile++) {
          moves.push(sqName + String.fromCharCode(97 + tFile) + (tRank + 1));
        }
      }
    }
  }
  for (const fFrom of 'abcdefgh') {
    for (const fTo of 'abcdefgh') {
      for (const p of ['q', 'r', 'b', 'n']) {
        moves.push(`${fFrom}7${fTo}8${p}`);
      }
    }
  }
  const dict = Object.create(null);
  for (let i = 0; i < moves.length; i++) dict[moves[i]] = i;
  return { moves, dict };
})();

let cachedGemmModulePromise = null;

async function loadGemmWasmModule() {
  if (typeof WebAssembly === 'undefined' || !WebAssembly.validate(SIMD_PROBE)) return null;
  if (!cachedGemmModulePromise) {
    cachedGemmModulePromise = (async () => {
      try {
        const wasmUrl = new URL('./maia-gemm.wasm?v=20261204-perf-r3', import.meta.url);
        let bytes;
        if (wasmUrl.protocol === 'file:') {
          const { readFileSync } = await import('node:fs');
          bytes = readFileSync(new URL('./maia-gemm.wasm', import.meta.url));
        } else {
          const res = await fetch(wasmUrl);
          if (!res.ok) return null;
          bytes = await res.arrayBuffer();
        }
        return await WebAssembly.compile(bytes);
      } catch {
        return null;
      }
    })();
  }
  return cachedGemmModulePromise;
}

function decodeFp16Into(u16Arr, out) {
  if (typeof Float16Array !== 'undefined') {
    out.set(new Float16Array(u16Arr.buffer, u16Arr.byteOffset, u16Arr.length));
    return out;
  }
  const len = u16Arr.length;
  for (let i = 0; i < len; i++) {
    const h = u16Arr[i];
    const sign = (h & 0x8000) >> 15;
    const exp = (h & 0x7c00) >> 10;
    const mant = h & 0x03ff;
    if (exp === 0) {
      out[i] = (sign ? -1 : 1) * Math.pow(2, -14) * (mant / 1024);
    } else if (exp === 0x1f) {
      out[i] = mant ? NaN : ((sign ? -1 : 1) * Infinity);
    } else {
      out[i] = (sign ? -1 : 1) * Math.pow(2, exp - 15) * (1 + mant / 1024);
    }
  }
  return out;
}

export class MaiaInBrowserEngine {
  constructor({ useWasm = true, useWebGpu = useWasm } = {}) {
    this.isReady = false;
    this.meta = null;
    this.tensors = {};
    this.allMoves = [];
    this.allMovesDict = {};
    this.initPromise = null;
    this.modelSource = 'unknown';
    this._scratch = null;
    this._scratchInUse = false;
    this._useWasm = useWasm;
    this._useWebGpu = useWebGpu;
    this._wasm = null;
    this._webgpu = null;
    this._loadSpec = null;
    this._fallbackPromise = null;
    this.onBackendChange = null;
    this.backend = 'js';
  }

  reset() {
    this.isReady = false;
    this.initPromise = null;
    this.meta = null;
    this.tensors = {};
    this.modelSource = 'unknown';
    this._scratch = null;
    this._scratchInUse = false;
    this._wasm = null;
    this._webgpu?.destroy?.();
    this._webgpu = null;
    this._loadSpec = null;
    this._fallbackPromise = null;
    this.backend = 'js';
  }

  _acquireScratch({ D, numHeads, inputDim, ffDim, sm2OutDim, sm3OutDim, pDim }) {
    const key = `${D}|${numHeads}|${inputDim}|${ffDim}|${sm2OutDim}|${sm3OutDim}|${pDim}`;
    const create = (pooled) => ({
      key,
      pooled,
      tokens: new Float32Array(64 * inputDim),
      X: new Float32Array(64 * D),
      Q: new Float32Array(64 * D),
      K: new Float32Array(64 * D),
      V: new Float32Array(64 * D),
      y1: pDim ? new Float32Array(64 * pDim) : null,
      xMean: new Float32Array(D),
      sm2Out: new Float32Array(sm2OutDim),
      sm3Out: new Float32Array(sm3OutDim),
      gabBias: new Float32Array(numHeads * 4096),
      saOut: new Float32Array(64 * D),
      scores: new Float32Array(64),
      ffMid: new Float32Array(ffDim),
      sqFrom: new Float32Array(64 * D),
      sqTo: new Float32Array(64 * D),
      scoresBase: new Float32Array(4096),
      promoBiases: new Float32Array(32),
      promoLogits: new Float32Array(256),
      allLogits: new Float32Array(4352),
      squareWeights: new Float32Array(64)
    });
    if (this._scratchInUse) return create(false);
    this._scratchInUse = true;
    if (!this._scratch || this._scratch.key !== key) this._scratch = create(true);
    return this._scratch;
  }

  _releaseScratch(pool) {
    if (pool?.pooled && this._scratch === pool) this._scratchInUse = false;
  }

  async loadModel(urlOrBuffer = 'https://weights.chessdiff.com/maia3_model.bin', onProgress = null, expected = null, options) {
    if (this.isReady) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        this._loadSpec = { urlOrBuffer, expected, options };
        let arrayBuffer;
        if (urlOrBuffer instanceof ArrayBuffer) {
          arrayBuffer = urlOrBuffer;
          this.modelSource = 'memory';
        } else {
          const loaded = await loadModelBytes(urlOrBuffer, onProgress, expected, options);
          arrayBuffer = loaded.buffer;
          this.modelSource = loaded.source;
          this.cachePersisted = loaded.persisted;
        }

        if (!arrayBuffer) {
          throw new Error('No model buffer received');
        }

        const view = new DataView(arrayBuffer);
        const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
        if (magic !== 'M3CF') {
          throw new Error('Invalid Maia-3 binary magic header');
        }

        const metaLen = view.getUint32(4, true);
        const metaBytes = new Uint8Array(arrayBuffer, 8, metaLen);
        const metaStr = new TextDecoder().decode(metaBytes);
        this.meta = JSON.parse(metaStr);
        for (const [key, value] of Object.entries(expected || {})) {
          if (this.meta[key] !== value) throw new Error(`Unexpected Maia model ${key}: ${this.meta[key]}`);
        }

        const payloadOffset = 8 + metaLen;
        const payloadBytes = new Uint8Array(arrayBuffer, payloadOffset);
        const isFp16 = this.meta.dtype === 'float16';
        const tensorEntries = Object.entries(this.meta.tensors || {});
        const hasTransformer = tensorEntries.length > 0 &&
          this.meta.dim_vit > 0 &&
          this.meta.num_heads > 0 &&
          !!this.meta.tensors['transformer.layers.0.linear1.bias'];

        let backendReady = false;
        if (this._useWebGpu && hasTransformer && typeof navigator !== 'undefined' && navigator.gpu) {
          try {
            const { MaiaWebGpuBackend } = await import('./maia-webgpu.js?v=20261204-perf-r3');
            const gpuBackend = await MaiaWebGpuBackend.create(this.meta, payloadBytes, isFp16);
            if (gpuBackend) {
              this._webgpu = gpuBackend;
              this.tensors = gpuBackend.smallTensors;
              this.backend = 'webgpu';
              backendReady = true;
            }
          } catch (err) {
            console.warn('[Maia-3 InBrowser] WebGPU setup failed, falling back to WASM-SIMD:', err);
            this._webgpu?.destroy?.();
            this._webgpu = null;
          }
        }

        if (!backendReady) {
          await this._initCpuBackend(arrayBuffer, payloadBytes, isFp16, tensorEntries, hasTransformer);
        }

        this.initVocab();
        this.isReady = true;
        console.log(`[Maia-3 InBrowser] ✅ 成功就绪! 参数量: ${this.meta.total_params.toLocaleString()} (来源: ${this.modelSource}, 后端: ${this.backend})`);
        return true;
      } catch (err) {
        this.initPromise = null;
        throw err;
      }
    })();

    return this.initPromise;
  }

  async _initCpuBackend(arrayBuffer, payloadBytes, isFp16, tensorEntries, hasTransformer) {
    const wasmModule = this._useWasm && hasTransformer ? await loadGemmWasmModule() : null;
    if (wasmModule) {
      try {
        this._setupWasmBackend(wasmModule, arrayBuffer, payloadBytes, isFp16, tensorEntries);
        this.backend = 'wasm-simd';
        return;
      } catch (err) {
        console.warn('[Maia-3 InBrowser] WASM SIMD setup failed, falling back to JS:', err);
        this._wasm = null;
        this.tensors = {};
      }
    }

    this.backend = 'js';
    this.tensors = {};
    for (const [name, info] of tensorEntries) {
      const totalOffset = payloadBytes.byteOffset + info.offset;
      if (isFp16) {
        const encoded = totalOffset % 2 === 0
          ? new Uint16Array(arrayBuffer, totalOffset, info.numel)
          : new Uint16Array(arrayBuffer.slice(totalOffset, totalOffset + info.numel * 2));
        this.tensors[name] = decodeFp16Into(encoded, new Float32Array(info.numel));
      } else if (totalOffset % 4 === 0) {
        this.tensors[name] = new Float32Array(payloadBytes.buffer, totalOffset, info.numel);
      } else {
        this.tensors[name] = new Float32Array(payloadBytes.buffer.slice(totalOffset, totalOffset + info.numel * 4));
      }
    }
  }

  async _fallbackFromWebGpu() {
    if (this._fallbackPromise) return this._fallbackPromise;
    this._fallbackPromise = (async () => {
      try {
        this._webgpu?.destroy?.();
      } catch {}
      this._webgpu = null;
      this._useWebGpu = false;
      const spec = this._loadSpec;
      if (!spec) throw new Error('WebGPU lost and no model reload source available');

      let arrayBuffer;
      if (spec.urlOrBuffer instanceof ArrayBuffer) {
        arrayBuffer = spec.urlOrBuffer;
      } else {
        const loaded = await loadModelBytes(spec.urlOrBuffer, null, spec.expected, spec.options);
        arrayBuffer = loaded.buffer;
      }
      if (!arrayBuffer) throw new Error('Failed to reload model bytes for WASM fallback');

      const view = new DataView(arrayBuffer);
      const metaLen = view.getUint32(4, true);
      const payloadBytes = new Uint8Array(arrayBuffer, 8 + metaLen);
      const isFp16 = this.meta.dtype === 'float16';
      const tensorEntries = Object.entries(this.meta.tensors || {});
      const hasTransformer = tensorEntries.length > 0 &&
        this.meta.dim_vit > 0 &&
        this.meta.num_heads > 0 &&
        !!this.meta.tensors['transformer.layers.0.linear1.bias'];

      await this._initCpuBackend(arrayBuffer, payloadBytes, isFp16, tensorEntries, hasTransformer);
      console.warn(`[Maia-3 InBrowser] WebGPU lost; switched to ${this.backend}`);
      this.onBackendChange?.(this.backend);
      return this.backend;
    })().finally(() => {
      this._fallbackPromise = null;
    });
    return this._fallbackPromise;
  }

  initVocab() {
    this.allMoves = SHARED_VOCAB.moves;
    this.allMovesDict = SHARED_VOCAB.dict;
  }

  _setupWasmBackend(wasmModule, arrayBuffer, payloadBytes, isFp16, tensorEntries) {
    const D = this.meta.dim_vit;
    const numHeads = this.meta.num_heads;
    const ffDim = this.meta.tensors['transformer.layers.0.linear1.bias'].shape[0];
    const sm1Info = this.meta.tensors['transformer.layers.0.self_attn.sm1.bias'];
    const pDim = sm1Info ? sm1Info.shape[0] : 0;
    const sm2OutDim = this.meta.tensors['transformer.layers.0.self_attn.sm2.bias'].shape[0];
    const sm3OutDim = this.meta.tensors['transformer.layers.0.self_attn.sm3.bias'].shape[0];

    const align16 = n => (n + 15) & ~15;
    let offset = 65536; // Reserve [0, 64KB) for WASM C stack & static data
    const allocAt = (floats) => {
      const pos = offset;
      offset = align16(offset + floats * 4);
      return pos;
    };

    const isPacked2D = (name, info) => {
      if (info.shape.length !== 2) return false;
      if (name === 'elo_embedding_low.weight' || name === 'elo_embedding_high.weight' || name === 'promo_bias_proj.weight') return false;
      if (name === 'token_projection.weight') return false; // handled specially by splitting
      return true;
    };

    const packedOffsets = {};
    const unpackedOffsets = {};
    const unpackedSizes = {};
    let maxNumel = 0;

    for (const [name, info] of tensorEntries) {
      if (info.numel > maxNumel) maxNumel = info.numel;
      if (name === 'token_projection.weight') {
        packedOffsets['tp_board_w'] = allocAt(((D + 7) & ~7) * 96);
        packedOffsets['tp_elo_w'] = allocAt(((D + 7) & ~7) * 256);
      } else if (isPacked2D(name, info)) {
        const [N, K] = info.shape;
        packedOffsets[name] = allocAt(((N + 7) & ~7) * K);
      } else {
        unpackedOffsets[name] = allocAt(info.numel);
        unpackedSizes[name] = info.numel;
      }
    }

    const weightsEnd = align16(offset);
    const loadTempBytes = align16(isFp16 ? maxNumel * 6 : maxNumel * 4);
    const scratchNeeded1 = this._computeWasmScratchLayout(weightsEnd, 1, { D, numHeads, ffDim, pDim, sm2OutDim, sm3OutDim }).end - weightsEnd;
    const initialBytes = weightsEnd + Math.max(loadTempBytes, scratchNeeded1);

    const pages = Math.ceil(initialBytes / 65536);
    const memory = new WebAssembly.Memory({ initial: pages });
    const instance = new WebAssembly.Instance(wasmModule, { env: { memory } });
    const w = instance.exports;
    if (typeof w.pack_b_n8 !== 'function' || typeof w.sgemm_packed !== 'function' || typeof w.policy_legal_logits !== 'function') {
      throw new Error('Incompatible maia-gemm.wasm exports');
    }

    const tempF32Off = weightsEnd;
    const tempU16Off = align16(weightsEnd + maxNumel * 4);

    const loadToF32 = (info, dstByteOff) => {
      const totalOffset = payloadBytes.byteOffset + info.offset;
      if (isFp16) {
        const u16View = new Uint16Array(memory.buffer, tempU16Off, info.numel);
        if (totalOffset % 2 === 0) {
          u16View.set(new Uint16Array(arrayBuffer, totalOffset, info.numel));
        } else {
          u16View.set(new Uint16Array(arrayBuffer.slice(totalOffset, totalOffset + info.numel * 2)));
        }
        w.fp16_to_f32(dstByteOff, tempU16Off, info.numel);
      } else {
        const f32View = new Float32Array(memory.buffer, dstByteOff, info.numel);
        if (totalOffset % 4 === 0) {
          f32View.set(new Float32Array(payloadBytes.buffer, totalOffset, info.numel));
        } else {
          f32View.set(new Float32Array(payloadBytes.buffer.slice(totalOffset, totalOffset + info.numel * 4)));
        }
      }
    };

    for (const [name, info] of tensorEntries) {
      if (name === 'token_projection.weight') {
        loadToF32(info, tempF32Off);
        const src = new Float32Array(memory.buffer, tempF32Off, info.numel);
        const boardUnpacked = new Float32Array(D * 96);
        const eloUnpacked = new Float32Array(D * 256);
        for (let d = 0; d < D; d++) {
          const rowOff = d * 352;
          boardUnpacked.set(src.subarray(rowOff, rowOff + 96), d * 96);
          eloUnpacked.set(src.subarray(rowOff + 96, rowOff + 352), d * 256);
        }
        const tempSub = new Float32Array(memory.buffer, tempF32Off, D * 256);
        tempSub.subarray(0, D * 96).set(boardUnpacked);
        w.pack_b_n8(packedOffsets['tp_board_w'], tempF32Off, D, 96);
        tempSub.set(eloUnpacked);
        w.pack_b_n8(packedOffsets['tp_elo_w'], tempF32Off, D, 256);
      } else if (packedOffsets[name] !== undefined) {
        loadToF32(info, tempF32Off);
        const [N, K] = info.shape;
        w.pack_b_n8(packedOffsets[name], tempF32Off, N, K);
      } else {
        loadToF32(info, unpackedOffsets[name]);
      }
    }

    this._wasm = {
      memory,
      exports: w,
      dims: { D, numHeads, ffDim, pDim, sm2OutDim, sm3OutDim },
      weightsEnd,
      packedOffsets,
      unpackedOffsets,
      unpackedSizes,
      batchCapacity: 0,
      scratchOffsets: null,
      scratchViews: null
    };
    this._ensureWasmBatchScratch(1);
  }

  _computeWasmScratchLayout(baseOffset, batchCap, { D, numHeads, ffDim, pDim, sm2OutDim, sm3OutDim }, legalCap = Math.max(256, batchCap * 128)) {
    const align16 = n => (n + 15) & ~15;
    let offset = align16(baseOffset);
    const alloc = floats => {
      const pos = offset;
      offset = align16(offset + floats * 4);
      return pos;
    };
    const offsets = {
      boardTokens: alloc(batchCap * 64 * 96),
      eloVecs: alloc(batchCap * 256),
      eloBias: alloc(batchCap * D),
      X: alloc(batchCap * 64 * D),
      Q: alloc(batchCap * 64 * D),
      K: alloc(batchCap * 64 * D),
      V: alloc(batchCap * 64 * D),
      saOut: alloc(batchCap * 64 * D),
      sqFrom: alloc(batchCap * 64 * D),
      sqTo: alloc(batchCap * 64 * D),
      y1: pDim ? alloc(batchCap * 64 * pDim) : 0,
      xMean: alloc(batchCap * D),
      sm2Out: alloc(batchCap * sm2OutDim),
      sm3Out: alloc(batchCap * sm3OutDim),
      gabBias: alloc(batchCap * numHeads * 4096),
      attnScores: alloc(4096),
      ffMid: alloc(batchCap * 64 * ffDim),
      legalSpecs: alloc(legalCap * 4),
      legalLogits: alloc(legalCap)
    };
    return { offsets, end: offset, legalCap };
  }

  _ensureWasmBatchScratch(neededBatch, neededLegals = 256) {
    const wasm = this._wasm;
    if (!wasm) return;
    if (neededBatch <= wasm.batchCapacity && neededLegals <= (wasm.legalCapacity || 0) && wasm.scratchViews) return;
    const batchCap = Math.max(neededBatch, wasm.batchCapacity || 1);
    const legalCap = Math.max(neededLegals, wasm.legalCapacity || 256, batchCap * 128);
    const layout = this._computeWasmScratchLayout(wasm.weightsEnd, batchCap, wasm.dims, legalCap);
    const currentBytes = wasm.memory.buffer.byteLength;
    if (layout.end > currentBytes) {
      const extraPages = Math.ceil((layout.end - currentBytes) / 65536);
      wasm.memory.grow(extraPages);
    }
    const buf = wasm.memory.buffer;
    const { D, numHeads, ffDim, pDim, sm2OutDim, sm3OutDim } = wasm.dims;
    const o = layout.offsets;
    wasm.batchCapacity = batchCap;
    wasm.legalCapacity = legalCap;
    wasm.scratchOffsets = o;
    wasm.scratchViews = {
      boardTokens: new Float32Array(buf, o.boardTokens, batchCap * 64 * 96),
      eloVecs: new Float32Array(buf, o.eloVecs, batchCap * 256),
      eloBias: new Float32Array(buf, o.eloBias, batchCap * D),
      X: new Float32Array(buf, o.X, batchCap * 64 * D),
      Q: new Float32Array(buf, o.Q, batchCap * 64 * D),
      K: new Float32Array(buf, o.K, batchCap * 64 * D),
      V: new Float32Array(buf, o.V, batchCap * 64 * D),
      saOut: new Float32Array(buf, o.saOut, batchCap * 64 * D),
      sqFrom: new Float32Array(buf, o.sqFrom, batchCap * 64 * D),
      sqTo: new Float32Array(buf, o.sqTo, batchCap * 64 * D),
      y1: pDim ? new Float32Array(buf, o.y1, batchCap * 64 * pDim) : null,
      xMean: new Float32Array(buf, o.xMean, batchCap * D),
      sm2Out: new Float32Array(buf, o.sm2Out, batchCap * sm2OutDim),
      sm3Out: new Float32Array(buf, o.sm3Out, batchCap * sm3OutDim),
      gabBias: new Float32Array(buf, o.gabBias, batchCap * numHeads * 4096),
      attnScores: new Float32Array(buf, o.attnScores, 4096),
      ffMid: new Float32Array(buf, o.ffMid, batchCap * 64 * ffDim),
      legalSpecs: new Int32Array(buf, o.legalSpecs, legalCap * 4),
      legalLogits: new Float32Array(buf, o.legalLogits, legalCap)
    };
    this.tensors = {};
    for (const [name, off] of Object.entries(wasm.unpackedOffsets)) {
      this.tensors[name] = new Float32Array(buf, off, wasm.unpackedSizes[name]);
    }
  }

  interpolateElo(elo) {
    const upper = 5000.0;
    const clamped = Math.max(0.0, Math.min(upper, elo));
    const wLow = clamped / upper;
    const wHigh = 1.0 - wLow;

    const low = this.tensors['elo_embedding_low.weight'];
    const high = this.tensors['elo_embedding_high.weight'];
    const D = 128;
    const out = new Float32Array(D);
    for (let i = 0; i < D; i++) {
      out[i] = wLow * low[i] + wHigh * high[i];
    }
    return out;
  }

  mirrorSquare(sq) {
    return sq[0] + MIRROR_RANK[sq[1]];
  }

  mirrorMove(uci) {
    const from = uci[0] + MIRROR_RANK[uci[1]];
    const to = uci[2] + MIRROR_RANK[uci[3]];
    return uci.length > 4 ? from + to + uci.slice(4) : from + to;
  }

  /**
   * Tokenizes a board into 64x12 Float32Array (mirrored if Black to move)
   * Piece map: P:1, N:2, B:3, R:4, Q:5, K:6, Black pieces +6
   */
  static tokenizeBoard(chessBoard, out = null, outOffset = 0) {
    const isBlack = chessBoard.turn === 'b';
    const boardTokens = out || new Float32Array(64 * 12);
    if (out) boardTokens.fill(0, outOffset, outOffset + 64 * 12);
    const board = chessBoard.board;

    for (let r = 0; r < 8; r++) {
      const actualRankOffset = (isBlack ? (7 - r) : r) << 3;
      const normRankOffset = r << 3;
      for (let f = 0; f < 8; f++) {
        const piece = board[actualRankOffset + f];
        if (piece) {
          let mapped = PIECE_MAP[piece.type];
          if (isBlack ? piece.color === 'w' : piece.color === 'b') mapped += 6;
          boardTokens[outOffset + (normRankOffset + f) * 12 + (mapped - 1)] = 1.0;
        }
      }
    }
    return boardTokens;
  }

  _prepareItemInput(chessBoard, targetElo, history, boardTokensOut, boardTokensOffset, eloOut, eloOffset, tokenizedCache = null, boardFen = null) {
    const getTokenized = (b, fenKey = null) => {
      if (tokenizedCache && fenKey) {
        let t = tokenizedCache.get(fenKey);
        if (!t) {
          t = MaiaInBrowserEngine.tokenizeBoard(b);
          tokenizedCache.set(fenKey, t);
        }
        return t;
      }
      return MaiaInBrowserEngine.tokenizeBoard(b);
    };

    const currentFenKey = boardFen || (typeof chessBoard.getFen === 'function' ? chessBoard.getFen() : null);
    const currentTokens = getTokenized(chessBoard, currentFenKey);
    const planes = [];

    if (history && Array.isArray(history) && history.length > 0) {
      const historyTokenized = [];
      for (const item of history) {
        if (item instanceof ChessBoard) {
          historyTokenized.push(getTokenized(item, typeof item.getFen === 'function' ? item.getFen() : null));
        } else if (typeof item === 'string') {
          let t = tokenizedCache?.get(item);
          if (!t) {
            const b = new ChessBoard(item);
            if (b.isValid) {
              t = MaiaInBrowserEngine.tokenizeBoard(b);
              tokenizedCache?.set(item, t);
            }
          }
          if (t) historyTokenized.push(t);
        } else if (item && item.fen) {
          let t = tokenizedCache?.get(item.fen);
          if (!t) {
            const b = new ChessBoard(item.fen);
            if (b.isValid) {
              t = MaiaInBrowserEngine.tokenizeBoard(b);
              tokenizedCache?.set(item.fen, t);
            }
          }
          if (t) historyTokenized.push(t);
        }
      }
      historyTokenized.push(currentTokens);

      const recent = historyTokenized.slice(-8);
      const padCount = 8 - recent.length;
      for (let i = 0; i < padCount; i++) planes.push(recent[0]);
      for (let i = 0; i < recent.length; i++) planes.push(recent[i]);
    } else {
      for (let h = 0; h < 8; h++) planes.push(currentTokens);
    }

    for (let sq = 0; sq < 64; sq++) {
      const sqOffset = boardTokensOffset + sq * 96;
      const planeSqOffset = sq * 12;
      for (let h = 0; h < 8; h++) {
        const planeTokens = planes[h];
        const targetOffset = sqOffset + h * 12;
        for (let p = 0; p < 12; p++) {
          boardTokensOut[targetOffset + p] = planeTokens[planeSqOffset + p];
        }
      }
    }

    const eloEmb = this.interpolateElo(targetElo);
    eloOut.set(eloEmb, eloOffset);
    eloOut.set(eloEmb, eloOffset + 128);
  }

  _packLegalSpecs(legalMovesList, startIdx, chunkLen, items, activeIndices) {
    let totalLegal = 0;
    for (let k = 0; k < chunkLen; k++) {
      totalLegal += legalMovesList[startIdx + k].length;
    }
    const specs = new Uint32Array(totalLegal * 4);
    const intSpecs = new Int32Array(specs.buffer);
    let ptr = 0;
    for (let k = 0; k < chunkLen; k++) {
      const moves = legalMovesList[startIdx + k];
      const isBlack = items[activeIndices[startIdx + k]].chessBoard.turn === 'b';
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        const fromSq = isBlack ? (m.from ^ 56) : m.from;
        const toSq = isBlack ? (m.to ^ 56) : m.to;
        const promo = m.promo ? PROMO_MAP[m.promo] : -1;
        specs[ptr] = k;
        specs[ptr + 1] = fromSq;
        specs[ptr + 2] = toSq;
        intSpecs[ptr + 3] = promo;
        ptr += 4;
      }
    }
    return { specs, intSpecs, totalLegal };
  }

  _postProcessLegalLogits(legalLogits, logitsOffset, legalMoves, tStart) {
    const validCount = legalMoves.length;
    let maxL = -Infinity;
    for (let i = 0; i < validCount; i++) {
      const l = legalLogits[logitsOffset + i];
      if (l > maxL) maxL = l;
    }

    const exps = new Float32Array(validCount);
    let sumL = 0;
    for (let i = 0; i < validCount; i++) {
      const e = Math.exp(legalLogits[logitsOffset + i] - maxL);
      exps[i] = e;
      sumL += e;
    }
    const invSum = sumL > 0 ? 1.0 / sumL : 0;

    const scored = new Array(validCount);
    const squareWeights = this._squareWeights ||= new Float32Array(64);
    squareWeights.fill(0);

    for (let i = 0; i < validCount; i++) {
      const m = legalMoves[i];
      const p = exps[i] * invSum;
      scored[i] = {
        ...m,
        prob: Math.round(p * 10000) / 100,
        rawProb: p
      };
      squareWeights[m.to] += p;
    }

    scored.sort((a, b) => b.prob - a.prob);

    let maxW = 0.0001;
    for (let i = 0; i < 64; i++) {
      if (squareWeights[i] > maxW) maxW = squareWeights[i];
    }
    const heatmap = new Float32Array(64);
    const invMaxW = 1.0 / maxW;
    for (let i = 0; i < 64; i++) {
      heatmap[i] = Math.round(squareWeights[i] * invMaxW * 1000) / 1000;
    }

    return {
      moves: scored,
      heatmap,
      latencyMs: Math.round(performance.now() - tStart)
    };
  }

  _postProcessLogits(allLogits, logitsOffset, chessBoard, legalMoves, tStart) {
    const isBlack = chessBoard.turn === 'b';
    const nLegal = legalMoves.length;
    const validLegalMoves = [];
    const validLogits = new Float32Array(nLegal);
    let validCount = 0;
    let maxL = -Infinity;

    for (let i = 0; i < nLegal; i++) {
      const m = legalMoves[i];
      const key = isBlack ? this.mirrorMove(m.uci) : m.uci;
      const idx = this.allMovesDict[key];
      if (idx !== undefined) {
        const l = allLogits[logitsOffset + idx];
        validLogits[validCount] = l;
        if (l > maxL) maxL = l;
        validLegalMoves.push(m);
        validCount++;
      }
    }

    let sumL = 0;
    for (let i = 0; i < validCount; i++) {
      const e = Math.exp(validLogits[i] - maxL);
      validLogits[i] = e;
      sumL += e;
    }
    const invSum = sumL > 0 ? 1.0 / sumL : 0;

    const scored = new Array(validCount);
    const squareWeights = this._squareWeights ||= new Float32Array(64);
    squareWeights.fill(0);

    for (let i = 0; i < validCount; i++) {
      const m = validLegalMoves[i];
      const p = validLogits[i] * invSum;
      scored[i] = {
        ...m,
        prob: Math.round(p * 10000) / 100,
        rawProb: p
      };
      squareWeights[m.to] += p;
    }

    scored.sort((a, b) => b.prob - a.prob);

    let maxW = 0.0001;
    for (let i = 0; i < 64; i++) {
      if (squareWeights[i] > maxW) maxW = squareWeights[i];
    }
    const heatmap = new Float32Array(64);
    const invMaxW = 1.0 / maxW;
    for (let i = 0; i < 64; i++) {
      heatmap[i] = Math.round(squareWeights[i] * invMaxW * 1000) / 1000;
    }

    return {
      moves: scored,
      heatmap,
      latencyMs: Math.round(performance.now() - tStart)
    };
  }

  _forwardWasmBatch(boardTokens, eloVecs, batchSize, sameBoard = false, intLegalSpecs = null, totalLegal = 0) {
    this._ensureWasmBatchScratch(batchSize, Math.max(1, totalLegal));
    const wasm = this._wasm;
    const w = wasm.exports;
    const po = wasm.packedOffsets;
    const uo = wasm.unpackedOffsets;
    const so = wasm.scratchOffsets;
    const sv = wasm.scratchViews;
    const { D, numHeads, ffDim, pDim, sm2OutDim, sm3OutDim } = wasm.dims;
    const numBlocks = this.meta.num_blocks;
    const headDim = D / numHeads;
    const scale = 1.0 / Math.sqrt(headDim);

    sv.boardTokens.set(boardTokens.subarray(0, (sameBoard ? 1 : batchSize) * 64 * 96), 0);
    sv.eloVecs.set(eloVecs.subarray(0, batchSize * 256), 0);
    if (intLegalSpecs && totalLegal > 0) {
      sv.legalSpecs.set(intLegalSpecs.subarray(0, totalLegal * 4), 0);
    }

    w.sgemm_packed(so.eloBias, so.eloVecs, po['tp_elo_w'], uo['token_projection.bias'], batchSize, D, 256, 2);
    if (sameBoard && batchSize > 1) {
      w.sgemm_packed(so.X, so.boardTokens, po['tp_board_w'], 0, 64, D, 96, 0);
      const itemLen = 64 * D;
      const first = sv.X.subarray(0, itemLen);
      for (let b = 1; b < batchSize; b++) {
        sv.X.set(first, b * itemLen);
      }
    } else {
      w.sgemm_packed(so.X, so.boardTokens, po['tp_board_w'], 0, batchSize * 64, D, 96, 0);
    }
    w.add_row_bias_batch(so.X, so.eloBias, batchSize, 64, D);

    const gabSharedOff = po['gab_shared_weight'] || 0;
    const gabSharedLen = this.meta.tensors['gab_shared_weight']?.numel || 0;
    const qkvStride = ((D + 7) & ~7) * D * 4;
    const rowsTotal = batchSize * 64;

    for (let b = 0; b < numBlocks; b++) {
      const pfx = `transformer.layers.${b}`;
      const inProjOff = po[`${pfx}.self_attn.mha.in_proj_weight`];

      w.sgemm_packed(so.Q, so.X, inProjOff, 0, rowsTotal, D, D, 0);
      w.sgemm_packed(so.K, so.X, inProjOff + qkvStride, 0, rowsTotal, D, D, 0);
      w.sgemm_packed(so.V, so.X, inProjOff + 2 * qkvStride, 0, rowsTotal, D, D, 0);

      const sm1W = po[`${pfx}.self_attn.sm1.weight`];
      const sm1B = uo[`${pfx}.self_attn.sm1.bias`];
      let sm2InOff, sm2InDim;
      if (sm1W && sm1B) {
        w.sgemm_packed(so.y1, so.X, sm1W, sm1B, rowsTotal, pDim, D, 2);
        sm2InOff = so.y1;
        sm2InDim = 64 * pDim;
      } else {
        w.mean_pool_batch(so.xMean, so.X, batchSize, D);
        sm2InOff = so.xMean;
        sm2InDim = D;
      }

      w.sgemm_packed(so.sm2Out, sm2InOff, po[`${pfx}.self_attn.sm2.weight`], uo[`${pfx}.self_attn.sm2.bias`], batchSize, sm2OutDim, sm2InDim, 6);
      w.layernorm_rows(so.sm2Out, uo[`${pfx}.self_attn.ln1.weight`], uo[`${pfx}.self_attn.ln1.bias`], batchSize, sm2OutDim);

      w.sgemm_packed(so.sm3Out, so.sm2Out, po[`${pfx}.self_attn.sm3.weight`], uo[`${pfx}.self_attn.sm3.bias`], batchSize, sm3OutDim, sm2OutDim, 6);
      w.layernorm_rows(so.sm3Out, uo[`${pfx}.self_attn.ln2.weight`], uo[`${pfx}.self_attn.ln2.bias`], batchSize, sm3OutDim);

      const gabName = `${pfx}.self_attn.gab_weight`;
      const gabLayerOff = po[gabName] || gabSharedOff;
      const gabLayerLen = this.meta.tensors[gabName]?.numel || gabSharedLen;
      const genSize = gabLayerLen / 4096;
      w.sgemm_packed(so.gabBias, so.sm3Out, gabLayerOff, 0, batchSize * numHeads, 4096, genSize, 0);

      w.mha_batch_fused(so.saOut, so.attnScores, so.Q, so.K, so.V, so.gabBias, batchSize, numHeads, D, headDim, scale);

      w.sgemm_packed(so.X, so.saOut, po[`${pfx}.self_attn.mha.out_proj.weight`], 0, rowsTotal, D, D, 1);
      w.rmsnorm_rows(so.X, uo[`${pfx}.norm1.weight`], rowsTotal, D);

      w.sgemm_packed(so.ffMid, so.X, po[`${pfx}.linear1.weight`], uo[`${pfx}.linear1.bias`], rowsTotal, ffDim, D, 6);
      w.sgemm_packed(so.X, so.ffMid, po[`${pfx}.linear2.weight`], uo[`${pfx}.linear2.bias`], rowsTotal, D, ffDim, 3);
      w.rmsnorm_rows(so.X, uo[`${pfx}.norm2.weight`], rowsTotal, D);
    }

    w.layernorm_rows(so.X, uo['transformer.norm.weight'], uo['transformer.norm.bias'], rowsTotal, D);

    w.sgemm_packed(so.sqFrom, so.X, po['proj_sq_from.weight'], 0, rowsTotal, D, D, 0);
    w.sgemm_packed(so.sqTo, so.X, po['proj_sq_to.weight'], 0, rowsTotal, D, D, 0);

    const invSqrtD = 1.0 / Math.sqrt(D);
    const sqrtD = Math.sqrt(D);
    w.policy_legal_logits(so.legalLogits, so.legalSpecs, totalLegal, so.sqFrom, so.sqTo, uo['promo_bias_proj.weight'], D, invSqrtD, sqrtD);
    return sv.legalLogits.subarray(0, totalLegal);
  }

  async _ensureBackendReady(abortCheck = null) {
    if (this._webgpu?.lost) {
      await this._fallbackFromWebGpu();
      if (abortCheck?.()) return false;
    }
    return true;
  }

  async predictBatch(items, abortCheck = null, { maxChunk = null, onChunkDone = null } = {}) {
    if (abortCheck?.()) return null;
    if (!this.isReady) {
      throw new Error('Maia-3 In-Browser model is not loaded');
    }
    if (!items || items.length === 0) return [];

    const tStart = performance.now();
    const results = new Array(items.length);
    const activeIndices = [];
    const activeLegals = [];
    const activeBoardKeys = [];
    const activeFens = [];
    const legalsByBoard = new Map();

    for (let i = 0; i < items.length; i++) {
      const { chessBoard, history = null } = items[i];
      const fen = chessBoard.getFen();
      let legalMoves = legalsByBoard.get(fen);
      if (!legalMoves) {
        legalMoves = chessBoard.getLegalMoves();
        legalsByBoard.set(fen, legalMoves);
      }
      if (legalMoves.length === 0) {
        results[i] = { moves: [], heatmap: new Float32Array(64), latencyMs: 0 };
      } else {
        activeIndices.push(i);
        activeLegals.push(legalMoves);
        activeFens.push(fen);
        let histKey = '';
        if (Array.isArray(history) && history.length) {
          const parts = new Array(history.length);
          for (let j = 0; j < history.length; j++) {
            const h = history[j];
            if (h instanceof ChessBoard) parts[j] = h.getFen();
            else if (typeof h === 'string') parts[j] = h;
            else if (h && typeof h.fen === 'string') parts[j] = h.fen;
            else if (h && typeof h.getFen === 'function') parts[j] = h.getFen();
            else parts[j] = `__obj_${i}_${j}`;
          }
          histKey = parts.join(';');
        }
        activeBoardKeys.push(`${fen}|${histKey}`);
      }
    }

    if (activeIndices.length === 0) return results;

    if (!(await this._ensureBackendReady(abortCheck))) return null;

    let useGpu = !!this._webgpu && !this._webgpu.lost;
    let useWasm = !useGpu && !!this._wasm;
    if (!useGpu && !useWasm) {
      for (let k = 0; k < activeIndices.length; k++) {
        if (abortCheck?.()) return null;
        const idx = activeIndices[k];
        const { chessBoard, targetElo = 1900, history = null } = items[idx];
        results[idx] = await this._predictJs(chessBoard, targetElo, abortCheck, history, activeLegals[k]);
        if (!results[idx]) return null;
      }
      return results;
    }

    const tokenizedCache = new Map();
    const effectiveChunk = maxChunk || (useGpu ? MAX_WEBGPU_BATCH : MAX_WASM_BATCH);

    for (let start = 0; start < activeIndices.length; start += effectiveChunk) {
      if (abortCheck?.()) return null;
      const chunkLen = Math.min(effectiveChunk, activeIndices.length - start);
      const boardTokens = new Float32Array(chunkLen * 64 * 96);
      const eloVecs = new Float32Array(chunkLen * 256);

      let sameBoard = chunkLen > 1;
      const firstKey = activeBoardKeys[start];
      for (let k = 0; k < chunkLen; k++) {
        if (k > 0 && activeBoardKeys[start + k] !== firstKey) {
          sameBoard = false;
        }
        const item = items[activeIndices[start + k]];
        this._prepareItemInput(
          item.chessBoard,
          item.targetElo ?? 1900,
          item.history ?? null,
          boardTokens,
          k * 64 * 96,
          eloVecs,
          k * 256,
          tokenizedCache,
          activeFens[start + k]
        );
      }

      const { specs, intSpecs, totalLegal } = this._packLegalSpecs(activeLegals, start, chunkLen, items, activeIndices);

      let legalLogits;
      if (useGpu) {
        try {
          legalLogits = await this._webgpu.forwardBatch(boardTokens, eloVecs, chunkLen, sameBoard, specs, totalLegal);
        } catch (err) {
          console.warn('[Maia-3 InBrowser] WebGPU forward failed, recovering to CPU backend:', err);
          await this._fallbackFromWebGpu();
          if (abortCheck?.()) return null;
          useGpu = false;
          useWasm = !!this._wasm;
          if (useWasm) {
            legalLogits = this._forwardWasmBatch(boardTokens, eloVecs, chunkLen, sameBoard, intSpecs, totalLegal);
          } else {
            for (let k = 0; k < chunkLen; k++) {
              const idx = activeIndices[start + k];
              const item = items[idx];
              results[idx] = await this._predictJs(item.chessBoard, item.targetElo ?? 1900, abortCheck, item.history ?? null, activeLegals[start + k]);
              if (!results[idx]) return null;
            }
            if (onChunkDone) await onChunkDone(start + chunkLen);
            continue;
          }
        }
      } else {
        legalLogits = this._forwardWasmBatch(boardTokens, eloVecs, chunkLen, sameBoard, intSpecs, totalLegal);
      }

      if (abortCheck?.()) return null;
      let lOff = 0;
      for (let k = 0; k < chunkLen; k++) {
        const idx = activeIndices[start + k];
        const legals = activeLegals[start + k];
        results[idx] = this._postProcessLegalLogits(legalLogits, lOff, legals, tStart);
        lOff += legals.length;
      }

      if (onChunkDone) await onChunkDone(start + chunkLen);
    }

    return results;
  }

  /**
   * Forward pass: computes move distribution and attention heatmap
   * Supports both FEN-only mode (current board repeated 8 times) and
   * real move history (up to 8 half-moves reconstructed from chronological sequence).
   */
  async predict(chessBoard, targetElo = 1900, abortCheck = null, history = null) {
    if (abortCheck?.()) return null;
    if (!this.isReady) {
      throw new Error('Maia-3 In-Browser model is not loaded');
    }

    if (!(await this._ensureBackendReady(abortCheck))) return null;

    if (this._webgpu || this._wasm) {
      const res = await this.predictBatch([{ chessBoard, targetElo, history }], abortCheck);
      return res ? res[0] : null;
    }

    return this._predictJs(chessBoard, targetElo, abortCheck, history);
  }

  async _predictJs(chessBoard, targetElo = 1900, abortCheck = null, history = null, precomputedLegals = null) {
    if (abortCheck?.()) return null;
    const tStart = performance.now();
    const D = this.meta.dim_vit;
    const numHeads = this.meta.num_heads;
    const headDim = D / numHeads;
    const numBlocks = this.meta.num_blocks;

    const legalMoves = precomputedLegals || chessBoard.getLegalMoves();
    if (legalMoves.length === 0) {
      return {
        moves: [],
        heatmap: new Float32Array(64),
        latencyMs: 0
      };
    }

    const selfEloEmb = this.interpolateElo(targetElo);
    const oppoEloEmb = this.interpolateElo(targetElo);
    const currentTokens = MaiaInBrowserEngine.tokenizeBoard(chessBoard);
    const planes = [];

    if (history && Array.isArray(history) && history.length > 0) {
      const historyBoards = [];
      for (const item of history) {
        if (item instanceof ChessBoard) {
          historyBoards.push(item);
        } else if (typeof item === 'string') {
          const b = new ChessBoard(item);
          if (b.isValid) historyBoards.push(b);
        } else if (item && item.fen) {
          const b = new ChessBoard(item.fen);
          if (b.isValid) historyBoards.push(b);
        }
      }
      historyBoards.push(chessBoard);

      const recent = historyBoards.slice(-8);
      const tokenized = recent.map(b => (b === chessBoard ? currentTokens : MaiaInBrowserEngine.tokenizeBoard(b)));
      const padCount = 8 - tokenized.length;
      for (let i = 0; i < padCount; i++) planes.push(tokenized[0]);
      for (const t of tokenized) planes.push(t);
    } else {
      for (let h = 0; h < 8; h++) planes.push(currentTokens);
    }

    const inputDim = 12 * 8 + 256;
    const sm1B0 = this.tensors['transformer.layers.0.self_attn.sm1.bias'];
    const ffDim = this.tensors['transformer.layers.0.linear1.bias'].length;
    const sm2OutDim = this.tensors['transformer.layers.0.self_attn.sm2.bias'].length;
    const sm3OutDim = this.tensors['transformer.layers.0.self_attn.sm3.bias'].length;
    const pool = this._acquireScratch({
      D,
      numHeads,
      inputDim,
      ffDim,
      sm2OutDim,
      sm3OutDim,
      pDim: sm1B0 ? sm1B0.length : 0
    });
    const {
      tokens, X, Q, K, V, y1, xMean, sm2Out, sm3Out, gabBias, saOut, scores, ffMid,
      sqFrom, sqTo, scoresBase, promoBiases, promoLogits, allLogits
    } = pool;

    try {
      for (let sq = 0; sq < 64; sq++) {
        const sqOffset = sq * inputDim;
        for (let h = 0; h < 8; h++) {
          const planeTokens = planes[h];
          const planeSqOffset = sq * 12;
          const targetOffset = sqOffset + h * 12;
          for (let p = 0; p < 12; p++) {
            tokens[targetOffset + p] = planeTokens[planeSqOffset + p];
          }
        }
        tokens.set(selfEloEmb, sqOffset + 96);
        tokens.set(oppoEloEmb, sqOffset + 224);
      }

      const tpW = this.tensors['token_projection.weight'];
      const tpB = this.tensors['token_projection.bias'];

      for (let i = 0; i < 64; i++) {
        for (let d = 0; d < D; d++) {
          let sum = tpB[d];
          const wOffset = d * inputDim;
          const tOffset = i * inputDim;
          for (let k = 0; k < inputDim; k++) {
            sum += tpW[wOffset + k] * tokens[tOffset + k];
          }
          X[i * D + d] = sum;
        }
      }

      const gabSharedWeight = this.tensors['gab_shared_weight'];

      for (let b = 0; b < numBlocks; b++) {
        if (IS_MAIN_THREAD && b > 0 && b % 2 === 0) {
          await new Promise(r => setTimeout(r, 0));
        }
        if (abortCheck?.()) return null;
        const pfx = `transformer.layers.${b}`;

        const inProjW = this.tensors[`${pfx}.self_attn.mha.in_proj_weight`];
        const outProjW = this.tensors[`${pfx}.self_attn.mha.out_proj.weight`];
        const norm1W = this.tensors[`${pfx}.norm1.weight`];
        const sm1W = this.tensors[`${pfx}.self_attn.sm1.weight`];
        const sm1B = this.tensors[`${pfx}.self_attn.sm1.bias`];
        const sm2W = this.tensors[`${pfx}.self_attn.sm2.weight`];
        const sm2B = this.tensors[`${pfx}.self_attn.sm2.bias`];
        const sm3W = this.tensors[`${pfx}.self_attn.sm3.weight`];
        const sm3B = this.tensors[`${pfx}.self_attn.sm3.bias`];
        const ln1W = this.tensors[`${pfx}.self_attn.ln1.weight`];
        const ln1B = this.tensors[`${pfx}.self_attn.ln1.bias`];
        const ln2W = this.tensors[`${pfx}.self_attn.ln2.weight`];
        const ln2B = this.tensors[`${pfx}.self_attn.ln2.bias`];
        const gabLayerWeight = this.tensors[`${pfx}.self_attn.gab_weight`] || gabSharedWeight;

        for (let i = 0; i < 64; i++) {
          const xOffset = i * D;
          for (let d = 0; d < D; d++) {
            let sumQ = 0, sumK = 0, sumV = 0;
            const wqOffset = d * D;
            const wkOffset = (D + d) * D;
            const wvOffset = (2 * D + d) * D;
            for (let k = 0; k < D; k++) {
              const xk = X[xOffset + k];
              sumQ += inProjW[wqOffset + k] * xk;
              sumK += inProjW[wkOffset + k] * xk;
              sumV += inProjW[wvOffset + k] * xk;
            }
            Q[i * D + d] = sumQ;
            K[i * D + d] = sumK;
            V[i * D + d] = sumV;
          }
        }

        let sm2In;
        let sm2InDim;
        if (sm1W && sm1B) {
          const p = sm1B.length;
          for (let i = 0; i < 64; i++) {
            const xOffset = i * D;
            const yOffset = i * p;
            for (let d1 = 0; d1 < p; d1++) {
              let s = sm1B[d1];
              const wOff = d1 * D;
              for (let k = 0; k < D; k++) s += sm1W[wOff + k] * X[xOffset + k];
              y1[yOffset + d1] = s;
            }
          }
          sm2In = y1;
          sm2InDim = 64 * p;
        } else {
          xMean.fill(0);
          for (let i = 0; i < 64; i++) {
            for (let d = 0; d < D; d++) xMean[d] += X[i * D + d];
          }
          for (let d = 0; d < D; d++) xMean[d] /= 64.0;
          sm2In = xMean;
          sm2InDim = D;
        }

        for (let d = 0; d < sm2OutDim; d++) {
          let s = sm2B[d];
          const wOff = d * sm2InDim;
          for (let k = 0; k < sm2InDim; k++) s += sm2W[wOff + k] * sm2In[k];
          sm2Out[d] = this.gelu(s);
        }
        this.layerNormInPlace(sm2Out, ln1W, ln1B);

        for (let d = 0; d < sm3OutDim; d++) {
          let s = sm3B[d];
          const wOff = d * sm2OutDim;
          for (let k = 0; k < sm2OutDim; k++) s += sm3W[wOff + k] * sm2Out[k];
          sm3Out[d] = this.gelu(s);
        }
        this.layerNormInPlace(sm3Out, ln2W, ln2B);

        const genSize = gabLayerWeight.length / 4096;
        for (let h = 0; h < numHeads; h++) {
          const headVecOffset = h * genSize;
          const headBiasOffset = h * 4096;
          for (let pair = 0; pair < 4096; pair++) {
            let bSum = 0;
            const wOff = pair * genSize;
            for (let k = 0; k < genSize; k++) {
              bSum += gabLayerWeight[wOff + k] * sm3Out[headVecOffset + k];
            }
            gabBias[headBiasOffset + pair] = bSum;
          }
        }

        const scale = 1.0 / Math.sqrt(headDim);
        for (let h = 0; h < numHeads; h++) {
          const hOffset = h * headDim;
          const hBiasOffset = h * 4096;
          for (let i = 0; i < 64; i++) {
            const qiOffset = i * D + hOffset;
            let maxScore = -1e9;
            for (let j = 0; j < 64; j++) {
              const kjOffset = j * D + hOffset;
              let dot = 0;
              for (let k = 0; k < headDim; k++) dot += Q[qiOffset + k] * K[kjOffset + k];
              const s = dot * scale + gabBias[hBiasOffset + i * 64 + j];
              scores[j] = s;
              if (s > maxScore) maxScore = s;
            }
            let sumExp = 0;
            for (let j = 0; j < 64; j++) {
              scores[j] = Math.exp(scores[j] - maxScore);
              sumExp += scores[j];
            }
            for (let j = 0; j < 64; j++) scores[j] /= sumExp;
            for (let k = 0; k < headDim; k++) {
              let vSum = 0;
              for (let j = 0; j < 64; j++) vSum += scores[j] * V[j * D + hOffset + k];
              saOut[i * D + hOffset + k] = vSum;
            }
          }
        }

        const norm2W = this.tensors[`${pfx}.norm2.weight`];
        const lin1W = this.tensors[`${pfx}.linear1.weight`];
        const lin1B = this.tensors[`${pfx}.linear1.bias`];
        const lin2W = this.tensors[`${pfx}.linear2.weight`];
        const lin2B = this.tensors[`${pfx}.linear2.bias`];

        for (let i = 0; i < 64; i++) {
          const xOff = i * D;
          for (let d = 0; d < D; d++) {
            let proj = 0;
            const wOff = d * D;
            for (let k = 0; k < D; k++) proj += outProjW[wOff + k] * saOut[i * D + k];
            X[xOff + d] += proj;
          }
          this.rmsNormInPlace(X, xOff, D, norm1W);

          for (let m = 0; m < ffDim; m++) {
            let s = lin1B[m];
            const wOff = m * D;
            for (let k = 0; k < D; k++) s += lin1W[wOff + k] * X[xOff + k];
            ffMid[m] = this.gelu(s);
          }

          for (let d = 0; d < D; d++) {
            let s = lin2B[d];
            const wOff = d * ffDim;
            for (let k = 0; k < ffDim; k++) s += lin2W[wOff + k] * ffMid[k];
            X[xOff + d] += s;
          }
          this.rmsNormInPlace(X, xOff, D, norm2W);
        }
      }
      if (abortCheck && abortCheck()) return null;

      const tNormW = this.tensors['transformer.norm.weight'];
      const tNormB = this.tensors['transformer.norm.bias'];
      for (let i = 0; i < 64; i++) {
        const xOff = i * D;
        this.layerNormInPlace(X.subarray(xOff, xOff + D), tNormW, tNormB);
      }

      const fromW = this.tensors['proj_sq_from.weight'];
      const toW = this.tensors['proj_sq_to.weight'];
      for (let i = 0; i < 64; i++) {
        for (let d = 0; d < D; d++) {
          let sf = 0, st = 0;
          const wOff = d * D;
          for (let k = 0; k < D; k++) {
            const xk = X[i * D + k];
            sf += fromW[wOff + k] * xk;
            st += toW[wOff + k] * xk;
          }
          sqFrom[i * D + d] = sf;
          sqTo[i * D + d] = st;
        }
      }

      const pScale = 1.0 / Math.sqrt(D);
      for (let i = 0; i < 64; i++) {
        for (let j = 0; j < 64; j++) {
          let dot = 0;
          for (let k = 0; k < D; k++) dot += sqFrom[i * D + k] * sqTo[j * D + k];
          scoresBase[i * 64 + j] = dot * pScale;
        }
      }

      const promoW = this.tensors['promo_bias_proj.weight'];
      for (let f = 0; f < 8; f++) {
        const rank8Sq = 56 + f;
        for (let p = 0; p < 4; p++) {
          let bSum = 0;
          const wOff = p * D;
          for (let k = 0; k < D; k++) bSum += promoW[wOff + k] * sqTo[rank8Sq * D + k];
          promoBiases[f * 4 + p] = bSum * Math.sqrt(D);
        }
      }

      let pIdx = 0;
      for (let fFrom = 0; fFrom < 8; fFrom++) {
        const fromSq = 48 + fFrom;
        for (let fTo = 0; fTo < 8; fTo++) {
          const toSq = 56 + fTo;
          const base = scoresBase[fromSq * 64 + toSq];
          for (let p = 0; p < 4; p++) promoLogits[pIdx++] = base + promoBiases[fTo * 4 + p];
        }
      }

      allLogits.set(scoresBase, 0);
      allLogits.set(promoLogits, 4096);

      return this._postProcessLogits(allLogits, 0, chessBoard, legalMoves, tStart);
    } finally {
      this._releaseScratch(pool);
    }
  }

  gelu(x) {
    return 0.5 * x * (1.0 + Math.tanh(Math.sqrt(2.0 / Math.PI) * (x + 0.044715 * x * x * x)));
  }

  layerNormInPlace(vec, gamma, beta) {
    const n = vec.length;
    let mean = 0;
    for (let i = 0; i < n; i++) mean += vec[i];
    mean /= n;

    let variance = 0;
    for (let i = 0; i < n; i++) {
      const diff = vec[i] - mean;
      variance += diff * diff;
    }
    const invStd = 1.0 / Math.sqrt(variance / n + 1e-5);

    for (let i = 0; i < n; i++) {
      vec[i] = (vec[i] - mean) * invStd * gamma[i] + beta[i];
    }
  }

  rmsNormInPlace(X, offset, dim, weight) {
    let sumSq = 0;
    for (let i = 0; i < dim; i++) {
      const val = X[offset + i];
      sumSq += val * val;
    }
    const invRms = 1.0 / Math.sqrt(sumSq / dim + 1e-5);
    for (let i = 0; i < dim; i++) {
      X[offset + i] = X[offset + i] * invRms * weight[i];
    }
  }
}
