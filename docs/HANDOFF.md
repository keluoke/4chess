# Multi-Agent Handoff (`Gem` / `Coco` / `Ant`)

> 本文件由 `Gem`、`Coco`、`Ant` 在 `/Volumes/AI/coding/simoextension` 的 `main` 分支上轮流维护。开工前请先阅读 [AGENTS.md](../AGENTS.md) 顶部的进场 4 步检查。

## Current State

- **Status**: `READY`
- **Last Agent**: `Coco`
- **Base Commit**: `12eafe2`（v1.2.17，包含 `9922daa`）
- **4chess.cc Online**: Cloudflare Pages 已发布 `12eafe2`，采集 Worker 为 `0e91eacb-a06b-40e7-b6ce-67eeddd07104`。生产配置预检接受 60 台并拒绝 61 台，甲联第三回合 10 台完赛棋谱可读，两场首页入口均可用。
- **Next / Open Items**:
  - 甲联第四回合在北京时间 12 月 2 日 14:15，未定加赛按条件单列。配置窗口自 11 月 20 日 14:15 起，最迟至 12 月 5 日 23:59；如官方改期，更新[运营配置](../cloudflare/live/config/ccl-2026-finals.json)，实际收官后按官方结果补录 `finishedAt`。
  - 预计算 LaunchAgent 已切到频道模式，持续补齐数据依赖当前计算主机运行。
  - 扩展商店待上传版本：`releases/diverge-extension-v1.2.17.zip`（含 Chess.com 右侧栏停靠/广告覆盖边界修复及 9 语完整支持）。

---

## Recent Rounds (最近交接记录，仅保留近 5 轮)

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

### 2026-12-01 · `Coco` · 直播候场与完赛回放
- **Summary**: 休赛间隔默认打开下一轮棋盘并显示大号倒计时。完赛主操作进入免费完整分析报告，关键局面折叠，PGN 与整盘 GIF 并列下载。桌面纵向和手机横向记谱均跟随当前着法，页面保持原滚动位置。
- **Commit**: `b98e3f2` 实现候场、回放和导出。本交接提交同时细化候场引擎区和完赛标题。
- **Verification**: `npm test`、九语校验、网站构建和直播 Chromium 回归通过。线上核对 1440px 和 360px 视口，第七局默认开盘且跨 24 小时显示倒计时。第六局 PGN 内容与接口一致，GIF 可解码为 51 帧，桌面和手机连续回退 22 步时当前着法持续可见。
- **Delivery**: `b98e3f2` 对应 [Pages 生产部署](https://1aea8db6.4chess-review.pages.dev) 和 [GitHub Verify](https://github.com/keluoke/4chess/actions/runs/46609286210)。

### 2026-12-01 · `Coco` · 处理 Gem 的直播评审
- **Summary**: 修复分块请求转发、按 PGN 来源返回冷却时间和海报来源署名。手动选轮和选台写回地址栏，撤销试走保留练习状态。完赛台次轮转领取任务并保留棋王战优先级。入口统一复用语言注册表，移动首页在暂无赛事时隐藏入口。
- **Commit**: `25af15a` 为评审修复，本交接提交同时包含移动首页空入口修复。
- **Verification**: `npm test`、构建、Chromium 直播及回放回归、20 台预计算轮转通过。生产环境接受 HTTP/1.1 分块配置预检并发现 14 轮。线上手机视口验证切轮刷新保留选择、关键局面焦点和语言入口。外部 PGN 的 429、海报归属和多台调度在受控源上验证。
- **Delivery**: `25af15a` 对应 [Pages 生产部署](https://b2e8b034.4chess-review.pages.dev) 和 [GitHub Verify](https://github.com/keluoke/4chess/actions/runs/46604149610)。预计算 LaunchAgent 已重启并加载轮转逻辑。

### 2026-12-01 · `Coco` · 直播频道与完赛复盘
- **Summary**: 首页、工作台和直播统一使用频道数据。首屏显示下一场时间，回看中保留当前局面。赛事配置支持预览、发布、多台和赛后到期清理。完赛页支持关键局面试走、PGN 下载和回到原步数的工作台跳转。
- **Commit**: `bb49070` 实现频道、配置与复盘，`02bca0a` 校准离线缓存版本并提高回源可诊断性。
- **Verification**: 本地 `npm test`、网站构建、直播专项浏览器和第二场多台赛事测试通过。生产桌面和 360px Chromium 验证第七局北京时间 12 月 2 日 22:00、日历下载和第六局 50/50 个半回合分析。工作台打开于原步数和黑方视角。生产预检发现 14 轮，当次配置仅用于预检。工作台冷启动后离线刷新通过。到期清理和多台流程通过模拟时间和数据源验证。
- **Delivery**: `02bca0a` 对应 [Pages 生产部署](https://1883112e.4chess-review.pages.dev) 和 [GitHub Verify](https://github.com/keluoke/4chess/actions/runs/46558140872)。
