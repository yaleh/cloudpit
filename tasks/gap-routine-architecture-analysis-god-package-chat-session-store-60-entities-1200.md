---
id: gap-routine-architecture-analysis-god-package-chat-session-store-60-entities-1200
title: "architecture-analysis: 14 files / 60 entities / fanIn 11 / fanOut 142
  (tooManyEntities); the entity concentration is dominated by sessionStore.ts at
  1,200 lines — ~4.6x its largest"
status: ready
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
14 files / 60 entities / fanIn 11 / fanOut 142 (tooManyEntities); the entity concentration is dominated by sessionStore.ts at 1,200 lines — ~4.6x its largest sibling (sessionStoreWindow.ts/Slot.ts at 260) — holding one ~930-line createSessionStore factory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797562928651` · ts `2026-12-18T03:02:08.651Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-chat-session-store-60-entities-1200-line-file`
- 观测符号：`createSessionStore`、`mergeSessionRows`
- 涉及文件：
- `src/modules/chat-session/store/sessionStore.ts:262`
- `src/modules/chat-session/store/sessionStore.ts:1192`
- `src/modules/chat-session/store/index.ts:16`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split createSessionStore's body along the command / rows / window / outline concerns into the existing sibling modules (or new ≤260-line siblings), keep index.ts's three re-exports, cap sessionStore.ts at ≤400 lines, and prove no new package/class cycles plus unchanged store tests.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-chat-session-store-60-entities-1200-line-file` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-18T03:02:08.651Z

## 处置与证据

复核：finding 属实。拆分前 `sessionStore.ts` 1200 行，`createSessionStore` 一个工厂约 930 行，同目录兄弟最大 260 行。

处置：**修掉**（不是「已有机制在管」）。把工厂体内的命令按职责搬进同目录兄弟模块，状态留在 store shell：

- `sessionStoreContext.ts`（51）：命令组共用的 `SessionStoreContext`（getSlot / findSlot / notify / older-page failure 读写）与 `enqueueHistoryMutation`；
- `sessionStoreHistoryRead.ts`（185）：有界的持久尾页对账 `refreshLatestSlotFromServer`；
- `sessionStoreHistoryCommands.ts`（244）：`fetchFromServer` / `readFullTranscript` / `fetchMore` / `refreshLatestFromServer` / `jumpToLatest`；
- `sessionStoreStreamCommands.ts`（152）：`updateStreaming` / `finalizeStreaming` / `addResidentPending`；
- `sessionStoreRealtimeCommands.ts`（167）：`appendRealtime` / `truncateAt`；
- `sessionStoreDeliveryCommands.ts`（132）：`applyCommandLifecycle` / `applyDeliveries`；
- `sessionStoreWindowCommands.ts`（206）：`loadWindowAround` / `fetchScrubWindow` / `applyScrubWindow` / `loadBefore` / `loadAfter`。

slot map、listener 集合、older-page failure 读取仍由 `createSessionStore` 每次调用创建；没有任何模块级 `Map`/`Set`。全部新文件 ≤260 行，`sessionStore.ts` 1200→251 行（≤400 的判据）。`index.ts` 三个 re-export 未改。

实跑读数（worktree，实现提交 `12fd9bacd`）：

- `wc -l`：sessionStore.ts=251；新文件 51/132/152/167/185/206/244，均 ≤260。
- `npx tsc --noEmit -p tsconfig.json`：exit 0；`-p server/tsconfig.json`：exit 0；`-p scripts/tsconfig.json`：exit 0。
- `npx vitest run src/modules/chat-session/tests`：9 files / 51 tests passed（含 `sessionStore.test.ts` 2/2）。
- `npx vitest run src/modules/chat/hooks/tests/sessionLifecycleScenario.test.tsx src/modules/chat/tests/pendingDeliveriesSnapshot.test.tsx src/modules/chat/tests/sessionMessageReconciliation.test.ts src/modules/chat/tests/activityIndicatorResponsive.test.tsx`：4 files / 49 tests passed。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/architecture-ratchet-pin-freshness.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts`：28 pass / 0 fail；`architecture-ratchet-instrument-repair.test.ts`：6 pass / 0 fail。
- 文件级 SCC 读数：`(file-tree) src files=990 edges=3131 sccs=[2]`，SCC[2] 仍是基线里唯一的 `readableZoom.ts`/`svgViewport.ts`；新模块无新环。
- 架构棘轮按实测下调（只降不升）：`oversizeFiles[sessionStore.ts] 1224→251`、`lineBudget.grandfathered[sessionStore.ts] 1200→251`、`lineBudget.totalLines 314253→313304`。
- `registry-bare-filename-scan --check`：exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan …`。这是扫描器自身的 canary：本仓库 `plugin/scripts/` 没有 quay 的扫描脚本/载体，develop 上同样 exit 1（非本改动引入）；机械 fan-in 对该树记 `dead-set-check: not-applicable`。未新增 carrier。

ADR-007 暗轴读数：

L_G frontend-import-cycle-budget: fileSccs=1 pinned=1 newFileSccs=0
L_D architecture-lineBudget: total=313304 pinned=313304

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-chat-session-store-60-entities-1200-line-file`（routine `architecture-analysis`，runId `architecture-analysis-1797562928651`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-session/store/sessionStore.ts`
- `src/modules/chat-session/store/index.ts`
- `src/modules/chat-session/store/sessionStoreContext.ts`
- `src/modules/chat-session/store/sessionStoreHistoryRead.ts`
- `src/modules/chat-session/store/sessionStoreHistoryCommands.ts`
- `src/modules/chat-session/store/sessionStoreStreamCommands.ts`
- `src/modules/chat-session/store/sessionStoreRealtimeCommands.ts`
- `src/modules/chat-session/store/sessionStoreDeliveryCommands.ts`
- `src/modules/chat-session/store/sessionStoreWindowCommands.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-chat-session-store-60-entities-1200.md`
