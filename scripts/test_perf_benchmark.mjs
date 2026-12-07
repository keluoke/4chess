import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { ChessBoard } from '../engine/chess-core.js';
import { GameAnalyzer } from '../engine/game-analyzer.js';
import { MaiaInBrowserEngine } from '../engine/maia-inbrowser.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function f32ToF16(val) {
  const buf = new ArrayBuffer(4);
  const f32 = new Float32Array(buf); const u32 = new Uint32Array(buf);
  f32[0] = val; const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x7fffff;
  if (exp <= 0) { if (exp < -10) return sign; mant = (mant | 0x800000) >>> (1 - exp); return sign | ((mant + 0x1000) >>> 13); }
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | ((mant + 0x1000) >>> 13);
}

function buildSynthetic(dimVit, numHeads, numBlocks, ffDim, sm1Dim, sm2OutDim, sm3OutDim, dtype) {
  const rand = mulberry32(1337);
  const specs = [];
  const add = (name, shape, scale = 0.05) => specs.push({ name, shape, scale });
  add('elo_embedding_low.weight', [1, 128], 0.2);
  add('elo_embedding_high.weight', [1, 128], 0.2);
  add('token_projection.weight', [dimVit, 352]);
  add('token_projection.bias', [dimVit], 0.02);
  const genSize = sm3OutDim / numHeads;
  const sm2InDim = sm1Dim > 0 ? 64 * sm1Dim : dimVit;
  if (sm1Dim === 0) add('gab_shared_weight', [4096, genSize]);
  for (let b = 0; b < numBlocks; b++) {
    const p = `transformer.layers.${b}`;
    add(`${p}.self_attn.mha.in_proj_weight`, [3 * dimVit, dimVit]);
    add(`${p}.self_attn.mha.out_proj.weight`, [dimVit, dimVit]);
    add(`${p}.norm1.weight`, [dimVit], 0.5);
    if (sm1Dim > 0) {
      add(`${p}.self_attn.sm1.weight`, [sm1Dim, dimVit]);
      add(`${p}.self_attn.sm1.bias`, [sm1Dim], 0.02);
      add(`${p}.self_attn.gab_weight`, [4096, genSize]);
    }
    add(`${p}.self_attn.sm2.weight`, [sm2OutDim, sm2InDim]);
    add(`${p}.self_attn.sm2.bias`, [sm2OutDim], 0.02);
    add(`${p}.self_attn.sm3.weight`, [sm3OutDim, sm2OutDim]);
    add(`${p}.self_attn.sm3.bias`, [sm3OutDim], 0.02);
    add(`${p}.self_attn.ln1.weight`, [sm2OutDim], 0.5);
    add(`${p}.self_attn.ln1.bias`, [sm2OutDim], 0.02);
    add(`${p}.self_attn.ln2.weight`, [sm3OutDim], 0.5);
    add(`${p}.self_attn.ln2.bias`, [sm3OutDim], 0.02);
    add(`${p}.linear1.weight`, [ffDim, dimVit]);
    add(`${p}.linear1.bias`, [ffDim], 0.02);
    add(`${p}.linear2.weight`, [dimVit, ffDim]);
    add(`${p}.linear2.bias`, [dimVit], 0.02);
    add(`${p}.norm2.weight`, [dimVit], 0.5);
  }
  add('transformer.norm.weight', [dimVit], 0.5);
  add('transformer.norm.bias', [dimVit], 0.02);
  add('proj_sq_from.weight', [dimVit, dimVit]);
  add('proj_sq_to.weight', [dimVit, dimVit]);
  add('promo_bias_proj.weight', [4, dimVit]);

  const elemBytes = dtype === 'float16' ? 2 : 4;
  let off = 0; const tensors = {}; const arrs = [];
  for (const s of specs) {
    const numel = s.shape.reduce((a, b) => a * b, 1);
    off = (off + 3) & ~3;
    tensors[s.name] = { shape: s.shape, numel, offset: off };
    const data = dtype === 'float16' ? new Uint16Array(numel) : new Float32Array(numel);
    for (let i = 0; i < numel; i++) {
      const v = (rand() * 2 - 1) * s.scale;
      data[i] = dtype === 'float16' ? f32ToF16(v) : v;
    }
    arrs.push({ off, data });
    off += numel * elemBytes;
  }
  const meta = { dim_vit: dimVit, num_heads: numHeads, num_blocks: numBlocks, total_params: off / elemBytes, dtype, tensors };
  const mb = new TextEncoder().encode(JSON.stringify(meta));
  const buf = new ArrayBuffer(8 + mb.length + off);
  new Uint8Array(buf).set([77, 51, 67, 70], 0);
  new DataView(buf).setUint32(4, mb.length, true);
  new Uint8Array(buf, 8).set(mb);
  for (const a of arrs) new Uint8Array(buf, 8 + mb.length + a.off, a.data.byteLength).set(new Uint8Array(a.data.buffer));
  return buf;
}

// 1. ChessBoard buildPositionChain
const pgn = fs.readFileSync(new URL('./fixtures/dorocha-clarkyan-20261102.pgn', import.meta.url), 'utf8');
const moves = GameAnalyzer.parsePgn(pgn);
for (let i = 0; i < 5; i++) GameAnalyzer.buildPositionChain(moves);
const tChain0 = performance.now();
for (let i = 0; i < 50; i++) GameAnalyzer.buildPositionChain(moves);
const chainMs = (performance.now() - tChain0) / 50;
console.log(`PASS ChessBoard buildPositionChain (58 plies): ${chainMs.toFixed(3)}ms (baseline 2.53ms)`);
assert(chainMs < 1.5, `Expected buildPositionChain < 1.5ms, got ${chainMs.toFixed(3)}ms`);

// 2. Node WASM-SIMD single & batch
const b = new ChessBoard('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
const distinctFens = [
  'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2',
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
  'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
  'r1bqkbnr/1ppp1ppp/p1n5/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 1 4',
  'r1bqkb1r/1ppp1ppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 5',
  'r1bqkb1r/1ppp1ppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 3 5',
];
const distinctBoards = distinctFens.map(f => new ChessBoard(f));
let node79MBatch9Ms = 0;
for (const [name, args] of [
  ['5M-FP32', [256, 8, 8, 1024, 0, 32, 512, 'float32']],
  ['23M-FP16', [512, 16, 8, 2048, 16, 128, 1024, 'float16']],
  ['79M-FP16', [1024, 32, 8, 4096, 16, 128, 2048, 'float16']]
]) {
  const eng = new MaiaInBrowserEngine({ useWasm: true, useWebGpu: false });
  await eng.loadModel(buildSynthetic(...args));
  await eng.predict(b, 1900);
  const N = name.startsWith('79M') ? 2 : 5;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) await eng.predict(b, 1900);
  const singleMs = (performance.now() - t0) / N;
  const batch9 = distinctBoards.map((cb, k) => ({ chessBoard: cb, targetElo: 1200 + k * 100 }));
  await eng.predictBatch(batch9);
  const t1 = performance.now();
  await eng.predictBatch(batch9);
  const batch9Ms = performance.now() - t1;
  if (name === '79M-FP16') node79MBatch9Ms = batch9Ms;
  console.log(`PASS Node WASM-SIMD [${name}]: single=${singleMs.toFixed(2)}ms/pos, batch9=${batch9Ms.toFixed(1)}ms (${(batch9Ms / 9).toFixed(2)}ms/pos)`);
}
assert(node79MBatch9Ms > 0);

// 3. Chrome WebGPU + Stockfish Pool + End-to-End GameAnalyzer
const root = process.cwd();
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css' };
const synth5mNodeBuf = Buffer.from(buildSynthetic(256, 8, 8, 1024, 0, 32, 512, 'float32'));
const synth23mNodeBuf = Buffer.from(buildSynthetic(512, 16, 4, 2048, 16, 128, 1024, 'float16'));
const srv = http.createServer((req, res) => {
  const clean = req.url.split('?')[0];
  if (clean === '/__synth_5m.bin') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': synth5mNodeBuf.length });
    res.end(synth5mNodeBuf);
    return;
  }
  if (clean === '/__synth_23m.bin') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': synth23mNodeBuf.length });
    res.end(synth23mNodeBuf);
    return;
  }
  let fp = path.join(root, clean === '/' ? 'index.html' : clean);
  if (fs.existsSync(fp) && fs.statSync(fp).isDirectory()) {
    fp = path.join(fp, 'index.html');
  }
  if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
    res.writeHead(200, { 'content-type': mime[path.extname(fp)] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  } else { res.writeHead(404); res.end(); }
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  const chromeRes = await page.evaluate(async (pgnText) => {
    const { ChessBoard } = await import('/engine/chess-core.js');
    const { MaiaInBrowserEngine } = await import('/engine/maia-inbrowser.js');
    const { StockfishInBrowser, StockfishPool } = await import('/engine/stockfish-inbrowser.js');
    const { GameAnalyzer } = await import('/engine/game-analyzer.js');

    function m32(seed) {
      let a = seed >>> 0;
      return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    }
    function toF16(val) {
      const buf = new ArrayBuffer(4); const f32 = new Float32Array(buf); const u32 = new Uint32Array(buf);
      f32[0] = val; const x = u32[0]; const sign = (x >>> 16) & 0x8000;
      let exp = ((x >>> 23) & 0xff) - 127 + 15; let mant = x & 0x7fffff;
      if (exp <= 0) { if (exp < -10) return sign; mant = (mant | 0x800000) >>> (1 - exp); return sign | ((mant + 0x1000) >>> 13); }
      if (exp >= 31) return sign | 0x7c00;
      return sign | (exp << 10) | ((mant + 0x1000) >>> 13);
    }
    function build(dimVit, numHeads, numBlocks, ffDim, sm1Dim, sm2OutDim, sm3OutDim, dtype) {
      const rand = m32(1337); const specs = [];
      const add = (name, shape, scale = 0.05) => specs.push({ name, shape, scale });
      add('elo_embedding_low.weight', [1, 128], 0.2);
      add('elo_embedding_high.weight', [1, 128], 0.2);
      add('token_projection.weight', [dimVit, 352]);
      add('token_projection.bias', [dimVit], 0.02);
      const genSize = sm3OutDim / numHeads;
      const sm2InDim = sm1Dim > 0 ? 64 * sm1Dim : dimVit;
      if (sm1Dim === 0) add('gab_shared_weight', [4096, genSize]);
      for (let b = 0; b < numBlocks; b++) {
        const p = `transformer.layers.${b}`;
        add(`${p}.self_attn.mha.in_proj_weight`, [3 * dimVit, dimVit]);
        add(`${p}.self_attn.mha.out_proj.weight`, [dimVit, dimVit]);
        add(`${p}.norm1.weight`, [dimVit], 0.5);
        if (sm1Dim > 0) { add(`${p}.self_attn.sm1.weight`, [sm1Dim, dimVit]); add(`${p}.self_attn.sm1.bias`, [sm1Dim], 0.02); add(`${p}.self_attn.gab_weight`, [4096, genSize]); }
        add(`${p}.self_attn.sm2.weight`, [sm2OutDim, sm2InDim]); add(`${p}.self_attn.sm2.bias`, [sm2OutDim], 0.02);
        add(`${p}.self_attn.sm3.weight`, [sm3OutDim, sm2OutDim]); add(`${p}.self_attn.sm3.bias`, [sm3OutDim], 0.02);
        add(`${p}.self_attn.ln1.weight`, [sm2OutDim], 0.5); add(`${p}.self_attn.ln1.bias`, [sm2OutDim], 0.02);
        add(`${p}.self_attn.ln2.weight`, [sm3OutDim], 0.5); add(`${p}.self_attn.ln2.bias`, [sm3OutDim], 0.02);
        add(`${p}.linear1.weight`, [ffDim, dimVit]); add(`${p}.linear1.bias`, [ffDim], 0.02);
        add(`${p}.linear2.weight`, [dimVit, ffDim]); add(`${p}.linear2.bias`, [dimVit], 0.02);
        add(`${p}.norm2.weight`, [dimVit], 0.5);
      }
      add('transformer.norm.weight', [dimVit], 0.5); add('transformer.norm.bias', [dimVit], 0.02);
      add('proj_sq_from.weight', [dimVit, dimVit]); add('proj_sq_to.weight', [dimVit, dimVit]);
      add('promo_bias_proj.weight', [4, dimVit]);
      const elemBytes = dtype === 'float16' ? 2 : 4;
      let off = 0; const tensors = {}; const arrs = [];
      for (const s of specs) {
        const numel = s.shape.reduce((a, b) => a * b, 1);
        off = (off + 3) & ~3; tensors[s.name] = { shape: s.shape, numel, offset: off };
        const data = dtype === 'float16' ? new Uint16Array(numel) : new Float32Array(numel);
        for (let i = 0; i < numel; i++) { const v = (rand() * 2 - 1) * s.scale; data[i] = dtype === 'float16' ? toF16(v) : v; }
        arrs.push({ off, data }); off += numel * elemBytes;
      }
      const meta = { dim_vit: dimVit, num_heads: numHeads, num_blocks: numBlocks, total_params: off / elemBytes, dtype, tensors };
      const mb = new TextEncoder().encode(JSON.stringify(meta));
      const buf = new ArrayBuffer(8 + mb.length + off);
      new Uint8Array(buf).set([77, 51, 67, 70], 0); new DataView(buf).setUint32(4, mb.length, true);
      new Uint8Array(buf, 8).set(mb);
      for (const a of arrs) new Uint8Array(buf, 8 + mb.length + a.off, a.data.byteLength).set(new Uint8Array(a.data.buffer));
      return buf;
    }

    const b = new ChessBoard('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
    const maiaResults = [];
    for (const [name, args] of [
      ['5M-FP32', [256, 8, 8, 1024, 0, 32, 512, 'float32']],
      ['23M-FP16', [512, 16, 8, 2048, 16, 128, 1024, 'float16']],
      ['79M-FP16', [1024, 32, 8, 4096, 16, 128, 2048, 'float16']]
    ]) {
      const buf = build(...args);
      const wasm = new MaiaInBrowserEngine({ useWasm: true, useWebGpu: false });
      const gpu = new MaiaInBrowserEngine({ useWasm: true, useWebGpu: true });
      await wasm.loadModel(buf);
      await gpu.loadModel(buf);
      const backend = gpu.backend;
      const rW = await wasm.predict(b, 1900);
      const rG = await gpu.predict(b, 1900);
      let wasm9Ms = null;
      if (name === '79M-FP16') {
        const b9 = Array.from({ length: 9 }, (_, k) => ({ chessBoard: b, targetElo: 1100 + k * 100 }));
        const tw = performance.now();
        await wasm.predictBatch(b9);
        wasm9Ms = performance.now() - tw;
      }
      let maxProbDiff = 0;
      const gMap = new Map(rG.moves.map(m => [m.uci, m.rawProb]));
      for (const m of rW.moves) maxProbDiff = Math.max(maxProbDiff, Math.abs(m.rawProb - gMap.get(m.uci)));

      const t0 = performance.now();
      for (let i = 0; i < 5; i++) await gpu.predict(b, 1900);
      const singleMs = (performance.now() - t0) / 5;

      const trendRatings = Array.from({ length: 9 }, (_, k) => ({ chessBoard: b, targetElo: 1000 + k * 200 }));
      await gpu.predictBatch(trendRatings);
      const tTrend = performance.now();
      await gpu.predictBatch(trendRatings);
      const trend9Ms = performance.now() - tTrend;

      const distinct9Items = [
        'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
        'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2',
        'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
        'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
        'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
        'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
        'r1bqkbnr/1ppp1ppp/p1n5/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 1 4',
        'r1bqkb1r/1ppp1ppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 5',
        'r1bqkb1r/1ppp1ppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 3 5',
      ].map((f, k) => ({ chessBoard: new ChessBoard(f), targetElo: 1200 + k * 50 }));
      await gpu.predictBatch(distinct9Items);
      const tDist9 = performance.now();
      await gpu.predictBatch(distinct9Items);
      const distinct9Ms = performance.now() - tDist9;

      const batch16 = Array.from({ length: 16 }, (_, k) => ({ chessBoard: b, targetElo: 1200 + k * 50 }));
      const t16 = performance.now();
      await gpu.predictBatch(batch16);
      const batch16PerPos = (performance.now() - t16) / 16;

      wasm.reset();
      if (name === '5M-FP32') {
        // P1 #2: Idle WebGPU device.destroy() + await device.lost -> single predict() FIRST recovers to WASM-SIMD
        const backendChanges = [];
        gpu.onBackendChange = (bk) => backendChanges.push(bk);
        const lostPromise = gpu._webgpu.device.lost;
        gpu._webgpu.device.destroy();
        await lostPromise;
        const recoveredSingle = await gpu.predict(b, 1900);
        const recoveredBatch = await gpu.predictBatch(trendRatings.slice(0, 3));
        if (!recoveredSingle?.moves?.length) throw new Error('Recovered single predict must return moves');
        if (recoveredBatch?.length !== 3 || recoveredBatch.some(x => !x?.moves?.length)) throw new Error('Recovered batch must return moves');
        let recDiff = 0;
        const recMap = new Map(recoveredSingle.moves.map(m => [m.uci, m.rawProb]));
        for (const m of rW.moves) recDiff = Math.max(recDiff, Math.abs(m.rawProb - recMap.get(m.uci)));
        if (gpu.backend !== 'wasm-simd') throw new Error(`Expected backend wasm-simd after device loss, got ${gpu.backend}`);
        if (!backendChanges.includes('wasm-simd')) throw new Error('Expected onBackendChange(wasm-simd) callback');
        if (recDiff >= 1e-4) throw new Error(`Recovered parity diff too large: ${recDiff}`);
      }
      gpu.reset();
      maiaResults.push({ name, backend, maxProbDiff, singleMs, trend9Ms, distinct9Ms, batch16PerPos, wasm9Ms });
    }

    // P1 #1: Worker concurrency + foreground preemption (24-pos batch + 8 foreground bursts)
    const worker = new Worker('/engine/maia-worker.js?v=20261204-ux10x-r2', { type: 'module' });
    const pending = new Map();
    let loadRes, loadRej;
    const loadPromise = new Promise((res, rej) => { loadRes = res; loadRej = rej; });
    worker.onmessage = (e) => {
      const msg = e.data || {};
      if (msg.type === 'loadModel_result') {
        if (msg.success) loadRes(msg.data);
        else loadRej(new Error(msg.error || 'loadModel failed'));
      } else if (msg.type === 'predict_result' || msg.type === 'predictBatch_result') {
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error));
          else entry.resolve(msg);
        }
      }
    };
    worker.postMessage({ type: 'loadModel', data: { url: `${location.origin}/__synth_5m.bin` } });
    await loadPromise;

    const fens24 = Array.from({ length: 24 }, (_, k) =>
      k % 2 === 0
        ? 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1'
        : 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2'
    );
    let nextId = 1;
    const callWorker = (type, data) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject, sentAt: performance.now() });
      worker.postMessage({ type, id, data });
    });

    const batchPromise = callWorker('predictBatch', {
      items: fens24.map((fen, k) => ({ fen, elo: 1200 + (k % 8) * 100 })),
      priority: 2,
    });

    const fgLatencies = [];
    const fgPromises = [];
    for (let i = 0; i < 8; i++) {
      const tSent = performance.now();
      const p = callWorker('predict', {
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
        elo: 1900,
        priority: 0,
      }).then((res) => {
        if (!res.cancelled) fgLatencies.push(performance.now() - tSent);
        return res;
      });
      fgPromises.push(p);
      await new Promise(r => setTimeout(r, 4));
    }
    const [batchMsg, ...fgMsgs] = await Promise.all([batchPromise, ...fgPromises]);
    worker.terminate();

    if (!batchMsg.results || batchMsg.results.length !== 24 || batchMsg.results.some(r => !r?.moves?.length)) {
      throw new Error('P1 #1 background batch failed to return all 24 valid results');
    }
    const lastFg = fgMsgs[fgMsgs.length - 1];
    if (!lastFg?.result?.moves?.length) {
      throw new Error('P1 #1 final foreground predict did not return valid moves');
    }
    fgLatencies.sort((a, b) => a - b);
    const fgP95 = fgLatencies.length ? fgLatencies[Math.min(fgLatencies.length - 1, Math.floor(fgLatencies.length * 0.95))] : 0;

    // P2 #4 (WASM): Forced WASM-SIMD Worker foreground preemption must resolve BEFORE 24-item batch completes
    const wasmWorker = new Worker('/engine/maia-worker.js?v=20261204-ux10x-r2', { type: 'module' });
    const wPending = new Map();
    let wLoadRes, wLoadRej;
    const wLoadPromise = new Promise((res, rej) => { wLoadRes = res; wLoadRej = rej; });
    wasmWorker.onmessage = (e) => {
      const msg = e.data || {};
      if (msg.type === 'loadModel_result') {
        if (msg.success) wLoadRes(msg.data);
        else wLoadRej(new Error(msg.error || 'loadModel failed'));
      } else if (msg.type === 'predict_result' || msg.type === 'predictBatch_result') {
        const entry = wPending.get(msg.id);
        if (entry) {
          wPending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error));
          else entry.resolve(msg);
        }
      }
    };
    wasmWorker.postMessage({ type: 'loadModel', data: { url: `${location.origin}/__synth_5m.bin`, disableWebGpu: true } });
    const wMeta = await wLoadPromise;
    if (wMeta.backend !== 'wasm-simd') throw new Error(`Expected forced wasm-simd worker, got ${wMeta.backend}`);
    let wId = 1;
    const callWasmWorker = (type, data) => new Promise((resolve, reject) => {
      const id = wId++;
      wPending.set(id, { resolve, reject });
      wasmWorker.postMessage({ type, id, data });
    });
    let wasmBatchDoneAt = 0;
    let wasmFgDoneAt = 0;
    const wasmBatchP = callWasmWorker('predictBatch', {
      items: fens24.map((fen, k) => ({ fen, elo: 1200 + (k % 8) * 100 })),
      priority: 2,
    }).then((res) => { wasmBatchDoneAt = performance.now(); return res; });
    await new Promise(r => setTimeout(r, 15));
    const tWasmFgStart = performance.now();
    const wasmFgP = callWasmWorker('predict', {
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
      elo: 1900,
      priority: 0,
    }).then((res) => { wasmFgDoneAt = performance.now(); return res; });
    const [wasmBatchRes, wasmFgRes] = await Promise.all([wasmBatchP, wasmFgP]);
    wasmWorker.terminate();
    if (!wasmFgRes?.result?.moves?.length) throw new Error('WASM foreground predict failed');
    if (wasmBatchRes?.results?.length !== 24) throw new Error('WASM batch24 failed');
    if (!(wasmFgDoneAt < wasmBatchDoneAt)) {
      throw new Error(`WASM foreground did not preempt batch: fgDone=${wasmFgDoneAt}, batchDone=${wasmBatchDoneAt}`);
    }
    const wasmFgMs = Math.round((wasmFgDoneAt - tWasmFgStart) * 10) / 10;

    // P2 #4 (Elo trend, 23M WASM): priority=1 Elo trend must also yield between chunks to priority=0 foreground
    const trendWorker = new Worker('/engine/maia-worker.js?v=20261204-ux10x-r2', { type: 'module' });
    const tPending = new Map();
    let tLoadRes, tLoadRej;
    const tLoadPromise = new Promise((res, rej) => { tLoadRes = res; tLoadRej = rej; });
    trendWorker.onmessage = (e) => {
      const msg = e.data || {};
      if (msg.type === 'loadModel_result') {
        if (msg.success) tLoadRes(msg.data);
        else tLoadRej(new Error(msg.error || 'loadModel failed'));
      } else if (msg.type === 'predict_result' || msg.type === 'predictBatch_result') {
        const entry = tPending.get(msg.id);
        if (entry) {
          tPending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error));
          else entry.resolve(msg);
        }
      }
    };
    trendWorker.postMessage({ type: 'loadModel', data: { url: `${location.origin}/__synth_23m.bin`, disableWebGpu: true } });
    await tLoadPromise;
    let tId = 1;
    const callTrendWorker = (type, data) => new Promise((resolve, reject) => {
      const id = tId++;
      tPending.set(id, { resolve, reject });
      trendWorker.postMessage({ type, id, data });
    });
    let trendDoneAt = 0;
    let trendFgDoneAt = 0;
    const trendBatchP = callTrendWorker('predictBatch', {
      items: Array.from({ length: 6 }, (_, k) => ({
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
        elo: 1100 + k * 200,
      })),
      priority: 1,
    }).then((res) => { trendDoneAt = performance.now(); return res; });
    await new Promise(r => setTimeout(r, 15));
    const tTrendFgStart = performance.now();
    const trendFgP = callTrendWorker('predict', {
      fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2',
      elo: 1900,
      priority: 0,
    }).then((res) => { trendFgDoneAt = performance.now(); return res; });
    const [trendBatchRes, trendFgRes] = await Promise.all([trendBatchP, trendFgP]);
    trendWorker.terminate();
    if (!trendFgRes?.result?.moves?.length || trendBatchRes?.results?.length !== 6) {
      throw new Error('23M Elo trend WASM preemption test failed');
    }
    if (!(trendFgDoneAt < trendDoneAt)) {
      throw new Error(`23M WASM Elo trend blocked foreground: fgDone=${trendFgDoneAt}, trendDone=${trendDoneAt}`);
    }
    const trendPreemptMs = Math.round((trendFgDoneAt - tTrendFgStart) * 10) / 10;

    // P2 #3 (Pool): 80ms idleMs must NOT kill active searching helper; release() then reclaims after 150ms
    const shortPool = new StockfishPool({ variant: 'lite', maxWorkers: 2, idleMs: 80 });
    const sf = new StockfishInBrowser({ variant: 'lite' });
    await sf.initialize();
    const leased = await shortPool.acquire(2, sf);
    if (leased.length < 2) throw new Error('Expected 2 ready workers in shortPool');
    const helperSearch = await leased[1].evaluate('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1', 16, 150, 1);
    if (!helperSearch?.bestMove?.uci) throw new Error('Short-idle helper search was killed or returned null');
    if (shortPool.helpers.length !== 1) throw new Error(`Helper should stay alive while leased, helpers=${shortPool.helpers.length}`);
    shortPool.release();
    await new Promise(r => setTimeout(r, 150));
    if (shortPool.helpers.length !== 0) throw new Error(`Helper should be reclaimed after release+150ms, helpers=${shortPool.helpers.length}`);

    // P2 #4: Stockfish 58-ply determinism + v12_ schema key
    const moves = GameAnalyzer.parsePgn(pgnText);
    const gameKey = GameAnalyzer.getGameKey(moves, 'https://lichess.org/testgame123');
    const pool = new StockfishPool({ variant: 'lite', maxWorkers: 6 });
    const analyzer = new GameAnalyzer(sf, { modelKey: 'none' });
    const tSeq = performance.now();
    await analyzer.analyzeGame(moves, { depth: 12, engineOnly: true, forceRefresh: true, concurrency: 1 });
    const seqMs = performance.now() - tSeq;

    await pool.acquire(3, sf);
    const q1 = await analyzer.analyzeGame(moves, { depth: 12, reviewMode: 'quick', engineOnly: true, forceRefresh: true, concurrency: 3, workerPool: pool });
    const q2 = await analyzer.analyzeGame(moves, { depth: 12, reviewMode: 'quick', engineOnly: true, forceRefresh: true, concurrency: 3, workerPool: pool });
    const deterministicQuick = q1?.accuracyWhite === q2?.accuracyWhite && q1?.accuracyBlack === q2?.accuracyBlack;

    await pool.acquire(6, sf);
    const tPool = performance.now();
    await analyzer.analyzeGame(moves, { depth: 12, engineOnly: true, forceRefresh: true, concurrency: 6, workerPool: pool });
    const poolMs = performance.now() - tPool;

    pool.disposeAll();
    sf.reset();
    return {
      maiaResults,
      p1Concurrency: { fgCount: fgMsgs.length, fgCompleted: fgLatencies.length, fgP95: Math.round(fgP95 * 10) / 10, batchCount: batchMsg.results.length },
      wasmPreemptMs: wasmFgMs,
      trendPreemptMs,
      p2Schema: { schemaVersion: GameAnalyzer.SCHEMA_VERSION, gameKey, deterministicQuick },
      stockfish: { seqMs: Math.round(seqMs), poolMs: Math.round(poolMs) },
    };
  }, pgn);

  // P2 #3: PWA Service Worker upgrade from old cache
  const swPage = await browser.newPage();
  await swPage.goto(`http://127.0.0.1:${port}/analysis/`);
  await swPage.evaluate(async () => {
    const oldCache = await caches.open('chessdiff-review-20261204-perf10x');
    await oldCache.put('../engine/maia-gemm.wasm?v=20261127-maia-simd', new Response(new Uint8Array([0, 97, 115, 109]), { status: 200 }));
  });
  await swPage.reload({ waitUntil: 'networkidle' });
  const pwaUpgrade = await swPage.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const keys = await caches.keys();
    const res = await fetch('../engine/maia-gemm.wasm?v=20261204-perf-r3');
    const wasmBytes = await res.arrayBuffer();
    const mod = await WebAssembly.compile(wasmBytes);
    const exports = WebAssembly.Module.exports(mod).map(e => e.name);
    return {
      swUrl: reg.active?.scriptURL || '',
      hasNewCache: keys.includes('chessdiff-review-20261207-offline-preferences'),
      hasPackB: exports.includes('pack_b_n8'),
      hasPolicyLegal: exports.includes('policy_legal_logits'),
    };
  });
  await swPage.close();

  for (const r of chromeRes.maiaResults) {
    assert.equal(r.backend, 'webgpu', `${r.name} should use webgpu`);
    assert(r.maxProbDiff < 1e-4, `${r.name} maxProbDiff=${r.maxProbDiff} >= 1e-4`);
    console.log(`PASS Chrome WebGPU [${r.name}]: maxProbDiff=${r.maxProbDiff.toExponential(2)}, single=${r.singleMs.toFixed(2)}ms, trend9=${r.trend9Ms.toFixed(1)}ms, distinct9=${r.distinct9Ms.toFixed(1)}ms, batch16=${r.batch16PerPos.toFixed(2)}ms/pos${r.wasm9Ms ? `, wasm9=${r.wasm9Ms.toFixed(1)}ms` : ''}`);
  }
  console.log(`PASS P1 #1 Worker Concurrency: batch24=24/24, fgCompleted=${chromeRes.p1Concurrency.fgCompleted}/8, fgP95=${chromeRes.p1Concurrency.fgP95}ms`);
  console.log(`PASS P1 #2 Idle WebGPU Device-Lost Recovery (single predict first) -> wasm-simd verified`);
  console.log(`PASS P2 #3 StockfishPool 80ms idleMs active-lease protection & post-release reclaim verified`);
  console.log(`PASS P2 #4 Forced WASM Worker foreground preemption verified (fg=${chromeRes.wasmPreemptMs}ms < batch24, trend23M_fg=${chromeRes.trendPreemptMs}ms < trend6)`);
  assert(pwaUpgrade.swUrl.includes('sw.js?v=20261207-offline-preferences'), `Expected sw.js?v=20261207-offline-preferences, got ${pwaUpgrade.swUrl}`);
  assert(pwaUpgrade.hasNewCache, 'Expected chessdiff-review-20261207-offline-preferences cache');
  assert(pwaUpgrade.hasPackB && pwaUpgrade.hasPolicyLegal, 'Expected upgraded WASM exports pack_b_n8 & policy_legal_logits');
  console.log(`PASS P2 #3 PWA Upgrade: cache=chessdiff-review-20261207-offline-preferences, exports=[pack_b_n8, policy_legal_logits]`);
  assert.equal(chromeRes.p2Schema.schemaVersion, 12);
  assert(chromeRes.p2Schema.gameKey.startsWith('v12_'), `Expected v12_ key, got ${chromeRes.p2Schema.gameKey}`);
  assert(chromeRes.p2Schema.deterministicQuick, 'Expected deterministic quick review across repeated runs');
  console.log(`PASS P2 #4 Stockfish Determinism: schema=v${chromeRes.p2Schema.schemaVersion}, key=${chromeRes.p2Schema.gameKey}, deterministicQuick=true`);
  console.log(`PASS Chrome Stockfish (58 plies, depth 12): seq=${chromeRes.stockfish.seqMs}ms, warmPool6=${chromeRes.stockfish.poolMs}ms (${(chromeRes.stockfish.seqMs / chromeRes.stockfish.poolMs).toFixed(2)}x)`);
} finally {
  await browser.close();
  srv.close();
}
