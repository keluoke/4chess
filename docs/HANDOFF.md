# Multi-Agent Handoff (`Gem` / `Coco` / `Ant`)

> 本文件由 `Gem`、`Coco`、`Ant` 在 `/Volumes/AI/coding/simoextension` 的 `main` 分支上轮流维护。开工前请先阅读 [AGENTS.md](../AGENTS.md) 顶部的进场 4 步检查。

## Current State

- **Status**: `READY`
- **Last Agent**: `Coco`
- **Base Commit**: `039ab59`（错题来源与原局回看）
- **4chess.cc Online**: Cloudflare Pages 已部署 `039ab59`，9 项 HTML、JS、CSS、PWA 与中文文案逐字节一致。390px 中文 Chrome 使用受控棋谱验证错题白黑姓名以及练习 → 新标签错着前 → 继续同一题 → 返回原报告。
- **Next / Open Items**:
  - 甲联[运营配置](../cloudflare/live/config/ccl-2026-finals.json)已补录 `finishedAt`。到期后目录自动移除，旧链接返回 410，采集器定时清理站内棋谱和快照。
  - 预计算 LaunchAgent 已切到频道模式，持续补齐数据依赖当前计算主机运行。
  - 线上 `4chess.cc` 已即时生效本次 PGN 符号清洗修复，现有 Chrome 商店版扩展（`v1.2.18`）无需重新发版即可正确解析；扩展本地 `BoardDetector` 与 DOM 兜底提谱修复将在下次发版时随扩展包一并更新。

---

## Recent Rounds (最近交接记录，仅保留近 5 轮)

### 2026-12-05 · `Coco` · 错题来源姓名与原局回看（`039ab59`）
- **Summary**: 棋手名取自已完赛原局 PGN，收藏时保留棋谱和来源半步。体检范围内使用该报告对应的对局，即使同一局面与错着已从另一盘棋收藏。通用错题本能够从历史报告还原来源，可识别的旧棋局链接由工作台重新抓取并核对。没有可确认来源时不展示猜测的人名。
- **Practice**: 错题卡和练习面板提供「回看原局」，新标签精确显示错着前的 FEN 与半步。原标签题目和复习进度保留。复用完赛、完整棋谱及 FEN/UCI 严格匹配校验。
- **Verification**: `npm test`、`npm run build`（114 项预缓存）和 `npm run test:browser` 通过。浏览器覆盖同局面不同双方、旧记录回填、残缺来源隐藏、公开链接回放、原局打开定位和练习状态不变。新版 PWA 缓存为 `4chess-review-20261205-trap-source`。

### 2026-12-05 · `Ant` · 修复 Chess.com `☒` 等符号型 NAG 导致棋谱截断（`0bb05f2`）
- **Root Cause**: Chess.com 收藏/分析页的 `board.game.getPGN()` 会把 `$9`（Miss）序列化为空格分隔的独立字符 ` ☒`（如 `17... Bxe6 ☒`），且 DOM 节点会在双标注着法中直接拼接 `☒`（如 `Bxc3☒`、`Qxb7☒`）。`GameAnalyzer.parsePgn()` 未过滤独立符号型 NAG，把 `☒` 误判为下一步着法导致 `buildPositionChain()` 在该步截断（`isPartial = true`）。
- **Changes**:
  - `engine/game-analyzer.js`：过滤独立符号型 NAG（`☒`、`±`、`∓`、`+-`、`-+`、`=`、`∞`、`⩲`、`⩱`、`□`、`N`、`D`、`e.p.`、裸 `...` 等），清洗着法尾部 Unicode 标注符号，保留 `0-0`/`0-0-0` 识别并同步清理 DOM 兜底提谱。
  - `content/board-detector.js`：在 `getReplayedPositionFromMoves()` 剥离 `☒` 等尾部标注符号并兼容 `0-0`/`0-0-0`。
  - `analysis/sw.js`、`analysis/index.html`、`analysis/*.js`、`scripts/test_perf_benchmark.mjs`：升级缓存版本至 `4chess-review-20261205-pgn-glyphs` 与 `?v=20261205-pgn-glyphs`。
  - `scripts/test_san_case_replay.mjs`：新增 Chess.com `getPGN()` 真实 `☒` 棋谱、URL 往返、多层 RAV 变着、符号型 NAG、DOM 兜底与 `BoardDetector` 回归用例。
- **Verification**: `node scripts/test_san_case_replay.mjs`、`node scripts/test_game_analyzer.mjs`、`npm test`、`npm run build`（114 项预缓存）、`npm run test:floating-handoff`、`npm run test:browser` 全部通过；线上 `https://4chess.cc/analysis/` 实测 59 半步完整加载无截断。

### 2026-12-05 · `Coco` · 体检报告到错题练习（`1b83024`）
- **Journey**: 初次体检直接选平台或 PGN，分析选项收起；PGN 里的棋手可点选，多人身份不清时由玩家确认。报告顶部显示三道可训练的验证题，默认隐藏推荐答案；支持立即练习、收藏推荐题或逐题收藏。
- **Follow-through**: 收藏后显示本报告已收藏数，打开错题本只看本次报告的收藏。练习数量按当前筛选计算，空筛选可一键恢复。错题本将账号管理和备份收起。练习结算和错题本均能返回同一份报告，保留报告范围与已展开内容。
- **Verification**: `npm test`、`npm run build`（114 项预缓存）、`npm run test:browser` 与最终体检专项通过。Chromium 覆盖 320/390px 首屏和 44px 点击区，空错题本导流、棋手选择、单题及成组收藏、报告范围隔离、真实棋盘交互、SRS 记录回写和返回原报告；离线套件使用真实 Stockfish 判题。九语本地化检查通过。
- **Scope**: 网页体检和错题本。PWA 缓存为 `4chess-review-20261205-checkup-training`。回归走通任务，用户层面的留存和完成率待实际使用数据验证。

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
