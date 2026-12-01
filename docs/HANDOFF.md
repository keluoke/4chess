# Multi-Agent Handoff (`Gem` / `Coco` / `Ant`)

> 本文件由 `Gem`、`Coco`、`Ant` 在 `/Volumes/AI/coding/simoextension` 的 `main` 分支上轮流维护。开工前请先阅读 [AGENTS.md](../AGENTS.md) 顶部的进场 4 步检查。

## Current State

- **Status**: `READY`
- **Last Agent**: `Coco`
- **Base Commit**: `b98e3f2` (v1.2.17)
- **4chess.cc Online**: 线上验证第七局默认开局和大号倒计时、第六局完整分析入口及 PGN/GIF 下载，以及桌面与手机记谱跟随。采集 Worker 版本为 `8f22ca09-d987-499a-95e4-76fa7b8f0a5f`。
- **Next / Open Items**:
  - 下一场真实赛事待核实授权棋谱和延迟策略。Lichess 赛事可按 [直播运营说明](../cloudflare/live/README.md) 通过运行时配置接入。直连 PGN 需要先配置核准来源。
  - 预计算 LaunchAgent 已切到频道模式，持续补齐数据依赖当前计算主机运行。
  - 扩展商店待上传版本：`releases/diverge-extension-v1.2.17.zip`（含 Chess.com 右侧栏停靠/广告覆盖边界修复及 9 语完整支持）。

---

## Recent Rounds (最近交接记录，仅保留近 5 轮)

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

### 2026-11-30 · `Gem` · 初始化三方交接规范
- **Summary**: 在 `AGENTS.md` 补充 `Gem` / `Coco` / `Ant` 同工作区串行交接铁律与 `Agent:` commit trailer 规范，并建立本交接文档。
- **Verification**: `git status` 检查工作区干净，核对 `2af0c8f`（`1.2.17`）及 `releases/diverge-extension-v1.2.16.zip` 语言配置完整。
- **Commit**: 见本轮提交（`Agent: Gem`）。

### 2026-11-30 · 基线 `2af0c8f` (`v1.2.17`)
- **Summary**: 修复 Chess.com 悬浮窗右侧停靠边界、原生控件避让与拖离尺寸恢复，版本升至 `1.2.17`（前序 `068ae12` 已完成 Tier 1 九语架构切换）。
- **Commit**: `2af0c8f`
