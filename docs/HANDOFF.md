# Multi-Agent Handoff (`Gem` / `Coco` / `Ant`)

> 本文件由 `Gem`、`Coco`、`Ant` 在 `/Volumes/AI/coding/simoextension` 的 `main` 分支上轮流维护。开工前请先阅读 [AGENTS.md](../AGENTS.md) 顶部的进场 4 步检查。

## Current State

- **Status**: `READY`
- **Last Agent**: `Coco`
- **Base Commit**: `5083c12`（性能优化，扩展版本号仍为 `v1.2.18`）
- **4chess.cc Online**: Cloudflare Pages 已部署 `5083c12`。工作台 HTML、PWA Service Worker、工作台/体检 JS 及三份棋局/推理引擎模块共 7 项与该提交逐字节匹配。Chrome 验证线上 PGN 导入、切棋与新版 PWA 缓存，并用本地供给的正式 CDN 权重验证线上 Worker 将 16 条相同请求合为 1 条、返回 16 份结果。
- **Next / Open Items**:
  - 甲联[运营配置](../cloudflare/live/config/ccl-2026-finals.json)已补录 `finishedAt`。到期后目录自动移除，旧链接返回 410，采集器定时清理站内棋谱和快照。
  - 预计算 LaunchAgent 已切到频道模式，持续补齐数据依赖当前计算主机运行。
  - 扩展商店待上传新版本：`releases/diverge-extension-v1.2.18.zip`（含 WebGPU + WASM-SIMD 加速、优先级抢占与丢设备回退、Stockfish 确定性并发池、Popup 上下文调度台与悬浮窗状态卡片升级）。

---

## Recent Rounds (最近交接记录，仅保留近 5 轮)

### 2026-12-05 · `Coco` · 合并重复 Maia 请求并缩短复盘与切棋路径（`5083c12`）
- **Summary**: 同批次相同 FEN、Elo、历史和模型只推理一次，按原顺序返回，各条请求的 Stockfish 结果单独附加。PGN 回放按需生成候选 SAN，体检复用回放已计算的合法着法数。切棋仅更新新旧记谱高亮。PWA 缓存更新至 `4chess-review-20261205-review-perf`。
- **Verification**: 本地构建、单测、工作台与扩展浏览器回归、悬浮窗交接、直播浏览器回归与性能套件通过。58 半步基准中位数从 1.08 ms 降到 0.48 ms，另对照 96 条生成棋谱的完整局面链。浏览器的 120 半步记谱高亮从 0.064 ms 降到 0.046 ms。测试活局重新锁定约 3.1 ms，活局模型请求为 0。
- **Measured Performance**: 基线 `61d8bc7`，同机 Chrome Worker、正式 Maia 5M 权重、每轮清除预测缓存、前后交替取 12 次中位数。16 条相同请求在 WASM-SIMD 为 213.60 → 13.70 ms（15.59 倍），WebGPU 为 28.00 → 6.80 ms（4.12 倍）。8 条重复加 8 条不同请求提升 1.77–1.98 倍。16 条都不同时两种后端约 1.00 倍。所测候选顺序一致，概率和热力图最大绝对差小于 6×10⁻⁷。
- **Scope**: Maia 权重、Stockfish 搜索配置及公平竞技规则保持原样。Chrome 商店 ZIP 仍为上轮构建。

### 2026-12-04 · `Ant` · 修复 `021ff27` 评审 4 项 P2（`20261204-ux10x-r2`）
- **Summary**:
  1. **P2 · 悬浮窗「导入棋谱」按钮无效**：`content/main-module.js` 单独处理 `mode === 'empty'`（仅在 `FairPlayGuard.phase() === 'live'` 时拦截，放行 `lobby`/`unknown` 打开空白工作台）；`content/intuition-panel.js` `openStandalone()` 返回布尔结果。
  2. **P2 · Popup 在棋盘未就绪时误报可复盘**：`GET_PANEL_STATE` 使用真实 `extractFen()` 计算 `hasBoard`，`OPEN_STUDIO_FROM_POPUP` 异步等待实际开页结果；`popup/popup.js` 在 `phase === 'study' && !hasBoard` 时回落为待命态，且仅在 `response?.ok === true` 时关闭 Popup。
  3. **P2 · 工作台刷新丢失来源标识**：`analysis/analysis.js` 将 `'source'` 纳入 `STUDIO_INPUT_PARAMS`，并在 `rememberSession()` / `history.state` / `active_analysis_game` 与 `background.js` 中持久化 `originSource`。
  4. **P2 · 无 GPU 的 79M Elo 趋势阻塞前台**：`engine/maia-worker.js` 将非 WebGPU 下的 `priority <= 1` 批处理同样按 `dim_vit <= 256 ? 2 : 1` 拆小批并在块间让出事件循环；同步将 SW 缓存升至 `4chess-review-20261204-ux10x-r2`。
- **Verification**: `npm run build`（114 条预缓存 URL 校验通过）、`npm test`、`npm run test:browser`（`lockMs=1.2ms`）、Chromium 源码扩展端到端验真（`lobby`/`unknown` 实点导入按钮打开 `empty=1`、空盘拦截+真盘放行 `OPEN_STUDIO_FROM_POPUP`、`source=chesscom` 刷新保留 `来自 Chess.com`）及 `node scripts/test_perf_benchmark.mjs`（含 23M WASM 6 档 Elo 趋势下前台抢占 `62.5ms` 早于趋势完成、`4chess-review-20261204-ux10x-r2` SW 升级、5M 9 异盘 `11.0ms`、23M `30.4ms`、79M `102.3ms`）全部通过。

### 2026-12-04 · `Ant` · Popup / 悬浮窗 / 工作台三端体验重构（`20261204-ux10x`）
- **Summary**:
  1. **三端角色重构（调度台 → 随行助手 → 深度实验室）**：
     - **悬浮窗**（`content/intuition-panel.js`、`content/styles.css`、`content/main-module.js`）：锁定/待机状态下隐藏矛盾的“当前局面”标题与 Elo 下拉；用语义化 `<article class="dg-state-card">` 卡片取代干瘪纯文本，区分 `lobby`（一键跳转本平台分析板 + 导入 PGN 打开空白工作台 + 双引擎提示）、`unknown`（状态确认 + 打开空白工作台）、`live`（公平竞技护航盾牌 + 自动解锁胶囊）；底部按钮文案在锁定态显示清晰的“打开棋盘后开启全盘分析 / 终局后自动解锁全盘分析”。
     - **Popup 调度台**（`popup/popup.html`、`popup/popup.js`、`popup/popup.css`）：接入 `GET_PANEL_STATE` 与 `OPEN_STUDIO_FROM_POPUP`，当处于 Chess.com / Lichess 页面时顶部呈现上下文状态卡（学习态一键送入工作台并切换悬浮窗显隐、对局态展示公平竞技护航、大厅态直达分析板）；非棋类页面保持“扫描棋图”为唯一实心主按钮，工作台降为次级卡片按钮避免视觉打架。
     - **分析工作台**（`background.js`、`analysis/index.html`、`analysis/analysis.js`、`analysis/workbench.css`）：从 Chess.com / Lichess / 棋图扫描跳转进入时透传 `source` 参数，在顶栏 `#game-meta-badge` 展示来源胶囊（`来自 Chess.com` / `来自 Lichess` / `来自棋图扫描`）。
  2. **9 语本地化与缓存**：同步更新 9 语 `panel.json`、`studio.json` 及 `_locales/*/messages.json`；`analysis/sw.js` 升级至 `CACHE_NAME = '4chess-review-20261204-ux10x'`。
- **Verification**: `npm run build`（114 条预缓存 URL 校验通过）、`npm test`（含 9 语 `check_i18n.mjs`）、`npm run test:browser`（`lockMs=2.1ms`）、实测源码扩展 Chromium 验真（`lobby` 状态卡片/按钮/0 模型请求、`live` 护航、`source=chesscom` 来源胶囊）及 `node scripts/test_perf_benchmark.mjs`（含 `4chess-review-20261204-ux10x` SW 升级）全部通过。

### 2026-12-04 · `Ant` · 修复 `f4cd35c` 评审 5 项 P1/P2 与 5M/23M 批处理吞吐恢复（`20261204-perf-r3`）
- **Summary**:
  1. **P1 · 扩展浮窗主线程 `predict` 返回空**：`engine/maia-engine.js` 的 `_inFlight` 合并逻辑在创建 `entry` 时直接初始化 `waiters = 1`，避免 `!this.worker` 主线程路径异步启动时被 `entry.waiters <= 0` 误判取消。
  2. **P1 · GPU 空闲丢失后单局预测失败**：`engine/maia-inbrowser.js` 抽取 `_ensureBackendReady()`，让 `predict()` 与 `predictBatch()` 共用 `this._webgpu?.lost` 自动恢复入口。
  3. **P2 · `StockfishPool` 误回收活跃搜索 Worker**：`engine/stockfish-inbrowser.js` 新增 `_activeLeases` 租约计数与 `release()`，并在定时器到期时复查 `isSearching`/`activeRequest`/`queue`，仅在 `release()` 归零后启动 60 秒空闲倒计时；`engine/game-analyzer.js` 在 `finally` 中成对释放租约。
  4. **P2 · 无 GPU 时 WASM 批处理阻塞前台切棋**：`engine/maia-worker.js` 在非 WebGPU 块间通过 `MessageChannel` 宏任务让出事件循环，确保前台与取消消息即时插入；同时按模型规格分级选择批大小（WebGPU：`dim_vit<=256` 12、`<=512` 9、79M 4），`engine/maia-webgpu.js` 收紧 `SHADER_GEMV` 阈值避免 5M `gab_weight` 过度派发。
  5. **P2 · 同盘 `ChessBoard` 对象复用混淆不同历史**：`engine/maia-inbrowser.js` 改用 `chessBoard.getFen()`（移除易变 `_cachedFen`）并为 `ChessBoard[]` / 字符串 / `{ fen }` 历史生成完整 `histKey`。
  6. **缓存版本升级**：全量更新至 `?v=20261204-perf-r3`（`CACHE_NAME = '4chess-review-20261204-perf-r3'`）。
- **Verification**: `npm run build`（114 条预缓存 URL 校验通过）、`npm test`、`npm run test:browser`（`lockMs=3.7ms`）及 `node scripts/test_perf_benchmark.mjs` 全部通过。新增回归全部命中：主线程无 Worker `MaiaEngine.predict` 返回 20 候选且并发合并为 1 次推理；同盘不同 `ChessBoard[]` 历史 `predictBatch` 差异 `7.05e-4`、与单局偏差 `0.00e+0`；空闲 `device.destroy()` + `await device.lost` 后首调 `predict()` 自动切至 `wasm-simd`；`StockfishPool({ idleMs: 80 })` 活跃搜索不被回收、`release()` 后 150ms 回收；强制 WASM Worker 24 盘后台批处理下前台抢占 `43.4ms` 先于批处理完成；Chrome WebGPU 9 异盘热跑 `5M=17.0ms`、`23M=30.6ms`、`79M=100.9ms`（`maxProbDiff <= 3.11e-8`）。

### 2026-12-04 · `Ant` · Coco 评审 P1/P2 修复与第二轮全栈性能优化（调度抢占 + GPU 丢设备恢复 + 64×64/GEMV/QKV/合法着法内核 + 确定性复盘池）
- **Summary**:
  1. **P1 并发卡死修复**：`engine/maia-webgpu.js` 增加 `_submitQueue` 串行互斥与 `try/finally unmap()`；`engine/maia-worker.js` 改写为严格串行优先级队列（`priority=0` 前台切棋抢占旧前台并能在批处理块间插队，保证每条请求单次明确返回结果/`cancelled`/错误），`engine/maia-engine.js` 新增在途同请求合并（`_inFlight`）。
  2. **P1 GPU 丢失自动恢复**：`engine/maia-inbrowser.js` 记录 `_loadSpec`，在 `device.lost`/`destroy()` 后按需从缓存重载并初始化 WASM-SIMD/JS，重试当前及后续请求并通过 `onBackendChange` 同步更新 `backendName` 与 UI 状态。
  3. **P2 PWA 升级与缓存隔离**：全量引擎/分析/直播模块与 `analysis/sw.js`（`CACHE_NAME = '4chess-review-20261204-perf-r2'`）、`analysis/index.html` 统一升级为 `?v=20261204-perf-r2`，`maia-inbrowser.js` 启动 WASM 前防御性校验 `pack_b_n8`/`sgemm_packed`/`policy_legal_logits` 导出。
  4. **P2 Stockfish 确定性与内存回收**：`GameAnalyzer.SCHEMA_VERSION` 升至 `12`（缓存键 `v12_`）；复用 Worker 调用 `prepareNewGame()` 发送 `ucinewgame`，Step 1 改用连续切片、`quick` 模式 Step 1.5 保持串行、`deep` 模式按实际搜索耗时扣减预算；`analysis/analysis.js` 按步数自适应保守并发（2/3/4），`StockfishPool` 增加 60 秒空闲自动回收。
  5. **第二轮性能压榨**：WebGPU 升级为 64×64（4×4 寄存器分块）MatMul + `M<=8` 专用 `SHADER_GEMV` + 融合 `QKV` 投影 + GPU `sameBoard` 广播 + 仅回读合法着法 `SHADER_POLICY_LEGAL`；WASM-SIMD 升级为 `KC=256` 三级分块 `sgemm_packed` + `policy_legal_logits`；`predictBatch` 共享同盘 `ChessBoard` 与 8-ply 历史分词缓存；`analysis/checkup-analysis.js` 改为每 8 步微批流式接续 Stockfish 筛查。
- **Verification**: `npm run build`（114 条预缓存 URL 校验通过）、`npm test`、`npm run test:browser`（含 `lockMs=1.6ms` 活局 150ms 内锁定与离线重载）及 `node scripts/test_perf_benchmark.mjs` 全部通过。Chrome 实测：5M-FP32 单局 `8.86ms` / 批处理 `1.36ms/pos` / 9 Elo 趋势 `13.5ms`（`maxProbDiff=5.27e-9`）、23M-FP16 单局 `7.90ms` / 批处理 `3.17ms/pos` / 9 Elo `30.5ms`（`maxProbDiff=3.11e-8`）、79M-FP16 单局 `19.64ms` / 批处理 `10.98ms/pos` / 9 Elo `101.0ms`（`maxProbDiff=1.86e-8`）；P1 #1 后台 24 盘批处理并发下前台抢占 `fgP95=6.1ms`（0 GPU 错误）；P1 #2 `device.destroy()` 自动切换 `wasm-simd` 并保持精度；P2 #3 旧 SW 缓存升级到 `4chess-review-20261204-perf-r2`；P2 #4 `v12_` 连续快评完全确定性，58 半步 Stockfish D12 并发池 `259ms`（单核 `717ms`，2.77x）。
