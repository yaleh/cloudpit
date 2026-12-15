---
id: gap-transcript-native-scroll-default
title: 默认原生滚动：仅边缘/明确操作接管语义锚点（吸收 lazy row 高度跳变子项）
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

当前 transcript 滚动控制器的原生锚定本应是 pane/owner-scoped，但实际退化成了会话级：`onTrustedInput` 在任意 wheel/key/touch/mousedown 上调用 `useJavaScriptAnchorCorrection`（`src/modules/chat-session/scroll/transcriptScrollController.ts:857`），把 `overflow-anchor` 设为 `none`；`maintainSemanticAnchor` 在每次 layout commit（`:503`）和每次 ResizeObserver/MutationObserver 行高变化（`:584`、`:644`、`:648`）都会运行；原生锚定只在 `resetViewport`（`:965`）恢复。文档的原意是“具体语义 owner 活跃时临时关闭”（`docs/architecture/05-scrolling.md:23`、`docs/architecture/04-message-store-and-lazy-loading.md:516`），但第一次输入后 owner 一直是具体行 anchor，所以普通阅读期间原生锚定全程关闭，应用在每个 resize 上都介入。

实测（会话 `2b19a650-a90a-4240-9b86-f4795a83acc9`，`Load all` + `Show all`，bar `exhausted 183/183`，无 `/messages` 请求）：约 30 秒普通滚动中应用写了 11 次 pane `scrollTop`，包括 `1498→1812`（+314）、`1412→1267`（−145）、`1667→1981`（+314）；同帧视口上方 lazy row 高度 `71→240`、`35→180`，`scrollHeight` +314；写入栈为 `writeScrollTop ← place() ← ResizeObserver`；`pane.style.overflowAnchor` 全程 `none`；锚点行 offset 保持 `-1119/-1129`，说明锚点数学正确，但 `scrollTop`/滚动条被应用一次性改写，用户看到回弹。这不是边缘操作，而是普通翻页。

目标：native-first。新增显式的 native/idle 模式，普通滚动、普通行高变化交给浏览器原生锚定，应用不写 `scrollTop`；只有明确操作/边缘才进入 app-owned 模式：首次打开底部 settle、旧页 prepend/restore、Load earlier/Load all、jump/search 定位、滚到底/End、尾部流式跟随。操作 settle 后恢复 `overflow-anchor: auto`、取消 hold、回到 idle。保留 AC-216 的 prepend 0px 漂移、AC-110 的 marker 和既有分页协议；不改 page size/SessionStore 协议。

吸收子项：`gap-transcript-lazy-row-height-jump` 不另建任务，作为本任务的子项 A/B：
- 子项 A（主修）：native 模式不再由应用修正普通行高变化；普通 resize 不触发 `maintainSemanticAnchor`/`place()` 写入。
- 子项 B（辅修）：`LazyMessageRow` 测量 latch —— `layoutConfirmed` 之后保留 ResizeObserver，真实布局变化时更新 `measuredHeight` 和 placeholder latch；work segment 的 placeholder 也必须匹配实际渲染高度，避免 71→240/35→180 这类首次挂载跳变。

<!-- dedup-ref --> 已创建的 5 个任务保持不变：`gap-older-history-top-autoload-release`、`gap-older-history-control-feedback-surface`、`gap-older-history-progress-raw-row-units`、`gap-older-page-retry-and-error-state`、`gap-older-history-loading-manual-intent`。本任务只覆盖滚动所有权/native-first；`gap-transcript-lazy-row-height-jump` 已由本任务吸收，不创建。与 `gap-transcript-scroll-intent-unification`、`gap-transcript-first-open-geometry-settle`、`gap-older-history-bar-unification` 相关但机制不同。写入前 `task_get` 已确认两个 ID 均空闲。

## Plan

1. 在 viewport owner 增加显式 native/idle 模式（新 owner kind，或 `active=null` + `overflow-anchor:auto` 的明确状态），定义进入/退出条件。
2. `onTrustedInput` 在 native 模式不再调用 `useJavaScriptAnchorCorrection`；只有真正开始 app-owned 操作时才关闭原生锚定。`useLayoutEffect` 的 every-commit `maintainSemanticAnchor` 只在 app-owned 模式运行；native 模式不运行。
3. `followTranscriptGrowth`/`judgeTranscriptGrowth` 在 native 模式对普通 ResizeObserver 行高变化 no-op；只有 app-owned prepend/restore 或 tail follow 才接管。
4. app-owned 操作使用一次 capture/restore（prepend ≤1px），不恢复 40 帧 hold；settle 后恢复 `overflow-anchor:auto` 并回到 idle。顶部 prepend 若原生锚定不可靠，只在一个插入周期临时 `none`，插入完成后恢复。
5. 尾部跟随：确认原生锚定不能钉底的情况下保留 bottom follow；用 e2e 验证流式增长仍贴底；不要把普通中段增长当成 tail follow。
6. 子项 B：`LazyMessageRow` 在 confirm 后继续观察真实 resize，更新 `measuredHeight`/placeholder latch；work segment header/成员的 placeholder 与当前实际高度一致；`useLazyRowObserver` 的 margin/小 transcript 全挂载策略作为可选优化，但不得改变分页协议。
7. 测试与证据：新增 native 模式单测、lazy latch 单测、e2e 完全加载后普通滚动 0 写入；更新 `docs/architecture/05-scrolling.md` 说明 native-first 与 app-owned 边界。
8. 记录 `2b19a650` 与 seeded 长会话的 `scrollTop` 写入栈、`overflow-anchor`、anchor offset、`scrollHeight` 到 `docs/evidence/transcript-native-scroll/`。

## AC

- [x] `npx vitest run src/modules/chat/tests/transcriptNativeScroll.test.tsx src/modules/chat/tests/lazyMessageRow.test.tsx` 退出 0：native 模式普通滚动/普通 resize 不写 `scrollTop`；app-owned 操作才进入 capture/restore；LazyMessageRow confirm 后增长会更新 latch，卸载/重挂载 wrapper 高度不变；work segment placeholder 与实际高度一致。
- [x] 真实浏览器 `2b19a650`（`Load all` + `Show all`，`exhausted 183/183`）：在 transcript 中间普通 wheel/Page/Arrow 滚动，应用 pane `scrollTop` 写入为 0；`pane.style.overflowAnchor === 'auto'`；无 ResizeObserver 驱动的 `maintainSemanticAnchor` 写入；无反向回弹；锚点行 offset 稳定；`/messages` 请求为 0。
- [x] 边缘/明确操作仍由应用接管：滚到顶部触发旧页 prepend 或点击 Load earlier/Load all，restore 锚点漂移 ≤1px；settle 后 `overflow-anchor` 回到 `auto`，无残留 hold 写入；`gap-older-history-top-autoload-release` 的顶部新 gesture 行为保持可用。
- [x] 首开底部 settle、jump/search 定位、Load all、滚到底/End、尾部流式跟随的既有 AC 保持绿；分页 page size 与 SessionStore 协议不变；AC-216/AC-110 回归通过。
- [x] Evidence：`docs/evidence/transcript-native-scroll/` 含 `2b19a650` 与 seeded 长会话的写入栈/`overflow-anchor`/anchor offset/`scrollHeight` 读数与截图；子项 A/B 的读数分别列出。
- [x] 不创建 `gap-transcript-lazy-row-height-jump`；其 AC 已由本任务的子项 A/B 覆盖；已创建的 5 个任务状态/AC 未被修改。

## DoD

在真实浏览器上证实：完全加载的 transcript 普通滚动默认走原生锚定，应用只在边缘/明确操作期间接管；普通滚动期间应用不写 pane `scrollTop`、不禁用 `overflow-anchor`、不因 lazy row 高度变化回弹；旧页 prepend/restore、首开、jump、Load all、滚到底仍保持 ≤1px 锚点和既有判据；LazyMessageRow 的测量 latch 使重挂载高度稳定。提交树保留可重放的网络/写入/几何读数与回归测试；更新 `docs/architecture/05-scrolling.md`；不修改已创建的 5 个任务；不改 page size/SessionStore 协议；`npm run typecheck`、scoped 测试、e2e 绿色。

该轴仍暗,理由:本任务只改 transcript 滚动所有权与 LazyMessageRow 测量 latch，不新增模块或包边界，架构 L_D/L_G 读数不适用。

## Touches

- tasks/gap-transcript-native-scroll-default.md (self)
- src/modules/chat-session/scroll/transcriptScrollController.ts
- src/modules/chat-session/scroll/transcriptAnchorPolicy.ts (new)
- src/modules/chat-session/scroll/useTranscriptScrollIntentListeners.ts
- src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts
- src/modules/chat/transcript/LazyMessageRow.tsx
- src/modules/chat/transcript/useLazyRowLayoutLatch.ts (new)
- src/modules/chat/transcript/lazyRowIntrinsicGeometry.ts
- src/modules/chat-transcript/hooks/useLazyRowObserver.ts
- src/modules/chat/transcript/ChatMessagesPane.tsx
- server/shared/tests/architecture-ratchet.baseline.json
- docs/architecture/05-scrolling.md
- docs/architecture/04-message-store-and-lazy-loading.md
- src/modules/chat/tests/lazyMessageRow.test.tsx
- src/modules/chat/tests/transcriptNativeScroll.test.tsx (new)
- e2e/transcript-prefetch.spec.ts
- e2e/transcript-follow.spec.ts
- docs/evidence/transcript-native-scroll/ (new)

## Blocker

**2026-12-15T10:32:23.947Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-session/scroll/transcriptScrollController.ts 1269→1349 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：a420a37b-67c7-4b2d-a1e4-60243b3ce2de
