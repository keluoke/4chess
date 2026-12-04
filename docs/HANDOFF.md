# Multi-Agent Handoff (`Gem` / `Coco` / `Ant`)

> 本文件由 `Gem`、`Coco`、`Ant` 在 `/Volumes/AI/coding/simoextension` 的 `main` 分支上轮流维护。开工前请先阅读 [AGENTS.md](../AGENTS.md) 顶部的进场 4 步检查。

## Current State

- **Status**: `READY`
- **Last Agent**: `Ant`
- **Base Commit**: `fa60dae`（上轮 WebGPU 加速已合并，本轮完成 Coco 评审 P1/P2 修复与第二轮全栈性能优化）
- **4chess.cc Online**: 采集 Worker 为 `64e518d2-4fd9-4c6c-ab38-7651b1b6db14`。甲联共享目录已发布 `finished` 状态，保留 10 个完赛回合。Lichess 记录的最后完赛时间为北京时间 12 月 1 日 19:25:38.110，生产 API 给出的到期时间为 12 月 4 日 19:25:38.110。
- **Next / Open Items**:
  - 甲联[运营配置](../cloudflare/live/config/ccl-2026-finals.json)已补录 `finishedAt`。到期后目录自动移除，旧链接返回 410，采集器定时清理站内棋谱和快照。
  - 预计算 LaunchAgent 已切到频道模式，持续补齐数据依赖当前计算主机运行。
  - 扩展商店待上传版本：`releases/diverge-extension-v1.2.17.zip`（含 Chess.com 右侧栏停靠/广告覆盖边界修复及 9 语完整支持）。

---

## Recent Rounds (最近交接记录，仅保留近 5 轮)

### 2026-12-04 · `Ant` · Coco 评审 P1/P2 修复与第二轮全栈性能优化（调度抢占 + GPU 丢设备恢复 + 64×64/GEMV/QKV/合法着法内核 + 确定性复盘池）
- **Summary**:
  1. **P1 并发卡死修复**：`engine/maia-webgpu.js` 增加 `_submitQueue` 串行互斥与 `try/finally unmap()`；`engine/maia-worker.js` 改写为严格串行优先级队列（`priority=0` 前台切棋抢占旧前台并能在批处理块间插队，保证每条请求单次明确返回结果/`cancelled`/错误），`engine/maia-engine.js` 新增在途同请求合并（`_inFlight`）。
  2. **P1 GPU 丢失自动恢复**：`engine/maia-inbrowser.js` 记录 `_loadSpec`，在 `device.lost`/`destroy()` 后按需从缓存重载并初始化 WASM-SIMD/JS，重试当前及后续请求并通过 `onBackendChange` 同步更新 `backendName` 与 UI 状态。
  3. **P2 PWA 升级与缓存隔离**：全量引擎/分析/直播模块与 `analysis/sw.js`（`CACHE_NAME = '4chess-review-20261204-perf-r2'`）、`analysis/index.html` 统一升级为 `?v=20261204-perf-r2`，`maia-inbrowser.js` 启动 WASM 前防御性校验 `pack_b_n8`/`sgemm_packed`/`policy_legal_logits` 导出。
  4. **P2 Stockfish 确定性与内存回收**：`GameAnalyzer.SCHEMA_VERSION` 升至 `12`（缓存键 `v12_`）；复用 Worker 调用 `prepareNewGame()` 发送 `ucinewgame`，Step 1 改用连续切片、`quick` 模式 Step 1.5 保持串行、`deep` 模式按实际搜索耗时扣减预算；`analysis/analysis.js` 按步数自适应保守并发（2/3/4），`StockfishPool` 增加 60 秒空闲自动回收。
  5. **第二轮性能压榨**：WebGPU 升级为 64×64（4×4 寄存器分块）MatMul + `M<=8` 专用 `SHADER_GEMV` + 融合 `QKV` 投影 + GPU `sameBoard` 广播 + 仅回读合法着法 `SHADER_POLICY_LEGAL`；WASM-SIMD 升级为 `KC=256` 三级分块 `sgemm_packed` + `policy_legal_logits`；`predictBatch` 共享同盘 `ChessBoard` 与 8-ply 历史分词缓存；`analysis/checkup-analysis.js` 改为每 8 步微批流式接续 Stockfish 筛查。
- **Verification**: `npm run build`（114 条预缓存 URL 校验通过）、`npm test`、`npm run test:browser`（含 `lockMs=1.6ms` 活局 150ms 内锁定与离线重载）及 `node scripts/test_perf_benchmark.mjs` 全部通过。Chrome 实测：5M-FP32 单局 `8.86ms` / 批处理 `1.36ms/pos` / 9 Elo 趋势 `13.5ms`（`maxProbDiff=5.27e-9`）、23M-FP16 单局 `7.90ms` / 批处理 `3.17ms/pos` / 9 Elo `30.5ms`（`maxProbDiff=3.11e-8`）、79M-FP16 单局 `19.64ms` / 批处理 `10.98ms/pos` / 9 Elo `101.0ms`（`maxProbDiff=1.86e-8`）；P1 #1 后台 24 盘批处理并发下前台抢占 `fgP95=6.1ms`（0 GPU 错误）；P1 #2 `device.destroy()` 自动切换 `wasm-simd` 并保持精度；P2 #3 旧 SW 缓存升级到 `4chess-review-20261204-perf-r2`；P2 #4 `v12_` 连续快评完全确定性，58 半步 Stockfish D12 并发池 `259ms`（单核 `717ms`，2.77x）。

### 2026-12-04 · `Ant` · 全栈性能优化（WebGPU + WASM-SIMD 打包批处理 + Stockfish 并发池 + 增量回放）
- **Summary**: 保持功能与公平竞技守卫零变更，新增 Maia-3 通用 WebGPU 计算后端（`engine/maia-webgpu.js`，FP16 紧凑存储 + `unpack2x16float` + 融合 MHA/Norm/Policy 单次提交），升级 `maia-gemm.c`/`.wasm` 为 N8 预打包 4×8 SIMD GEMM、矢量化 GELU/Softmax/Norm 与动态批处理，拆分 `token_projection` 支持同盘多 Elo 共享投影；新增 `StockfishPool` 会话级 Blob 缓存、动态分块窃取、`predictBatch` 与 Stockfish/Maia 并行重叠、Checkup 多核筛查及 `ChessBoard`/`BoardDetector` 增量回放缓存；同步更新 `analysis/sw.js` 与 `analysis/index.html` 预缓存清单，新增 `scripts/test_perf_benchmark.mjs`。
- **Verification**: `npm run build`（114 条预缓存 URL 校验通过）、`npm test`、`npm run test:browser`（`test_release_browser.mjs`、`test_review_share_browser.mjs`、`test_checkup_browser.mjs`）及 `node scripts/test_perf_benchmark.mjs` 全部通过。Chrome WebGPU 实测：5M 单局 6.08ms / 批处理 1.46ms/pos / 9 段趋势 13.1ms（`maxProbDiff=3.08e-9`）、23M-FP16 单局 9.04ms / 批处理 4.69ms/pos（`maxProbDiff=6.84e-9`）、79M-FP16 单局 21.24ms / 批处理 17.23ms/pos（`maxProbDiff=1.59e-8`）；58 回合半步 Stockfish D12 并发池 209ms（单核 712ms，3.41x）；`buildPositionChain` 1.15ms（原 2.53ms）。

### 2026-12-02 · `Coco` · 甲联提前收官及回看窗口
- **Summary**: 按[新华社赛果](https://www.xinhuanet.com/sports/20261202/c8aa26ad49d645328caeea25fe06bb86/c.html)和[Lichess 完赛时间](https://lichess.org/api/broadcast/TemMv6c8)更新原赛事。手工确认完赛保留已发现的轮次，清完赛事数据后再标记清理完成。
- **Commit**: `0f93c47`。
- **Verification**: `npm test`、网站构建、直播 Chromium 回归通过。生产 API 核验完赛状态、截止时刻和已采集台次，模拟时钟覆盖截止瞬间的目录消失、410 和清理中断后的续跑。
- **Delivery**: [Pages 与 CI 检查](https://github.com/keluoke/4chess/commit/0f93c47/checks)。

### 2026-12-01 · `Coco` · 复核并交付团体直播修复
- **Summary**: 当前轮到刷新窗口仍优先采集，定时任务继续补历史，轮换处理缺失或读取失败的历史轮次。团体赛归组、配置冲突检测及中文别名共用队名归一化。补齐 60/61 台、历史故障隔离、预告开赛时间和本地化日期回归。
- **Commit**: `12eafe2`，保留 Gem 原提交 `9922daa`，两者均在远端 `main`。
- **Verification**: `npm test`、网站构建、直播 Chromium 回归和预计算测试通过。生产验证 60/61 台配置预检、首页赛事入口、1440/320px 团体对阵、下一轮时间及完赛报告与下载入口。刷新调度由受控时间和数据源覆盖。
- **Delivery**: [Pages 生产检查](https://github.com/keluoke/4chess/commit/12eafe2/checks) 和 [GitHub Verify](https://github.com/keluoke/4chess/actions/runs/46656149781)。

### 2026-12-01 · `Gem` · 修复团体直播评审发现项
- **Summary**: 修复 `eventSnapshot()` 在历史轮次缺台时抢占活跃直播轮次刷新的问题；将单轮对局与配置台数上限统一放宽至 `MAX_ROUND_GAMES = 60`（保留 512 KiB 响应体上限）；团体对阵归组与冲突检测统一做队名大小写/空格归一化；补齐顶部多赛事条 `scheduled` 无轮次时的开赛时间回退；`analysis/live-entry.js` 日期格式改用 `intlLocaleFor(lang)` 并同步更新 SW 预缓存版本。
- **Verification**: 本地 `npm test`、`npm run build`（113 条预缓存 URL 校验通过）、`check_i18n.mjs`、`test_live_broadcast.mjs`（含 30 盘/61 盘上限、大小写队名归组与活跃轮优先刷新新增用例）、`test_live_channel.mjs`、`test_live_analysis.mjs` 全部通过。
- **Commit**: `9922daa`（`Agent: Gem`）。

### 2026-12-01 · `Coco` · 甲级联赛总决赛与团体直播
- **Summary**: 按 Lichess 赛程和 PGN 队伍标签归组，区分冠军与季军对阵、本回合局分和完赛台数，支持按阶段查赛程及按队选台。首页和频道显示各赛事状态与日程，切台后的链接可恢复原对局。甲联仅在单局确认完赛后开放分析。
- **Commit**: `0ba7646` 发布团体赛事功能与可复用配置，`e34487a` 优化对阵布局和历史回合采集，`4878be8` 校准移动棋盘与回放工具栏。
- **Verification**: `npm test`、网站构建、直播浏览器回归、预计算测试通过。线上核对中英文首页、1440/390/320px 视口、两场入口、甲联切台和刷新、第四回合计划、官方成绩入口及棋王战第七局倒计时。赛事窗口和配对反色计分通过自动化验证。
- **Delivery**: [功能提交 Pages 检查](https://github.com/keluoke/4chess/commit/4878be8/checks) 与 [GitHub Verify](https://github.com/keluoke/4chess/actions/runs/46617036607)。
