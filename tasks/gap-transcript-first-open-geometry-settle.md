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

- [ ] `npx playwright test e2e/transcript-follow.spec.ts -g "first open geometry settle"` 在真实 app 路由与真实 Chromium 上退出码为 0。测试记录带序号的初始 load/hydrate/settle、pane/content 与 row 高度变化、每次 scrollTop 变化及来源（browser clamp、应用写入含调用来源、真实用户输入）、older-page 网络请求和 settle 后 gap；对照 scrollHeight/clientHeight/scrollTop 前后值，断言各来源可区分且不以截图作为唯一证据。
- [ ] 同一真实路由覆盖 pane 初始不可滚动（`scrollHeight <= clientHeight`）后内容迟到增长的夹具；在初始几何连续 2 个 `requestAnimationFrame` 未变且无 active user takeover/jump/restore 后测量，最终 gap `scrollHeight - clientHeight - scrollTop <= 1` CSS px。加载后若内容在此期间增长，settle 不能提前结束；用事件 ledger 断言最后一次初始化写入发生在稳定窗口内。
- [ ] 在首屏后用真实 `page.mouse.wheel` 向上移动并确认读数已离开底部，再触发可观测的后续内容增长；断言其阅读锚点/scrollTop 未被初始化跟随拉回。随后点击真实 `Load earlier messages` 控件，断言恰有一个 older-page 请求、较旧行 prepend、原锚点恢复误差不超过 1 CSS px，且没有意外重新贴底；用户 prefetch 正控仍由真实输入触发既有路径。
- [ ] 记录首次打开区间内所有 older-page 请求（method/query/offset/limit）、OlderHistoryBar 的 state 与高度变化，并将其与输入/应用写入/几何 ledger 按时间排序；若 settle 或 restore 的程序化写入导致请求，回归断言该路径请求数为 0，而真实用户 prefetch 正控仍请求。测试和 Evidence 明确保留背景事实：既有冷打开观测是 `limit=20&offset=0`、gap 约 2.3–3.0k px，未同步捕获 `limit=50`；另一次导航请求未证实为因，不得写成已确认根因。
- [ ] 用同一浏览器会话先打开并滚动一个已 hydrate session，再离开并重新进入该 session；断言重进后阅读锚点与离开前误差不超过 1 CSS px，且首开 settle 不覆盖 restore。`npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 与上述真实路由 E2E 均退出码 0；`npm run typecheck` 退出码 0。

## DoD

在实际 ChatInterface 路由上证实首次未 hydrate 会话等待迟到几何稳定后落底，用户输入、显式旧页 prepend/anchor restore、OlderHistoryBar 状态变化及已 hydrate 重进恢复均符合 AC。提交树保留可重放的真实浏览器事件/网络读数和对应回归测试；不得用截图代替因果记录、用单测代替真实路由，或把未证实的 older-page 请求归因为根因。所有修改限于 Touches，分页协议与 page size 保持不变。

## Touches

- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/hooks/useTranscriptScrollController.ts
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- e2e/transcript-follow.spec.ts
- e2e/transcript-prefetch.spec.ts
- tasks/gap-transcript-first-open-geometry-settle.md