# ChessDiff Privacy Policy / 隐私政策
Maintainer / 维护者：keluoke · Updated / 更新：2026-12-06

## Purpose and local analysis / 用途与本地分析
ChessDiff, maintained by keluoke, compares Stockfish evaluation with Maia human-move probabilities through webpage diagram scanning, analysis boards and completed-game review. Live games lock analysis. No account, advertising, analytics SDK or developer-operated user database is provided.

ChessDiff 由 keluoke 维护，通过网页静态棋图扫描、分析台及完赛棋局，对比 Stockfish 评价与 Maia 人类走法概率。实时对局锁定分析。无需注册账号，不含广告或统计 SDK，不建立开发者运营的用户数据库。

## Page content and local storage / 页面内容与本地存储
Supported Chess.com and Lichess pages are inspected for board positions, notation, public player labels and ratings, clocks and game-over evidence. Inference runs on your device. Preferences, review results and model caches can persist in chrome.storage.local, localStorage and IndexedDB; they are not all discarded when a tab closes. Personal variations and hand-drawn marks currently remain in page-session memory.

扩展读取受支持 Chess.com、Lichess 页面的局面、记谱、公开玩家名称及等级分、时钟与终局证据。计算在设备上进行。设置、复盘结果和模型缓存可能保存在 chrome.storage.local、localStorage 和 IndexedDB 中，并非关掉标签页就全部删除。个人分支和手绘标记目前仅保存在页面会话内。

## Shared preferences and the web studio / 统一偏好与网页分析台
In the same Chrome profile, the extension and https://chessdiff.com/analysis exchange only whitelisted UI preferences: engine/model edition, language, intuition rating, theme and applicable display controls. This connection does not transfer games, model bytes, engine commands or custom CDN URLs. Opening a full review separately passes the game to the web page in your browser, including through URL fragments. Fragments are not sent in ordinary HTTP requests, but the destination page can read them. This is not cross-device sync.

同一 Chrome 配置内，扩展与 https://chessdiff.com/analysis 仅交换白名单 UI 偏好，包括引擎和模型档位、语言、直觉等级、主题与适用的显示开关。这个设置连接不传棋谱、模型字节、引擎指令或自定义 CDN。另行打开全盘复盘时，棋局会在浏览器内交给网页，包括通过 URL 片段传递。片段不会包含在普通 HTTP 请求中，但目标网页可以读取。此功能不是跨设备同步。

## Player checkup reminders / 近期诊断提醒
The studio uses linked public chess usernames to check Chess.com or Lichess for completed games. When you enable extension reminders, the studio and extension in the same browser share that profile’s linked accounts, game IDs, timestamps and checkup progress for reminders. Disabling reminders or unlinking an account removes its subscription when the two sync. Reports and full game notation stay in the studio. Background checks do not run engines.

工作台使用已绑定的公开棋手用户名向 Chess.com 或 Lichess 检查完赛对局。开启扩展后台提醒后，同一浏览器内的工作台和扩展同步该档案的账号、对局 ID、时间与诊断进度，用于显示新局提醒。关闭提醒或解绑会在同步时移除对应订阅。诊断报告和棋谱留在工作台，后台检查不会运行引擎。

## Network connections / 网络连接
The extension fetches public games from Chess.com and Lichess. Web imports may use the open-source chessdiff.com/api/chesscom proxy, sending the numeric game ID and type to retrieve a public game. Weights come from weights.chessdiff.com: Maia 5M (~28 MiB), 23M (~104 MiB), 79M FP16 (~159 MiB). Extension JS and executable WASM are packaged locally. SF19 Standard downloads executable WASM only in the separate web studio; Changing the Web review engine preference does not switch the floating panel, which always uses packaged SF19 Lite. A custom CDN receives requests if you configure it. Hosts and infrastructure providers necessarily receive normal request metadata such as IP addresses and requested paths, and may retain operational/security logs under their own policies. Our application code does not implement user analytics or a personal game database.

扩展从 Chess.com、Lichess 请求公开棋局。网页导入可能使用开源的 chessdiff.com/api/chesscom 代理，发送数字棋局 ID 与类型来获取公开棋局。weights.chessdiff.com 分发 Maia 5M（约 28 MiB）、23M（约 104 MiB）、79M FP16（约 159 MiB）。扩展 JS 与可执行 WASM 均本地打包。SF19 标准版仅在独立网页分析台下载可执行 WASM，“网页版复盘引擎”偏好不会切换悬浮窗，悬浮窗始终使用本地 SF19 Lite。设置自定义 CDN 后，该服务会收到相应请求。网站与基础设施提供者会收到 IP、请求路径等正常网络信息，并可能依据自己的政策保留运维或安全日志。应用代码不实施用户统计或个人棋局数据库。

## Limited use and deletion / 有限使用与删除
We do not sell user data or use it for advertising, credit decisions or unrelated purposes. Remove the extension to delete its extension-profile data. Separately clear site data for chessdiff.com, Chess.com and Lichess to remove applicable web/local caches; removing the extension does not remove all website storage. Clearing site data may also remove unrelated data saved by those websites. Model caches belong to each origin and may need downloading again.

不出售用户数据，不用于广告、信用评估或与复盘无关的用途。卸载扩展可移除扩展配置数据；网页缓存还需分别在浏览器中清理 chessdiff.com、Chess.com、Lichess 的站点数据，卸载扩展不会清空所有网站存储。清理站点数据也可能删除这些网站保存的其他数据。模型缓存按来源分别保存，清理后可能需要重新下载。

## Contact and changes / 联系与更新
Questions and requests: https://github.com/keluoke/4chess/issues or contact@4chess.cc. This policy describes release 1.3.0, updated 2026-12-06. Material changes will be reflected on this page.

问题与请求请通过 https://github.com/keluoke/4chess/issues 或 contact@4chess.cc 联系。本政策对应 1.3.0，更新于 2026-12-06；重大变化将在本页更新。

### User-requested Scan / 用户主动扫描

Scan uses activeTab, scripting and an offscreen local worker. Ordinary pages, including timelines and articles, retain only visible static image regions; other pixels are masked locally before preview and recognition. Replacing or removing a captured image stops analysis. Screenshot pixels are transient and never uploaded. The offscreen screenshot cache supports crop retries and expires after two minutes or an accepted recognition result; popup preview memory clears when recognition succeeds or the popup closes. Lightweight FEN/source/branch state uses chrome.storage.session. The current confirmed FEN is passed to chessdiff.com in a URL fragment with source-bound authorization; live play, source navigation or closure revokes it. No permanent all-site access is requested.

用户点击扫描后临时读取当前允许的页面，在 offscreen 文档中本地识别；普通网页包括信息流与文章，仅保留可见静态图片，其他区域在本地遮罩后不进入预览或识别，来源图片变化会停止分析；截图不上传。offscreen 截图缓存支持框选重试，识别结果被接受或两分钟后释放；弹窗预览内存于识别成功或弹窗关闭时清除。chrome.storage.session 保存局面与来源绑定。网页只接收当前确认 FEN 和许可，不接收截图；来源实时对局、导航或关闭会停止分析。
