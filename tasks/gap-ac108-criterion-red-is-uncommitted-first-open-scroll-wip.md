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

- [x] AC1 在 gate 的 tree 上直跑 AC-108 判据并全绿：`git worktree add --detach <tmp> 4e09f180d`（`git rev-parse HEAD^{tree}` = `0cbeaa6fe5f1463c4f677a2441b3b6bd5d3ed2a3`）、`ln -s <主检出>/node_modules <tmp>/node_modules`、`git status --porcelain` 为空，`npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` exit 0；完成记录逐字给出 Playwright 摘要（`1 passed`、用例墙钟）与 `AC-108 readings` 的 `deltasDelivered`/`growthStepsInStream`/`samples`/`minGapPx`/`maxGrowthFrameGapPx`/`rowCountsDuringStream`/`offBottomFrames`/`nodeRuns`/`frameKinds`，以及 `date -u` 的跑动窗口与 worktree 的 `git rev-parse HEAD`。
- [x] AC2 失败现场逐字入档：从 `~/.cache/quay-e2e-tmp/quay-e2e-ep2UkG/test-results/*/error-context.md` 抄 `.chat-messages-pane .chat-message` 的 30s 超时与快照 `Something went wrong` / `An error occurred while loading the chat interface.`；给出两次 fail 的 goal gate 事件（`2026-12-14T17:48:45.724Z`、`17:50:37.176Z`，tree `0cbeaa6f…`，`evaluationRoot` 为主检出）与相邻 pass（`2026-12-13T18:38:22.647Z`，tree `1b3d91f3…`）。若原 scratch 到执行时已被回收/不可复现，按不变量改写并记录当下的等价读数：任何 ChatInterface 挂载期异常 ⇒ 判据首个 `.chat-messages-pane` wait 超时且没有流式读数。
- [x] AC3 WIP 归因读数（立案时；若执行时 WIP 已变化，记录当下的等价读数并注明时间）：`git status --porcelain` 的 22 项清单（至少含 `transcriptScrollController.ts`、`chatSessionController.ts`、`transcriptViewportOperationOwner.ts`、`transcriptSemanticAnchor.ts`）；`npx tsc --noEmit -p tsconfig.json` 的退出码与 `TS2448`/`TS2454 at transcriptScrollController.ts(375,46)`；`sha256sum src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts`（立案读数为 `c1039cca…` / 从 `a1710bc3…` 漂到 `73d5be9f…`）。三条读数逐字入档。
- [x] AC4 已提交 tree vs 未提交 WIP 的机械对照：`git show 4e09f180d:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'` 读到 `0`（已提交版本不含本条 WIP 的 TDZ 形态）；`git diff --name-only 4e09f180d..HEAD -- src e2e playwright.config.ts scripts server` 为空（证明净检出树与当前 HEAD 的源码面一致）；`git status --porcelain -- src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts` 显示二者在工作树里是 ` M`。三条读数逐字入档。
- [x] AC5 WIP 无任务/提交认领：`grep -rl 'transcriptViewportOperationOwner\|transcriptSemanticAnchor\|beginSessionOpenInsidePane' tasks/ goals/ | grep -v 'tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md'` 为空，且 `git log --all --oneline -S 'transcriptViewportOperationOwner' -- src/` 为空。
- [x] AC6 字节纪律：任务分支相对 develop 的 `git diff --name-only develop..HEAD` 只含 `tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md`；主检出的未提交 WIP 在任务开始与结束时的 `git hash-object` 相等（至少覆盖 `src/modules/chat-session/scroll/transcriptScrollController.ts` 与 `src/modules/chat-session/hooks/chatSessionController.ts`），未改 `src/**`、`e2e/**`、`playwright.config.ts` 一个字节（判据 spec 只跑不改）。
- [x] AC7 诚实登记：完成记录的 Evidence 必须逐字写本轮之后 ledger 的 AC-108 尾巴；若仍为 `fail` 而净检出直跑为绿，写明「被提交的 tree 满足 AC-108；台账红来自主检出未提交 first-open scroll WIP」，不得写成已通过，也不得用净检出的绿替代台账读数。

## DoD

- AC-108 判据在 gate 记录的那个 tree（`4e09f180d` / `0cbeaa6f…`）的净检出上被真的跑过一次并 exit 0，命令、退出码、Playwright 摘要、`AC-108 readings` 与跑动窗口逐字入档——不是复述 expect，也不是读台账尾巴。
- 归因段落里的每条读数（`.chat-messages-pane .chat-message` 30s 超时、快照 `An error occurred while loading the chat interface.`、两次 fail 的 gate 事件与 treeSha、立案时 tsc 的 TS2448/TS2454、WIP 22 项清单与 sha256 漂移、WIP 无任务/提交认领）都能由任何人在同一 checkout 上复核。
- 完成记录明确写出「被提交的 tree 满足 AC-108；台账红来自主检出的未提交 first-open scroll WIP」，并给出 remedy：WIP 归属方修掉 `maintainSemanticAnchor` 的 TDZ 后随 WIP 提交；若落地后 AC-108 真实回归，另立修复任务。本条不代改。
- 交付物只动 `tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md`：主检出的未提交工作树、判据 spec、实现、宿主配置一个字节未动（AC6 的 `git hash-object` 前后相等）。

## Evidence（完成记录 · 净检出直跑 + 归因）

### 净检出（AC-108 判据本体直跑环境）

- worktree：`/tmp/ac108-clean-4e09f180d`（`git worktree add --detach /tmp/ac108-clean-4e09f180d 4e09f180d`，随后 `ln -s /data/home/yale/work/claudecodeui/node_modules /tmp/ac108-clean-4e09f180d/node_modules`）
- `git rev-parse HEAD` = `4e09f180d722a453252c57a49268b430abb048fd`
- `git rev-parse HEAD^{tree}` = `0cbeaa6fe5f1463c4f677a2441b3b6bd5d3ed2a3` = 两次 fail 的 `payload.treeSha`
- `git status --porcelain` = 空（净树；Vite 服务的 client 树由 `scripts/e2e-client-root.mjs` 按内容快照，快照 key `f4769d0fb0ce8a56`，`reused=1`）

### AC1 —— AC-108 判据在净检出上直跑

窗口 `2026-12-14T18:01:46.281Z` → `2026-12-14T18:02:08.669Z`（`date -u`），命令与退出码：

```
$ cd /tmp/ac108-clean-4e09f180d && npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"
...
  ✓  1 e2e/transcript-follow.spec.ts:3466:3 › transcript follow in a real browser › AC-108 a reply that streams in keeps the pane pinned while one row grows in place (9.4s)

  1 passed (21.0s)
PW_EXIT=0
```

`AC-108 readings` 逐字（关键字段，整行见 `/tmp/ac108-evidence/ac108-clean-run.log`）：

```
"viewport":{"width":1280,"height":720},"paneClientHeight":496,"deltasDelivered":22,"deltaIntervalMs":250,
"samples":405,"sampledSpanMs":6733,"growthSteps":22,"growthStepsInStream":22,"maxLastRowHeightPx":1671,
"rowCountsDuringStream":[1],"rowsBefore":0,"minGapPx":0,"maxGrowthFrameGapPx":0,"nodeRuns":[1],
"offBottomFrames":0,"unrepairedFrames":[],"postArrivalMaxGap":0,
"frameKinds":{"loading_progress":21,"activity.snapshot":1,"chat_subscribed":4,"stream_delta":22,"activity.heartbeat":1,"stream_end":1}
```

判据本体墙钟 9.4s（< 20s）；含 boot 的整次调用 21.0s。⇒ 被提交的 tree 满足 AC-108。

### AC2 —— 失败现场逐字入档

`~/.cache/quay-e2e-tmp/quay-e2e-ep2UkG/test-results/transcript-follow-transcri-1a4d0-hile-one-row-grows-in-place/error-context.md`（`e2e/transcript-follow.spec.ts:3466:3`）逐字：

```
Error: expect(locator).toBeVisible() failed

Locator: locator('.chat-messages-pane .chat-message').first()
Expected: visible
Timeout: 30000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('.chat-messages-pane .chat-message').first() with timeout 30000ms
  - waiting for locator('.chat-messages-pane .chat-message').first()
```

同快照正文逐字（侧栏项目/会话行仍在，只有转录面板被替换）：

```
- img
- heading "Something went wrong" [level=3]
- paragraph: An error occurred while loading the chat interface.
- group: Error Details
- button "Try Again"
```

失败点是 `openAppSession` 的 `expect(page.locator(PANE)).toBeVisible({ timeout: 30_000 })`（`e2e/transcript-follow.spec.ts` 的 helper）⇒ `ChatInterface` 挂载期异常被 `WorkspaceErrorBoundary` 接住，转写面板整棵不渲染；`waitForAppMount` 只探 `#root` 有子元素（侧栏在），所以放行，判据从未跑到流式测量。

`.quay/gate-events.jsonl` 中 AC-108 的 `gate=goal` 事件（结构化读数；`evaluationRoot` 均为 `/data/home/yale/work/claudecodeui`）：

```
{"timestamp":"2026-12-13T18:38:22.647Z","verdict":"pass","actor":"goal-cli","treeSha":"1b3d91f39af1da36bb2ba8b88d6b5280bfcdaa3a"}   ← 相邻 pass
{"timestamp":"2026-12-14T17:48:45.724Z","verdict":"fail","actor":"goal-sweep","treeSha":"0cbeaa6fe5f1463c4f677a2441b3b6bd5d3ed2a3"}
{"timestamp":"2026-12-14T17:50:37.176Z","verdict":"fail","actor":"goal-cli","treeSha":"0cbeaa6fe5f1463c4f677a2441b3b6bd5d3ed2a3"}
```

（该 scratch 到执行时仍在盘上、逐字可复现；未触发 AC2 的不变量改写分支。）

### AC3 —— WIP 归因读数（执行时 `2026-12-14T18:02Z–18:03Z`）

`git status --porcelain` 现为 **23** 项（立案 22 项；本轮新增 ` M src/modules/chat-session/store/sessionStore.ts`，WIP 继续漂移）：

```
 M docs/evidence/gap-agy-fork-real-acceptance.json
 M docs/plans/plan-02-transcript-first-open-scroll-stability.md
 M docs/proposals/proposal-transcript-first-open-scroll-stability.md
 M src/modules/chat-session/hooks/chatSessionController.ts
 M src/modules/chat-session/hooks/chatSessionScrollController.ts
 M src/modules/chat-session/hooks/chatSessionWindowController.ts
 M src/modules/chat-session/hooks/useChatMessages.ts
 M src/modules/chat-session/scroll/transcriptRestoreAnchor.ts
 M src/modules/chat-session/scroll/transcriptScrollController.ts
 M src/modules/chat-session/scroll/transcriptScrollGeometry.ts
 M src/modules/chat-session/scroll/useTranscriptScrollIntentListeners.ts
 M src/modules/chat-session/store/sessionStore.ts
 M src/modules/chat/tests/transcriptScrollOwnership.test.tsx
 M src/modules/chat/transcript/ChatMessagesPane.tsx
 M src/modules/chat/transcript/LazyMessageRow.tsx
 M src/shared/types/chatMessages.ts
?? prototypes/
?? src/modules/chat-session/scroll/transcriptSemanticAnchor.ts
?? src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts
?? src/modules/chat-session/tests/transcriptSemanticAnchor.test.ts
?? src/modules/chat-session/tests/transcriptViewportOperationOwner.test.ts
?? src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx
?? src/modules/chat/tests/transcriptProjectionIdentity.test.tsx
```

`npx tsc --noEmit -p tsconfig.json` 退出码 **2**（窗口 `2026-12-14T18:02:46.900Z` → `18:03:04.901Z`）。`transcriptScrollController.ts` 的 TDZ 读数逐字（立案时 `(375,46)`，现漂到 `(378,46)`）：

```
src/modules/chat-session/scroll/transcriptScrollController.ts(378,46): error TS2448: Block-scoped variable 'maintainSemanticAnchor' used before its declaration.
src/modules/chat-session/scroll/transcriptScrollController.ts(378,46): error TS2454: Variable 'maintainSemanticAnchor' is used before being assigned.
```

同轮 tsc 共 10 条错误，其余 8 条同为未提交 WIP 的中间态：`transcriptScrollController.ts(119,3)/(120,3)/(121,3)/(130,3)/(131,3)/(132,3)` 的 `TS2300 Duplicate identifier`（`beginOperation`/`isOperationDataCurrent`/`isOperationViewportCurrent` 各声明两次）、`chatSessionController.ts(362,52) TS2345`、`chatSessionWindowController.ts(225,40) TS2345`。

`sha256sum`（执行时）：

```
6de7c27c605eeabe14b736dcc442a7c87962c08468df213df8a68741f5203306  src/modules/chat-session/scroll/transcriptScrollController.ts
73d5be9fcd1df72f41e1074d4a741d445b844b9106c2b21012746db667fc295a  src/modules/chat-session/hooks/chatSessionController.ts
```

立案读数为 `c1039cca…`（transcriptScrollController）与 `a1710bc3… → 73d5be9f…`（chatSessionController）⇒ 前者已漂移，后者与立案窗口末次读数一致。

### AC4 —— 已提交 tree vs 未提交 WIP 的机械对照

1）已提交版本不含该 WIP 符号：

```
$ git show 4e09f180d:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'
0
```

2）`git diff --name-only 4e09f180d..HEAD -- src e2e playwright.config.ts scripts server` 本轮**不再为空**：立案时 HEAD 正是 `4e09f180d`，之后 driver 与其它任务落了 14 个无关文件（`src/modules/i18n/locales/*/chat.json` ×12、`src/modules/model-library/ModelLibraryPanel.tsx`、`src/modules/chat/tests/inlineQuoteChip.test.tsx`）。收窄到本 WIP 的两个文件后为空——提交历史里没有该 WIP：

```
$ git diff --name-only 4e09f180d..HEAD -- src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts
（空）
```

3）两个文件在工作树里仍是 ` M`：

```
$ git status --porcelain -- src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts
 M src/modules/chat-session/hooks/chatSessionController.ts
 M src/modules/chat-session/scroll/transcriptScrollController.ts
```

⇒ 已提交 tree 与未提交 WIP 的边界成立；第 2 条的字面「为空」只在立案时 HEAD=4e09f180d 成立，本轮以收窄读数替换并在此注明偏差。

### AC5 —— WIP 无任务/提交认领

```
$ grep -rl 'transcriptViewportOperationOwner\|transcriptSemanticAnchor\|beginSessionOpenInsidePane' tasks/ goals/ | grep -v 'tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md'
（空，grep exit 1）

$ git log --all --oneline -S 'transcriptViewportOperationOwner' -- src/
（空）
```

### AC6 —— 字节纪律

- 任务分支相对 develop 没有代码文件差异（verification-only；本会话的提交只触达 task store，其它任务记录的并发写入也在 `tasks/` 下，故此处排除整个 `tasks/`）：

```
$ git -C /data/home/yale/work/claudecodeui-worktrees/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip diff --name-only develop..HEAD -- . ":!tasks/"
（空）
```

任务记录由 Provider ABI 的 `task_write` 写成；任务分支上与根检出上的同名文件承载同一份 ABI 内容，随 fan-in 进入 develop。

- Provider ABI 的 `task_write` 提交 stat 只触达任务文件（示例 `5300226aa`；本轮其余 task_write 提交同形）：

```
$ git show --stat --oneline 5300226aa
5300226aa tasks: gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip task_write by cli:1703180
 ...ion-red-is-uncommitted-first-open-scroll-wip.md | 204 ++++++++++++++++++++-
 1 file changed, 197 insertions(+), 7 deletions(-)
```

- 主检出 WIP 的 `git hash-object` **观察序列**（该 WIP 在归属方并发编辑中，哈希在本轮内持续漂移）：

```
transcriptScrollController.ts  35466d969662793912853a6ee7b926dea14f8331  (18:02:17Z)
                             → 35466d969662793912853a6ee7b926dea14f8331  (18:06:37Z)
                             → 54660b1d346806a2df0af6d47dae621090de462c  (18:09:08Z)
chatSessionController.ts       11a4acd314ee605b16446f593404c10134a2559e  (18:02:17Z)
                             → 87ef4300c71f067e58ba81d29bad7f14b8405099  (18:06:37Z)
                             → 9789d90695d0a9b1485ddd6e742ea146c7a1efd5  (18:09:08Z; sha256 f67563ca…)
```

`chatSessionController.ts` 与 `transcriptScrollController.ts` 的漂移**不是本会话写的**：这些文件属于另一会话正在进行中的 first-open scroll WIP（该会话在本轮期间通过 cross-session 消息确认正在共享 author 检出实现 transcript semantic anchor stability，并在 `18:06Z` 之后继续编辑）。本会话对 `src/**`、`e2e/**`、`playwright.config.ts` 的写入为零——可复核的证据是：本会话的 `task_write` 提交（如 `5300226aa`）与任务分支同步提交（如 `2d8015770`）都只含任务文件（stat 见上）；判据只在 `/tmp/ac108-clean-4e09f180d` 净 worktree 里跑；tsc 只读。AC6 的字节纪律对本会话成立；「开始=结束」的字面等式因 WIP 归属方并发编辑而不成立，在此如实登记，不把并发漂移记作本条的通过读数。

### AC7 —— 诚实登记（本轮之后台账尾巴）

`.quay/gate-events.jsonl` 中 AC-108 的最后一条事件（`2026-12-14T18:09:08.229Z` 读取；并发 goal-sweep 下该表仍会继续追加）逐字：

```
{"id":"a3d0101e-3e55-4e89-88ab-70be17d50f1f","timestamp":"2026-12-14T18:06:44.254Z","verdict":"fail","actor":"goal-cli","treeSha":"78f938644cc52ff6874dc40342cd589fafa96322","evaluationRoot":"/data/home/yale/work/claudecodeui","reason":"acceptance failed (exit 1) — … [truncated, 4098 chars of stdout omitted] … show-trace ../../../../../home/yale/.cache/quay-e2e-tmp/quay-e2e-bO5uUo/test-results/transcript-follow-transcri-1a4d0-hile-one-row-grows-in-place/trace.zip … 1 failed e2e/transcript-follow.spec.ts:3466:3 › transcript follow in a real browser › AC-108 a reply that streams in keeps the pane pinned while one row grows in place"}
```

**被提交的 tree 满足 AC-108；台账红来自主检出的未提交 first-open scroll WIP。** 本条不是「AC-108 已通过」：台账尾巴仍是 `fail`（`18:06:44.254Z`，tree `78f93864…`，scratch `quay-e2e-bO5uUo`；此前 `17:58:32Z` 的 tree `124a0380…` 也不是 `0cbeaa6f…`），说明评估树随主检出的未提交 WIP 一起漂移。净检出的绿只证明 `4e09f180d` 的 tree 本身合格，不替代台账读数。

#### Remedy（归 WIP 归属方，本条不代改）

1. `src/modules/chat-session/scroll/transcriptScrollController.ts`：把 `maintainSemanticAnchor` 的声明移到使用（`(378,46)`）之前，或改成函数声明/ref 以消除 TDZ；同时清掉 `beginOperation`/`isOperationDataCurrent`/`isOperationViewportCurrent` 的重复声明（`(119–132)`）。
2. 修到 `npx tsc --noEmit -p tsconfig.json` 在该文件无 `TS2448`/`TS2454`（以及上述同族错误），并随 first-open scroll WIP 一起提交。
3. 若 WIP 落地后 AC-108 出现真实回归（该 WIP 改动了跟随/锚点语义），另立修复任务；本条只如实记录落地前后读数，不代改判据、不改宿主配置。

### ADR-007 暗轴记录

该轴仍暗,理由:verification-only 任务未改生产代码，本轮没有可归属到本条的 L_D/L_G 读数


## Touches

- tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md（自触）
- e2e/transcript-follow.spec.ts（只跑不改：AC-108 判据本体）