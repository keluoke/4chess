#include <wasm_simd128.h>

static inline float hsum_f32x4(v128_t v) {
  v128_t shuf = wasm_i32x4_shuffle(v, v, 2, 3, 0, 1);
  v128_t sums = wasm_f32x4_add(v, shuf);
  shuf = wasm_i32x4_shuffle(sums, sums, 1, 0, 3, 2);
  sums = wasm_f32x4_add(sums, shuf);
  return wasm_f32x4_extract_lane(sums, 0);
}

static inline float hmax_f32x4(v128_t v) {
  v128_t shuf = wasm_i32x4_shuffle(v, v, 2, 3, 0, 1);
  v128_t m = wasm_f32x4_max(v, shuf);
  shuf = wasm_i32x4_shuffle(m, m, 1, 0, 3, 2);
  m = wasm_f32x4_max(m, shuf);
  return wasm_f32x4_extract_lane(m, 0);
}

static inline v128_t fast_exp_f32x4(v128_t x) {
  const v128_t lo = wasm_f32x4_splat(-87.33654475f);
  const v128_t hi = wasm_f32x4_splat(88.72283935f);
  x = wasm_f32x4_max(wasm_f32x4_min(x, hi), lo);

  const v128_t log2e = wasm_f32x4_splat(1.4426950408889634f);
  const v128_t ln2_hi = wasm_f32x4_splat(0.693145751953125f);
  const v128_t ln2_lo = wasm_f32x4_splat(1.428606765330187e-6f);

  v128_t k = wasm_f32x4_nearest(wasm_f32x4_mul(x, log2e));
  v128_t r = wasm_f32x4_sub(x, wasm_f32x4_mul(k, ln2_hi));
  r = wasm_f32x4_sub(r, wasm_f32x4_mul(k, ln2_lo));

  v128_t p = wasm_f32x4_splat(0.0013888889f);
  p = wasm_f32x4_add(wasm_f32x4_mul(p, r), wasm_f32x4_splat(0.008333334f));
  p = wasm_f32x4_add(wasm_f32x4_mul(p, r), wasm_f32x4_splat(0.041666668f));
  p = wasm_f32x4_add(wasm_f32x4_mul(p, r), wasm_f32x4_splat(0.16666667f));
  p = wasm_f32x4_add(wasm_f32x4_mul(p, r), wasm_f32x4_splat(0.5f));
  p = wasm_f32x4_add(wasm_f32x4_mul(p, r), wasm_f32x4_splat(1.0f));
  p = wasm_f32x4_add(wasm_f32x4_mul(p, r), wasm_f32x4_splat(1.0f));

  v128_t ki = wasm_i32x4_add(wasm_i32x4_trunc_sat_f32x4(k), wasm_i32x4_splat(127));
  v128_t pow2k = wasm_i32x4_shl(ki, 23);
  return wasm_f32x4_mul(p, pow2k);
}

static inline v128_t fast_tanh_f32x4(v128_t x) {
  v128_t abs_x = wasm_f32x4_abs(x);
  v128_t neg2a = wasm_f32x4_mul(abs_x, wasm_f32x4_splat(-2.0f));
  v128_t e = fast_exp_f32x4(neg2a);
  v128_t one = wasm_f32x4_splat(1.0f);
  v128_t t = wasm_f32x4_div(wasm_f32x4_sub(one, e), wasm_f32x4_add(one, e));
  // Clamp |x| >= 9.1 to 1.0
  v128_t sat = wasm_f32x4_ge(abs_x, wasm_f32x4_splat(9.1f));
  t = wasm_v128_bitselect(one, t, sat);
  // Restore sign bit
  v128_t sign_mask = wasm_i32x4_splat(0x80000000);
  v128_t sign = wasm_v128_and(x, sign_mask);
  return wasm_v128_or(t, sign);
}

static inline v128_t gelu_f32x4(v128_t x) {
  v128_t x2 = wasm_f32x4_mul(x, x);
  v128_t x3 = wasm_f32x4_mul(x2, x);
  v128_t inner = wasm_f32x4_add(x, wasm_f32x4_mul(wasm_f32x4_splat(0.044715f), x3));
  v128_t z = wasm_f32x4_mul(wasm_f32x4_splat(0.7978845608f), inner);
  v128_t th = fast_tanh_f32x4(z);
  v128_t half_x = wasm_f32x4_mul(wasm_f32x4_splat(0.5f), x);
  return wasm_f32x4_mul(half_x, wasm_f32x4_add(wasm_f32x4_splat(1.0f), th));
}

void fp16_to_f32(float* dst, const unsigned short* src, int n) {
  for (int i = 0; i < n; i++) {
    unsigned int h = src[i];
    unsigned int sign = (h & 0x8000u) << 16;
    unsigned int exp = (h >> 10) & 0x1fu;
    unsigned int mant = h & 0x03ffu;
    unsigned int bits;
    if (exp == 0) {
      if (mant == 0) {
        bits = sign;
      } else {
        int e = 0;
        while ((mant & 0x0400u) == 0) {
          mant <<= 1;
          e--;
        }
        mant &= 0x03ffu;
        bits = sign | ((unsigned int)(e + 1 + 112) << 23) | (mant << 13);
      }
    } else if (exp == 31) {
      bits = sign | 0x7f800000u | (mant << 13);
    } else {
      bits = sign | ((exp + 112u) << 23) | (mant << 13);
    }
    union { unsigned int u; float f; } u;
    u.u = bits;
    dst[i] = u.f;
  }
}

void pack_b_n8(float* dst, const float* src, int N, int K) {
  int jb = 0;
  for (; jb + 8 <= N; jb += 8) {
    float* d = dst + (jb >> 3) * K * 8;
    const float* s0 = src + (jb + 0) * K;
    const float* s1 = src + (jb + 1) * K;
    const float* s2 = src + (jb + 2) * K;
    const float* s3 = src + (jb + 3) * K;
    const float* s4 = src + (jb + 4) * K;
    const float* s5 = src + (jb + 5) * K;
    const float* s6 = src + (jb + 6) * K;
    const float* s7 = src + (jb + 7) * K;
    for (int k = 0; k < K; k++) {
      d[0] = s0[k]; d[1] = s1[k]; d[2] = s2[k]; d[3] = s3[k];
      d[4] = s4[k]; d[5] = s5[k]; d[6] = s6[k]; d[7] = s7[k];
      d += 8;
    }
  }
  if (jb < N) {
    int rem = N - jb;
    float* d = dst + (jb >> 3) * K * 8;
    for (int k = 0; k < K; k++) {
      for (int c = 0; c < 8; c++) {
        d[c] = (c < rem) ? src[(jb + c) * K + k] : 0.0f;
      }
      d += 8;
    }
  }
}

void gelu_inplace(float* x, int n) {
  int i = 0;
  for (; i + 4 <= n; i += 4) {
    v128_t vx = wasm_v128_load(x + i);
    wasm_v128_store(x + i, gelu_f32x4(vx));
  }
  for (; i < n; i++) {
    v128_t vx = wasm_f32x4_splat(x[i]);
    x[i] = wasm_f32x4_extract_lane(gelu_f32x4(vx), 0);
  }
}

void rmsnorm_rows(float* X, const float* w, int M, int D) {
  const float invD = 1.0f / (float)D;
  for (int i = 0; i < M; i++) {
    float* row = X + i * D;
    v128_t sum_v = wasm_f32x4_splat(0.0f);
    int d = 0;
    for (; d + 4 <= D; d += 4) {
      v128_t vx = wasm_v128_load(row + d);
      sum_v = wasm_f32x4_add(sum_v, wasm_f32x4_mul(vx, vx));
    }
    float sumSq = hsum_f32x4(sum_v);
    for (; d < D; d++) sumSq += row[d] * row[d];
    float invRms = 1.0f / __builtin_sqrtf(sumSq * invD + 1e-5f);
    v128_t v_inv = wasm_f32x4_splat(invRms);
    d = 0;
    for (; d + 4 <= D; d += 4) {
      v128_t vx = wasm_v128_load(row + d);
      v128_t vw = wasm_v128_load(w + d);
      wasm_v128_store(row + d, wasm_f32x4_mul(wasm_f32x4_mul(vx, v_inv), vw));
    }
    for (; d < D; d++) row[d] = row[d] * invRms * w[d];
  }
}

void layernorm_rows(float* X, const float* gamma, const float* beta, int M, int D) {
  const float invD = 1.0f / (float)D;
  for (int i = 0; i < M; i++) {
    float* row = X + i * D;
    v128_t sum_v = wasm_f32x4_splat(0.0f);
    int d = 0;
    for (; d + 4 <= D; d += 4) {
      sum_v = wasm_f32x4_add(sum_v, wasm_v128_load(row + d));
    }
    float mean = hsum_f32x4(sum_v);
    for (; d < D; d++) mean += row[d];
    mean *= invD;

    v128_t v_mean = wasm_f32x4_splat(mean);
    v128_t var_v = wasm_f32x4_splat(0.0f);
    d = 0;
    for (; d + 4 <= D; d += 4) {
      v128_t diff = wasm_f32x4_sub(wasm_v128_load(row + d), v_mean);
      var_v = wasm_f32x4_add(var_v, wasm_f32x4_mul(diff, diff));
    }
    float var = hsum_f32x4(var_v);
    for (; d < D; d++) {
      float diff = row[d] - mean;
      var += diff * diff;
    }
    float invStd = 1.0f / __builtin_sqrtf(var * invD + 1e-5f);
    v128_t v_inv = wasm_f32x4_splat(invStd);
    d = 0;
    for (; d + 4 <= D; d += 4) {
      v128_t vx = wasm_v128_load(row + d);
      v128_t vg = wasm_v128_load(gamma + d);
      v128_t vb = wasm_v128_load(beta + d);
      v128_t norm = wasm_f32x4_mul(wasm_f32x4_sub(vx, v_mean), v_inv);
      wasm_v128_store(row + d, wasm_f32x4_add(wasm_f32x4_mul(norm, vg), vb));
    }
    for (; d < D; d++) row[d] = (row[d] - mean) * invStd * gamma[d] + beta[d];
  }
}

void mean_pool_batch(float* out, const float* X, int batch, int D) {
  const float inv64 = 1.0f / 64.0f;
  const v128_t v_inv64 = wasm_f32x4_splat(inv64);
  for (int b = 0; b < batch; b++) {
    const float* xb = X + b * 64 * D;
    float* ob = out + b * D;
    int d = 0;
    for (; d + 4 <= D; d += 4) {
      v128_t acc = wasm_f32x4_splat(0.0f);
      const float* p = xb + d;
      for (int i = 0; i < 64; i++) {
        acc = wasm_f32x4_add(acc, wasm_v128_load(p));
        p += D;
      }
      wasm_v128_store(ob + d, wasm_f32x4_mul(acc, v_inv64));
    }
    for (; d < D; d++) {
      float sum = 0.0f;
      for (int i = 0; i < 64; i++) sum += xb[i * D + d];
      ob[d] = sum * inv64;
    }
  }
}

void add_row_bias_batch(float* X, const float* rowBias, int batch, int rowsPerItem, int D) {
  for (int b = 0; b < batch; b++) {
    const float* rb = rowBias + b * D;
    float* xb = X + b * rowsPerItem * D;
    for (int r = 0; r < rowsPerItem; r++) {
      float* row = xb + r * D;
      int d = 0;
      for (; d + 4 <= D; d += 4) {
        wasm_v128_store(row + d, wasm_f32x4_add(wasm_v128_load(row + d), wasm_v128_load(rb + d)));
      }
      for (; d < D; d++) row[d] += rb[d];
    }
  }
}

void sgemm_packed(float* out, const float* A, const float* B_packed, const float* bias, int M, int N, int K, int flags) {
  const int add_residual = flags & 1;
  const int add_bias = flags & 2;
  const int fuse_gelu = flags & 4;
  const int nb = (N + 7) >> 3;
  const int KC = 256;

  for (int kb = 0; kb < K; kb += KC) {
    const int klen = (kb + KC <= K) ? KC : (K - kb);
    const int is_first = (kb == 0);
    const int is_last = (kb + KC >= K);

    for (int jb = 0; jb < nb; jb++) {
      const int j0 = jb << 3;
      const float* bp_base = B_packed + (jb * K + kb) * 8;
      const int full_cols = (j0 + 8 <= N);
      const int rem_cols = N - j0;

      v128_t vb_bias0 = wasm_f32x4_splat(0.0f);
      v128_t vb_bias1 = wasm_f32x4_splat(0.0f);
      if (is_last && add_bias) {
        if (full_cols) {
          vb_bias0 = wasm_v128_load(bias + j0);
          vb_bias1 = wasm_v128_load(bias + j0 + 4);
        } else {
          float tmp[8] = {0};
          for (int c = 0; c < rem_cols; c++) tmp[c] = bias[j0 + c];
          vb_bias0 = wasm_v128_load(tmp);
          vb_bias1 = wasm_v128_load(tmp + 4);
        }
      }

      int i = 0;
      for (; i + 4 <= M; i += 4) {
        const float* a0 = A + (i + 0) * K + kb;
        const float* a1 = a0 + K;
        const float* a2 = a1 + K;
        const float* a3 = a2 + K;
        float* o0 = out + (i + 0) * N + j0;
        float* o1 = o0 + N;
        float* o2 = o1 + N;
        float* o3 = o2 + N;

        v128_t c00, c01, c10, c11, c20, c21, c30, c31;
        if (!is_first || add_residual) {
          if (full_cols) {
            c00 = wasm_v128_load(o0); c01 = wasm_v128_load(o0 + 4);
            c10 = wasm_v128_load(o1); c11 = wasm_v128_load(o1 + 4);
            c20 = wasm_v128_load(o2); c21 = wasm_v128_load(o2 + 4);
            c30 = wasm_v128_load(o3); c31 = wasm_v128_load(o3 + 4);
          } else {
            float tmp[4][8] = {{0}};
            float* outs[4] = { o0, o1, o2, o3 };
            for (int r = 0; r < 4; r++) {
              for (int c = 0; c < rem_cols; c++) tmp[r][c] = outs[r][c];
            }
            c00 = wasm_v128_load(tmp[0]); c01 = wasm_v128_load(tmp[0] + 4);
            c10 = wasm_v128_load(tmp[1]); c11 = wasm_v128_load(tmp[1] + 4);
            c20 = wasm_v128_load(tmp[2]); c21 = wasm_v128_load(tmp[2] + 4);
            c30 = wasm_v128_load(tmp[3]); c31 = wasm_v128_load(tmp[3] + 4);
          }
        } else {
          c00 = wasm_f32x4_splat(0.0f); c01 = wasm_f32x4_splat(0.0f);
          c10 = wasm_f32x4_splat(0.0f); c11 = wasm_f32x4_splat(0.0f);
          c20 = wasm_f32x4_splat(0.0f); c21 = wasm_f32x4_splat(0.0f);
          c30 = wasm_f32x4_splat(0.0f); c31 = wasm_f32x4_splat(0.0f);
        }

        const float* bp = bp_base;
        int k = 0;
        for (; k + 4 <= klen; k += 4) {
          for (int u = 0; u < 4; u++) {
            v128_t vb0 = wasm_v128_load(bp);
            v128_t vb1 = wasm_v128_load(bp + 4);
            v128_t va0 = wasm_f32x4_splat(a0[k + u]);
            v128_t va1 = wasm_f32x4_splat(a1[k + u]);
            v128_t va2 = wasm_f32x4_splat(a2[k + u]);
            v128_t va3 = wasm_f32x4_splat(a3[k + u]);
            c00 = wasm_f32x4_add(c00, wasm_f32x4_mul(va0, vb0));
            c01 = wasm_f32x4_add(c01, wasm_f32x4_mul(va0, vb1));
            c10 = wasm_f32x4_add(c10, wasm_f32x4_mul(va1, vb0));
            c11 = wasm_f32x4_add(c11, wasm_f32x4_mul(va1, vb1));
            c20 = wasm_f32x4_add(c20, wasm_f32x4_mul(va2, vb0));
            c21 = wasm_f32x4_add(c21, wasm_f32x4_mul(va2, vb1));
            c30 = wasm_f32x4_add(c30, wasm_f32x4_mul(va3, vb0));
            c31 = wasm_f32x4_add(c31, wasm_f32x4_mul(va3, vb1));
            bp += 8;
          }
        }
        for (; k < klen; k++) {
          v128_t vb0 = wasm_v128_load(bp);
          v128_t vb1 = wasm_v128_load(bp + 4);
          v128_t va0 = wasm_f32x4_splat(a0[k]);
          v128_t va1 = wasm_f32x4_splat(a1[k]);
          v128_t va2 = wasm_f32x4_splat(a2[k]);
          v128_t va3 = wasm_f32x4_splat(a3[k]);
          c00 = wasm_f32x4_add(c00, wasm_f32x4_mul(va0, vb0));
          c01 = wasm_f32x4_add(c01, wasm_f32x4_mul(va0, vb1));
          c10 = wasm_f32x4_add(c10, wasm_f32x4_mul(va1, vb0));
          c11 = wasm_f32x4_add(c11, wasm_f32x4_mul(va1, vb1));
          c20 = wasm_f32x4_add(c20, wasm_f32x4_mul(va2, vb0));
          c21 = wasm_f32x4_add(c21, wasm_f32x4_mul(va2, vb1));
          c30 = wasm_f32x4_add(c30, wasm_f32x4_mul(va3, vb0));
          c31 = wasm_f32x4_add(c31, wasm_f32x4_mul(va3, vb1));
          bp += 8;
        }

        if (is_last) {
          if (add_bias) {
            c00 = wasm_f32x4_add(c00, vb_bias0); c01 = wasm_f32x4_add(c01, vb_bias1);
            c10 = wasm_f32x4_add(c10, vb_bias0); c11 = wasm_f32x4_add(c11, vb_bias1);
            c20 = wasm_f32x4_add(c20, vb_bias0); c21 = wasm_f32x4_add(c21, vb_bias1);
            c30 = wasm_f32x4_add(c30, vb_bias0); c31 = wasm_f32x4_add(c31, vb_bias1);
          }
          if (fuse_gelu) {
            c00 = gelu_f32x4(c00); c01 = gelu_f32x4(c01);
            c10 = gelu_f32x4(c10); c11 = gelu_f32x4(c11);
            c20 = gelu_f32x4(c20); c21 = gelu_f32x4(c21);
            c30 = gelu_f32x4(c30); c31 = gelu_f32x4(c31);
          }
        }

        if (full_cols) {
          wasm_v128_store(o0, c00); wasm_v128_store(o0 + 4, c01);
          wasm_v128_store(o1, c10); wasm_v128_store(o1 + 4, c11);
          wasm_v128_store(o2, c20); wasm_v128_store(o2 + 4, c21);
          wasm_v128_store(o3, c30); wasm_v128_store(o3 + 4, c31);
        } else {
          float tmp[4][8];
          wasm_v128_store(tmp[0], c00); wasm_v128_store(tmp[0] + 4, c01);
          wasm_v128_store(tmp[1], c10); wasm_v128_store(tmp[1] + 4, c11);
          wasm_v128_store(tmp[2], c20); wasm_v128_store(tmp[2] + 4, c21);
          wasm_v128_store(tmp[3], c30); wasm_v128_store(tmp[3] + 4, c31);
          float* outs[4] = { o0, o1, o2, o3 };
          for (int r = 0; r < 4; r++) {
            for (int c = 0; c < rem_cols; c++) outs[r][c] = tmp[r][c];
          }
        }
      }

      for (; i < M; i++) {
        const float* a0 = A + i * K + kb;
        float* o0 = out + i * N + j0;
        v128_t c0, c1;
        if (!is_first || add_residual) {
          if (full_cols) {
            c0 = wasm_v128_load(o0); c1 = wasm_v128_load(o0 + 4);
          } else {
            float tmp[8] = {0};
            for (int c = 0; c < rem_cols; c++) tmp[c] = o0[c];
            c0 = wasm_v128_load(tmp); c1 = wasm_v128_load(tmp + 4);
          }
        } else {
          c0 = wasm_f32x4_splat(0.0f); c1 = wasm_f32x4_splat(0.0f);
        }
        const float* bp = bp_base;
        for (int k = 0; k < klen; k++) {
          v128_t va = wasm_f32x4_splat(a0[k]);
          c0 = wasm_f32x4_add(c0, wasm_f32x4_mul(va, wasm_v128_load(bp)));
          c1 = wasm_f32x4_add(c1, wasm_f32x4_mul(va, wasm_v128_load(bp + 4)));
          bp += 8;
        }
        if (is_last) {
          if (add_bias) {
            c0 = wasm_f32x4_add(c0, vb_bias0);
            c1 = wasm_f32x4_add(c1, vb_bias1);
          }
          if (fuse_gelu) {
            c0 = gelu_f32x4(c0);
            c1 = gelu_f32x4(c1);
          }
        }
        if (full_cols) {
          wasm_v128_store(o0, c0);
          wasm_v128_store(o0 + 4, c1);
        } else {
          float tmp[8];
          wasm_v128_store(tmp, c0);
          wasm_v128_store(tmp + 4, c1);
          for (int c = 0; c < rem_cols; c++) o0[c] = tmp[c];
        }
      }
    }
  }
}

static inline float dot_f32(const float* a, const float* b, int K) {
  v128_t acc = wasm_f32x4_splat(0.0f);
  int k = 0;
  for (; k + 4 <= K; k += 4) {
    acc = wasm_f32x4_add(acc, wasm_f32x4_mul(wasm_v128_load(a + k), wasm_v128_load(b + k)));
  }
  float sum = hsum_f32x4(acc);
  for (; k < K; k++) sum += a[k] * b[k];
  return sum;
}

static inline void sgemm_nt_core(
    float* out, const float* A, const float* B, const float* bias,
    int M, int N, int K, int flags, float scale) {
  const int add_residual = flags & 1;
  const int add_bias = flags & 2;

  int i = 0;
  for (; i + 4 <= M; i += 4) {
    const float* a0 = A + i * K;
    const float* a1 = a0 + K;
    const float* a2 = a1 + K;
    const float* a3 = a2 + K;
    float* o0 = out + i * N;
    float* o1 = o0 + N;
    float* o2 = o1 + N;
    float* o3 = o2 + N;

    int j = 0;
    for (; j + 4 <= N; j += 4) {
      const float* b0 = B + j * K;
      const float* b1 = b0 + K;
      const float* b2 = b1 + K;
      const float* b3 = b2 + K;

      v128_t c00 = wasm_f32x4_splat(0.0f), c01 = wasm_f32x4_splat(0.0f), c02 = wasm_f32x4_splat(0.0f), c03 = wasm_f32x4_splat(0.0f);
      v128_t c10 = wasm_f32x4_splat(0.0f), c11 = wasm_f32x4_splat(0.0f), c12 = wasm_f32x4_splat(0.0f), c13 = wasm_f32x4_splat(0.0f);
      v128_t c20 = wasm_f32x4_splat(0.0f), c21 = wasm_f32x4_splat(0.0f), c22 = wasm_f32x4_splat(0.0f), c23 = wasm_f32x4_splat(0.0f);
      v128_t c30 = wasm_f32x4_splat(0.0f), c31 = wasm_f32x4_splat(0.0f), c32 = wasm_f32x4_splat(0.0f), c33 = wasm_f32x4_splat(0.0f);

      int k = 0;
      for (; k + 4 <= K; k += 4) {
        v128_t va0 = wasm_v128_load(a0 + k);
        v128_t va1 = wasm_v128_load(a1 + k);
        v128_t va2 = wasm_v128_load(a2 + k);
        v128_t va3 = wasm_v128_load(a3 + k);
        v128_t vb0 = wasm_v128_load(b0 + k);
        v128_t vb1 = wasm_v128_load(b1 + k);
        v128_t vb2 = wasm_v128_load(b2 + k);
        v128_t vb3 = wasm_v128_load(b3 + k);

        c00 = wasm_f32x4_add(c00, wasm_f32x4_mul(va0, vb0));
        c01 = wasm_f32x4_add(c01, wasm_f32x4_mul(va0, vb1));
        c02 = wasm_f32x4_add(c02, wasm_f32x4_mul(va0, vb2));
        c03 = wasm_f32x4_add(c03, wasm_f32x4_mul(va0, vb3));
        c10 = wasm_f32x4_add(c10, wasm_f32x4_mul(va1, vb0));
        c11 = wasm_f32x4_add(c11, wasm_f32x4_mul(va1, vb1));
        c12 = wasm_f32x4_add(c12, wasm_f32x4_mul(va1, vb2));
        c13 = wasm_f32x4_add(c13, wasm_f32x4_mul(va1, vb3));
        c20 = wasm_f32x4_add(c20, wasm_f32x4_mul(va2, vb0));
        c21 = wasm_f32x4_add(c21, wasm_f32x4_mul(va2, vb1));
        c22 = wasm_f32x4_add(c22, wasm_f32x4_mul(va2, vb2));
        c23 = wasm_f32x4_add(c23, wasm_f32x4_mul(va2, vb3));
        c30 = wasm_f32x4_add(c30, wasm_f32x4_mul(va3, vb0));
        c31 = wasm_f32x4_add(c31, wasm_f32x4_mul(va3, vb1));
        c32 = wasm_f32x4_add(c32, wasm_f32x4_mul(va3, vb2));
        c33 = wasm_f32x4_add(c33, wasm_f32x4_mul(va3, vb3));
      }

      float s[4][4] = {
        { hsum_f32x4(c00), hsum_f32x4(c01), hsum_f32x4(c02), hsum_f32x4(c03) },
        { hsum_f32x4(c10), hsum_f32x4(c11), hsum_f32x4(c12), hsum_f32x4(c13) },
        { hsum_f32x4(c20), hsum_f32x4(c21), hsum_f32x4(c22), hsum_f32x4(c23) },
        { hsum_f32x4(c30), hsum_f32x4(c31), hsum_f32x4(c32), hsum_f32x4(c33) }
      };
      for (; k < K; k++) {
        float va0s = a0[k], va1s = a1[k], va2s = a2[k], va3s = a3[k];
        float vb0s = b0[k], vb1s = b1[k], vb2s = b2[k], vb3s = b3[k];
        s[0][0] += va0s * vb0s; s[0][1] += va0s * vb1s; s[0][2] += va0s * vb2s; s[0][3] += va0s * vb3s;
        s[1][0] += va1s * vb0s; s[1][1] += va1s * vb1s; s[1][2] += va1s * vb2s; s[1][3] += va1s * vb3s;
        s[2][0] += va2s * vb0s; s[2][1] += va2s * vb1s; s[2][2] += va2s * vb2s; s[2][3] += va2s * vb3s;
        s[3][0] += va3s * vb0s; s[3][1] += va3s * vb1s; s[3][2] += va3s * vb2s; s[3][3] += va3s * vb3s;
      }

      float* outs[4] = { o0, o1, o2, o3 };
      for (int r = 0; r < 4; r++) {
        for (int c = 0; c < 4; c++) {
          float val = s[r][c] * scale;
          if (add_bias) val += bias[j + c];
          if (add_residual) val += outs[r][j + c];
          outs[r][j + c] = val;
        }
      }
    }
    for (; j < N; j++) {
      const float* bj = B + j * K;
      float* outs[4] = { o0, o1, o2, o3 };
      const float* as[4] = { a0, a1, a2, a3 };
      for (int r = 0; r < 4; r++) {
        float val = dot_f32(as[r], bj, K) * scale;
        if (add_bias) val += bias[j];
        if (add_residual) val += outs[r][j];
        outs[r][j] = val;
      }
    }
  }

  for (; i < M; i++) {
    const float* a0 = A + i * K;
    float* o0 = out + i * N;
    int j = 0;
    for (; j + 4 <= N; j += 4) {
      const float* b0 = B + j * K;
      const float* b1 = b0 + K;
      const float* b2 = b1 + K;
      const float* b3 = b2 + K;
      v128_t c0 = wasm_f32x4_splat(0.0f), c1 = wasm_f32x4_splat(0.0f), c2 = wasm_f32x4_splat(0.0f), c3 = wasm_f32x4_splat(0.0f);
      int k = 0;
      for (; k + 4 <= K; k += 4) {
        v128_t va = wasm_v128_load(a0 + k);
        c0 = wasm_f32x4_add(c0, wasm_f32x4_mul(va, wasm_v128_load(b0 + k)));
        c1 = wasm_f32x4_add(c1, wasm_f32x4_mul(va, wasm_v128_load(b1 + k)));
        c2 = wasm_f32x4_add(c2, wasm_f32x4_mul(va, wasm_v128_load(b2 + k)));
        c3 = wasm_f32x4_add(c3, wasm_f32x4_mul(va, wasm_v128_load(b3 + k)));
      }
      float s0 = hsum_f32x4(c0), s1 = hsum_f32x4(c1), s2 = hsum_f32x4(c2), s3 = hsum_f32x4(c3);
      for (; k < K; k++) {
        float va = a0[k];
        s0 += va * b0[k]; s1 += va * b1[k]; s2 += va * b2[k]; s3 += va * b3[k];
      }
      s0 *= scale; s1 *= scale; s2 *= scale; s3 *= scale;
      if (add_bias) { s0 += bias[j]; s1 += bias[j + 1]; s2 += bias[j + 2]; s3 += bias[j + 3]; }
      if (add_residual) { s0 += o0[j]; s1 += o0[j + 1]; s2 += o0[j + 2]; s3 += o0[j + 3]; }
      o0[j] = s0; o0[j + 1] = s1; o0[j + 2] = s2; o0[j + 3] = s3;
    }
    for (; j < N; j++) {
      float s = dot_f32(a0, B + j * K, K) * scale;
      if (add_bias) s += bias[j];
      if (add_residual) s += o0[j];
      o0[j] = s;
    }
  }
}

void sgemm_nt(float* out, const float* A, const float* B, const float* bias, int M, int N, int K, int flags) {
  sgemm_nt_core(out, A, B, bias, M, N, K, flags, 1.0f);
}

void sgemm_nt_scale(float* out, const float* A, const float* B, int M, int N, int K, float scale) {
  sgemm_nt_core(out, A, B, 0, M, N, K, 0, scale);
}

void mha_head_qk(float* scores, const float* Q, const float* K, const float* gabBias, int D, int hOffset, int headDim, float scale) {
  for (int i = 0; i < 64; i += 2) {
    const float* q0 = Q + i * D + hOffset;
    const float* q1 = q0 + D;
    float* s0 = scores + i * 64;
    float* s1 = s0 + 64;
    const float* g0 = gabBias + i * 64;
    const float* g1 = g0 + 64;

    for (int j = 0; j < 64; j += 4) {
      const float* k0 = K + j * D + hOffset;
      const float* k1 = k0 + D;
      const float* k2 = k1 + D;
      const float* k3 = k2 + D;

      v128_t c00 = wasm_f32x4_splat(0.0f), c01 = wasm_f32x4_splat(0.0f), c02 = wasm_f32x4_splat(0.0f), c03 = wasm_f32x4_splat(0.0f);
      v128_t c10 = wasm_f32x4_splat(0.0f), c11 = wasm_f32x4_splat(0.0f), c12 = wasm_f32x4_splat(0.0f), c13 = wasm_f32x4_splat(0.0f);

      int k = 0;
      for (; k + 4 <= headDim; k += 4) {
        v128_t vq0 = wasm_v128_load(q0 + k);
        v128_t vq1 = wasm_v128_load(q1 + k);
        v128_t vk0 = wasm_v128_load(k0 + k);
        v128_t vk1 = wasm_v128_load(k1 + k);
        v128_t vk2 = wasm_v128_load(k2 + k);
        v128_t vk3 = wasm_v128_load(k3 + k);

        c00 = wasm_f32x4_add(c00, wasm_f32x4_mul(vq0, vk0));
        c01 = wasm_f32x4_add(c01, wasm_f32x4_mul(vq0, vk1));
        c02 = wasm_f32x4_add(c02, wasm_f32x4_mul(vq0, vk2));
        c03 = wasm_f32x4_add(c03, wasm_f32x4_mul(vq0, vk3));
        c10 = wasm_f32x4_add(c10, wasm_f32x4_mul(vq1, vk0));
        c11 = wasm_f32x4_add(c11, wasm_f32x4_mul(vq1, vk1));
        c12 = wasm_f32x4_add(c12, wasm_f32x4_mul(vq1, vk2));
        c13 = wasm_f32x4_add(c13, wasm_f32x4_mul(vq1, vk3));
      }

      float r00 = hsum_f32x4(c00), r01 = hsum_f32x4(c01), r02 = hsum_f32x4(c02), r03 = hsum_f32x4(c03);
      float r10 = hsum_f32x4(c10), r11 = hsum_f32x4(c11), r12 = hsum_f32x4(c12), r13 = hsum_f32x4(c13);

      for (; k < headDim; k++) {
        float vq0s = q0[k], vq1s = q1[k];
        float vk0s = k0[k], vk1s = k1[k], vk2s = k2[k], vk3s = k3[k];
        r00 += vq0s * vk0s; r01 += vq0s * vk1s; r02 += vq0s * vk2s; r03 += vq0s * vk3s;
        r10 += vq1s * vk0s; r11 += vq1s * vk1s; r12 += vq1s * vk2s; r13 += vq1s * vk3s;
      }

      s0[j]     = r00 * scale + g0[j];
      s0[j + 1] = r01 * scale + g0[j + 1];
      s0[j + 2] = r02 * scale + g0[j + 2];
      s0[j + 3] = r03 * scale + g0[j + 3];
      s1[j]     = r10 * scale + g1[j];
      s1[j + 1] = r11 * scale + g1[j + 1];
      s1[j + 2] = r12 * scale + g1[j + 2];
      s1[j + 3] = r13 * scale + g1[j + 3];
    }
  }
}

void mha_head_av(float* saOut, const float* attn, const float* V, int D, int hOffset, int headDim) {
  for (int i = 0; i < 64; i++) {
    const float* ai = attn + i * 64;
    float* out = saOut + i * D + hOffset;
    int k = 0;
    for (; k + 4 <= headDim; k += 4) {
      v128_t acc = wasm_f32x4_splat(0.0f);
      const float* vj = V + hOffset + k;
      for (int j = 0; j < 64; j++) {
        v128_t wa = wasm_f32x4_splat(ai[j]);
        acc = wasm_f32x4_add(acc, wasm_f32x4_mul(wa, wasm_v128_load(vj)));
        vj += D;
      }
      wasm_v128_store(out + k, acc);
    }
    for (; k < headDim; k++) {
      float sum = 0.0f;
      const float* vj = V + hOffset + k;
      for (int j = 0; j < 64; j++) {
        sum += ai[j] * (*vj);
        vj += D;
      }
      out[k] = sum;
    }
  }
}

void mha_batch_fused(
    float* saOut, float* scoresScratch,
    const float* Q, const float* K, const float* V, const float* gabBias,
    int batch, int numHeads, int D, int headDim, float scale) {
  for (int b = 0; b < batch; b++) {
    const float* Qb = Q + b * 64 * D;
    const float* Kb = K + b * 64 * D;
    const float* Vb = V + b * 64 * D;
    float* Sb = saOut + b * 64 * D;
    const float* Gb = gabBias + b * numHeads * 4096;

    for (int h = 0; h < numHeads; h++) {
      const int hOffset = h * headDim;
      mha_head_qk(scoresScratch, Qb, Kb, Gb + h * 4096, D, hOffset, headDim, scale);

      // Row-wise SIMD Softmax on scoresScratch[64, 64]
      for (int i = 0; i < 64; i++) {
        float* row = scoresScratch + i * 64;
        v128_t max_v = wasm_v128_load(row);
        for (int j = 4; j < 64; j += 4) {
          max_v = wasm_f32x4_max(max_v, wasm_v128_load(row + j));
        }
        v128_t v_max = wasm_f32x4_splat(hmax_f32x4(max_v));
        v128_t sum_v = wasm_f32x4_splat(0.0f);
        for (int j = 0; j < 64; j += 4) {
          v128_t e = fast_exp_f32x4(wasm_f32x4_sub(wasm_v128_load(row + j), v_max));
          wasm_v128_store(row + j, e);
          sum_v = wasm_f32x4_add(sum_v, e);
        }
        v128_t v_inv = wasm_f32x4_splat(1.0f / hsum_f32x4(sum_v));
        for (int j = 0; j < 64; j += 4) {
          wasm_v128_store(row + j, wasm_f32x4_mul(wasm_v128_load(row + j), v_inv));
        }
      }

      mha_head_av(Sb, scoresScratch, Vb, D, hOffset, headDim);
    }
  }
}

void policy_legal_logits(
    float* outLogits, const int* legalSpecs, int numLegal,
    const float* sqFrom, const float* sqTo, const float* promoW,
    int D, float invSqrtD, float sqrtD) {
  for (int m = 0; m < numLegal; m++) {
    int b = legalSpecs[m * 4 + 0];
    int fromSq = legalSpecs[m * 4 + 1];
    int toSq = legalSpecs[m * 4 + 2];
    int promo = legalSpecs[m * 4 + 3];
    const float* fRow = sqFrom + (b * 64 + fromSq) * D;
    const float* tRow = sqTo + (b * 64 + toSq) * D;
    float val = dot_f32(fRow, tRow, D) * invSqrtD;
    if (promo >= 0 && promo < 4) {
      val += dot_f32(promoW + promo * D, tRow, D) * sqrtD;
    }
    outLogits[m] = val;
  }
}

void policy_promo_logits(
    float* allLogits, const float* scoresBase, const float* sqTo, const float* promoW,
    int batch, int D, float sqrtD) {
  for (int b = 0; b < batch; b++) {
    const float* sb = scoresBase + b * 4096;
    const float* st = sqTo + b * 64 * D;
    float* out = allLogits + b * 4352;
    for (int i = 0; i < 4096; i += 4) {
      wasm_v128_store(out + i, wasm_v128_load(sb + i));
    }
    float promoBiases[32];
    for (int f = 0; f < 8; f++) {
      const float* sqRow = st + (56 + f) * D;
      for (int p = 0; p < 4; p++) {
        promoBiases[f * 4 + p] = dot_f32(promoW + p * D, sqRow, D) * sqrtD;
      }
    }
    int pIdx = 4096;
    for (int fFrom = 0; fFrom < 8; fFrom++) {
      const int fromSq = 48 + fFrom;
      for (int fTo = 0; fTo < 8; fTo++) {
        const float base = sb[fromSq * 64 + (56 + fTo)];
        for (int p = 0; p < 4; p++) {
          out[pIdx++] = base + promoBiases[fTo * 4 + p];
        }
      }
    }
  }
}
