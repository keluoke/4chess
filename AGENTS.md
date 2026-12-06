# Maia-3 Extension Agent Guidelines & Iron Laws (智能体开发铁律)

## Multi-Agent 同一工作区交接铁律（`Gem` / `Coco` / `Ant`）

本仓库由 `Gem`、`Coco`、`Ant` 三个代号协同迭代，在 `chess-suite/apps/chessdiff` 开发并交付私有仓 `main`，以 monorepo 根交接为准。独立检出公开仓时使用原 `/Volumes/AI/coding/simoextension` 工作区与其交接。

### 1. 进场 4 步检查（开工前必做）
1. 阅读本文件及 [docs/HANDOFF.md](docs/HANDOFF.md) 顶部状态。
2. 执行 `git status` 与 `git fetch origin && git status -sb`，确认工作区干净且本地 `main` 与 `origin/main` 对齐。
3. 若发现工作区有**未提交改动**、本地与 `origin/main` 分叉、或 `docs/HANDOFF.md` 中 `Status` 不是 `READY`，**必须保留现场并立即停手**，先向用户确认上一轮是否结束，禁止擅自覆盖或清理。
4. 确认可接手后，直接在本工作区 `main` 上开始开发。

### 2. 提交归属与退场交付（收尾必做）
- **Git 提交署名规范**：保留现有 Git 作者不变，在每次 commit message 正文末尾附带一行标准 trailer：`Agent: Gem`、`Agent: Coco` 或 `Agent: Ant`。
- **更新交接文档**：每轮交付时同步更新同一份 [docs/HANDOFF.md](docs/HANDOFF.md)（仅保留顶部当前状态与最近几轮索引），写清本轮改动、对应提交号、验证范围、`chessdiff.com` 线上状态（如涉及）及待办事项，并将 `Status` 置为 `READY`。
- **发布产物节制**：`manifest.json` 升版本、重新打包 `releases/*.zip`、更新 `chrome-web-store/SUBMISSION_CHECKLIST.md` 等发布动作，仅在用户明确要求发版时执行；日常迭代不顺手改版本号。

---

## Git 交付铁律（默认交付到 `main`）

- 本仓库的代码交付以相关提交进入远端 `main` 为完成条件。默认直接在原工作区 `main` 开发（若用户明确要求隔离，也可使用独立 worktree 或临时分支），验证通过后推送 `origin/main`，并核对远端 `main` 包含交付提交。
- 用户明确要求只交付分支、等待审核或暂停合并时，按用户指定的范围交付。合并使用正常 Git 流程，保留其他工作区的未提交改动。
- 交付影响 `chessdiff.com` 时，核对该提交的 Cloudflare Pages 生产部署，并从线上页面验证本次改动。交付说明与 [docs/HANDOFF.md](docs/HANDOFF.md) 记录 `main` 提交号、测试结果和实际线上状态。

---

## ⚖️ IMMUTABLE IRON LAW: FAIR PLAY & ANTI-CHEAT (不可逾越的铁律：公平竞技与反作弊)

> **铁律定义 (The Absolute Iron Law):**
> **无论在 Chess.com 还是 Lichess，在正在下棋对局的过程中，本插件严禁提供任何引擎计算、直觉走法建议、候选箭头或注意力热力图服务。严禁任何形式的辅助作弊。**
> 
> *Under NO circumstances shall this extension provide engine analysis, candidate moves, intuition arrows, or attention heatmaps during an active chess game on Chess.com, Lichess, or any other chess platform.*

### 1. 严格受限的运行环境 (Permitted Environments Only)
本插件仅允许在以下合法场景下进行棋局计算与展示：
1. **分析台 (Analysis Board)**：`/analysis`、`/study`、`/editor`、`/practice`
2. **残局与战术题 (Puzzles & Lessons)**：`/puzzles`、`/lessons`、`/classroom`
3. **已完赛对局复盘 (Post-Game Review & Archives)**：
   - 对局已经产生胜负或和棋结果（如已弹出结算框 `.game-over-modal`、Termination 描述包含 `won by` / `drawn by` / `resignation` / `checkmate`）。
   - 棋盘记谱表已出现终局裁定（`1-0`、`0-1`、`1/2-1/2`）。
   - 页面已出现局后复盘控件（如 `Game Review` 按钮、`Rematch` 按钮）。
   - 处于归档或历史棋谱状态（如 `/game/live/:id` 且无正在运行的时钟与投降按钮）。

### 2. 棋局全生命周期状态机规范 (Full Game Lifecycle & State Machine)
所有 Agent 必须严格遵守以下棋局四阶段状态机，严禁偏离：

| 阶段 (Stage) | 判定依据 (Detection) | 引擎行为 (Engine Action) | 视觉层 (Visual Overlay) | 面板展示 (Panel UI) |
|---|---|---|---|---|
| **① 赛前/大厅/待命中**<br>*(Pre-Game / Lobby)* | 无活跃时钟、无认输按钮、无终局标记（空盘或新匹配中） | 保持待命，**禁止自旋初始化** | 完全清空，禁止箭头热力图 | 状态真实显示为 **`未启动`**，严禁虚假显示“检测缓存中/启动中” |
| **② 实时对局进行中**<br>*(Live Game In-Progress)* | 存在活跃倒计时时钟 (`.clock-running`) 或认输/和棋/放弃按钮 | **立即停机** (`Stockfish.stop()`)，CPU 占用归零 | **彻底抹除**，清空所有建议着法 | 切换为 **`🛡️ 对局进行中 · 公平竞技保护`**，锁定全盘分析 |
| **③ 比赛结束与结算**<br>*(Game Conclusion)* | 时钟停止，且出现结算弹窗、Move List `1-0`/`0-1`/`1/2`、或复盘/重赛按钮 | **立刻解除保护锁**，唤醒引擎就绪 | 允许显示首选着法与热力图 | **自动解锁**，恢复胜率评估与“全盘分析”按钮 |
| **④ 关弹窗与页面刷新**<br>*(Modal Dismiss / Refresh)* | 结算框关闭或页面刷新，但棋谱仍包含完赛标记且时钟未跑 | 保持就绪，正常研判局面 | 保持交互与走法建议 | **持续保持解锁状态**，严禁重新死锁！ |

### 3. 即时解锁与刷新持久性原则 (Instant Unlock & Persistence Rules)
1. **比赛结束立刻解锁**：对局结束时（时钟停止 + 出现终局结果或结算弹窗），保护锁必须**毫秒级自动打开**，绝不允许强迫用户手动跳转到分析页才能使用插件。
2. **弹窗关闭不重锁**：用户在 Chess.com 关闭结算弹窗查看终局局面是标准操作，守卫必须通过记谱表终局符（`1-0` / `0-1` / `1/2-1/2`）和复盘按钮检测终局，严禁因结算弹窗销毁而将用户重新锁死！
3. **刷新页面不重锁**：在已完赛的 `/play` 或 `/game/live/` 页面刷新后，只要当前局面属于已终局对局，守卫必须判定为已完赛并直接解锁，保障流畅复盘体验。
4. **新局无缝上锁**：一旦用户开始新比赛，新的倒计时时钟开始跳动或出现投降按钮时，Section 1 守卫必须于 150ms 内立即重新上锁。

### 4. 引擎真实状态展示与稳定性规范 (Engine State & Stability Rules)
1. **状态真实性原则**：在引擎未真正调用 `initialize()` 之前，状态必须显示为 **`未启动` (Not Started)**，严禁常态化常驻显示“检测缓存中”或“启动中”。
2. **空闲停止安全原则**：UCI 协议规定引擎仅在搜索计算中才会对 `stop` 指令返回 `bestmove`。对空闲引擎发送 `stop` 严禁触发超时重置看门狗，严禁频繁销毁健康的 WebAssembly Worker。
3. **沙箱与通信弹性**：Manifest V3 Service Worker 存在 30 秒休眠特性，扩展内部通信与沙箱握手必须具备持久化（`chrome.storage.session`）与重连恢复能力，严禁对局结束后误报“启动异常”。

### 5. 所有后续 Agent 必须遵守的准则 (Agent Code Review Rules)
- **禁止绕过守卫**：严禁修改或绕过 `FairPlayGuard.isLiveGameInProgress()` 的安全校验逻辑。
- **默认安全原则 (Fail-Safe)**：在无法 100% 确定对局是否已经结束时，假定对局仍在进行并执行锁定，绝不提供对局中辅助。
- **终局即刻解锁原则**：只要有明确证据（记谱表终局符、结算弹窗、复盘控件）证明对局已结束，必须立刻解锁，提供一流的复盘体验。
- **禁止添加任何“对局辅助/微操助手”类功能**：任何试图向正在对局的用户提供提示（走法概率、优劣走势、危险方格警示）的代码提交都将被立即否决。

---

## 📦 IMMUTABLE IRON LAW: MODEL ASSETS & CLOUDFLARE 25MB LIMIT (不可逾越的铁律：大模型二进制文件禁止入库与 Cloudflare 25MB 限制)

> **铁律定义 (The Absolute Iron Law):**
> **严禁将任何体积超过 25MB 的大模型二进制权重文件（如 `models/maia3_model.bin` 等）提交至 Git 仓库，严禁将其作为 Cloudflare Pages 静态资源进行部署。**
> Cloudflare Pages 平台对单文件部署有不可逾越的 25 MiB 严格体积上限（超出将直接阻断构建与自动部署）。
> **所有 Maia 模型权重必须 100% 且唯一通过外部对象存储 / 高速 CDN（如 `https://weights.chessdiff.com/...`）提供按需流式分发与浏览器端持久化缓存，绝不许打包进 Git 仓库或扩展本地离线包。**

### 1. 资源分发准则 (Asset Distribution Rules)
1. **纯 CDN 加载原则（Maia 大模型）**：
   - 前端与扩展代码（`maia-engine.js`、`maia-inbrowser.js`）仅允许从指定的 CDN 列表拉取模型权重（默认 `https://weights.chessdiff.com/maia3_model.bin` 或用户自定义 CDN 节点），严禁配置本地相对路径打包回退（如 `models/maia3_model.bin`）。
   - 首次下载完成后，前端必须自动存入客户端浏览器 IndexedDB 缓存（`ModelCache`），实现后续使用 0ms 瞬间秒开与断网离线复用。
2. **轻量化与离线合规原则（Vision 轻量 CNN 资产例外说明）**：
   - 扩展安装包（ZIP）与 Git 仓库源码应保持极简纯代码与轻量资源（整体源码包控制在数兆字节以内）。
   - **Chrome MV3 离线识别资产例外**：根据 Chrome 应用商店关于禁止加载远程托管可执行代码/模型的合规政策，仅局限于极轻量级局面识别小模型资产允许随扩展本地打包：
     - `models/chess-cnn.wasm` (~6.2 KiB)
     - `models/chessimg2pos_weights.bin` (~606 KiB，体积远远小于 25MB 限制)
     - `models/chessimg2pos_manifest.json` (~1 KiB，记录 SHA-256 校验清单)
   - `.gitignore` 明确允许跟踪 `!models/chessimg2pos_weights.bin`。任何大于 1MB 的模型资产仍严格禁止入库。
3. **版本控制防线 (Git Protection)**：
   - `.gitignore` 必须永久严格屏蔽 `*.pt`、`*.onnx`、`models/maia*` 等所有大文件及未授权的 `.bin` 文件。
   - 任何试图将 Maia 大模型二进制或超出体积上限的资产提交到代码仓库的行为都必须被立刻阻断。

---

## ♟️ IMMUTABLE IRON LAW: PGN PARSING & GAME COMPLETENESS (不可逾越的铁律：棋谱解析完整性与防截断)

> **铁律定义 (The Absolute Iron Law):**
> **严禁因 Chess.com / Lichess 平台导出的标注符号（如 `☒`、符号型 NAG、多行注释、多层变着）或大小写匹配缺陷导致合法对局棋谱被截断（误报 `isPartial = true`）。同时严禁为了防截断而放宽 SAN 大小写校验或静默跳过真正非法的着法。**

1. **禁止把平台标注符号误判为着法**：
   - Chess.com 的 `board.game.getPGN()` 会将 `$9`（Miss）等 NAG 序列化为独立 Unicode 符号（如 `17... Bxe6 ☒`、`19... Bxc3? ☒`），DOM 节点也会直接拼接尾缀（如 `Bxc3☒`、`Qxb7☒`）。
   - `GameAnalyzer.parsePgn()`、`GameAnalyzer.buildPositionChain()`、`GameAnalyzer.extractPageMoves()` 与 `BoardDetector.getReplayedPositionFromMoves()` 必须持续过滤独立符号型 NAG（`☒`、`±`、`∓`、`+-`、`-+`、`=`、`∞`、`⩲`、`⩱`、`□`、`N`、`D`、`e.p.`、裸 `...` 等）、剥离着法尾部 Unicode 标注、兼容多行 `{[%c_effect ...]}` 注释、多层嵌套 RAV 变着及 `0-0` / `0-0-0`，严禁因此触发 `isPartial = true` 截断棋谱。
2. **SAN 大小写严格区分且不吞真错**：
   - 严禁使用不区分大小写的 SAN 匹配（防止 `Bxc3` 与 `bxc3` 等象吃兵/兵吃兵冲突混淆）。
   - 对真正非法或缺步的着法（如 `1. nf3`、`Ke2??`）必须保持 `isPartial = true` 与 `stoppedAtPly` 准确提示，严禁静默跳过或猜测走法。
3. **真实平台样本防回归与缓存同步**：
   - 凡改动 `engine/game-analyzer.js`、`engine/chess-notation.js`、`content/page-bridge.js`、`content/board-detector.js` 或 `engine/chess-core.js` 的着法解析逻辑，必须保留并通过 `scripts/test_san_case_replay.mjs`（含 Chess.com 实测 `☒` PGN、URL 往返、`Bxc3`/`bxc3` 冲突及 DOM 提谱用例）。
   - 若改动涉及 `chessdiff.com` 网页端解析，必须同步升级 `analysis/sw.js`、`analysis/index.html` 与相关 `?v=` 引用并在推送后从线上验证生效。

---

## ⚙️ IMMUTABLE IRON LAW: ENGINE PREFERENCE PERSISTENCE & HANDOFF SAFETY (不可逾越的铁律：引擎设置持久化与跨端交接不覆盖)

> **铁律定义 (The Absolute Iron Law):**
> **用户在工作台（`chessdiff.com/analysis`）、直播页、扩展弹窗或悬浮窗显式保存的引擎与模型偏好（`stockfishVariant`、`maiaVariant`）属于用户持久化偏好。任何外部交接 URL（悬浮窗「打开复盘」、扫码交接、Popup 入口、文章/分享链接或旧域 301 跳转携带的 `?sf=` / `?maia=`）严禁覆盖用户已保存的引擎/模型设置，扩展也严禁在用户未显式设置时将默认 `lite`/`5m` 伪造写入交接 URL。**

1. **URL 参数只做缺省种子，严禁覆写已保存偏好（`analysis/analysis.js` `initApp` & `resolveUrlEngineSeed`）**：
   - `initApp()` 必须先 `await initializePreferences()`；桥接连通（`preferencesLinked() === true`）时严禁用 URL `?sf=`/`?maia=` 覆写偏好。
   - 桥接未连通（如旧版商店扩展 1.2.18 经旧域 301 跳转、断桥或分享链接）时，只要 `getSavedPreferences()` 已有对应设置则忽略并清理 URL 参数，严禁覆写 `localStorage`；仅在站点未保存对应偏好且 URL 为显式非默认变体（`sf !== 'lite'` / `maia !== '5m'`）时允许作为首次初始化种子。
2. **扩展交接禁止伪造默认 `?sf=` / `?maia=`（`background.js`、`scan/controller.js`）**：
   - 构造工作台交接链接时必须使用 `storedPreferencePatch(settings)` 仅传递用户显式保存过的 `stockfishVariant`/`maiaVariant`，严禁使用 `normalizeEnginePreferences()` 把未设置的 `undefined` 补成 `lite`/`5m` 写入 `?sf=&maia=`。
3. **桥接初次回填与 ES 模块单例一致（`engine/engine-preferences.js`）**：
   - 首次收到 `DIVERGE_PREFS_SNAPSHOT` 时，若扩展存储缺失 `stockfishVariant`/`maiaVariant` 而站点 `localStorage` 已有保存值，必须保留本地值并自动回填到 `chrome.storage.local`。
   - 所有导入 `engine/engine-preferences.js` 的网页模块必须共用同一 `?v=` 查询串，禁止模块单例分裂。
4. **回归防线与缓存同步**：
   - 凡改动上述偏好/交接文件，必须保留并通过 `scripts/test_preference_boundary.mjs`、`scripts/test_floating_handoff.mjs`（覆盖站内设为 `standard` + `79m` 后经悬浮窗打开另一盘棋、带 `?sf=lite&maia=5m` 旧链接跳转、以及扩展存储未初始化时的交接）与 `scripts/test_preferences_sync.mjs`；若涉及网页端改动，必须同步升级 `analysis/sw.js`、`analysis/index.html` 与相关 `?v=` 并完成线上验证。
