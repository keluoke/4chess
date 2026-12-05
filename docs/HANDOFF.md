# Multi-Agent Handoff (`Gem` / `Coco` / `Ant`)

> 本文件由 `Gem`、`Coco`、`Ant` 在 `/Volumes/AI/coding/simoextension` 的 `main` 分支上轮流维护。开工前请先阅读 [AGENTS.md](../AGENTS.md) 顶部的进场 4 步检查。

## Current State

- **Status**: `READY`
- **Last Agent**: `Coco`
- **Base Commit**: `d36f561`（旧扩展识图兼容），品牌迁移主提交 `76f07ef`。
- **Online**: Cloudflare Pages 生产站为 [chessdiff.com](https://chessdiff.com/)。`4chess.cc`、`www.4chess.cc` 和 `www.chessdiff.com` 已验证 301，保留路径和查询串。浏览器验证旧分析链接的棋谱片段和定位步数。旧域的 `/api/`、`/migrate/` 与已安装扩展发出的带验证令牌的识图链接保留兼容。
- **Next / Open Items**:
  - Chrome Web Store 当前公开版为 1.2.18。扩展源码和九语商店文案已改名，验证 ZIP 位于 `releases/verification/chessdiff-extension-v1.2.18.zip`。公开商店更新需另行发版。
  - 旧网页学习数据通过 [学习记录迁移](https://chessdiff.com/migrate/?lang=zh) 导出并导入。新域 PWA 需按新站安装。
  - 隐私政策继续使用已配置飞书 MX 的 `contact@4chess.cc`。新域目前没有邮件接收记录。
  - 甲联直播预计算依赖当前计算主机。赛事按既有配置到期清理。

---

## Recent Rounds (最近交接记录，仅保留近 5 轮)

### 2026-12-05 · `Coco` · ChessDiff 品牌与域名迁移（`76f07ef`、`d36f561`）
- **Product**: 首页、工作台、直播、PWA、扩展、九语文案、二维码、分享图片与链接、SEO、隐私政策、指南和 GitHub About 更新为 ChessDiff。Pages 继续使用原项目与数据绑定，权重桶同时保留旧地址，内置模型沿用已有缓存键。
- **Verification**: `npm test`、构建、验证 ZIP 完整性、浏览器工作台回归、扩展浮窗交接与 GitHub Verify 通过。线上使用独立 Chrome 配置将学习档案、错题复习阶段和体检报告从旧域导出再导入新域。新 CDN 上三套 Maia 权重及 Stockfish Standard 支持跨域 Range 请求。新旧扩展包均在生产工作台打开受限识图局面，在模拟源进入对局后清空计算；专项测试最后重开 Popup 等待提示文案超时。
- **Cloudflare**: Pages 自定义域绑定根域及两个 `www`。旧站的动态规则保留路径与查询串，以 301 发往 `https://chessdiff.com`。已安装扩展的识图 URL 保留原始域用于验证绑定的来源页、标签页和令牌，普通访问继续转向新站。R2 新域为 `weights.chessdiff.com`。

### 2026-12-05 · `Coco` · 错题本上下文隔离与直觉陷阱重练（`2dddb24`）
- **Journey**: 错题卡用缩略棋盘标记对手上一步，整卡重练，次级菜单收起原局、双引擎和移出。练习与双引擎使用错题所属对局、轮次和局面，退出还原入口对局与轮次。单题隐藏进度，原局在新标签定位到错着前。能核对来源棋谱时可按需回放前两步。
- **Feedback**: 重走实战错着有专属提示，并播放最多三个合法反击半步。答对并排展示用户选择、实战错着和 Stockfish 推荐，呈现实际复习阶段及下次日期。同一练习会话内，同一道题重复独立答对至多晋级一次。Maia 标示模型预测，损失单位为预期得分点。
- **Verification**: `npm test`、`npm run build`（114 条预缓存 URL）和 `npm run test:browser` 通过。Chrome 桌面和 390px 尺寸覆盖跨局顶栏、来源原局定位、前情回放、红绿箭头、SRS 防重复晋级、分析返回练习、Enter 下一题和入口对局恢复。离线浏览器与单元测试使用真实 Stockfish WASM 判题。PWA 缓存为 `4chess-review-20261205-trap-practice`。
- **Scope**: 网页工作台已发布。Chrome Web Store 扩展 1.2.18 内置工作台需随扩展后续版本更新才能获得本轮改动。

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
