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
  const batch8 = Array.from({ length: 8 }, (_, k) => ({ chessBoard: b, targetElo: 1200 + k * 100 }));
  await eng.predictBatch(batch8);
  const t1 = performance.now();
  await eng.predictBatch(batch8);
  const batchPerPos = (performance.now() - t1) / 8;
  console.log(`PASS Node WASM-SIMD [${name}]: single=${singleMs.toFixed(2)}ms/pos, batch8=${batchPerPos.toFixed(2)}ms/pos`);
}

// 3. Chrome WebGPU + Stockfish Pool + End-to-End GameAnalyzer
const root = process.cwd();
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css' };
const srv = http.createServer((req, res) => {
  const clean = req.url.split('?')[0];
  const fp = path.join(root, clean === '/' ? 'index.html' : clean);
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

      const batch16 = Array.from({ length: 16 }, (_, k) => ({ chessBoard: b, targetElo: 1200 + k * 50 }));
      const t16 = performance.now();
      await gpu.predictBatch(batch16);
      const batch16PerPos = (performance.now() - t16) / 16;

      wasm.reset();
      gpu.reset();
      maiaResults.push({ name, backend, maxProbDiff, singleMs, trend9Ms, batch16PerPos });
    }

    // Stockfish 58-ply warm pool benchmark
    const moves = GameAnalyzer.parsePgn(pgnText);
    const sf = new StockfishInBrowser({ variant: 'lite' });
    await sf.initialize();
    const pool = new StockfishPool({ variant: 'lite', maxWorkers: 6 });
    const analyzer = new GameAnalyzer(sf, { modelKey: 'none' });
    const tSeq = performance.now();
    await analyzer.analyzeGame(moves, { depth: 12, engineOnly: true, forceRefresh: true, concurrency: 1 });
    const seqMs = performance.now() - tSeq;

    // Warm up pool
    await pool.acquire(6, sf);
    const tPool = performance.now();
    await analyzer.analyzeGame(moves, { depth: 12, engineOnly: true, forceRefresh: true, concurrency: 6, workerPool: pool });
    const poolMs = performance.now() - tPool;

    pool.disposeAll();
    sf.reset();
    return { maiaResults, stockfish: { seqMs: Math.round(seqMs), poolMs: Math.round(poolMs) } };
  }, pgn);

  for (const r of chromeRes.maiaResults) {
    assert.equal(r.backend, 'webgpu', `${r.name} should use webgpu`);
    assert(r.maxProbDiff < 1e-4, `${r.name} maxProbDiff=${r.maxProbDiff} >= 1e-4`);
    console.log(`PASS Chrome WebGPU [${r.name}]: maxProbDiff=${r.maxProbDiff.toExponential(2)}, single=${r.singleMs.toFixed(2)}ms, trend9=${r.trend9Ms.toFixed(1)}ms, batch16=${r.batch16PerPos.toFixed(2)}ms/pos`);
  }
  console.log(`PASS Chrome Stockfish (58 plies, depth 12): seq=${chromeRes.stockfish.seqMs}ms, warmPool6=${chromeRes.stockfish.poolMs}ms (${(chromeRes.stockfish.seqMs / chromeRes.stockfish.poolMs).toFixed(2)}x)`);
} finally {
  await browser.close();
  srv.close();
}
