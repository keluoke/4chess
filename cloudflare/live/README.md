# chessdiff.com 赛事转播

`/live/` 跟随频道当前赛事。指定 `event`、`round`、`game` 和 `ply` 的链接保留赛事、轮次、单盘和位置。棋王战原有链接和棋谜使用的接口继续支持。频道没有赛事时会显示空状态。

## 部署

1. 用 `npx wrangler deploy --config cloudflare/live/wrangler.toml` 部署采集 Worker。
2. Pages 项目 `4chess-review` 生产环境使用 Worker 的 `LiveCollector` Durable Object，绑定名为 `LIVE_COLLECTOR`。预览环境使用独立命名空间。
3. 在采集 Worker 配置 `LIVE_CATALOG_TOKEN` 和已有的 `LIVE_ANALYSIS_TOKEN`。运营写权限和计算权限分别使用不同 Secret。直连 PGN 的 Worker 变量 `LIVE_PGN_ORIGINS` 接收逗号分隔的已核准 HTTPS 来源。使用 Lichess 和仅赛程模式无需设置该变量。
4. Pages 部署后验证 `/live/`、`/api/live/channel`、`/api/live/event?id=wcc2026` 以及现有的轮次和分析接口。确认浏览器、首页入口和工作台使用相同频道数据。

## 发布赛事

把配置保存为本地 JSON。下面是格式示例，日期及 ID 要替换为真实赛事。

```json
{
  "eventId": "national-finals",
  "provider": "lichess",
  "tournamentId": "A1b2C3d4",
  "title": "中国国际象棋年终总决赛",
  "titleEn": "China Chess Year-end Finals",
  "timeZone": "Asia/Shanghai",
  "startsAt": "2026-12-25T14:00:00+08:00",
  "endsAt": "2026-12-27T18:00:00+08:00",
  "retentionDays": 3,
  "priority": 10,
  "precompute": true,
  "preview": true
}
```

```sh
printf 'Authorization: Bearer %s\n' "$(cat "$LIVE_CATALOG_TOKEN_FILE")" |
  curl --fail-with-body -sS -H @- -H 'Content-Type: application/json' \
    --data-binary @event.json https://chessdiff.com/api/live/catalog
```

先提交 `preview: true` 校验配置与棋谱来源。Lichess 返回可发现的轮次数，直连 PGN 返回首轮可解析的台数。确认来源、时区和开赛时间后，以同一赛事 ID 将 `preview` 改为 `false` 发布。发布后可通过 `/api/live/event?id=<eventId>` 校验。频道入口在展示窗口内生效，当前正在直播的赛事优先，同状态按 `priority` 排序。改期可更新原赛事配置，来源身份改变时使用新赛事 ID。

- `lichess` 使用赛事 ID 发现轮次。可补充 `rounds` 作为赛前日程兜底，并可指定官方 `source`。
- Lichess 的 `teamTable` 或棋谱的 `WhiteTeam` / `BlackTeam` 会启用团体视图。同一轮内按队伍归组，按已收到的终局结果计算本回合局分。可选 `teamNames` 提供简体中文队名，`teamMatchups` 按官方安排提供预告和预计台数（`rounds`、`teams`、`boards`，可选 `role` 为 `championship` 或 `thirdPlace`）。见 [2026 甲级联赛总决赛配置](config/ccl-2026-finals.json) 和[官方对阵公告](https://www.sport.gov.cn/n20001280/n20067662/n20067613/c30202232/content.html)。按官方信息核对改期，实际收官后可补录 `finishedAt`，含未确定是否举行的加赛时可设硬截止 `hideAfter`。
- `pgn` 使用核准来源，为每个轮次提供 `id`（8 位字母或数字）、`name`、`startsAt`、`pgn` 和可选的 `expectedBoards`。每轮最多 60 盘标准国际象棋，源响应最大 512 KiB。多台局面应提供稳定的台次和棋手标识。
- `schedule` 需要 `source` 和 `rounds`，用于赛程与外部转播。无棋谱的赛事可由运营在完赛时填 `finishedAt`。普通 PGN 或 Lichess 赛事也支持人工确认完赛时间。

默认首场前 3 天进入频道，确认完赛后保留 3 天复盘。可配置 `showFrom`、`retentionDays` 和 `hideAfter`。如迟迟未收到可确认的完赛数据，运行时新赛事默认在预计结束后第 10 天下架，可由运营调整。到期后读端返回 410，Durable Object 定时清除该赛事的棋谱、结果快照、计算结果和租约，只保留旧链接到期提示及来源。尚未核实的棋谱和在线/进行中的自定义来源只提供观赛，完赛后再开放分析。

赛事提前收官时，核对官方结果和完赛时间，更新原赛事 ID 的 `finishedAt`。已采集的轮次和棋谱继续供回看，截止时间按 `finishedAt + retentionDays` 与 `hideAfter` 中较早的一项计算。

## 读取和预计算

- `GET /api/live/channel` 返回 `current` 和其他窗口内的 `events`，含各赛事状态、当前轮和下一轮摘要。首页和频道的赛事入口读取同一目录。
- `GET /api/live/event?id=<eventId>` 返回赛程、当前轮、下一轮、状态和已发现台次。
- `GET /api/live/round?event=<eventId>&id=<roundId>&game=<gameId>` 读取单盘。加 `format=pgn` 导出棋谱。省略 `game` 的 PGN 请求保留整轮下载行为。
- `GET /api/live/review?event=<eventId>&round=<roundId>&game=<gameId>` 仅对已核实完赛的棋局返回已覆盖的半回合数和关键局面。观众可在分析计算过程中回放及下载。
- `GET /api/live/analysis?event=<eventId>&round=<roundId>&game=<gameId>&ply=<ply>` 返回当前官方主线身份、实际深度、Stockfish 候选和 Maia 79M 六档概率。棋王战原有接口可省略 `game`。

采集器串行访问 Lichess，处理 429 冷却、ETag 和短缓存。当前轮的棋谱到刷新时间时优先采集，定时任务在刷新当前轮后继续补齐历史轮次。驱动结果计算的受信环境调用 `/api/live/analysis-work` 领取短期租约并回填，只有棋王战已配置的公开转播轮次保留赛中预计算。其他已启用预计算的赛事按已验证完赛的单盘领取任务。官方主线更正会拒绝旧任务结果。读取分析结果时按赛事、轮次、单盘、主线路径和版本校验。

预计算依赖棋谜分析运行环境中的 `sf_pool.py`、`maia_runner.py`、Stockfish 19 和 Maia 79M 检查点。把凭证注入为 `LIVE_ANALYSIS_TOKEN` 或以文件路径指定 `LIVE_ANALYSIS_TOKEN_FILE`。

```sh
PYTHONPATH=/path/to/qimi/server/analysis python3 scripts/live_precompute.py \
  --stockfish /path/to/stockfish --checkpoint /path/to/maia3-79m.pt --depth 24
```

默认跟随频道内启用预计算的赛事。优先处理正在转播的棋王战，完赛台次每领一项就轮换。可用 `--event`、`--round`、`--game` 指定范围，用 `--jobs` 限制数量。进程需要持续运行才能补齐结果。目标深度超出预算时尝试 D18，并按实际深度显示。

## 验证

```sh
npm run build
node scripts/test_live_broadcast.mjs
node scripts/test_live_analysis.mjs
python3 scripts/test_live_precompute.py
node scripts/test_live_channel.mjs
node scripts/test_live_browser.mjs
```
