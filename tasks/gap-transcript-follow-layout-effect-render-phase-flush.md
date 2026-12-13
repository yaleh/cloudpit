---
id: gap-transcript-follow-layout-effect-render-phase-flush
title: 真实流式输出全程贴底回归：React-free 控制器运行时在 render 阶段提前 flush layout
  effect，跟随写入晚一帧（growth 帧 gap=72px，AC-108 判据红）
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

driver 在 `2026-12-13T14:44:48.825Z` 记 AC-108 `fail`（`.quay/gate-events.jsonl`，treeSha `2c035d3967d839f5a1bd7f9cbeb35d304242c295`，即当前 HEAD `8b8618546`）。失败现场仍在 `/home/yale/.cache/quay-e2e-tmp/quay-e2e-FJjxom/test-results/transcript-follow-transcri-1a4d0-hile-one-row-grows-in-place/`，从 `trace.zip` 的 `test.trace` 取回 `AC-108 readings` 全量读数：

- 失败断言：`e2e/transcript-follow.spec.ts:3151`（`unpinned`）——`the pane must be at the bottom at every frame of the reply (404 frames sampled, 17 off it)`。
- 几何：`viewport 1280x720`、`paneClientHeight 496`、`deltasDelivered 22`、`growthSteps 22`、`growthStepsInStream 22`、`maxLastRowHeightPx 1671`、`rowCountsDuringStream [1]`、`nodeRuns [1]`、`stampChanges 21`、`offBottomFrames 0`、`unrepairedFrames []`、`minGapPx 0`。
- **失败形态**：17 个 `unpinnedFrames` 全部是 growth 帧（`grew:true`），且每个都恰好落后一个 delta 的高度——`growthFrameGaps` 为 `t3788:gap47/top0`、`t4054..t7708:gap72/top47..1055`、`t7965:gap96/top1127`；而紧邻的下一帧（t+~16ms）`gap0`（`postArrivalRecoveredAtFrame 336`、`lastSampleGap 0`）。即：**增长帧被画在离底 72px 处，下一帧才钉回去**；增长本身、行 identity、节点复用全部正常（`nodeRuns` 长度 1、`stampChanges` 21、`firstCollapse -1`）。
- `contentHeightMoves` 佐证内容列确实在每个 delta 上 `423->495`、`495->567`……逐帧增长，不是一次性终态。

### 机制（为什么早先的修复没挺住）

`src/modules/chat-session/hooks/transcriptScrollController.ts:376-389` 的注释写明了本判据依赖的保证：**跟随在该组件自己的 commit task 里、浏览器拿到帧之前写 `scrollTop`，所以增长帧绘制时已经贴底；ResizeObserver 路径只是晚一帧的兜底**。这个保证在 `e1bca1e28`「refactor(frontend): move chat/voice/workspace state into React-free owners」之后不成立了。

1. 跟随 effect 现在由 `transcriptScrollBody` 通过 `src/shared/hooks/hookRuntime.ts` 的 `ReactFreeHooks.useLayoutEffect` 注册，React 绑定是 `src/shared/hooks/useController.ts`。
2. `useController` 在**渲染阶段**调用 `controller.setInputs(inputs)`（`useController.ts:24`）；`setInputs` 走 `renderNow()` 默认 `flush=true`（`hookRuntime.ts:312-320` / `141-161`），于是 owner 的 layout effect 在**React 渲染过程中**就被 flush——此时 React 还没 commit，DOM 仍是上一个 delta 的几何。
3. 因此 `judgeTranscriptGrowth()` 读到的是**旧** `scrollHeight`，而 `scrollTop` 仍停在旧底，`Math.abs(scrollTop - bottom) <= 1` 成立 ⇒ 返回 `null`，同一 task 内不写。
4. commit 之后 DOM 长高；ResizeObserver 回调里的 `followTranscriptGrowth` 再排一个 `requestAnimationFrame`（`transcriptScrollController.ts:310-325`）才写——于是钉底落在**下一帧**，正好就是读数里的「growth 帧 72px / 下一帧 0」。
5. 排除「effect 根本没跑」：`sessionStore.updateStreaming` 每次 delta 都重赋 `slot.realtimeMessages = [...slot.realtimeMessages]`，`recomputeMergedIfNeeded` 再重赋 `slot.merged`（`sessionStoreWindow.ts:226-248`），`transcript` 依赖每 delta 都变，effect 一定 pending——它是**跑得太早**，不是没跑。

**根因在 React-free 运行时的 effect 相位，不在几何。** controller 的「layout effect」必须落在 React 的 DOM mutation commit 之后（绑定的 React `useLayoutEffect`），而不是在 `setInputs` 的渲染过程里。

### 修法方向（执行者验证并落最小切片）

- 把 owner 的 layout-effect flush 移出 `setInputs`/render 相位，改由 `useController` 的 React `useLayoutEffect` 在 DOM mutation 之后、paint 之前 flush；passive effect 交给 `useEffect`。保留 mount/unmount 括号语义。
- 在**既有测试文件**里补一条回归用例，显式建模 render-vs-commit 顺序：一个 layout effect 读「只在 commit 时才改」的 DOM 值，必须读到 commit 后的值（jsdom 单测当前 `transcriptScrollOwnership.test.tsx:531-540` 的 `commitGrownRow` 是在 rerender **之前**改假容器，故 pre-commit 读等于 post-commit 读，抓不到本 bug）。
- 这条是跨 `useController` 四个 owner 的相位改动：修完必须重跑 chat / chat-session / chat-voice / sidebar / project-workspace / git-panel 的既有测试，确认没有别的 effect 依赖「render 阶段 flush」。
- ⛔ **不改 AC-108 的任何断言、阈值或采样点**（尤其 `unpinned` 不得加豁免），不加 `retries`/`skip`/`fixme`，不放宽 `growthStepsInStream`。

### 非目标

- 不改 `stream_delta` / `stream_end` 的 transport、store 合并或行 identity 语义（本轮读数证明它们是对的）。
- 不重写 AC-109/110 的窗口语义。

## AC

- [ ] `npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` 退出码 0，且**实测墙钟 ≤ 20s**（把 wall time 写入完成记录）。
- [ ] 该次运行的 `AC-108 readings` 满足：`unpinnedFrames: []`、`offBottomFrames: 0`、`unrepairedFrames: []`、`minGapPx ≥ -1`；`growthFrameGaps` 每一项 `|gap| ≤ 1`（不再出现 72px 的 growth 帧滞后）。
- [ ] 活性读数不回退：`growthStepsInStream ≥ 21`（22）、`maxLastRowHeightPx > paneClientHeight`、`rowCountsDuringStream` 长度 1、`nodeRuns` 长度 1、`stampChanges ≥ 21`。
- [ ] 取假形态 (i) 真跑留证后还原：把跟随触发信号改回 `chatMessages.length`（流式是同一行就地改写、行数不变）⇒ 判据必须红，`git diff` 证明已还原。
- [ ] 取假形态 (ii) 真跑留证后还原：一次性终态投递（单帧全文）⇒ 活性断言 `growthStepsInStream ≥ 21` 必须红，`git diff` 证明已还原。
- [ ] 运行时相位回归用例（放在既有测试文件，⛔ 不新建测试文件以免触 duration/LOC 棘轮）：layout effect 必须读到 commit 后的 DOM 值；`npx vitest run <file>` 退出码 0。
- [ ] `npm run test:client`、`npm run typecheck`、`npm run lint` 退出码 0。

## DoD

- [ ] 在干净重跑中 AC-108 判据连续绿，完成记录里贴出 `AC-108 readings` 全量与 wall clock（≤20s）。
- [ ] 跨 owner 回归：`useController` 的四个 owner（chat-session、chat-voice、project-workspace、git-panel）既有测试全绿——相位改动是横切的，不能只看 AC-108。
- [ ] `git diff` 可见只动了运行时/绑定、回归测试、任务文件；AC-108 判据的断言一行未删未放宽。
- [ ] 完成记录写明「为什么早先的修复没挺住」：`gap-transcript-follow-on-real-stream`（done）依赖的是 React `useLayoutEffect` 的 commit 相位，`e1bca1e28` 把该 effect 搬上自研运行时后在 render 相位 flush，保证失效。

## Touches

- src/shared/hooks/useController.ts
- src/shared/hooks/hookRuntime.ts
- src/modules/chat-session/hooks/transcriptScrollController.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- e2e/transcript-follow.spec.ts
- tasks/gap-transcript-follow-layout-effect-render-phase-flush.md
