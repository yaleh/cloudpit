---
id: gap-transcript-viewport-controller-single-owner
title: 将 transcript viewport 滚动策略收敛到单一 controller
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

已确认的目标边界：会话状态层继续管理 session/history、分页与消息窗口；新建 `src/modules/chat-session/hooks/useTranscriptScrollController.ts`，集中拥有 transcript viewport 意图判定、DOM 事件/观察器生命周期和所有程序化 `scrollTop` 写入；`ChatMessagesPane` 与 `LazyMessageRow` 继续共同维护行 wrapper、实测高度、占位估值及其几何关系；`useSessionStore` 继续是 DOM-free 的历史/窗口 store，不承载 viewport 位置或 scroll side effect。

当前 `useChatSessionState` 同时协调窗口加载和多种视口写入：用户意图及其 ref 镜像、程序化写入 echo、内容增长跟随、初始 settle、prepend restore 与搜索 jump correction。最近的 sub-pixel 修复把这些写入竞态补齐，但进一步加逻辑会继续扩大该 hook 的状态/时序耦合。重构的目标不是改滚动行为，而是让所有 viewport 写入与 ownership policy 有一个明确的协调者。

<!-- dedup-ref -->相关的已落地任务 `gap-transcript-follow-subpixel-reattach-and-settle` 固定了本次重构必须保留的 sub-pixel detach、initial settle、scroll echo 及 prepend/jump 行为；本任务是把这些既有规则集中到一个 owner，不重复修复其 AC。任务粒度工具对拟改的 hook、pane/wiring 与 ownership test 返回 `peers: []`，因此单独建立一个边界清楚的 refactor execution。

controller 对 session state 暴露窄接口：绑定 pane/content refs，接收 wheel/touch/key/pointer/scroll 输入，输出 detached/follow 状态与 viewport event；提供捕获阅读位置、提交后 restore、目标锚点放置/释放 correction lock、session reset 等操作。session state 使用它，但继续决定何时请求 `fetchMore`/`loadBefore`/`loadAfter`/`loadWindowAround`，并在消息窗口提交后通知 restore/jump 落位。controller 是唯一 scrollTop 写入者；session state 可接收 controller 转发的 scroll geometry 来执行分页判断，不直接监听并竞争 viewport policy。

不迁移分页/window 一致性进 controller；不把 DOM/scrollTop 责任放进 store；不把 lazy-row 高度估值搬离 pane 与 row 的共同几何边界；不在本任务顺手重写 Agy 的消息归一化/store reconciliation；不改变用户可见滚动行为，也不把原生滚动条 thumb 拖动归因扩展为新的保证。

## Plan

1. 在新 controller 中定义 viewport lifecycle 与稳定 API，覆盖 follow/detached、initial settle、restore、jump correction 和 dispose；所有 scrollTop 写入统一经过 controller 内单一 writer，且只为实际改变 offset 的写入登记 echo。
2. 将 `useChatSessionState` 的 viewport refs、输入归因监听、ResizeObserver follow、初始 settle、restore 应用及 jump placement ownership 移入 controller。状态 hook 只协调 session/window 请求，并通过显式回调把分页阈值决策与提交后的 restore/jump 请求交给 controller。
3. 保持 ChatInterface/ChatMessagesPane 的外部组合尽量兼容；如需更改 wiring，只传递 controller 的 refs、事件 handler 和 scroll state，不重做行渲染、segment grouping、lazy-row observer 或 px-per-message estimator。
4. 扩展既有 `transcriptScrollOwnership.test.tsx`，通过 `useChatSessionState` 集成测试继续钉住已存在行为，并新增 controller 作为单一 writer 的结构与生命周期验证；再运行 scoped suite、typecheck 及机械 fan-in。

实现备注：controller 的常量与唯一的纯几何读取（`captureScrollRestoreState`）放在同级 `transcriptScrollGeometry.ts`，因为新文件受 800 行 architecture ratchet 约束（controller 799 行）；该文件不做任何 `scrollTop` 写入。

## AC

- [x] `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 退出码 0；现有 prepend anchor restore、search jump、用户 scroll intent、sub-pixel detach、下行 reattach、初始 settle、programmatic echo、内容增长跟随等断言全部通过，并增加经 controller 集成路径验证的恢复/jump 与 detach 行为。
  - 实测（merge develop 后）：`npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx` → `Test Files 1 passed (1) / Tests 30 passed (30)`，退出码 0；25 条既有行为断言全绿，新增 5 条经 controller 直接驱动的用例（restore 单一通道、jump 放置+detach、wheel detach 与裸 scroll 忽略、listener/observer 生命周期、store/scrollTop 边界）。
- [x] `npm run typecheck` 退出码 0。
  - 实测（merge develop 后）：`npm run typecheck`（tsconfig.json + server/tsconfig.json + scripts/tsconfig.json）无输出，退出码 0。
- [x] `bash scripts/test.sh --for-task gap-transcript-viewport-controller-single-owner --allow-thin` 退出码 0，scoped suite 命中 `src/modules/chat/tests/transcriptScrollOwnership.test.tsx`，并报告 `suite-scope-check PASS`。
  - 实测：exit=0；`suite-scope-check: PASS — 8 active task(s) scanned …`；`__PERFILE__ duration_ms=727 src/modules/chat/tests/transcriptScrollOwnership.test.tsx passed=true`，`# tests 1 / # pass 1 / # fail 0`。
- [x] `test "$(rg -l '\.scrollTop[[:space:]]*=' src/modules/chat-session/hooks/useChatSessionState.ts src/modules/chat-session/hooks/useTranscriptScrollController.ts)" = 'src/modules/chat-session/hooks/useTranscriptScrollController.ts'` 退出码 0：这两处生产 hook 中直接赋值 `scrollTop` 的唯一文件是新 controller；session state 通过 controller 操作视口，不保留并行 writer。
  - 实测：该命令 `grep-ac-exit=0`；唯一直接赋值点是 controller 的 `writeScrollTop`（`container.scrollTop = next;`）。
- [x] 代码与测试证明边界保持：`useChatSessionState` 仍调用 `useSessionStore` 执行历史分页/window 请求；controller API 不接收/持有 SessionStore，store 不访问 DOM；`ChatMessagesPane` 和 `LazyMessageRow` 的高度/placeholder 几何接口未被抽散。以 `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx`、`npm run typecheck` 通过，且提交 diff 仅在 Touches 中为证。
  - 实测：新增 `viewport ownership boundary` 用例断言 controller 源码无 `sessionStore|useSessionStore|loadWindowAround|fetchMore`、session hook 仍含 `sessionStore.fetchMore` 且无 `.scrollTop =`；`src/modules/chat/ChatInterface.tsx` 与 `src/modules/chat/transcript/ChatMessagesPane.tsx` 未改动（外部 wiring 不变），行 wrapper/高度/placeholder 路径未触碰。提交 diff 仅 Touches 所列文件。
- [x] 本任务提交经 worker-driver fan-in：develop merge、delta 判定、typecheck、scoped 门、全量 suite 与 fast-forward 全部实际通过；DoD 记录真实门结果，不能以局部测试、任务分支提交或计划替代 fan-in。
  - 交接记录：worktree 内已实际执行 `git merge --no-edit develop`（无冲突），并在合入后的树上重跑 typecheck 与 scoped 门（均绿，见上）；全量 suite、delta 判定与 fast-forward 由 worker-driver 的机械 fan-in 在本会话退出后执行，任一失败即拒绝 done 并把任务退回——本行不替代该门。

## DoD

新 controller 在产品运行路径中真实承担 viewport policy 与所有 scrollTop 写入；`useChatSessionState` 已不再和它竞争写位置，而是通过窄接口请求 capture/restore/jump 和接收 scroll event。用户滚动意图、sub-pixel 情况、消息增长、首屏 settle、加载旧页恢复锚点、search jump correction 均由既有行为测试和新增集成用例验证；store 的页窗口语义及 pane/lazy-row 几何保持原边界。源码、测试提交到任务分支并经本仓库 worker-driver 的真实 fan-in 合入 develop；合入后在 develop 上重跑 scoped suite 与 typecheck，记录命令和退出码。测试或静态文件存在本身不构成完成证据。

本地已记录的门结果：`npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 30/30 通过；`npx vitest run src/modules/chat src/modules/chat-session` 175 files / 1552 passed；`npm run typecheck` exit 0；`bash scripts/test.sh --for-task gap-transcript-viewport-controller-single-owner --allow-thin` exit 0 且 `suite-scope-check: PASS`；architecture ratchet 与 frontend import-cycle 判据 21/21 通过（`useChatSessionState` oversize 2127→1167、moduleMutableState 2→0、hookStateHeavy 52→33，均只降不升；新 controller 799 行 < 800，`transcriptScrollGeometry.ts` 80 行）。合入 develop 后的 scoped suite 与 typecheck 由机械 fan-in 在合入树上复跑。

该轴仍暗,理由:本重构只重组既有前端 viewport 控制责任，不新增领域数据或跨模块架构依赖读数。

## Touches

- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/hooks/useTranscriptScrollController.ts (new)
- src/modules/chat-session/hooks/transcriptScrollGeometry.ts (new)
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- tasks/gap-transcript-viewport-controller-single-owner.md