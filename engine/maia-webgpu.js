/**
 * WebGPU Compute Backend for Maia-3 Chessformer
 * Executes all 8 Transformer blocks + GAB + Policy Head in a single GPUCommandEncoder submission.
 * Uses universal core WGSL (unpack2x16float for FP16 storage, no optional extensions required).
 */

const UNIFORM_STRIDE = 256;

function alignUp(v, a) {
  return (v + a - 1) & ~(a - 1);
}

function decodeFp16ToF32(u16) {
  if (typeof Float16Array !== 'undefined') {
    return new Float32Array(new Float16Array(u16.buffer, u16.byteOffset, u16.length));
  }
  const out = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) {
    const h = u16[i];
    const s = (h & 0x8000) >> 15;
    const e = (h & 0x7c00) >> 10;
    const m = h & 0x03ff;
    if (e === 0) out[i] = (s ? -1 : 1) * Math.pow(2, -14) * (m / 1024);
    else if (e === 0x1f) out[i] = m ? NaN : ((s ? -1 : 1) * Infinity);
    else out[i] = (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + m / 1024);
  }
  return out;
}

const SHADER_MATMUL = (isF16) => /* wgsl */ `
struct Params {
  M: u32,
  N: u32,
  K: u32,
  flags: u32,
  scale: f32,
  rowsPerItem: u32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> A: array<f32>;
@group(0) @binding(2) var<storage, read> B: array<${isF16 ? 'u32' : 'f32'}>;
@group(0) @binding(3) var<storage, read> bias: array<f32>;
@group(0) @binding(4) var<storage, read_write> O: array<f32>;

var<workgroup> tileA: array<f32, 512>; // 32 x 16
var<workgroup> tileB: array<f32, 512>; // 32 x 16

fn gelu(x: f32) -> f32 {
  let z = clamp(0.7978845608 * (x + 0.044715 * x * x * x), -10.0, 10.0);
  return 0.5 * x * (1.0 + tanh(z));
}

@compute @workgroup_size(16, 16, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let tx = lid.x;
  let ty = lid.y;
  let rowBase = wid.y * 32u + ty * 2u;
  let colBase = wid.x * 32u + tx * 2u;

  var c00: f32 = 0.0;
  var c01: f32 = 0.0;
  var c10: f32 = 0.0;
  var c11: f32 = 0.0;

  let tid = ty * 16u + tx; // 0..255
  let aLoadRow = tid >> 3u; // 0..31
  let aLoadCol = (tid & 7u) * 2u; // 0,2,...,14
  let bLoadN = tid >> 3u; // 0..31
  let bLoadK = (tid & 7u) * 2u; // 0,2,...,14

  let K = p.K;
  let N = p.N;
  let M = p.M;
  let aRowGlobal = wid.y * 32u + aLoadRow;
  let bColGlobal = wid.x * 32u + bLoadN;

  for (var kb: u32 = 0u; kb < K; kb += 16u) {
    // Load tileA: 32 rows x 16 cols (2 floats per thread)
    let ak = kb + aLoadCol;
    if (aRowGlobal < M && ak + 1u < K) {
      let aIdx = aRowGlobal * K + ak;
      tileA[aLoadRow * 16u + aLoadCol] = A[aIdx];
      tileA[aLoadRow * 16u + aLoadCol + 1u] = A[aIdx + 1u];
    } else {
      var a0v: f32 = 0.0;
      var a1v: f32 = 0.0;
      if (aRowGlobal < M) {
        if (ak < K) { a0v = A[aRowGlobal * K + ak]; }
        if (ak + 1u < K) { a1v = A[aRowGlobal * K + ak + 1u]; }
      }
      tileA[aLoadRow * 16u + aLoadCol] = a0v;
      tileA[aLoadRow * 16u + aLoadCol + 1u] = a1v;
    }

    // Load tileB: 32 cols x 16 K (2 floats per thread)
    let bk = kb + bLoadK;
    if (bColGlobal < N && bk + 1u < K) {
      ${isF16 ? `
      let pair = unpack2x16float(B[(bColGlobal * K + bk) >> 1u]);
      tileB[bLoadN * 16u + bLoadK] = pair.x;
      tileB[bLoadN * 16u + bLoadK + 1u] = pair.y;
      ` : `
      let bIdx = bColGlobal * K + bk;
      tileB[bLoadN * 16u + bLoadK] = B[bIdx];
      tileB[bLoadN * 16u + bLoadK + 1u] = B[bIdx + 1u];
      `}
    } else {
      var b0v: f32 = 0.0;
      var b1v: f32 = 0.0;
      ${isF16 ? '' : `
      if (bColGlobal < N) {
        if (bk < K) { b0v = B[bColGlobal * K + bk]; }
        if (bk + 1u < K) { b1v = B[bColGlobal * K + bk + 1u]; }
      }
      `}
      tileB[bLoadN * 16u + bLoadK] = b0v;
      tileB[bLoadN * 16u + bLoadK + 1u] = b1v;
    }

    workgroupBarrier();

    let aOff0 = (ty * 2u) * 16u;
    let aOff1 = aOff0 + 16u;
    let bOff0 = (tx * 2u) * 16u;
    let bOff1 = bOff0 + 16u;

    for (var k: u32 = 0u; k < 16u; k++) {
      let a0 = tileA[aOff0 + k];
      let a1 = tileA[aOff1 + k];
      let b0 = tileB[bOff0 + k];
      let b1 = tileB[bOff1 + k];
      c00 = fma(a0, b0, c00);
      c01 = fma(a0, b1, c01);
      c10 = fma(a1, b0, c10);
      c11 = fma(a1, b1, c11);
    }

    workgroupBarrier();
  }

  let addRes = (p.flags & 1u) != 0u;
  let addBias = (p.flags & 2u) != 0u;
  let fuseGelu = (p.flags & 4u) != 0u;
  let addRowBias = (p.flags & 8u) != 0u;

  for (var dr: u32 = 0u; dr < 2u; dr++) {
    let r = rowBase + dr;
    if (r >= M) { continue; }
    for (var dc: u32 = 0u; dc < 2u; dc++) {
      let c = colBase + dc;
      if (c >= N) { continue; }
      var val = select(select(c00, c01, dc == 1u), select(c10, c11, dc == 1u), dr == 1u);
      if (addBias) { val += bias[c]; }
      if (addRowBias) { val += bias[(r / p.rowsPerItem) * N + c]; }
      if (fuseGelu) { val = gelu(val); }
      let oIdx = r * N + c;
      if (addRes) { val += O[oIdx]; }
      O[oIdx] = val;
    }
  }
}
`;

const SHADER_SCORES_BATCH = /* wgsl */ `
struct Params {
  D: u32,
  scale: f32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> sqFrom: array<f32>;
@group(0) @binding(2) var<storage, read> sqTo: array<f32>;
@group(0) @binding(3) var<storage, read_write> scoresBase: array<f32>;

@compute @workgroup_size(16, 16, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let b = wid.z;
  let row = wid.y * 16u + lid.y;
  let col = wid.x * 16u + lid.x;
  let D = p.D;
  let fromOff = (b * 64u + row) * D;
  let toOff = (b * 64u + col) * D;
  var dot: f32 = 0.0;
  for (var k: u32 = 0u; k < D; k++) {
    dot = fma(sqFrom[fromOff + k], sqTo[toOff + k], dot);
  }
  scoresBase[b * 4096u + row * 64u + col] = dot * p.scale;
}
`;

const SHADER_MHA_FUSED = /* wgsl */ `
struct Params {
  numHeads: u32,
  D: u32,
  headDim: u32,
  scale: f32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> Q: array<f32>;
@group(0) @binding(2) var<storage, read> K: array<f32>;
@group(0) @binding(3) var<storage, read> V: array<f32>;
@group(0) @binding(4) var<storage, read> gabBias: array<f32>;
@group(0) @binding(5) var<storage, read_write> saOut: array<f32>;

var<workgroup> sKV: array<f32, 2048>; // 64 * 32

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let h = wid.x;
  let b = wid.y;
  let i = lid.x; // 0..63
  let D = p.D;
  let headDim = p.headDim;
  let hOffset = h * headDim;
  let qkvBase = b * 64u * D + hOffset;
  let gabBase = (b * p.numHeads + h) * 4096u + i * 64u;

  var qVec: array<f32, 32>;
  for (var k: u32 = 0u; k < headDim; k++) {
    let idx = qkvBase + i * D + k;
    qVec[k] = Q[idx];
    sKV[i * headDim + k] = K[idx];
  }
  workgroupBarrier();

  var scores: array<f32, 64>;
  var maxS: f32 = -1e9;
  for (var j: u32 = 0u; j < 64u; j++) {
    var dot: f32 = 0.0;
    let kOff = j * headDim;
    for (var k: u32 = 0u; k < headDim; k++) {
      dot = fma(qVec[k], sKV[kOff + k], dot);
    }
    let s = dot * p.scale + gabBias[gabBase + j];
    scores[j] = s;
    maxS = max(maxS, s);
  }

  var sumExp: f32 = 0.0;
  for (var j: u32 = 0u; j < 64u; j++) {
    let e = exp(scores[j] - maxS);
    scores[j] = e;
    sumExp += e;
  }
  let invSum = 1.0 / sumExp;
  for (var j: u32 = 0u; j < 64u; j++) {
    scores[j] *= invSum;
  }

  workgroupBarrier();
  for (var k: u32 = 0u; k < headDim; k++) {
    sKV[i * headDim + k] = V[qkvBase + i * D + k];
  }
  workgroupBarrier();

  let outOff = qkvBase + i * D;
  for (var k: u32 = 0u; k < headDim; k++) {
    var acc: f32 = 0.0;
    for (var j: u32 = 0u; j < 64u; j++) {
      acc = fma(scores[j], sKV[j * headDim + k], acc);
    }
    saOut[outOff + k] = acc;
  }
}
`;

const SHADER_RMSNORM = /* wgsl */ `
struct Params {
  D: u32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read_write> X: array<f32>;
@group(0) @binding(2) var<storage, read> W: array<f32>;

var<workgroup> sRed: array<f32, 64>;

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let row = wid.x;
  let tid = lid.x;
  let D = p.D;
  let base = row * D;

  var sumSq: f32 = 0.0;
  for (var d: u32 = tid; d < D; d += 64u) {
    let v = X[base + d];
    sumSq = fma(v, v, sumSq);
  }
  sRed[tid] = sumSq;
  workgroupBarrier();

  for (var s: u32 = 32u; s > 0u; s >>= 1u) {
    if (tid < s) { sRed[tid] += sRed[tid + s]; }
    workgroupBarrier();
  }

  let invRms = inverseSqrt(sRed[0] / f32(D) + 1e-5);
  for (var d: u32 = tid; d < D; d += 64u) {
    X[base + d] = X[base + d] * invRms * W[d];
  }
}
`;

const SHADER_LAYERNORM = /* wgsl */ `
struct Params {
  D: u32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read_write> X: array<f32>;
@group(0) @binding(2) var<storage, read> gamma: array<f32>;
@group(0) @binding(3) var<storage, read> beta: array<f32>;

var<workgroup> sSum: array<f32, 64>;
var<workgroup> sVar: array<f32, 64>;

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let row = wid.x;
  let tid = lid.x;
  let D = p.D;
  let base = row * D;

  var sum: f32 = 0.0;
  for (var d: u32 = tid; d < D; d += 64u) {
    sum += X[base + d];
  }
  sSum[tid] = sum;
  workgroupBarrier();
  for (var s: u32 = 32u; s > 0u; s >>= 1u) {
    if (tid < s) { sSum[tid] += sSum[tid + s]; }
    workgroupBarrier();
  }
  let mean = sSum[0] / f32(D);

  var vSum: f32 = 0.0;
  for (var d: u32 = tid; d < D; d += 64u) {
    let diff = X[base + d] - mean;
    vSum = fma(diff, diff, vSum);
  }
  sVar[tid] = vSum;
  workgroupBarrier();
  for (var s: u32 = 32u; s > 0u; s >>= 1u) {
    if (tid < s) { sVar[tid] += sVar[tid + s]; }
    workgroupBarrier();
  }
  let invStd = inverseSqrt(sVar[0] / f32(D) + 1e-5);

  for (var d: u32 = tid; d < D; d += 64u) {
    X[base + d] = (X[base + d] - mean) * invStd * gamma[d] + beta[d];
  }
}
`;

const SHADER_MEAN_POOL = /* wgsl */ `
struct Params {
  D: u32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> X: array<f32>;
@group(0) @binding(2) var<storage, read_write> out: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let d = wid.x * 64u + lid.x;
  let b = wid.y;
  let D = p.D;
  if (d >= D) { return; }
  let base = b * 64u * D + d;
  var sum: f32 = 0.0;
  for (var i: u32 = 0u; i < 64u; i++) {
    sum += X[base + i * D];
  }
  out[b * D + d] = sum / 64.0;
}
`;

const SHADER_POLICY_PROMO = /* wgsl */ `
struct Params {
  D: u32,
  sqrtD: f32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> scoresBase: array<f32>;
@group(0) @binding(2) var<storage, read> sqTo: array<f32>;
@group(0) @binding(3) var<storage, read> promoW: array<f32>;
@group(0) @binding(4) var<storage, read_write> allLogits: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let idx = wid.x * 64u + lid.x;
  let b = wid.y;
  if (idx >= 4352u) { return; }
  if (idx < 4096u) {
    allLogits[b * 4352u + idx] = scoresBase[b * 4096u + idx];
    return;
  }
  let pIdx = idx - 4096u;
  let fFrom = pIdx >> 5u;
  let fTo = (pIdx >> 2u) & 7u;
  let promo = pIdx & 3u;
  let D = p.D;
  let sqOff = (b * 64u + 56u + fTo) * D;
  let wOff = promo * D;
  var dot: f32 = 0.0;
  for (var k: u32 = 0u; k < D; k++) {
    dot = fma(promoW[wOff + k], sqTo[sqOff + k], dot);
  }
  let baseScore = scoresBase[b * 4096u + (48u + fFrom) * 64u + (56u + fTo)];
  allLogits[b * 4352u + idx] = baseScore + dot * p.sqrtD;
}
`;

export class MaiaWebGpuBackend {
  constructor(device, meta, pipelines, weights, smallTensors, dummyBias) {
    this.device = device;
    this.meta = meta;
    this.pipelines = pipelines;
    this.weights = weights;
    this.smallTensors = smallTensors;
    this.dummyBias = dummyBias;
    this.lost = false;
    this.scratch = null;
    this.batchCapacity = 0;
    this.lastBatchSize = 0;
    this.bindGroups = null;
    this.uniformBuffer = null;
    this.uniformOffsets = {};
  }

  static async create(meta, payloadBytes, isFp16) {
    if (typeof navigator === 'undefined' || !navigator.gpu) return null;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    if (adapter.limits.maxComputeWorkgroupSizeX < 256 || adapter.limits.maxComputeWorkgroupStorageSize < 16384) {
      return null;
    }

    const D = meta.dim_vit;
    const numHeads = meta.num_heads;
    const headDim = D / numHeads;
    if (headDim > 32) return null;

    const device = await adapter.requestDevice({
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 134217728),
        maxBufferSize: Math.min(adapter.limits.maxBufferSize, 268435456)
      }
    });

    const createPipeline = (code) => {
      const module = device.createShaderModule({ code });
      return device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    };

    const [matmulF32, matmulF16, scoresBatch, mhaFused, rmsNorm, layerNorm, meanPool, policyPromo] = await Promise.all([
      createPipeline(SHADER_MATMUL(false)),
      createPipeline(SHADER_MATMUL(true)),
      createPipeline(SHADER_SCORES_BATCH),
      createPipeline(SHADER_MHA_FUSED),
      createPipeline(SHADER_RMSNORM),
      createPipeline(SHADER_LAYERNORM),
      createPipeline(SHADER_MEAN_POOL),
      createPipeline(SHADER_POLICY_PROMO)
    ]);

    const pipelines = { matmulF32, matmulF16, scoresBatch, mhaFused, rmsNorm, layerNorm, meanPool, policyPromo };

    const makeBuffer = (typedArray, usage = GPUBufferUsage.STORAGE) => {
      const byteLength = alignUp(typedArray.byteLength, 4);
      const buf = device.createBuffer({ size: Math.max(16, byteLength), usage, mappedAtCreation: true });
      new Uint8Array(buf.getMappedRange(), 0, typedArray.byteLength).set(
        new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength)
      );
      buf.unmap();
      return buf;
    };

    const readRaw = (info) => {
      const off = info.offset;
      if (isFp16) {
        if ((payloadBytes.byteOffset + off) % 2 === 0) {
          return new Uint16Array(payloadBytes.buffer, payloadBytes.byteOffset + off, info.numel);
        }
        return new Uint16Array(payloadBytes.slice(off, off + info.numel * 2).buffer);
      }
      if ((payloadBytes.byteOffset + off) % 4 === 0) {
        return new Float32Array(payloadBytes.buffer, payloadBytes.byteOffset + off, info.numel);
      }
      return new Float32Array(payloadBytes.slice(off, off + info.numel * 4).buffer);
    };

    const weights = {};
    const smallTensors = {};

    for (const [name, info] of Object.entries(meta.tensors)) {
      const raw = readRaw(info);
      if (name === 'elo_embedding_low.weight' || name === 'elo_embedding_high.weight') {
        smallTensors[name] = isFp16 ? decodeFp16ToF32(raw) : new Float32Array(raw);
        continue;
      }
      if (name === 'token_projection.weight') {
        const f32 = isFp16 ? decodeFp16ToF32(raw) : raw;
        const boardW = new Float32Array(D * 96);
        const eloW = new Float32Array(D * 256);
        for (let d = 0; d < D; d++) {
          const rowOff = d * 352;
          boardW.set(f32.subarray(rowOff, rowOff + 96), d * 96);
          eloW.set(f32.subarray(rowOff + 96, rowOff + 352), d * 256);
        }
        weights['tp_board_w'] = { buf: makeBuffer(boardW), f16: false };
        weights['tp_elo_w'] = { buf: makeBuffer(eloW), f16: false };
        continue;
      }
      if (name.endsWith('.self_attn.mha.in_proj_weight')) {
        const pfx = name.slice(0, -'.self_attn.mha.in_proj_weight'.length);
        const chunk = D * D;
        const usePackedF16 = isFp16 && (D % 2 === 0);
        if (usePackedF16) {
          weights[`${pfx}.in_q`] = { buf: makeBuffer(raw.subarray(0, chunk)), f16: true };
          weights[`${pfx}.in_k`] = { buf: makeBuffer(raw.subarray(chunk, 2 * chunk)), f16: true };
          weights[`${pfx}.in_v`] = { buf: makeBuffer(raw.subarray(2 * chunk, 3 * chunk)), f16: true };
        } else {
          const f32 = isFp16 ? decodeFp16ToF32(raw) : raw;
          weights[`${pfx}.in_q`] = { buf: makeBuffer(f32.subarray(0, chunk)), f16: false };
          weights[`${pfx}.in_k`] = { buf: makeBuffer(f32.subarray(chunk, 2 * chunk)), f16: false };
          weights[`${pfx}.in_v`] = { buf: makeBuffer(f32.subarray(2 * chunk, 3 * chunk)), f16: false };
        }
        continue;
      }

      const is2D = info.shape.length === 2 && name !== 'promo_bias_proj.weight';
      const canUseF16 = is2D && isFp16 && (info.shape[1] % 2 === 0);
      if (canUseF16) {
        weights[name] = { buf: makeBuffer(raw), f16: true };
      } else {
        const f32 = isFp16 ? decodeFp16ToF32(raw) : raw;
        weights[name] = { buf: makeBuffer(f32), f16: false };
      }
    }

    const dummyBias = makeBuffer(new Float32Array(16));
    const backend = new MaiaWebGpuBackend(device, meta, pipelines, weights, smallTensors, dummyBias);
    device.lost.then(() => { backend.lost = true; });
    backend._ensureScratch(1);
    return backend;
  }

  _ensureScratch(neededBatch) {
    if (neededBatch <= this.batchCapacity && this.scratch) return;
    if (this.scratch) {
      for (const buf of Object.values(this.scratch)) buf?.destroy?.();
    }
    this.uniformBuffer?.destroy?.();

    const batchCap = Math.max(neededBatch, 1);
    const D = this.meta.dim_vit;
    const numHeads = this.meta.num_heads;
    const numBlocks = this.meta.num_blocks;
    const ffDim = this.meta.tensors['transformer.layers.0.linear1.bias'].shape[0];
    const sm1Info = this.meta.tensors['transformer.layers.0.self_attn.sm1.bias'];
    const pDim = sm1Info ? sm1Info.shape[0] : 0;
    const sm2OutDim = this.meta.tensors['transformer.layers.0.self_attn.sm2.bias'].shape[0];
    const sm3OutDim = this.meta.tensors['transformer.layers.0.self_attn.sm3.bias'].shape[0];

    const mkBuf = (floats, extraUsage = 0) => this.device.createBuffer({
      size: Math.max(16, alignUp(floats * 4, 4)),
      usage: GPUBufferUsage.STORAGE | extraUsage
    });

    this.scratch = {
      boardTokens: mkBuf(batchCap * 64 * 96, GPUBufferUsage.COPY_DST),
      eloVecs: mkBuf(batchCap * 256, GPUBufferUsage.COPY_DST),
      eloBias: mkBuf(batchCap * D),
      X: mkBuf(batchCap * 64 * D),
      Q: mkBuf(batchCap * 64 * D),
      K: mkBuf(batchCap * 64 * D),
      V: mkBuf(batchCap * 64 * D),
      saOut: mkBuf(batchCap * 64 * D),
      sqFrom: mkBuf(batchCap * 64 * D),
      sqTo: mkBuf(batchCap * 64 * D),
      y1: pDim ? mkBuf(batchCap * 64 * pDim) : null,
      xMean: mkBuf(batchCap * D),
      sm2Out: mkBuf(batchCap * sm2OutDim),
      sm3Out: mkBuf(batchCap * sm3OutDim),
      gabBias: mkBuf(batchCap * numHeads * 4096),
      ffMid: mkBuf(batchCap * 64 * ffDim),
      scoresBase: mkBuf(batchCap * 4096),
      allLogits: mkBuf(batchCap * 4352, GPUBufferUsage.COPY_SRC),
      readback: this.device.createBuffer({
        size: alignUp(batchCap * 4352 * 4, 4),
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
      })
    };

    // Pre-allocate uniform slots: 14 per layer + 9 global
    const totalSlots = numBlocks * 16 + 16;
    this.uniformBuffer = this.device.createBuffer({
      size: totalSlots * UNIFORM_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.batchCapacity = batchCap;
    this.lastBatchSize = 0;
    this.bindGroups = null;
  }

  _buildPlan(batchSize, sameBoard) {
    const D = this.meta.dim_vit;
    const numHeads = this.meta.num_heads;
    const headDim = D / numHeads;
    const numBlocks = this.meta.num_blocks;
    const ffDim = this.meta.tensors['transformer.layers.0.linear1.bias'].shape[0];
    const sm1Info = this.meta.tensors['transformer.layers.0.self_attn.sm1.bias'];
    const pDim = sm1Info ? sm1Info.shape[0] : 0;
    const sm2OutDim = this.meta.tensors['transformer.layers.0.self_attn.sm2.bias'].shape[0];
    const sm3OutDim = this.meta.tensors['transformer.layers.0.self_attn.sm3.bias'].shape[0];
    const gabShared = this.weights['gab_shared_weight'];
    const gabSharedGen = gabShared ? (this.meta.tensors['gab_shared_weight'].numel / 4096) : 0;

    const uniformData = new ArrayBuffer(this.uniformBuffer.size);
    let slot = 0;
    const pushUniform = (writeFn) => {
      const off = slot * UNIFORM_STRIDE;
      slot++;
      writeFn(new DataView(uniformData, off, 32));
      return off;
    };
    const writeMatmul = (dv, M, N, K, flags, scale = 1.0, rowsPerItem = 1) => {
      dv.setUint32(0, M, true);
      dv.setUint32(4, N, true);
      dv.setUint32(8, K, true);
      dv.setUint32(12, flags, true);
      dv.setFloat32(16, scale, true);
      dv.setUint32(20, rowsPerItem, true);
    };

    const ops = [];
    const sc = this.scratch;
    const pl = this.pipelines;
    const w = this.weights;
    const rowsTotal = batchSize * 64;

    const addMatmul = (A, wKey, biasBuf, O, M, N, K, flags, rowsPerItem = 1) => {
      const weight = w[wKey];
      const pipeline = weight.f16 ? pl.matmulF16 : pl.matmulF32;
      const uOff = pushUniform(dv => writeMatmul(dv, M, N, K, flags, 1.0, rowsPerItem));
      const bg = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 24 } },
          { binding: 1, resource: { buffer: A } },
          { binding: 2, resource: { buffer: weight.buf } },
          { binding: 3, resource: { buffer: biasBuf || this.dummyBias } },
          { binding: 4, resource: { buffer: O } }
        ]
      });
      ops.push({ pipeline, bg, wx: Math.ceil(N / 32), wy: Math.ceil(M / 32), wz: 1 });
    };

    const addRms = (X, wKey, M, dim) => {
      const uOff = pushUniform(dv => dv.setUint32(0, dim, true));
      const bg = this.device.createBindGroup({
        layout: pl.rmsNorm.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 4 } },
          { binding: 1, resource: { buffer: X } },
          { binding: 2, resource: { buffer: w[wKey].buf } }
        ]
      });
      ops.push({ pipeline: pl.rmsNorm, bg, wx: M, wy: 1, wz: 1 });
    };

    const addLn = (X, gKey, bKey, M, dim) => {
      const uOff = pushUniform(dv => dv.setUint32(0, dim, true));
      const bg = this.device.createBindGroup({
        layout: pl.layerNorm.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 4 } },
          { binding: 1, resource: { buffer: X } },
          { binding: 2, resource: { buffer: w[gKey].buf } },
          { binding: 3, resource: { buffer: w[bKey].buf } }
        ]
      });
      ops.push({ pipeline: pl.layerNorm, bg, wx: M, wy: 1, wz: 1 });
    };

    // Token projection (split board + elo)
    addMatmul(sc.eloVecs, 'tp_elo_w', w['token_projection.bias'].buf, sc.eloBias, batchSize, D, 256, 2);
    addMatmul(sc.boardTokens, 'tp_board_w', sc.eloBias, sc.X, rowsTotal, D, 96, 8, 64);

    for (let b = 0; b < numBlocks; b++) {
      const pfx = `transformer.layers.${b}`;
      addMatmul(sc.X, `${pfx}.in_q`, null, sc.Q, rowsTotal, D, D, 0);
      addMatmul(sc.X, `${pfx}.in_k`, null, sc.K, rowsTotal, D, D, 0);
      addMatmul(sc.X, `${pfx}.in_v`, null, sc.V, rowsTotal, D, D, 0);

      let sm2In, sm2InDim;
      if (pDim > 0) {
        addMatmul(sc.X, `${pfx}.self_attn.sm1.weight`, w[`${pfx}.self_attn.sm1.bias`].buf, sc.y1, rowsTotal, pDim, D, 2);
        sm2In = sc.y1;
        sm2InDim = 64 * pDim;
      } else {
        const uOff = pushUniform(dv => dv.setUint32(0, D, true));
        const bg = this.device.createBindGroup({
          layout: pl.meanPool.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 4 } },
            { binding: 1, resource: { buffer: sc.X } },
            { binding: 2, resource: { buffer: sc.xMean } }
          ]
        });
        ops.push({ pipeline: pl.meanPool, bg, wx: Math.ceil(D / 64), wy: batchSize, wz: 1 });
        sm2In = sc.xMean;
        sm2InDim = D;
      }

      addMatmul(sm2In, `${pfx}.self_attn.sm2.weight`, w[`${pfx}.self_attn.sm2.bias`].buf, sc.sm2Out, batchSize, sm2OutDim, sm2InDim, 6);
      addLn(sc.sm2Out, `${pfx}.self_attn.ln1.weight`, `${pfx}.self_attn.ln1.bias`, batchSize, sm2OutDim);

      addMatmul(sc.sm2Out, `${pfx}.self_attn.sm3.weight`, w[`${pfx}.self_attn.sm3.bias`].buf, sc.sm3Out, batchSize, sm3OutDim, sm2OutDim, 6);
      addLn(sc.sm3Out, `${pfx}.self_attn.ln2.weight`, `${pfx}.self_attn.ln2.bias`, batchSize, sm3OutDim);

      const gabName = `${pfx}.self_attn.gab_weight`;
      const gabKey = w[gabName] ? gabName : 'gab_shared_weight';
      const genSize = w[gabName] ? (this.meta.tensors[gabName].numel / 4096) : gabSharedGen;
      addMatmul(sc.sm3Out, gabKey, null, sc.gabBias, batchSize * numHeads, 4096, genSize, 0);

      // Fused MHA
      {
        const uOff = pushUniform(dv => {
          dv.setUint32(0, numHeads, true);
          dv.setUint32(4, D, true);
          dv.setUint32(8, headDim, true);
          dv.setFloat32(12, 1.0 / Math.sqrt(headDim), true);
        });
        const bg = this.device.createBindGroup({
          layout: pl.mhaFused.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 16 } },
            { binding: 1, resource: { buffer: sc.Q } },
            { binding: 2, resource: { buffer: sc.K } },
            { binding: 3, resource: { buffer: sc.V } },
            { binding: 4, resource: { buffer: sc.gabBias } },
            { binding: 5, resource: { buffer: sc.saOut } }
          ]
        });
        ops.push({ pipeline: pl.mhaFused, bg, wx: numHeads, wy: batchSize, wz: 1 });
      }

      addMatmul(sc.saOut, `${pfx}.self_attn.mha.out_proj.weight`, null, sc.X, rowsTotal, D, D, 1);
      addRms(sc.X, `${pfx}.norm1.weight`, rowsTotal, D);

      addMatmul(sc.X, `${pfx}.linear1.weight`, w[`${pfx}.linear1.bias`].buf, sc.ffMid, rowsTotal, ffDim, D, 6);
      addMatmul(sc.ffMid, `${pfx}.linear2.weight`, w[`${pfx}.linear2.bias`].buf, sc.X, rowsTotal, D, ffDim, 3);
      addRms(sc.X, `${pfx}.norm2.weight`, rowsTotal, D);
    }

    addLn(sc.X, 'transformer.norm.weight', 'transformer.norm.bias', rowsTotal, D);
    addMatmul(sc.X, 'proj_sq_from.weight', null, sc.sqFrom, rowsTotal, D, D, 0);
    addMatmul(sc.X, 'proj_sq_to.weight', null, sc.sqTo, rowsTotal, D, D, 0);

    {
      const uOff = pushUniform(dv => {
        dv.setUint32(0, D, true);
        dv.setFloat32(4, 1.0 / Math.sqrt(D), true);
      });
      const bg = this.device.createBindGroup({
        layout: pl.scoresBatch.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 8 } },
          { binding: 1, resource: { buffer: sc.sqFrom } },
          { binding: 2, resource: { buffer: sc.sqTo } },
          { binding: 3, resource: { buffer: sc.scoresBase } }
        ]
      });
      ops.push({ pipeline: pl.scoresBatch, bg, wx: 4, wy: 4, wz: batchSize });
    }

    {
      const uOff = pushUniform(dv => {
        dv.setUint32(0, D, true);
        dv.setFloat32(4, Math.sqrt(D), true);
      });
      const bg = this.device.createBindGroup({
        layout: pl.policyPromo.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 8 } },
          { binding: 1, resource: { buffer: sc.scoresBase } },
          { binding: 2, resource: { buffer: sc.sqTo } },
          { binding: 3, resource: { buffer: w['promo_bias_proj.weight'].buf } },
          { binding: 4, resource: { buffer: sc.allLogits } }
        ]
      });
      ops.push({ pipeline: pl.policyPromo, bg, wx: 68, wy: batchSize, wz: 1 });
    }

    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniformData, 0, slot * UNIFORM_STRIDE);
    this.bindGroups = ops;
    this.lastBatchSize = batchSize;
  }

  async forwardBatch(boardTokens, eloVecs, batchSize, sameBoard = false) {
    if (this.lost) throw new Error('WebGPU device lost');
    this._ensureScratch(batchSize);
    if (this.lastBatchSize !== batchSize || !this.bindGroups) {
      this._buildPlan(batchSize, sameBoard);
    }

    if (sameBoard && batchSize > 1) {
      const single = boardTokens.subarray(0, 64 * 96);
      const expanded = new Float32Array(batchSize * 64 * 96);
      for (let b = 0; b < batchSize; b++) expanded.set(single, b * 64 * 96);
      this.device.queue.writeBuffer(this.scratch.boardTokens, 0, expanded);
    } else {
      this.device.queue.writeBuffer(this.scratch.boardTokens, 0, boardTokens, 0, batchSize * 64 * 96);
    }
    this.device.queue.writeBuffer(this.scratch.eloVecs, 0, eloVecs, 0, batchSize * 256);

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    for (let i = 0; i < this.bindGroups.length; i++) {
      const op = this.bindGroups[i];
      pass.setPipeline(op.pipeline);
      pass.setBindGroup(0, op.bg);
      pass.dispatchWorkgroups(op.wx, op.wy, op.wz);
    }
    pass.end();

    const outBytes = batchSize * 4352 * 4;
    encoder.copyBufferToBuffer(this.scratch.allLogits, 0, this.scratch.readback, 0, outBytes);
    this.device.queue.submit([encoder.finish()]);

    await this.scratch.readback.mapAsync(GPUMapMode.READ, 0, outBytes);
    const out = new Float32Array(this.scratch.readback.getMappedRange(0, outBytes)).slice();
    this.scratch.readback.unmap();
    return out;
  }

  destroy() {
    this.lost = true;
    for (const entry of Object.values(this.weights || {})) entry?.buf?.destroy?.();
    for (const buf of Object.values(this.scratch || {})) buf?.destroy?.();
    this.uniformBuffer?.destroy?.();
    this.dummyBias?.destroy?.();
    this.device?.destroy?.();
    this.weights = {};
    this.scratch = null;
    this.bindGroups = null;
  }
}
