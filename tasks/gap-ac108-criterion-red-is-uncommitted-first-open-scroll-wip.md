---
id: gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip
title: AC-108 判据红在主检出未提交 first-open scroll WIP 的 ChatInterface 崩溃：在 gate 的 tree
  0cbeaa6f（提交 4e09f180d）净检出直跑 AC-108 全绿（maxGap 0、growthStepsInStream
  22）——verification/attribution，remedy 归 WIP 归属方
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-108
---
## Finding

**复跑读数（本轮 direct measurement，不是台账尾巴）**：AC-108（`status: achieved`；GOAL-004 已不活跃、未声明 `long-term: true`）的 goal gate 在 `2026-12-14T17:48:45.724Z` 与 `2026-12-14T17:50:37.176Z` 两次 exit 1，`payload.treeSha` 都是 `0cbeaa6fe5f1463c4f677a2441b3b6bd5d3ed2a3`（= 提交 `4e09f180d` 的 `^{tree}`），`evaluationRoot` = `/data/home/yale/work/claudecodeui`。相邻的 pass 是 `2026-12-13T18:38:22.647Z`（tree `1b3d91f3…`）。本条在 `2026-12-14T17:57Z` 于该 tree 的净检出上直跑，判据本体全绿（读数见下）。

**失败的第一现场不是跟随断言**：`~/.cache/quay-e2e-tmp/quay-e2e-ep2UkG/test-results/transcript-follow-transcri-1a4d0-hile-one-row-grows-in-place/error-context.md` 逐字：

```
Error: expect(locator).toBeVisible() failed
Locator: locator('.chat-messages-pane .chat-message').first()
Expected: visible
Timeout: 30000ms
Error: element(s) not found
```

同一份快照的正文停在 `heading "Something went wrong"` + `paragraph: An error occurred while loading the chat interface.`。失败点是 `openAppSession` 的 `expect(page.locator(PANE)).toBeVisible({ timeout: 30_000 })`（`e2e/transcript-follow.spec.ts` 的 helper），即 ChatInterface 在挂载时被 `WorkspaceErrorBoundary` 接住，转写面板整棵不渲染；`waitForAppMount` 只探 `#root` 有子元素（侧栏在），所以放行。判据从未跑到流式测量。

**机制：主检出叠着另一会话实时编辑的 first-open scroll stability WIP**。立案时 `git status --porcelain` 有 22 项（15 个 ` M` + `prototypes/` 与 6 个未跟踪源码/测试文件），覆盖 `src/modules/chat-session/scroll/transcriptScrollController.ts`、`hooks/chatSessionController.ts`、`hooks/chatSessionWindowController.ts`、`scroll/transcriptRestoreAnchor.ts`、`transcript/ChatMessagesPane.tsx` 与新增的 `transcriptViewportOperationOwner.ts` / `transcriptSemanticAnchor.ts` 等；`docs/proposals/proposal-transcript-first-open-scroll-stability.md`、`docs/plans/plan-02-transcript-first-open-scroll-stability.md` 同日 00:15/00:18（+08）改过。主检出 tsc 在立案时（`2026-12-14T17:57:51Z`）exit 2：

```
src/modules/chat-session/scroll/transcriptScrollController.ts(375,46): error TS2448: Block-scoped variable 'maintainSemanticAnchor' used before its declaration.
src/modules/chat-session/scroll/transcriptScrollController.ts(375,46): error TS2454: Variable 'maintainSemanticAnchor' is used before being assigned.
```

且该 WIP 在立案窗口内继续漂移：`chatSessionController.ts` 的 sha256 从 `17:55Z` 的 `a1710bc3…` 变为 `17:57:51Z` 的 `73d5be9f…`，`transcriptScrollController.ts` 同期为 `c1039cca…`；`chatSessionWindowController.ts` 是这轮新增的 ` M`。e2e 运行器把客户端工作树按内容快照后再交给 Vite（`scripts/e2e-client-root.mjs`），所以 Vite 服务的正是这份未提交 WIP，而不是 `treeSha` 指向的树。

**直接测量：gate 记录的那个 tree 本身仍然满足 AC-108**。在 `4e09f180d`（`^{tree}` = `0cbeaa6fe5f1463c4f677a2441b3b6bd5d3ed2a3`，与两次 fail 的 treeSha 逐字相同）的净检出上（`git worktree add --detach /tmp/ac108-clean-4e09f180d 4e09f180d`，`node_modules` 为指向主检出的符号链接，`git status --porcelain` 为空）直跑 criterion：

```
$ npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"
  ✓  AC-108 a reply that streams in keeps the pane pinned while one row grows in place (9.6s)
  1 passed (23.6s)
PW_EXIT=0        # 窗口 2026-12-14T17:57:14Z → 17:57:39Z
```

同一份 stdout 的 `AC-108 readings`：`deltasDelivered:22`、`growthSteps:22`、`growthStepsInStream:22`、`samples:405`、`sampledSpanMs:6747`、`minGapPx:0`、`maxGrowthFrameGapPx:0`、`rowCountsDuringStream:[1]`、`nodeRuns:[1]`、`offBottomFrames:0`、`unrepairedFrames:[]`、`postArrivalMaxGap:0`、`viewport:1280×720`、`paneClientHeight:496`、`frameKinds.stream_delta:22`、`stream_end:1`。判据本体墙钟 9.6s（< 20s）；含 boot 的整次调用 23.6s。⇒ 被提交的 tree 满足 AC-108；台账红来自主检出的未提交 WIP。

**为什么早先的修复没有保住**：`gap-transcript-follow-on-real-stream`、`gap-transcript-follow-layout-effect-render-phase-flush`、`gap-transcript-follow-criterion-boot-dep-reopt-race`、`gap-e2e-playwright-browser-build-drift`（全部 `done`）修的是跟随机制/夹具启动，不是这次的首屏崩溃；它们已提交在 HEAD 上，本条净检出绿证明它们仍然有效。红的来源是另一会话对同一批文件的未提交改写，与 `gap-ac207-chatinterface-first-open-fill-referenceerror`（done）当时那类「声明/调用改名不一致」同型：本轮是 `maintainSemanticAnchor` 先用后声明。

<!-- dedup-ref --> 机制去重读数：`grep -l '^goal_ac: *AC-108' tasks/*.md` 命中 4 份，全部 `status: done`；在飞（todo/ready/needs-human）认领 AC-108 的为 0。相关但在飞的是 `gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip`（`ready`，`goal_ac: AC-323`，同一个未提交 first-open WIP），它只跑 AC-323 的三条 voice 命令，不覆盖本判据的命令与流式读数 ⇒ 本条按独立验收保持 separate，不回写该任务。`task-granularity-advice --touches tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md --touches e2e/transcript-follow.spec.ts --json` 的 `peers[]`/`mentions[]` 均为空（只读证据文件不写进 Touches，避免与在飞任务做无意义的串行）。

**本条交付面（verification-only）**：在 gate 的 tree 上直跑 AC-108，把上述读数与 WIP 归因做成可复核档案；**不**在主检出上改 WIP、不改判据、不改宿主配置。remedy 属于该 WIP 的归属方：把 `maintainSemanticAnchor` 的声明移到使用之前（或以函数声明/ref 消除 TDZ），修到 `npx tsc --noEmit -p tsconfig.json` 在该文件无 TS2448/TS2454，并随 WIP 一起提交。若 WIP 落地后 AC-108 出现真实回归（该 WIP 改动了跟随/锚点语义），那是另一个修复任务，本条只如实记录落地前后的读数，不得用净检出的绿替代台账读数。

## AC

- [ ] AC1 在 gate 的 tree 上直跑 AC-108 判据并全绿：`git worktree add --detach <tmp> 4e09f180d`（`git rev-parse HEAD^{tree}` = `0cbeaa6fe5f1463c4f677a2441b3b6bd5d3ed2a3`）、`ln -s <主检出>/node_modules <tmp>/node_modules`、`git status --porcelain` 为空，`npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` exit 0；完成记录逐字给出 Playwright 摘要（`1 passed`、用例墙钟）与 `AC-108 readings` 的 `deltasDelivered`/`growthStepsInStream`/`samples`/`minGapPx`/`maxGrowthFrameGapPx`/`rowCountsDuringStream`/`offBottomFrames`/`nodeRuns`/`frameKinds`，以及 `date -u` 的跑动窗口与 worktree 的 `git rev-parse HEAD`。
- [ ] AC2 失败现场逐字入档：从 `~/.cache/quay-e2e-tmp/quay-e2e-ep2UkG/test-results/*/error-context.md` 抄 `.chat-messages-pane .chat-message` 的 30s 超时与快照 `Something went wrong` / `An error occurred while loading the chat interface.`；给出两次 fail 的 goal gate 事件（`2026-12-14T17:48:45.724Z`、`17:50:37.176Z`，tree `0cbeaa6f…`，`evaluationRoot` 为主检出）与相邻 pass（`2026-12-13T18:38:22.647Z`，tree `1b3d91f3…`）。若原 scratch 到执行时已被回收/不可复现，按不变量改写并记录当下的等价读数：任何 ChatInterface 挂载期异常 ⇒ 判据首个 `.chat-messages-pane` wait 超时且没有流式读数。
- [ ] AC3 WIP 归因读数（立案时；若执行时 WIP 已变化，记录当下的等价读数并注明时间）：`git status --porcelain` 的 22 项清单（至少含 `transcriptScrollController.ts`、`chatSessionController.ts`、`transcriptViewportOperationOwner.ts`、`transcriptSemanticAnchor.ts`）；`npx tsc --noEmit -p tsconfig.json` 的退出码与 `TS2448`/`TS2454 at transcriptScrollController.ts(375,46)`；`sha256sum src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts`（立案读数为 `c1039cca…` / 从 `a1710bc3…` 漂到 `73d5be9f…`）。三条读数逐字入档。
- [ ] AC4 已提交 tree vs 未提交 WIP 的机械对照：`git show 4e09f180d:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'` 读到 `0`（已提交版本不含本条 WIP 的 TDZ 形态）；`git diff --name-only 4e09f180d..HEAD -- src e2e playwright.config.ts scripts server` 为空（证明净检出树与当前 HEAD 的源码面一致）；`git status --porcelain -- src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts` 显示二者在工作树里是 ` M`。三条读数逐字入档。
- [ ] AC5 WIP 无任务/提交认领：`grep -rl 'transcriptViewportOperationOwner\|transcriptSemanticAnchor\|beginSessionOpenInsidePane' tasks/ goals/ | grep -v 'tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md'` 为空，且 `git log --all --oneline -S 'transcriptViewportOperationOwner' -- src/` 为空。
- [ ] AC6 字节纪律：任务分支相对 develop 的 `git diff --name-only develop..HEAD` 只含 `tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md`；主检出的未提交 WIP 在任务开始与结束时的 `git hash-object` 相等（至少覆盖 `src/modules/chat-session/scroll/transcriptScrollController.ts` 与 `src/modules/chat-session/hooks/chatSessionController.ts`），未改 `src/**`、`e2e/**`、`playwright.config.ts` 一个字节（判据 spec 只跑不改）。
- [ ] AC7 诚实登记：完成记录的 Evidence 必须逐字写本轮之后 ledger 的 AC-108 尾巴；若仍为 `fail` 而净检出直跑为绿，写明「被提交的 tree 满足 AC-108；台账红来自主检出未提交 first-open scroll WIP」，不得写成已通过，也不得用净检出的绿替代台账读数。

## DoD

- AC-108 判据在 gate 记录的那个 tree（`4e09f180d` / `0cbeaa6f…`）的净检出上被真的跑过一次并 exit 0，命令、退出码、Playwright 摘要、`AC-108 readings` 与跑动窗口逐字入档——不是复述 expect，也不是读台账尾巴。
- 归因段落里的每条读数（`.chat-messages-pane .chat-message` 30s 超时、快照 `An error occurred while loading the chat interface.`、两次 fail 的 gate 事件与 treeSha、立案时 tsc 的 TS2448/TS2454、WIP 22 项清单与 sha256 漂移、WIP 无任务/提交认领）都能由任何人在同一 checkout 上复核。
- 完成记录明确写出「被提交的 tree 满足 AC-108；台账红来自主检出的未提交 first-open scroll WIP」，并给出 remedy：WIP 归属方修掉 `maintainSemanticAnchor` 的 TDZ 后随 WIP 提交；若落地后 AC-108 真实回归，另立修复任务。本条不代改。
- 交付物只动 `tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md`：主检出的未提交工作树、判据 spec、实现、宿主配置一个字节未动（AC6 的 `git hash-object` 前后相等）。

## Touches

- tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md（自触）
- e2e/transcript-follow.spec.ts（只跑不改：AC-108 判据本体）