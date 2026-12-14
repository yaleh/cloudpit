---
id: gap-attached-latest-window-viewport-fill
title: 首开 attached-latest 转写短于视口时有界补载旧页
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

本轮 live MCP DevTools 观察到：当前认证会话首开走 `messages?limit=20&offset=0`，成功返回 20 条且 `hasMore=true`；两条可见行和一个折叠工作段只绘制约 486px，pane 却为 1829px 高，且 `scrollHeight=clientHeight`，因此历史存在但首屏留下大块空白。只读点击 Load earlier 后内容高度升至约 2370px，确认旧页可填充视口。会话当时活跃且计数持续变化，以上是机制证据而非可复用 fixture 常量；不得固定该会话 ID 或计数。

机制链：首开页大小由 `SESSION_MESSAGES_PAGE_SIZE=20` 控制；`chatSessionShortWindowFill` 在 slot 已 attached 时返回，故 detached window 的 newer-fill 不处理 attached-latest；older 页为 50 条；折叠工作段成员不会绘制，导致消息数不等于 pane 内容高度。该缺陷只属于新鲜 attached-latest 首开后的短内容填充，不是 detached around-window newer extension，也不是首开 geometry settle 或 row-remount measurement。

<!-- dedup-ref --> Related-but-distinct completed work: `gap-input-outline-short-window-newer-extension` handles detached around-window newer-page fill; `gap-transcript-first-open-geometry-settle` settles geometry and tail position without paging older history; `gap-transcript-row-measurement-state` owns row-remount geometry. No open merge candidate was found by task-store searches over the proposed concrete source, test, browser-spec, and docs paths; this is one coherent first-open paging mechanism and is kept separate from those completed owners.

只在真实 fresh attached-latest 打开、且无 restored position、jump 或 user takeover 时，于首屏 row/geometry settle 后检测实际绘制内容是否短于 pane 且仍有旧页；满足时有界地取 older pages（每页 50，最多 8 页）直到出现可滚动内容、确认到达真实 history beginning 或触顶 cap。prepend 全程保持 latest-tail/bottom anchor；restore、jump 或任何用户输入开始时立即取消并交还 ownership。work segments 保持折叠；不得扩大初始 20 条页、改写 ordinary Load Earlier 语义或接管 row-geometry owner。

## Plan

1. 在既有 chat-session controller / short-window fill ownership 上补 fresh-attached-latest 判定、真实绘制高度判定和 bounded older-page orchestration；复用既有 50 条分页及 prepend anchor restore。
2. 以可控时钟/状态的确定性测试覆盖触发门、边界、cap、latest anchor 与取消；补真实路由浏览器测试及短窗、历史起点、已够高、takeover/restoration/jump 控制。
3. 构建并启动使用隔离 HOME 和 DB 的真实 Cloudpit 实例，以实际 MCP-browser 工具打开稳定 seeded fixture。记录运行 bundle/build fingerprint、逐请求 ledger、pane/content geometry、row/segment 数、latest anchor/gap 前后值及 console/network 结果；实现后每轮修正都重建/重启并重跑 MCP-browser，直到空白视口消失且所有控制符合预期。Playwright 仅为补充，不替代此实测。
4. 更新消息分页/首开行为文档，并在最终提交的真实实例上重新完成全套验证。

## AC

- [x] `npx vitest run src/modules/chat-session/tests/chatSessionController.test.ts src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 退出 0；覆盖 fresh attached-latest 且短于 pane、有旧页时触发，attached 已足够高、真实 history beginning、非 attached/detached、restore/jump/user takeover 时不触发或立即取消，以及 cap=8 后停止。
- [x] `npx playwright test e2e/transcript-follow.spec.ts -g "attached latest short viewport"` 退出 0；稳定 fixture 初始首屏不 overflow 且 older page 存在，实际内容填至 pane 可滚动或边界/cap；每页记录 limit=50 与 offset，累计不超过 8 页，未改初始 `limit=20`，collapsed work segments 全程保持 collapsed。
- [x] MCP-browser 实测针对 freshly built/started Cloudpit 的隔离 HOME/DB 与稳定 seeded fixture；任务 Evidence 记录非空 build/bundle fingerprint、每条 messages request 的 limit/offset/status/返回边界、pane `scrollTop/scrollHeight/clientHeight`、transcript content 高度、row/segment/collapsed-member counts、latest anchor 与 bottom gap 的前后值、console errors 和 failed network requests。首屏短且有旧页时，终态满足 `scrollHeight > clientHeight` 或已证明真实历史起点/cap；anchor 仍为最新消息且 bottom gap ≤2 CSS px；不得以 Playwright-only 证据替代 MCP-browser。
- [x] 同一 MCP-browser fixture 记录四类负/边界控制：短窗 newer-fill 任务 `gap-input-outline-short-window-newer-extension` 的 detached attached-state 不被本逻辑误触；true history start 不重复请求；首屏原已足够高不多取页；用户输入、position restoration 或 jump 在分页中发生时不再发起后续自动页且其 viewport ownership/anchor 不被自动补载覆盖。每类控制均有 request ledger 与几何读数。
- [x] MCP-browser 修复验证经过至少一次「构建并启动→实测→按观察迭代→再次构建并启动实测」闭环；最终至少连续两次新鲜实例运行通过上述 blank-pane 与控制判据，且每次注明 fingerprint。任何失败轮都记录实际观察与下一轮改动，不得用固定等待、活跃用户会话或人工 Load Earlier 冒充修复。
- [x] `npm run typecheck` 与 `npm run lint` 均退出 0；`npx vitest run src/modules/chat-session/tests/chatSessionController.test.ts src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 与上述定向 Playwright 命令均在最终树重跑退出 0；`git diff --name-only` 仅包含本任务 Touches。

## DoD

真实 fresh attached-latest 首开在折叠工作段造成内容短于视口时，会自动以每页 50、最多 8 页的界限补载旧历史，直至可滚动、有内容边界或 cap；稳定保持最新消息在底部且 bottom gap ≤2px。用户输入、restore 和 jump 可及时夺回滚动 ownership；已足够高、真历史起点和 detached around-window 均不会误触发；折叠 work segment 不会被展开来掩盖空白。初始页大小与 ordinary Load Earlier 行为保持不变。

DoD 必须包含真实、隔离 HOME/DB、fresh build/start 的 Cloudpit MCP-browser 迭代证据与至少两次最终连续通过的运行指纹、请求 ledger、几何/锚点/行段读数及 console/network 结果；只有测试绿、计划、或 Playwright 结果不构成完成。不得读写用户真实 home/DB 或引用其 live session ID。

## Evidence

真实隔离实例与 MCP-browser（Playwright MCP server 0.0.87 / playwright 1.66.0-alpha，真实 headless Chromium 153，stdio JSON-RPC；`--init-script` 从首文档首个请求起记录 ledger；未读写用户真实 home/DB，未引用 live session id）。

- 实例：每次 `npx playwright test` 在独立 data dir fresh 构建/启动 server bundle + Vite client，隔离 HOME/`CLAUDE_CONFIG_DIR`/`XDG_*`/`DATABASE_PATH`，播种稳定 fixture。运行指纹 `head=d40ee6029cab353b989ce01bf5c6b202a0c6374b`，server bundle `sha256=19da337e8ed9b01668b3c84e748adeac144fa68adb6af3a14b01c16ca83f9578`（`server-index.40d3a7f3….mjs`）。其后的 a833e1825 仅改测试名，不改运行代码。
- 连续两次最终运行：各自 fresh server/client，均 exit 0、各 1.1m，两次读数一致（下列为两次相同的读数）。

主 fixture `e2e-attached-short-window`（1440×2400）：
- request ledger：`limit=20&offset=0` → 200，total=200、startIndex=180、count=20、hasMore=true；`limit=50&offset=20` → 200，total=200、startIndex=130、count=50、hasMore=true。累计 1 页（≤8），初始页仍为 20。
- 首屏（fill 决定时）：`scrollHeight=2176 clientHeight=2176 scrollTop=0`（不 overflow）、rows=1、work segment count=20、`expanded=false`、members=0。
- 终态：`scrollTop=1440 scrollHeight=3616 clientHeight=2176`（overflow）、bottom gap=0；transcript content height=3584；rows=60；segment count=40、`expanded=false`、members=0；最新行仍为 fixture 尾部 Bash 行。
- network：上述两条 `/messages` 均 200，无 failed request。console errors=5：4 条外部 GitHub API 403（隔离实例无外网）＋1 条 React `validateDOMNesting` warning；均与补载路径无关。

四类控制（同一 MCP-browser session，均有 request ledger 与几何读数）：
- detached/jump（`e2e-short-window`，1440×600，InputOutline 跳 Turn 2）：ledger = `limit=20&offset=0` + 一条 around 请求（limit/offset 缺省，total=78、startIndex=0、count=55）；自动旧页 `limit=50&offset` 0 条；`scrollHeight=1568 clientHeight=376`；两个 work segment 12/30 均 `expanded=false`、members=0。
- true history start（`e2e-attached-history-start`）：仅 `limit=20&offset=0` → 200，total=12、startIndex=0、count=12、hasMore=false；无重复请求；`scrollHeight=clientHeight=2176`、content height=1124、rows=24。
- 首屏已足够高（`e2e-short-window`，1440×600）：仅 `limit=20&offset=0`；`scrollHeight=2524 > clientHeight=376`；无旧页请求。
- 分页中用户输入（`e2e-attached-stuck-fill?mcpTakeover=1`，1440×2400；init script 在第一条 50 页请求后派发 wheel-up）：ledger = `limit=20&offset=0` + `limit=50&offset=20` + `limit=50&offset=70` 后停止（takeovers=1），远小于无 takeover 时的 8 页；终态 `scrollHeight=clientHeight=2176`、rows=1、segment count=120、`expanded=false`。restore 与用户输入写同一 detach 信号，由单测臂覆盖；jump 由上一控制覆盖。

迭代闭环：round1 的 e2e ledger 把 segment 计数读在 wrapper 的 `data-work-segment-count` 上（读到 0），观察到读数缺失后改读 `data-transcript-row-messages` 与内层 `data-work-segment-expanded`，重建/重启后通过；round1 MCP driver 在 55s 单 spec watchdog 被截断（boot + 5 个场景），观察到后仅提高该临时 driver 的运行预算，重建/重启后通过，随后在提交树 d40ee6029 上连续两次通过。全程未用固定等待、活跃用户会话或人工 Load Earlier。

最终树检查：`npx vitest run …` 59/59；`npm run typecheck` exit 0；`npm run lint` exit 0；`npx playwright test e2e/transcript-follow.spec.ts -g "attached latest short viewport"` 在 merge develop 后 exit 0 且读数同上；architecture-ratchet 9/9；anti-drift OK（10 files ⊆ 12 Touches globs）；`git diff --name-only develop` 仅本任务 Touches 内文件。MCP driver（临时 spec）取证后删除；提交的 Playwright criterion 复现主读数。

## ADR-007 暗轴

该轴仍暗,理由:本任务只补 fresh attached-latest 首开的有界旧页补载与 bottom-anchor 保持，未改变模块分层或依赖方向，无可测的架构读数。

## Touches

- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/hooks/chatSessionLifecycleController.ts
- src/modules/chat-session/hooks/chatSessionScrollController.ts
- src/modules/chat-session/hooks/chatSessionShortWindowFill.ts
- src/modules/chat-session/utils/session/history/sessionMessagePagination.ts
- src/modules/chat/transcript/WorkSegmentRecord.tsx
- src/modules/chat-session/tests/chatSessionController.test.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- e2e/transcript-follow.spec.ts
- playwright.config.ts
- docs/architecture/04-message-store-and-lazy-loading.md
- tasks/gap-attached-latest-window-viewport-fill.md
