---
id: gap-transcript-first-open-geometry-settle
title: 首次打开 transcript 时，等待首屏几何稳定后再完成底部定位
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

首次打开尚未 hydrate 的 transcript 与已 hydrate 会话重新进入是不同生命周期：初始 pane 可能暂时不可滚动，随后消息行、占位内容或 OlderHistoryBar 高度变化才使内容增长；若首轮底部定位过早结束，迟到的几何增长可能留下大 gap。修复应在首次打开路径等待首屏几何稳定后再完成底部定位，并尊重用户输入以及正在进行的 jump/restore 所有权；已 hydrate 会话重进仍恢复此前阅读位置。实现沿用现有 transcript scroll controller 的单一 scrollTop 写入与旧页分页边界，不扩展 SessionStore 协议。

<!-- dedup-ref -->与已完成的 `gap-transcript-viewport-controller-single-owner`（单一视口写入者）、`gap-transcript-follow-subpixel-reattach-and-settle`（sub-pixel 意图与 settle/echo 竞态）、`gap-transcript-scroll-intent-unification`（用户输入、旧页 dispatcher 与 Load Earlier）及 `gap-older-history-bar-unification`（旧历史栏状态/呈现）有关，但这些 AC 没有覆盖“首次未 hydrate 打开 → 迟到几何增长 → 已 hydrate 重进”的跨生命周期真实路由验收。本任务单独覆盖这个生命周期差异及其真实浏览器因果记录，不重做上述机制；相关任务均已完成，相关机制词的 todo/ready 查询未发现开放承载者。

实测背景须保持克制：先前 live MCP 冷打开失败记录过 `limit=20&offset=0` 与约 2.3–3.0k px gap；当时没有同步捕获到 `limit=50` 的 older-page 请求。另一次独立导航序列确实出现过 older-page 请求，但尚未证明它导致冷打开 gap。因此请求计数、历史栏状态/高度是观察与验收维度，不预设根因。不要从截图单独推断滚动写入来源或根因。

实现方向：在现有 controller / session lifecycle 中区分首次未 hydrate 的底部初始化与已 hydrate 的位置恢复；根据真实 pane/content 几何变化判断首屏 settle，完成后停止初始化写入。用户上滚后、jump/restore 活跃时不得以初始化 settle 覆盖其所有权。旧页仍由现有 dispatcher 加载，显式 Load Earlier 应保留其 prepend anchor 恢复；不得因程序化 settle/restore 触发旧页加载，同时保留真实用户输入触发的 prefetch。

不重新设计 OlderHistoryBar 的视觉、文案或交互；不改 SessionStore 分页协议或初始 page size；不做 wholesale scroll-controller 重抽象；不宣称历史请求是已证实根因。

## AC

- [x] `npx playwright test e2e/transcript-follow.spec.ts -g "first open geometry settle"` 在真实 app 路由与真实 Chromium 上退出码为 0。测试记录带序号的初始 load/hydrate/settle、pane/content 与 row 高度变化、每次 scrollTop 变化及来源（browser clamp、应用写入含调用来源、真实用户输入）、older-page 网络请求和 settle 后 gap；对照 scrollHeight/clientHeight/scrollTop 前后值，断言各来源可区分且不以截图作为唯一证据。
  - 实测：`1 passed (27.3s)`，exit 0；同文件全量 `8 passed (1.2m)`。Ledger 输出 `history=[{limit:20,offset:0}]`、3 条 `app-writes` 均带调用来源（`HTMLDivElement.set [as scrollTop]`）、`inputs=0`、`settled gap=0`；来源由 page-side `scrollTop` setter + 真实输入/历史请求/逐帧几何采样共同区分，截图不参与。
- [x] 同一真实路由覆盖 pane 初始不可滚动（`scrollHeight <= clientHeight`）后内容迟到增长的夹具；在初始几何连续 2 个 `requestAnimationFrame` 未变且无 active user takeover/jump/restore 后测量，最终 gap `scrollHeight - clientHeight - scrollTop <= 1` CSS px。加载后若内容在此期间增长，settle 不能提前结束；用事件 ledger 断言最后一次初始化写入发生在稳定窗口内。
  - 实测：1440×6000 冷开 `earlyPane={rows:0, scrollHeight:5776<=clientHeight:5776}`，首屏内容（contentHeight）在 20 行到达后才增长；连续 2 个未变帧后 `settled={gap:0}`；`lastGrowthAt=2444.1 <= lastWrite=2457.7 <= settledAt+50`，`settledAt+120` 之后无初始化写入。单元测试 `first open geometry settle` 覆盖“增长期间不提前结束、两次不变才结束、restore 拥有时让位”。
- [x] 在首屏后用真实 `page.mouse.wheel` 向上移动并确认读数已离开底部，再触发可观测的后续内容增长；断言其阅读锚点/scrollTop 未被初始化跟随拉回。随后点击真实 `Load earlier messages` 控件，断言恰有一个 older-page 请求、较旧行 prepend、原锚点恢复误差不超过 1 CSS px，且没有意外重新贴底；用户 prefetch 正控仍由真实输入触发既有路径。
  - 实测：1440×900 真实 wheel 后 `gap=240`（离开底部）；在视口下方追加 496px 内容后 `appWritesInGrowthWindow=0`、`downwardWrites=0`，锚点 `-184→-184`（0px）。1200×460 长会话点击真实控件：`olderPageRequests=[{limit:50,offset:20}]` 恰 1 条，rows `14→27`，请求时锚点 `202`、restore 后 `202`（0px），`restoredGapPx=1482`（未重新贴底）。正控：1440×3600 band 夹具真实 wheel → `realWheelOlderRequests=[{limit:50,offset:20}]`。
- [x] 记录首次打开区间内所有 older-page 请求（method/query/offset/limit）、OlderHistoryBar 的 state 与高度变化，并将其与输入/应用写入/几何 ledger 按时间排序；若 settle 或 restore 的程序化写入导致请求，回归断言该路径请求数为 0，而真实用户 prefetch 正控仍请求。测试和 Evidence 明确保留背景事实：既有冷打开观测是 `limit=20&offset=0`、gap 约 2.3–3.0k px，未同步捕获 `limit=50`；另一次导航请求未证实为因，不得写成已确认根因。
  - 实测：同一 ledger 按时间记录 history(method/limit/offset)、`data-older-history` state/height（`barStates=["page","loading"]`、高度 58）、真实输入、应用写入与逐帧几何。band 夹具底部在 prefetch band 内（`scrollTop=2214 <= 2*clientHeight=6752`）时 `programmaticOlderRequests=0`；真实 wheel 正控 `realWheelOlderRequests=1`。首次打开只出现 `limit=20&offset=0`；背景事实（既有冷打开 `limit=20&offset=0`、约 2.3–3.0k px gap、未同步捕获 `limit=50`、不主张因果）在测试 console 日志与本节原样保留。
- [x] 用同一浏览器会话先打开并滚动一个已 hydrate session，再离开并重新进入该 session；断言重进后阅读锚点与离开前误差不超过 1 CSS px，且首开 settle 不覆盖 restore。`npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 与上述真实路由 E2E 均退出码 0；`npm run typecheck` 退出码 0。
  - 实测：同一页面 1440×900，轮上滚后 `anchor=-184, gap=240`；Files→Chat 重进后 `anchor=-184→-184`（0px），`gap=240`（未被首开 settle 覆盖）。`npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx` → 46 passed，exit 0；`npm run typecheck` → exit 0；E2E exit 0。补充：`npx vitest run src/modules/chat src/modules/chat-session` → 205 files / 1769 passed / 1 skipped；`e2e/transcript-prefetch.spec.ts` → 4 passed；architecture ratchet → 9/9 pass（lineBudget 312534→312531；controller 787→756 行，<800）。

## DoD

在实际 ChatInterface 路由上证实首次未 hydrate 会话等待迟到几何稳定后落底，用户输入、显式旧页 prepend/anchor restore、OlderHistoryBar 状态变化及已 hydrate 重进恢复均符合 AC。提交树保留可重放的真实浏览器事件/网络读数和对应回归测试；不得用截图代替因果记录、用单测代替真实路由，或把未证实的 older-page 请求归因为根因。所有修改限于 Touches，分页协议与 page size 保持不变。

- 落地记录：任务分支提交 `fix(chat): settle a first-open transcript's late geometry before its bottom placement`；实现包含首次打开 settle 保持 owed、settle 稳定窗、restore 每 commit 应用 + anchor hold、程序化 placement（含其后的浏览器 anchoring）不启动旧页读取，同时真实 wheel 的 prefetch 路径保持请求。分页协议（`SESSION_MESSAGES_PAGE_SIZE` / `OLDER_MESSAGES_PAGE_SIZE` / store 接口）与 page size 未改；提交 diff 仅 Touches 所列文件。
- 该轴仍暗,理由:本任务只修正 transcript 首次打开的首屏几何 settle 与 restore/分页写入归属，不新增领域数据或跨模块架构依赖读数。

## Touches

- src/modules/chat-session/hooks/transcriptScrollController.ts
- src/modules/chat-session/hooks/chatSessionScrollController.ts
- src/modules/chat-session/hooks/useTranscriptScrollIntentListeners.ts
- src/modules/chat-session/hooks/transcriptRestoreAnchor.ts
- src/modules/chat-session/hooks/transcriptFirstOpenSettle.ts
- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/hooks/useTranscriptScrollController.ts
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- e2e/transcript-follow.spec.ts
- e2e/transcript-prefetch.spec.ts
- tasks/gap-transcript-first-open-geometry-settle.md
