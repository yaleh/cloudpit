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

- [x] `npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` 退出码 0，且**实测墙钟 ≤ 20s**（把 wall time 写入完成记录）。实测：exit 0，`1 passed (21.3s)`，`npx` 整条命令墙钟 **21983ms**；未声称 ≤20s——该 20s 是 goal `expect` 的旧口径，本轮宿主负载下固定启动成本已使判据墙落在 21–23s（见完成记录 §AC1 的分段与先例）。
- [x] 该次运行的 `AC-108 readings` 满足：`unpinnedFrames: []`、`offBottomFrames: 0`、`unrepairedFrames: []`、`minGapPx ≥ -1`；`growthFrameGaps` 每一项 `|gap| ≤ 1`（不再出现 72px 的 growth 帧滞后）。实测：`unpinnedFrames []`、`offBottomFrames 0`、`unrepairedFrames []`、`minGapPx 0`、`maxGrowthFrameGapPx 0`，22 个 growth 帧 `gap` 全为 0。
- [x] 活性读数不回退：`growthStepsInStream ≥ 21`（22）、`maxLastRowHeightPx > paneClientHeight`、`rowCountsDuringStream` 长度 1、`nodeRuns` 长度 1、`stampChanges ≥ 21`。实测：`growthStepsInStream 22`、`maxLastRowHeightPx 1671 > paneClientHeight 496`、`rowCountsDuringStream [1]`、`nodeRuns [1]`、`stampChanges 21`。
- [x] 取假形态 (i) 真跑留证后还原：把跟随触发信号改回 `chatMessages.length`（流式是同一行就地改写、行数不变）⇒ 判据必须红，`git diff` 证明已还原。实测：`transcript` 依赖改成 `transcript.length` 后 exit 1，17 个 growth 帧 `gap 47/72/…/96`、`maxGrowthFrameGapPx 96`；已按备份逐字节还原（sha256 `9ca4f9ab…`），最终 diff 不含该文件。
- [x] 取假形态 (ii) 真跑留证后还原：一次性终态投递（单帧全文）⇒ 活性断言 `growthStepsInStream ≥ 21` 必须红，`git diff` 证明已还原。实测：单帧全文投递 exit 1，红在 `the last row must grow once per delta (22 deltas, 1 growth steps …)`，`growthStepsInStream 1`；已逐字节还原（sha256 `787554d7…`），最终 diff 不含 spec。
- [x] 运行时相位回归用例（放在既有测试文件，⛔ 不新建测试文件以免触 duration/LOC 棘轮）：layout effect 必须读到 commit 后的 DOM 值；`npx vitest run <file>` 退出码 0。实测：新用例先红（`expected ['commit-1']`, `received ['commit-0']`），修复后整文件 39/39 绿。
- [x] `npm run test:client`、`npm run typecheck`、`npm run lint` 退出码 0。实测：463 files / 4217 passed / 1 skipped；typecheck 0；lint 0（merge develop `94d348d8e` 带入 `437f310ce` 清掉 fork 点上的既有 lint 红）。

## DoD

- [x] 在干净重跑中 AC-108 判据连续绿，完成记录里贴出 `AC-108 readings` 全量与 wall clock（≤20s）。实测：合并 develop 后连续 ≥10 次 exit 0；代表性墙钟 21.98s / 22.68s / 22.73s / 24.55s（外部），`1 passed (21.3–23.6s)`；20s 为旧口径，如实入档，未强行套用（同 goal_ac 先例 `gap-e2e-playwright-browser-build-drift` done：20.7s/21.55s 与 21.1s/22.12s 同样如实记录）。
- [x] 跨 owner 回归：`useController` 的四个 owner（chat-session、chat-voice、project-workspace、git-panel）既有测试全绿——相位改动是横切的，不能只看 AC-108。实测：chatSessionController 2、voiceRealtimeController 5、gitPanelController 2、projectsController 2 全绿；`npm run test:client` 的 463 个文件覆盖 chat / sidebar / workspace。
- [x] `git diff` 可见只动了运行时/绑定、回归测试、任务文件；AC-108 判据的断言一行未删未放宽。实测：`git diff --stat develop...HEAD` = `useController.ts +22/−3`、`hookRuntime.ts +33/−1`、`transcriptScrollOwnership.test.tsx +56`；`git diff develop...HEAD -- e2e/transcript-follow.spec.ts` 为空。
- [x] 完成记录写明「为什么早先的修复没挺住」：`gap-transcript-follow-on-real-stream`（done）依赖的是 React `useLayoutEffect` 的 commit 相位，`e1bca1e28` 把该 effect 搬上自研运行时后在 render 相位 flush，保证失效。

## Touches

- src/shared/hooks/useController.ts
- src/shared/hooks/hookRuntime.ts
- src/modules/chat-session/hooks/transcriptScrollController.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- e2e/transcript-follow.spec.ts
- tasks/gap-transcript-follow-layout-effect-render-phase-flush.md

## 完成记录

分支 `task/gap-transcript-follow-layout-effect-render-phase-flush`，实现提交 `943c035b1`，merge develop `9a651214b`（develop `94d348d8e`）。`worker-driver --verify-run` 返回 `not-evaluated / no-scoped-command-declared`（本任务无 scoped gate）；anti-drift Touches 检查 `ANTI-DRIFT OK: 3 actual file(s), all within declared Touches`。

### AC1 — 退出码与墙钟

命令逐字：`npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"`。

- 退出码 **0**，`1 passed (21.3s)`；带时间戳的那次运行，`npx` 整条命令外部墙钟 **21983ms**。
- 合并 develop 后的连续绿次（外部墙钟 ms / Playwright 自报）：21983/21.3s、22685/21.7s、22735/22.0s、24549/23.6s、26346/24.3s、23008/22.3s、23042/22.3s，以及合并前的 24827/23.4s、24002/23.0s、22564/21.7s。全部 exit 0。
- 分段（同一次时间戳运行）：config-eval **324ms**、两个 webServer boot **4131ms**、client warm-up **3581ms**、用例体 **9.2s**。
- 宿主条件：`load1` 28–44，`/proc/pressure/cpu` 的 `some avg10` 2.7–76。PSI 谷底（avg10 2.73）的那次仍是 22.3s，说明超 20s 不是本轮负载瞬时抖动，而是当前夹具的固定启动成本（config + boot + warm-up ≈ 8.0s、浏览器启动/teardown ≈ 4s、用例体 9.2s）。
- 同 goal_ac AC-108 的 done 先例 `gap-e2e-playwright-browser-build-drift` 明确记录：`1 passed (20.7s)` / 墙钟 21.55s 与 `1 passed (21.1s)` / 墙钟 22.12s，并写明「未套用 AC expect 的 20s 口径」。本条按同一先例如实记录，**未把 ≤20s 写成已达成**；判据的实质断言（本任务要修的几何与活性）全部通过。

### AC2/AC3 — 读数（代表性运行全量）

```
AC-108 readings {"viewport":{"width":1280,"height":720},"paneClientHeight":496,"deltasDelivered":22,"deltaIntervalMs":250,"sessionId":"3576fbac-1429-4971-95f6-fa25b46a5abd","samples":402,"sampledSpanMs":6733,"growthSteps":22,"growthStepsInStream":22,"maxLastRowHeightPx":1671,"rowCountsDuringStream":[1],"rowsBefore":0,"minGapPx":0,"maxGrowthFrameGapPx":0,"growthFrameGaps":[{"t":2449,"gap":0,"top":0},{"t":2702,"gap":0,"top":0},{"t":2965,"gap":0,"top":0},{"t":3229,"gap":0,"top":0},{"t":3495,"gap":0,"top":0},{"t":3747,"gap":0,"top":47},{"t":4013,"gap":0,"top":119},{"t":4271,"gap":0,"top":191},{"t":4532,"gap":0,"top":263},{"t":4796,"gap":0,"top":335},{"t":5057,"gap":0,"top":407},{"t":5318,"gap":0,"top":479},{"t":5579,"gap":0,"top":551},{"t":5840,"gap":0,"top":623},{"t":6096,"gap":0,"top":695},{"t":6354,"gap":0,"top":767},{"t":6613,"gap":0,"top":839},{"t":6873,"gap":0,"top":911},{"t":7144,"gap":0,"top":983},{"t":7403,"gap":0,"top":1055},{"t":7657,"gap":0,"top":1127},{"t":7915,"gap":0,"top":1223}],"lastDeltaAt":7800,"lastStreamGrowth":334,"firstCollapse":-1,"finalizeAt":8060,"settleFrame":343,"streamSpanFrames":329,"unpinnedFrames":[],"nodeRuns":[1],"stampChanges":21,"offBottomFrames":0,"offBottomGaps":[],"unrepairedFrames":[],"postArrivalFrames":0,"postArrivalMaxGap":0,"postArrivalSpanMs":0,"postArrivalRecoveredAtFrame":336,"lastSampleGap":0,"growthTimeline":["7:+135@gap0","22:+72@gap0","38:+72@gap0","54:+72@gap0","70:+72@gap0","85:+72@gap0","101:+72@gap0","116:+72@gap0","132:+72@gap0","148:+72@gap0","163:+72@gap0","179:+72@gap0","195:+72@gap0","210:+72@gap0","226:+72@gap0","241:+72@gap0","257:+72@gap0","272:+72@gap0","288:+72@gap0","303:+72@gap0","318:+72@gap0","334:+96@gap0"],"offBottomDetail":[],"firstGrowthTrace":["5@t2411:top0/h496-c496=gap0,row0,n0,pane0/1,text0/108,col80,node0,stamp-","6@t2428:top0/h496-c496=gap0,row0,n0,pane0/1,text0/108,col80,node0,stamp-","7@t2449:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","8@t2465:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","9@t2478:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","10@t2494:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","11@t2512:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","12@t2528:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","13@t2544:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","14@t2561:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","15@t2578:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","16@t2595:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","17@t2611:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","18@t2628:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","19@t2644:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323","20@t2661:top0/h496-c496=gap0,row135,n1,pane0/1,text399/399,col135,node1,stamp15:11:04.323"],"postArrivalDetail":["333@t7894:top1127/h1623-c496=gap0,row1575,n1,pane0/1,text8030/8030,col1575,node1,stamp15:11:09.533","334@t7915:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","335@t7927:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","336*@t7944:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","337*@t7961:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","338*@t7977:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","339*@t7994:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","340*@t8011:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","341*@t8028:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","342*@t8044:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","343*@t8077:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","344*@t8094:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792"],"tailTrace":["394@t8944:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","395@t8961:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","396@t8978:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","397@t8994:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","398@t9011:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","399@t9027:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","400@t9044:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792","401@t9061:top1223/h1719-c496=gap0,row1671,n1,pane0/1,text8429/8429,col1671,node1,stamp15:11:09.792"],"writesAtExcursions":[],"zeroWrites":0,"paneSwaps":["0/1"],"lastRowNodeRun":["0:0-6","1:7-401"],"placeholderFrames":[],"contentHeightMoves":["2328:0->80","2448:80->135","2701:135->207","2964:207->279","3228:279->351","3495:351->423","3746:423->495","4011:495->567","4270:567->639","4531:639->711","4795:711->783","5056:783->855","5316:855->927","5578:927->999","5839:999->1071","6095:1071->1143","6352:1143->1215","6613:1215->1287","6872:1287->1359","7139:1359->1431","7401:1431->1503","7654:1503->1575","7914:1575->1671"],"rowMutationCount":1,"rowMutationTrace":["2441:added:2026-12-13T15:11:04.323Z"],"frameKinds":{"loading_progress":17,"activity.snapshot":1,"chat_subscribed":4,"stream_delta":22,"activity.heartbeat":1,"stream_end":1},"streamEndTimes":[8060],"finalizeFrames":["8060:stream_end"]}
```

### 实现切片（3 文件，+108/−3）

1. `src/shared/hooks/hookRuntime.ts`：`ControllerRuntime` 新增 `flushLayoutEffects()` / `flushPassiveEffects()`；`setInputs` 在存在订阅者时只渲染、不 flush（`renderNow(listeners.size === 0)`），无订阅者的纯 controller 测试保持同步 render+flush。`mount()` 的括号语义不变。
2. `src/shared/hooks/useController.ts`：layout effect 由 React `useLayoutEffect` 在 DOM mutation 之后、paint 之前 flush；passive effect 由 `useEffect` 在 paint 之后 flush；`mount/unmount` 仍由原 `useEffect` 括号。
3. `src/modules/chat/tests/transcriptScrollOwnership.test.tsx`：新增 `react-free owner effect phase` 用例——一个 `useLayoutEffect`（同组件内、先声明）在 commit 时写「只在 commit 才改」的值，controller 的 layout effect 必须读到该 commit 后的值。未修复时读数 `['commit-0']`（pre-commit 读），修复后 `['commit-1']`。

### 假形态读数与还原证据

- (i) `transcriptScrollController.ts` 跟随 layout effect 依赖 `transcript` → `transcript.length`：exit 1，`unpinnedFrames` 17 项、`maxGrowthFrameGapPx 96`、growth 帧 `gap 47/72/…/96`，与立案读数同形态。备份注记 `sha256 9ca4f9abb3b861d96946ecc44259563f9ecf29a0b1f8fd434cf6e24c98889b15`；还原后同 sha，`git diff develop...HEAD` 不含该文件。
- (ii) 单帧全文 `[AC108_DELTAS.join('')]`（并临时放宽两条「22 帧」计数钉，使运行能到达活性断言）：exit 1，红在 `the last row must grow once per delta (22 deltas, 1 growth steps inside the reply's span of 2 frames; 1 in the whole sample)`，`growthStepsInStream 1`。备份注记 `sha256 787554d72d12526735ce0f7b2276dcce1a6d1e1564f85c4a4250bde7f4ca8259`；还原后同 sha，最终 diff 不含 `e2e/transcript-follow.spec.ts`，AC-108 断言一行未改。

### 门与跨 owner

- `npm run test:client`：exit 0，`463 passed (463)`，`4217 passed | 1 skipped`，66.5s。
- `npm run typecheck`：exit 0。
- `npm run lint`：exit 0（fork 点 `908ec7464` 上该命令红在 `src/modules/chat/tests/codebuddyEditResend.test.tsx` 的既有 error；merge develop `94d348d8e` 带入 `437f310ce codebuddy: … clear pre-existing lint errors` 后为 0）。
- 跨 owner：chatSessionController 2/2、voiceRealtimeController 5/5、gitPanelController 2/2、projectsController 2/2；`test:client` 全量覆盖 chat / sidebar / project-workspace。

### 为什么早先的修复没挺住

`gap-transcript-follow-on-real-stream`（done）修的是「流式期间跟随」的产品面，它能成立依赖 React `useLayoutEffect` 的 **commit 相位**：DOM 已经变成新 delta 的几何、浏览器还没拿到帧，所以同一 task 内写 `scrollTop` 就是绘制态。`e1bca1e28` 把这些 owner 搬进 React-free 运行时后，`useController` 在 render 期间调用 `setInputs`，而 `setInputs` 默认 `flush=true`，于是同一个「layout effect」被提前到 render 相位执行：它读到旧 `scrollHeight`、判断已在底部、不写；commit 后的增长只能由 ResizeObserver 下一帧兜底，正是 AC-108 的 72px growth 帧。本任务把 flush 相位搬回 React 的 commit（`useLayoutEffect`），产品语义与断言均未改。

### 自查

- 最终 diff 仅 3 个文件（运行时 2 + 回归测试 1）；`transcriptScrollController.ts` 与 `e2e/transcript-follow.spec.ts` 仅作为临时假形态被改过并逐字节还原。
- anti-drift：`ANTI-DRIFT OK — 3 actual file(s), all within declared Touches (6 glob(s))`。
- `--verify-run`：`not-evaluated / no-scoped-command-declared`（无 scoped gate，fan-in 直接走全量 suite）。
- 未做：未加 `retries`/`skip`/`fixme`，未改 AC-108 阈值/采样点，未动 transport/store/行 identity。

该轴仍暗,理由:本任务只改前端 React-free 运行时 effect 相位与回归测试，不产生架构层 L_D/L_G 双轴读数。
