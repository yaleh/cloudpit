---
id: gap-transcript-follow-bootstrap-unresolved-anchor-inert
title: 真实流式输出全程贴底回归：session-open 在空 transcript 上结算成
  stable-anchor/bootstrap-unresolved，跟随写入全程失效（22 deltas、0 次 scrollTop 写入、gap
  1223px）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-108
---
## Proposal

### 本轮直接测量（不是台账尾巴）

AC-108 已离开 reverify 范围（GOAL-004 achieved、`longTerm:false`），driver 本轮直接复跑判据仍为红：

- gate 事件 `2026-12-14T23:56:43.541Z` 与 `2026-12-15T00:02:30.072Z`，`verdict:fail`，`treeSha c1bb6a7a010b78e5cdd9e9ac16e3dd9f467788b5`，`evaluationRoot /data/home/yale/work/claudecodeui`。
- 本 agent 在共享检出（HEAD `0c30e5ced`，`fix(chat): preserve semantic transcript anchors`）上直接跑 `npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` → exit 1，失败点 `e2e/transcript-follow.spec.ts:3905`（`unpinned` 断言）。
- 全量读数（`/tmp/gap-ac108-filing-round.log`）：`samples 402`、`sampledSpanMs 6700`、`deltasDelivered 22`、`growthSteps 22`、`growthStepsInStream 22`、`maxLastRowHeightPx 1671`（pane 496）、`rowCountsDuringStream [1]`、`nodeRuns [1]`、`stampChanges 21`、`firstCollapse -1`、`minGapPx 0`、`maxGrowthFrameGapPx 1223`、`offBottomFrames 233`、`unrepairedFrames` 17 条（每条 `nextGap` 与自身相同，即从未被修）、`postArrivalFrames 68`、`postArrivalRecoveredAtFrame -1`、`lastSampleGap 1223`、`zeroWrites 0`、`writesAtExcursions []`。
- 关键读数：`scrollTop` 从第一帧到最后一帧一直是 `0`，`__scrollWrites` 在整段流式期间没有任何一次贴底写入。22 个 growth 每次 +72px（`t3789 gap47 top0` … `t7946 gap1223 top0`），行身份、节点复用、内容列增长全部正常——**跟随路径一次都没跑**，不是晚一帧。

### 机制（隔离 worktree 探针证明，非推断）

在 HEAD 的临时 worktree（`/tmp/ac108-probe`，跑完已删除；共享检出未被改动）里给 `transcriptScrollController.ts` 的 `judgeTranscriptGrowth` / `beginSessionOpen` / 首屏 settle effect 加页内探针，同一判据复跑，owner 转移序列为：

```
t1617  judge owner=null                    initialPending=true  transcriptLength=0
t1993  judge owner=session-open/tail       initialPending=true  transcriptLength=0
t1994  beginSessionOpen owner=session-open
t1996  settle-effect isFirstOpenFillActive=true  initialPending=true  transcriptLength=0   (return: fill active)
t2024  settle-effect isFirstOpenFillActive=false initialPending=false transcriptLength=0   (claim consumed, nothing placed)
t2855+ judge owner=stable-anchor/bootstrap-unresolved ×23, 之后每个 delta 都是同一态，无任何写入
```

两条缺陷叠加，缺一不可：

1. **空 transcript 上也结算 session-open**：`chatSessionController.ts:358-368` 的 `setFirstOpenFillActive(false)` 无条件调用 `finishSessionOpen()`；此时 pane 里没有任何行，`captureLatestTranscriptSemanticAnchor(pane)` 返回 `null`，于是 `transcriptScrollController.ts:669-679` 把 owner 结算成 `stable-anchor` + anchor `bootstrap-unresolved`，并清掉 `restore.initialPending`。注释里「空 transcript 保持 owed」的意图（`transcriptScrollController.ts:862-866`）被这条更早的路径绕过。
2. **anchor owner 的 follow 对 `bootstrap-unresolved` 直接放弃**：`judgeTranscriptGrowth`（同文件 463-470）对 `session-open` 直接 `return null`，对其余 anchor owner 只调 `maintainSemanticAnchor()` 后返回；而 `maintainSemanticAnchor`（同文件 324-330）要求 `owner.anchor.kind ∈ {message, work-segment-header}`，`bootstrap-unresolved` 落空 → 不写。首行由 wire 流式到达后再也没有任何路径会把 `scrollTop` 钉到底。

AC-108 的夹具恰好是「空会话 + 首行由 wire 流式到达」，所以必然踩中；AC-106/107 的种子 transcript 在结算时能捕获到真实 message anchor，故不红。

### 为什么早先的修复没挺住

上一轮 `gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip`（done）把红归因于共享检出里未提交的 first-open scroll WIP（`maintainSemanticAnchor` TDZ 导致 ChatInterface 崩溃，判据根本没跑到断言）。该 WIP 已作为 `0c30e5ced` 落地，崩溃红消失，但同一次提交引入的 viewport operation owner 把红换成了「跟随全程不写」——判据现在能跑到断言，只是几何上永远离底。也就是说：**上一轮的归因正确但不完整，它只清除了挡在判据前面的崩溃，没有验证落地后的 owner 语义**。

### 修法方向（执行者验证并落最小切片）

- 让 session-open 的结算以「真的放置了一个行/锚点」为前提：空 transcript 时不得由 fill 的 deactivation 路径消费 `initialPending`；把 claim 留给首屏 settle，由第一个流式行来答。
- 若必须在无行时结算，则结算出的 owner 必须仍是「贴底」语义（tail/`bottom`），而不是 `stable-anchor` + `bootstrap-unresolved` 这种两条 follow 路径都拒绝的态；`maintainSemanticAnchor` 在 `bootstrap-unresolved` 上不得静默放弃，应回落到 tail-follow 的钉底写入。
- 保留既有保证：冷开首屏分页放置、restore/jump 的所有权、手势优先、AC-106/107/109/110/111 全部行为。
- 在既有测试文件里补一条回归：空 transcript → first-open fill 先 deactivate → 首行经流式到达，断言发生一次贴底 `scrollTop` 写入；先红后绿。
- ⛔ 不改 AC-108 的断言、阈值、采样点；不加 `retries`/`skip`/`fixme`；不放宽 `growthStepsInStream`。

### 非目标

- 不改 stream_delta/stream_end 的 transport、store 合并或行 identity（本轮读数证明它们正常）。
- 不重写 AC-109/110 的窗口语义。

## AC

- [ ] `npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` 退出码 0，并把实测墙钟写入完成记录（判据自带 20s 口径；若宿主固定启动成本超 20s，如实入档，同 `gap-e2e-playwright-browser-build-drift` 先例）。
- [ ] 该次运行 `unpinnedFrames: []`、`offBottomFrames: 0`、`unrepairedFrames: []`、`minGapPx ≥ -1`、`maxGrowthFrameGapPx ≤ 1`。
- [ ] 活性不回退：`growthStepsInStream ≥ 21`、`maxLastRowHeightPx > paneClientHeight`、`rowCountsDuringStream` 长度 1、`nodeRuns` 长度 1、`stampChanges ≥ 21`。
- [ ] 取假形态 (i) 真跑留证后逐字节还原：把跟随触发信号改回 `chatMessages.length`（流式同行就地改写、行数不变）⇒ 判据必须红，`git diff` 证明已还原。
- [ ] 取假形态 (ii) 真跑留证后逐字节还原：一次性终态投递（单帧全文）⇒ 活性断言 `growthStepsInStream ≥ 21` 读到 1 必须红，`git diff` 证明已还原。
- [ ] 回归用例放在既有测试文件（`src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx` 或 `chatSessionController.test.ts`，⛔ 不新建测试文件）：建模「空 transcript → first-open fill deactivate → 首行流式到达」，断言一次贴底写入；`npx vitest run <file>` 退出码 0，且该用例在修复前为红。
- [ ] 跨用例回归：`npx playwright test e2e/transcript-follow.spec.ts`（AC-106/107/109/110/111 全部）退出码 0。
- [ ] `npm run test:client`、`npm run typecheck`、`npm run lint` 退出码 0。
- [ ] 诊断可读性：把 `e2e/transcript-follow.spec.ts:3907` 的 `unpinned.map(({ index, t, gap, top, grew }) => …)` 改为解构 `{ sample, index }` 并读 `sample.t/gap/scrollTop` 与 `growth[index]`；可制造一次红跑证明消息里是数字而不是 `undefined`（只改读数可读性，不改断言）。

## DoD

- [ ] 干净重跑 AC-108 连续绿 ≥2 次，完成记录贴出 `AC-108 readings` 全量与真实墙钟。
- [ ] 跨用例回归（transcript-follow 全文件）绿；客户端测试、typecheck、lint 绿。
- [ ] `git diff` 只含声明的 Touches；AC-108 的判据断言（除 3907 行读数可读性）一行未删未放宽，无 retries/skip/fixme。
- [ ] 完成记录写明「为什么早先的修复没挺住」：引用本轮两条 gate 事件、`0c30e5ced` 的 owner 探针转移序列（session-open → stable-anchor/bootstrap-unresolved），以及上一轮 WIP 归因正确但不完整。

## Touches

- src/modules/chat-session/scroll/transcriptScrollController.ts
- src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts
- src/modules/chat-session/scroll/transcriptFirstOpenSettle.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- e2e/transcript-follow.spec.ts
- src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx
- src/modules/chat-session/tests/transcriptViewportOperationOwner.test.ts
- src/modules/chat-session/tests/chatSessionController.test.ts
- tasks/gap-transcript-follow-bootstrap-unresolved-anchor-inert.md
