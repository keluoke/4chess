/**
 * WebGPU Compute Backend for Maia-3 Chessformer (Round-2)
 * - Exclusive submission mutex (_submitQueue) + guaranteed readback.unmap()
 * - BM=64, BN=64, BK=16 4x4 register-tiled MatMul + dedicated GEMV for small M
 * - Fused QKV projection + Fused MHA + GPU sameBoard projection sharing
 * - Legal-moves-only Policy Head (reads back only legal move logits)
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

const SHADER_MATMUL_64 = (isF16) => /* wgsl */ `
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

var<workgroup> tileA: array<f32, 1024>; // 64 x 16
var<workgroup> tileB: array<f32, 1024>; // 64 x 16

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
  let rowBase = wid.y * 64u + ty * 4u;
  let colBase = wid.x * 64u + tx * 4u;

  var c0 = vec4<f32>(0.0);
  var c1 = vec4<f32>(0.0);
  var c2 = vec4<f32>(0.0);
  var c3 = vec4<f32>(0.0);

  let tid = ty * 16u + tx; // 0..255
  let loadRow = tid >> 2u; // 0..63
  let loadCol = (tid & 3u) * 4u; // 0, 4, 8, 12

  let K = p.K;
  let N = p.N;
  let M = p.M;
  let aRowGlobal = wid.y * 64u + loadRow;
  let bColGlobal = wid.x * 64u + loadRow;

  for (var kb: u32 = 0u; kb < K; kb += 16u) {
    let ak = kb + loadCol;
    let aTileOff = loadRow * 16u + loadCol;
    if (aRowGlobal < M && ak + 3u < K) {
      let aIdx = aRowGlobal * K + ak;
      tileA[aTileOff] = A[aIdx];
      tileA[aTileOff + 1u] = A[aIdx + 1u];
      tileA[aTileOff + 2u] = A[aIdx + 2u];
      tileA[aTileOff + 3u] = A[aIdx + 3u];
    } else {
      var a0: f32 = 0.0; var a1: f32 = 0.0; var a2: f32 = 0.0; var a3: f32 = 0.0;
      if (aRowGlobal < M) {
        let baseA = aRowGlobal * K + ak;
        if (ak < K) { a0 = A[baseA]; }
        if (ak + 1u < K) { a1 = A[baseA + 1u]; }
        if (ak + 2u < K) { a2 = A[baseA + 2u]; }
        if (ak + 3u < K) { a3 = A[baseA + 3u]; }
      }
      tileA[aTileOff] = a0;
      tileA[aTileOff + 1u] = a1;
      tileA[aTileOff + 2u] = a2;
      tileA[aTileOff + 3u] = a3;
    }

    let bk = kb + loadCol;
    let bTileOff = loadRow * 16u + loadCol;
    if (bColGlobal < N && bk + 3u < K) {
      ${isF16 ? `
      let uOff = (bColGlobal * K + bk) >> 1u;
      let p0 = unpack2x16float(B[uOff]);
      let p1 = unpack2x16float(B[uOff + 1u]);
      tileB[bTileOff] = p0.x;
      tileB[bTileOff + 1u] = p0.y;
      tileB[bTileOff + 2u] = p1.x;
      tileB[bTileOff + 3u] = p1.y;
      ` : `
      let bIdx = bColGlobal * K + bk;
      tileB[bTileOff] = B[bIdx];
      tileB[bTileOff + 1u] = B[bIdx + 1u];
      tileB[bTileOff + 2u] = B[bIdx + 2u];
      tileB[bTileOff + 3u] = B[bIdx + 3u];
      `}
    } else {
      var b0: f32 = 0.0; var b1: f32 = 0.0; var b2: f32 = 0.0; var b3: f32 = 0.0;
      ${isF16 ? `
      if (bColGlobal < N) {
        if (bk + 1u < K) {
          let p0 = unpack2x16float(B[(bColGlobal * K + bk) >> 1u]);
          b0 = p0.x; b1 = p0.y;
        }
        if (bk + 3u < K) {
          let p1 = unpack2x16float(B[(bColGlobal * K + bk + 2u) >> 1u]);
          b2 = p1.x; b3 = p1.y;
        }
      }
      ` : `
      if (bColGlobal < N) {
        let baseB = bColGlobal * K + bk;
        if (bk < K) { b0 = B[baseB]; }
        if (bk + 1u < K) { b1 = B[baseB + 1u]; }
        if (bk + 2u < K) { b2 = B[baseB + 2u]; }
        if (bk + 3u < K) { b3 = B[baseB + 3u]; }
      }
      `}
      tileB[bTileOff] = b0;
      tileB[bTileOff + 1u] = b1;
      tileB[bTileOff + 2u] = b2;
      tileB[bTileOff + 3u] = b3;
    }

    workgroupBarrier();

    let aOff0 = (ty * 4u) * 16u;
    let aOff1 = aOff0 + 16u;
    let aOff2 = aOff0 + 32u;
    let aOff3 = aOff0 + 48u;
    let bOff0 = (tx * 4u) * 16u;
    let bOff1 = bOff0 + 16u;
    let bOff2 = bOff0 + 32u;
    let bOff3 = bOff0 + 48u;

    for (var k: u32 = 0u; k < 16u; k++) {
      let bv = vec4<f32>(tileB[bOff0 + k], tileB[bOff1 + k], tileB[bOff2 + k], tileB[bOff3 + k]);
      c0 = fma(vec4<f32>(tileA[aOff0 + k]), bv, c0);
      c1 = fma(vec4<f32>(tileA[aOff1 + k]), bv, c1);
      c2 = fma(vec4<f32>(tileA[aOff2 + k]), bv, c2);
      c3 = fma(vec4<f32>(tileA[aOff3 + k]), bv, c3);
    }

    workgroupBarrier();
  }

  let addRes = (p.flags & 1u) != 0u;
  let addBias = (p.flags & 2u) != 0u;
  let fuseGelu = (p.flags & 4u) != 0u;
  let addRowBias = (p.flags & 8u) != 0u;

  var rows = array<vec4<f32>, 4>(c0, c1, c2, c3);
  for (var dr: u32 = 0u; dr < 4u; dr++) {
    let r = rowBase + dr;
    if (r >= M) { continue; }
    let rowVec = rows[dr];
    let itemIdx = r / p.rowsPerItem;
    for (var dc: u32 = 0u; dc < 4u; dc++) {
      let c = colBase + dc;
      if (c >= N) { continue; }
      var val = rowVec[dc];
      if (addBias) { val += bias[c]; }
      if (addRowBias) { val += bias[itemIdx * N + c]; }
      if (fuseGelu) { val = gelu(val); }
      let oIdx = r * N + c;
      if (addRes) { val += O[oIdx]; }
      O[oIdx] = val;
    }
  }
}
`;

const SHADER_GEMV = (isF16) => /* wgsl */ `
struct Params {
  M: u32,
  N: u32,
  K: u32,
  flags: u32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> A: array<f32>;
@group(0) @binding(2) var<storage, read> B: array<${isF16 ? 'u32' : 'f32'}>;
@group(0) @binding(3) var<storage, read> bias: array<f32>;
@group(0) @binding(4) var<storage, read_write> O: array<f32>;

var<workgroup> sRed: array<f32, 64>;

fn gelu(x: f32) -> f32 {
  let z = clamp(0.7978845608 * (x + 0.044715 * x * x * x), -10.0, 10.0);
  return 0.5 * x * (1.0 + tanh(z));
}

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let n = wid.x;
  let m = wid.y;
  let tid = lid.x;
  let K = p.K;
  let N = p.N;
  let aOff = m * K;
  let bOff = n * K;

  var acc: f32 = 0.0;
  ${isF16 ? `
  let pairs = K >> 1u;
  let bPairOff = bOff >> 1u;
  for (var kp: u32 = tid; kp < pairs; kp += 64u) {
    let bv = unpack2x16float(B[bPairOff + kp]);
    let k = kp << 1u;
    acc = fma(A[aOff + k], bv.x, acc);
    acc = fma(A[aOff + k + 1u], bv.y, acc);
  }
  ` : `
  for (var k: u32 = tid; k < K; k += 64u) {
    acc = fma(A[aOff + k], B[bOff + k], acc);
  }
  `}
  sRed[tid] = acc;
  workgroupBarrier();

  for (var s: u32 = 32u; s > 0u; s >>= 1u) {
    if (tid < s) { sRed[tid] += sRed[tid + s]; }
    workgroupBarrier();
  }

  if (tid == 0u) {
    var val = sRed[0];
    if ((p.flags & 2u) != 0u) { val += bias[n]; }
    if ((p.flags & 4u) != 0u) { val = gelu(val); }
    let oIdx = m * N + n;
    if ((p.flags & 1u) != 0u) { val += O[oIdx]; }
    O[oIdx] = val;
  }
}
`;

const SHADER_BROADCAST_ADD_ELO = /* wgsl */ `
struct Params {
  D: u32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> boardProj: array<f32>;
@group(0) @binding(2) var<storage, read> eloBias: array<f32>;
@group(0) @binding(3) var<storage, read_write> X: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let d = wid.x * 64u + lid.x;
  let sq = wid.y;
  let b = wid.z;
  let D = p.D;
  if (d >= D) { return; }
  X[(b * 64u + sq) * D + d] = boardProj[sq * D + d] + eloBias[b * D + d];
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
@group(0) @binding(1) var<storage, read> QKV: array<f32>;
@group(0) @binding(2) var<storage, read> gabBias: array<f32>;
@group(0) @binding(3) var<storage, read_write> saOut: array<f32>;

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
  let qkvStride = 3u * D;
  let rowQkv = (b * 64u + i) * qkvStride + hOffset;
  let gabBase = (b * p.numHeads + h) * 4096u + i * 64u;

  var qVec: array<f32, 32>;
  for (var k: u32 = 0u; k < headDim; k++) {
    qVec[k] = QKV[rowQkv + k];
    sKV[i * headDim + k] = QKV[rowQkv + D + k];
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
    sKV[i * headDim + k] = QKV[rowQkv + 2u * D + k];
  }
  workgroupBarrier();

  let outOff = (b * 64u + i) * D + hOffset;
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

const SHADER_POLICY_LEGAL = /* wgsl */ `
struct Params {
  D: u32,
  invSqrtD: f32,
  sqrtD: f32,
};

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> sqFrom: array<f32>;
@group(0) @binding(2) var<storage, read> sqTo: array<f32>;
@group(0) @binding(3) var<storage, read> promoW: array<f32>;
@group(0) @binding(4) var<storage, read> legalSpecs: array<vec4<u32>>;
@group(0) @binding(5) var<storage, read_write> legalLogits: array<f32>;

var<workgroup> sDot: array<f32, 64>;
var<workgroup> sPromo: array<f32, 64>;

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>
) {
  let spec = legalSpecs[wid.x];
  let b = spec.x;
  let fromSq = spec.y;
  let toSq = spec.z;
  let promo = spec.w;
  let tid = lid.x;
  let D = p.D;
  let fromOff = (b * 64u + fromSq) * D;
  let toOff = (b * 64u + toSq) * D;

  var dot: f32 = 0.0;
  var pDot: f32 = 0.0;
  let hasPromo = promo < 4u;
  let wOff = select(0u, promo * D, hasPromo);

  for (var k: u32 = tid; k < D; k += 64u) {
    let tVal = sqTo[toOff + k];
    dot = fma(sqFrom[fromOff + k], tVal, dot);
    if (hasPromo) {
      pDot = fma(promoW[wOff + k], tVal, pDot);
    }
  }
  sDot[tid] = dot;
  sPromo[tid] = pDot;
  workgroupBarrier();

  for (var s: u32 = 32u; s > 0u; s >>= 1u) {
    if (tid < s) {
      sDot[tid] += sDot[tid + s];
      sPromo[tid] += sPromo[tid + s];
    }
    workgroupBarrier();
  }

  if (tid == 0u) {
    var val = sDot[0] * p.invSqrtD;
    if (hasPromo) {
      val += sPromo[0] * p.sqrtD;
    }
    legalLogits[wid.x] = val;
  }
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
    this.legalCapacity = 0;
    this.lastPlanKey = '';
    this.layerOps = null;
    this.legalOp = null;
    this.uniformBuffer = null;
    this.legalUniformBuffer = null;
    this._submitQueue = Promise.resolve();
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

    const [matmulF32, matmulF16, gemvF32, gemvF16, broadcastElo, mhaFused, rmsNorm, layerNorm, meanPool, policyLegal] = await Promise.all([
      createPipeline(SHADER_MATMUL_64(false)),
      createPipeline(SHADER_MATMUL_64(true)),
      createPipeline(SHADER_GEMV(false)),
      createPipeline(SHADER_GEMV(true)),
      createPipeline(SHADER_BROADCAST_ADD_ELO),
      createPipeline(SHADER_MHA_FUSED),
      createPipeline(SHADER_RMSNORM),
      createPipeline(SHADER_LAYERNORM),
      createPipeline(SHADER_MEAN_POOL),
      createPipeline(SHADER_POLICY_LEGAL)
    ]);

    const pipelines = { matmulF32, matmulF16, gemvF32, gemvF16, broadcastElo, mhaFused, rmsNorm, layerNorm, meanPool, policyLegal };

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
    backend._ensureScratch(1, 256);
    return backend;
  }

  _ensureScratch(neededBatch, neededLegals) {
    const needBatchResize = neededBatch > this.batchCapacity || !this.scratch;
    const needLegalResize = neededLegals > this.legalCapacity || !this.scratch;
    if (!needBatchResize && !needLegalResize) return;

    if (needBatchResize) {
      if (this.scratch) {
        for (const buf of Object.values(this.scratch)) buf?.destroy?.();
      }
      this.uniformBuffer?.destroy?.();
      this.legalUniformBuffer?.destroy?.();

      const batchCap = Math.max(neededBatch, 1);
      const legalCap = Math.max(neededLegals, batchCap * 128, 256);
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
        boardProj: mkBuf(64 * D),
        X: mkBuf(batchCap * 64 * D),
        QKV: mkBuf(batchCap * 64 * 3 * D),
        saOut: mkBuf(batchCap * 64 * D),
        sqFrom: mkBuf(batchCap * 64 * D),
        sqTo: mkBuf(batchCap * 64 * D),
        y1: pDim ? mkBuf(batchCap * 64 * pDim) : null,
        xMean: mkBuf(batchCap * D),
        sm2Out: mkBuf(batchCap * sm2OutDim),
        sm3Out: mkBuf(batchCap * sm3OutDim),
        gabBias: mkBuf(batchCap * numHeads * 4096),
        ffMid: mkBuf(batchCap * 64 * ffDim),
        legalSpecs: mkBuf(legalCap * 4, GPUBufferUsage.COPY_DST),
        legalLogits: mkBuf(legalCap, GPUBufferUsage.COPY_SRC),
        readback: this.device.createBuffer({
          size: alignUp(legalCap * 4, 4),
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
        })
      };

      const totalSlots = numBlocks * 14 + 16;
      this.uniformBuffer = this.device.createBuffer({
        size: totalSlots * UNIFORM_STRIDE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      this.legalUniformBuffer = this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      const dv = new DataView(new ArrayBuffer(16));
      dv.setUint32(0, D, true);
      dv.setFloat32(4, 1.0 / Math.sqrt(D), true);
      dv.setFloat32(8, Math.sqrt(D), true);
      this.device.queue.writeBuffer(this.legalUniformBuffer, 0, dv.buffer);

      this.batchCapacity = batchCap;
      this.legalCapacity = legalCap;
      this.lastPlanKey = '';
      this.layerOps = null;
      this._buildLegalOp();
    } else if (needLegalResize) {
      this.scratch.legalSpecs?.destroy?.();
      this.scratch.legalLogits?.destroy?.();
      this.scratch.readback?.destroy?.();
      const legalCap = Math.max(neededLegals, this.legalCapacity * 2);
      this.scratch.legalSpecs = this.device.createBuffer({
        size: alignUp(legalCap * 16, 4),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      this.scratch.legalLogits = this.device.createBuffer({
        size: alignUp(legalCap * 4, 4),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      });
      this.scratch.readback = this.device.createBuffer({
        size: alignUp(legalCap * 4, 4),
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
      });
      this.legalCapacity = legalCap;
      this._buildLegalOp();
    }
  }

  _buildLegalOp() {
    const sc = this.scratch;
    const bg = this.device.createBindGroup({
      layout: this.pipelines.policyLegal.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.legalUniformBuffer } },
        { binding: 1, resource: { buffer: sc.sqFrom } },
        { binding: 2, resource: { buffer: sc.sqTo } },
        { binding: 3, resource: { buffer: this.weights['promo_bias_proj.weight'].buf } },
        { binding: 4, resource: { buffer: sc.legalSpecs } },
        { binding: 5, resource: { buffer: sc.legalLogits } }
      ]
    });
    this.legalOp = { pipeline: this.pipelines.policyLegal, bg };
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
      // Use dedicated GEMV only when M <= 8 and K is large enough (avoid huge dispatch on 5M gab_weight N=4096, K=64)
      if (M <= 8 && K >= 128 && N <= 2048 && (flags & 8) === 0) {
        const pipeline = weight.f16 ? pl.gemvF16 : pl.gemvF32;
        const uOff = pushUniform(dv => {
          dv.setUint32(0, M, true);
          dv.setUint32(4, N, true);
          dv.setUint32(8, K, true);
          dv.setUint32(12, flags, true);
        });
        const bg = this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 16 } },
            { binding: 1, resource: { buffer: A } },
            { binding: 2, resource: { buffer: weight.buf } },
            { binding: 3, resource: { buffer: biasBuf || this.dummyBias } },
            { binding: 4, resource: { buffer: O } }
          ]
        });
        ops.push({ pipeline, bg, wx: N, wy: M, wz: 1 });
        return;
      }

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
      ops.push({ pipeline, bg, wx: Math.ceil(N / 64), wy: Math.ceil(M / 64), wz: 1 });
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

    // Token projection (split board + elo, with GPU sameBoard broadcast)
    addMatmul(sc.eloVecs, 'tp_elo_w', w['token_projection.bias'].buf, sc.eloBias, batchSize, D, 256, 2);
    if (sameBoard && batchSize > 1) {
      addMatmul(sc.boardTokens, 'tp_board_w', null, sc.boardProj, 64, D, 96, 0);
      const uOff = pushUniform(dv => dv.setUint32(0, D, true));
      const bg = this.device.createBindGroup({
        layout: pl.broadcastElo.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer, offset: uOff, size: 4 } },
          { binding: 1, resource: { buffer: sc.boardProj } },
          { binding: 2, resource: { buffer: sc.eloBias } },
          { binding: 3, resource: { buffer: sc.X } }
        ]
      });
      ops.push({ pipeline: pl.broadcastElo, bg, wx: Math.ceil(D / 64), wy: 64, wz: batchSize });
    } else {
      addMatmul(sc.boardTokens, 'tp_board_w', sc.eloBias, sc.X, rowsTotal, D, 96, 8, 64);
    }

    for (let b = 0; b < numBlocks; b++) {
      const pfx = `transformer.layers.${b}`;
      // Fused QKV projection: [rowsTotal, D] @ [3*D, D]^T -> [rowsTotal, 3*D]
      addMatmul(sc.X, `${pfx}.self_attn.mha.in_proj_weight`, null, sc.QKV, rowsTotal, 3 * D, D, 0);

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

      // Fused MHA reading packed QKV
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
            { binding: 1, resource: { buffer: sc.QKV } },
            { binding: 2, resource: { buffer: sc.gabBias } },
            { binding: 3, resource: { buffer: sc.saOut } }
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

    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniformData, 0, slot * UNIFORM_STRIDE);
    this.layerOps = ops;
    this.lastPlanKey = `${batchSize}|${sameBoard ? 1 : 0}`;
  }

  forwardBatch(boardTokens, eloVecs, batchSize, sameBoard = false, legalSpecs = null, numLegal = 0) {
    const run = async () => {
      if (this.lost) throw new Error('WebGPU device lost');
      if (!legalSpecs || numLegal <= 0) {
        return new Float32Array(0);
      }

      this._ensureScratch(batchSize, numLegal);
      const planKey = `${batchSize}|${sameBoard ? 1 : 0}`;
      if (this.lastPlanKey !== planKey || !this.layerOps) {
        this._buildPlan(batchSize, sameBoard);
      }

      const btFloats = (sameBoard ? 1 : batchSize) * 64 * 96;
      this.device.queue.writeBuffer(this.scratch.boardTokens, 0, boardTokens, 0, btFloats);
      this.device.queue.writeBuffer(this.scratch.eloVecs, 0, eloVecs, 0, batchSize * 256);
      this.device.queue.writeBuffer(this.scratch.legalSpecs, 0, legalSpecs, 0, numLegal * 4);

      const encoder = this.device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      const ops = this.layerOps;
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        pass.setPipeline(op.pipeline);
        pass.setBindGroup(0, op.bg);
        pass.dispatchWorkgroups(op.wx, op.wy, op.wz);
      }
      pass.setPipeline(this.legalOp.pipeline);
      pass.setBindGroup(0, this.legalOp.bg);
      pass.dispatchWorkgroups(numLegal, 1, 1);
      pass.end();

      const outBytes = numLegal * 4;
      encoder.copyBufferToBuffer(this.scratch.legalLogits, 0, this.scratch.readback, 0, outBytes);
      this.device.queue.submit([encoder.finish()]);

      try {
        await this.scratch.readback.mapAsync(GPUMapMode.READ, 0, outBytes);
        return new Float32Array(this.scratch.readback.getMappedRange(0, outBytes)).slice();
      } finally {
        try { this.scratch.readback?.unmap(); } catch {}
      }
    };

    const p = this._submitQueue.then(run, run);
    this._submitQueue = p.catch(() => {});
    return p;
  }

  destroy() {
    this.lost = true;
    for (const entry of Object.values(this.weights || {})) entry?.buf?.destroy?.();
    for (const buf of Object.values(this.scratch || {})) buf?.destroy?.();
    this.uniformBuffer?.destroy?.();
    this.legalUniformBuffer?.destroy?.();
    this.dummyBias?.destroy?.();
    this.device?.destroy?.();
    this.weights = {};
    this.scratch = null;
    this.layerOps = null;
    this.legalOp = null;
  }
}
