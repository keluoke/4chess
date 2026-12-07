# Multi-Agent Handoff (`Gem` / `Coco` / `Ant`)

> 本文件由 `Gem`、`Coco`、`Ant` 在 `/Volumes/AI/coding/chess-suite/apps/chessdiff` 的 `main` 分支上轮流维护（公开镜像独立发布时对应 `simoextension`）。开工前请先阅读 [AGENTS.md](../AGENTS.md) 与根目录 [AGENTS.md](../../../AGENTS.md)。

## Current State

- **Status**: `READY`
- **Last Agent**: `Coco`
- **Base Commit**: `4aaef04`修复断桥后较新的引擎选择被待确认记录覆盖，并更新正式别名与扩展指南路由。
- **Online**: [chessdiff.com](https://chessdiff.com/) 由现有 Pages 项目从 monorepo `main` 构建，根目录 `apps/chessdiff`。普通静态内容直接由 Pages 返回，正式 `pages.dev` 别名由边缘规则执行 301，旧的 ChessDB、直播 API、学习记录迁移和识图交接路径保留兼容。
- **Next / Open Items**:
  - 上轮 Chrome Web Store 公开版为 `1.3.0`，`1.3.1` 已提交审核并关闭自动发布。此次扩展指南直链与打包代码改动纳入后续版本。审核通过后由维护者发布，再从 Chrome 更新服务核对实际分发包及回归路径。
  - Search Console 已接收新版 sitemap。固定中英文问题及平台观测口径见 monorepo 根 `docs/SEARCH_DISCOVERY.md`。
  - 旧网页学习数据通过 [学习记录迁移](https://chessdiff.com/migrate/?lang=zh) 导出并导入。新域 PWA 需按新站安装。
  - 隐私政策继续使用已配置飞书 MX 的 `contact@4chess.cc`。新域目前没有邮件接收记录。
  - 甲联直播预计算依赖当前计算主机。赛事按既有配置到期清理。

---

## Recent Rounds (最近交接记录，仅保留近 5 轮)

### 2026-12-07 · `Coco` · 断桥偏好、边缘重定向与帮助入口（`4aaef04`）

- 后保存的引擎选择会替换同一偏好尚未被扩展确认的记录，即使保存时桥接中断。重连只补送最后一次选择，并沿用原有写入确认与公平竞技检查。
- 正式 Pages 别名的 301 由 Cloudflare Bulk Redirect 规则执行，测试保留了旧指南、ChessDB 查询、旧 API 兼容。弹窗及悬浮窗使用直接的 `/en/guide/` 与 `/zh/guide/`，本地离线指南保留现有入口。

### 2026-12-07 · `Coco` · 偏好交接送审、网站 SEO / GEO 上线（`e8d7eab`）

- 收尾补丁 `fe7697e` 覆盖非法旧查询回退、稳定直播导航的浏览器验收与 CI 验证包路径。

- 工作台将未确认的显式引擎选择保留在同源浏览器存储，桥接重连后补送，收到对应确认再移除。刷新、关闭窗口、旧查询参数与无扩展路径均有回归覆盖。
- 双语指南、棋图文件与可重放的 82 半步 PGN 样例生产可访问。新版 PWA 预缓存 114 个 URL，分享、挑战和迁移保留 `noindex`。公开镜像审计本轮待发布的每棵提交树。

### 2026-12-06 · `Ant` · 修复浮窗交接引擎设置丢失并写入铁律（`470759d`）

- **Root Cause & Fix**: `analysis/analysis.js` `initApp()` 不再无条件用 URL `?sf=`/`?maia=` 覆写已保存偏好，改为通过 `engine/engine-preferences.js` `resolveUrlEngineSeed()` 仅在未连接桥接且无本地保存值时吸收非默认种子；`background.js` 与 `scan/controller.js` 改用 `storedPreferencePatch()` 不再在未显式设置时伪造 `?sf=lite&maia=5m`；首次桥接握手自动将本地已保存引擎/模型回填至空 `chrome.storage.local`；同步统一 `?v=20261206-engine-prefs` 与 PWA 缓存 `chessdiff-review-20261206-engine-prefs`。
- **Iron Law & Regression**: 在 [AGENTS.md](../AGENTS.md) 新增「引擎偏好持久化与跨端交接不覆盖」铁律；扩展 `scripts/test_preference_boundary.mjs`（并纳入 `npm test`）与 `scripts/test_floating_handoff.mjs` 回归用例。
- **Verification & Online**: `npm test`、`npm run build`（114 项预缓存）、`verify:package`（224 files）、`test:floating-handoff`、`test_preferences_sync.mjs` 与 `npm run test:browser` 全过；`https://chessdiff.com/analysis/` 线上实测设 `standard`+`79m` 后以 `?sf=lite&maia=5m#pgn=...` 打开仍保持 `standard`+`79m`。

### 2026-12-06 · `Coco` · 切换 monorepo 构建来源（`9c8559a`）

- 顶层工作流执行 ChessDiff 浏览器回归与包校验，识图源码同时兼容 monorepo、独立仓和显式路径。
- 现有 Pages 项目换到 monorepo `main`，自定义域、旧域规则与 `LIVE_COLLECTOR` 保留。生产验证覆盖 10 项静态文件与新旧域直播接口。
- 扩展验证包 224 文件，存于 `releases/verification`。GitHub 私有仓、商店与独立公开源码镜像分别交付。

### 2026-12-06 · `Ant` · 品牌迁移评审优化与 v1.3.0 商店发版准备
- **Upgrade & Fixes**:
  - `engine/model-sources.js` 与 `background.js` 增加旧版 `weights.4chess.cc` 与 `4chess.cc` 持久化偏好自动迁移（保留 `ModelCache` 的 `weights.4chess.cc` 键归一化实现零流量复用），确保 1.2.18 升级用户不命中已移除的旧 `host_permissions`。
  - 修复 `test_model_cache_browser.mjs`、`test_perf_benchmark.mjs`、`test_engine_versions_browser.mjs`、`test_review_share_browser.mjs`、`test_checkup_browser.mjs` 与 `test_live_browser.mjs` 中的旧域名/旧文件名/旧缓存版本断言。
  - 将用户可见下载文件名与日历 UID 统一为 `chessdiff-*` / `@chessdiff.com`（`review-share.js`、`checkup-share.js`、`share-card.js`、`live.js`），更新 `functions/api/chesscom.js` UA 为 `ChessDiff/1.0`，修正中文页空格与 `/privacy/#zh` 链接，同步升级 PWA 缓存至 `chessdiff-review-20261206-v130`。
- **Store Release (`1.3.0`)**:
  - `manifest.json`、`package.json`、`package-lock.json` 升版至 `1.3.0`。
  - 清理 `chrome-web-store/listing-copy.json` 中英/简中遗留的 `Diverge` 与 `4chess` 文案，补全简中详情中的 PNG 分享卡、错题原局定位、间隔重练与本地 AI 点评说明；同步更新 `STORE_LISTING.md`、`listing-*.txt`、`_locales/*/messages.json`、`SUBMISSION_CHECKLIST.md`、`PRIVACY_POLICY.md` 与 `privacy/index.html`。
- **Verification**: `npm run store:check`、`npm test`、`npm run build`、`npm run package && node scripts/test_package_integrity.mjs`（224 files）、`npm run test:browser`、`npm run test:model-cache`、`npm run test:floating-handoff`、`node scripts/test_live_browser.mjs` 与 `node scripts/test_perf_benchmark.mjs` 全部通过。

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
