---
id: gap-routine-architecture-analysis-god-package-chat-session-store
title: "architecture-analysis: fresh scope 93e0a992 (generatedAt
  2026-12-20T06:47:55Z, staleness=fresh @6a3da871b4f9):
  modules/chat-session/store = 22 files / 77 entities / fanIn 11 / fanO"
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
fresh scope 93e0a992 (generatedAt 2026-12-20T06:47:55Z, staleness=fresh @6a3da871b4f9): modules/chat-session/store = 22 files / 77 entities / fanIn 11 / fanOut 172 — the largest entity bucket in src and the only src package flagged on all four signals (tooManyEntities at default minEntities=50); its files already cluster into session*/sessionWorkspace*/delivery/history families behind a 16-line index.ts

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797749164167` · ts `2026-12-20T06:46:04.167Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-chat-session-store`
- 观测符号：`sessionStore`、`sessionWorkspaceStore`、`sessionStoreDelivery`、`sessionStoreHistoryRead`、`sessionWorkspaceFrames`
- 涉及文件：
- `src/modules/chat-session/store/sessionStore.ts:1`
- `src/modules/chat-session/store/sessionWorkspaceStore.ts:1`
- `src/modules/chat-session/store/index.ts:1`
- `src/modules/chat-session/tests/sessionStore.test.ts:1`
- kind：`god-package`
- verdict：`CONFIRMED`

## Requested action
split into store/session, store/workspace, store/delivery with a shared core leaf, keeping index.ts as the only door; sweep the 29 import sites of 'chat-session/store' and assert archguard_detect_cycles (scope 93e0a992, outputScope package) still returns cycles=[] maxScc=1

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-chat-session-store` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-20T06:46:04.167Z

## 处置与证据
复核（HEAD `6ef1fc704`）：finding 属实、无陈旧快照 —— 已提交树上 `src/modules/chat-session/store/` 正是 22 个文件、目录内 77 个实体（用本仓 `architecture-ratchet.test.ts` 的 archguard 同口径实体计数器复算：22 文件合计 = 77，与 finding 逐字一致；单文件最大 `sessionHistoryOperation.ts`=10、`sessionStoreWindow.ts`=11，**无单文件集中**）。前一任务 `gap-routine-architecture-analysis-god-package-chat-session-store-60-entities-1200`（status done）已把原 1,200 行 / ~930 行 `createSessionStore` 工厂拆成 ≤260 行兄弟文件，故剩余的是扁平目录的「实体桶」上限。

处置：**修掉（split）**，不是「已有机制在管」。按 finding 要求的 shared core leaf 形状，把 22 文件目录按实测无环的文件 DAG 分区为：

- `store/core/`（7 文件 / 36 实体，最底层 sink）：sessionHistoryPage、sessionOutline、sessionStoreJoin、sessionStoreSlot、sessionStoreContext、sessionStoreDelivery、sessionStoreRows；
- `store/session/`（11 文件 / 36 实体）：sessionStore（hub）、sessionStoreWindow、sessionStoreTokenUsage、sessionHistoryOperation、sessionOlderPageRead、sessionStoreHistoryCommands、sessionStoreHistoryRead、sessionStoreDeliveryCommands、sessionStoreRealtimeCommands、sessionStoreStreamCommands、sessionStoreWindowCommands；
- `store/workspace/`（3 文件 / 5 实体）：sessionWorkspaceStore、sessionWorkspaceFrames、sessionWorkspaceStreams；
- `store/index.ts` 仍留在根、仍是唯一 door（三个 star-export 名字不变：sessionHistoryPage / sessionOutline / sessionStore，仅改指到 core/ 与 session/）。

四个实体桶全部落回默认阈值下（每包 ≤36 实体 < minEntities=50、≤11 文件 < 20）。

分区依据（实测文件级 DAG，非拍脑袋）：`workspace → session → core`、`store/index → {session, core}` 为单向层序，无目录 SCC。**delivery 未独立成包**（与 finding 的 `store/delivery` 措辞有偏差，如实记录）：`sessionStoreDelivery` 被 core 的 `sessionStoreRows` 导入、`sessionStoreDeliveryCommands` 被 session 的 `sessionStore` 导入且自身导入 session 的 window/context —— delivery 独立成包会闭合 `core ⇄ delivery` 或 `session ⇄ delivery` 目录环；把 window/context 上提进 core 又会让 core 升到 49 实体贴线。故把纯 delivery helper 落 core、delivery 命令落 session（同一条文件 DAG 的最低位/依赖位），并在此文档化该偏差。

扫到的导入面：仓库内 28 处 `@/modules/chat-session/store/...` 深路径全部重写到新子包（含 `src/modules/chat-session/index.ts` 的 24 行 re-export、hooks 两个文件、5 个测试文件）；`server/shared/tests/provider-session-ownership-architecture.test.ts` 的 `STORE_DIR = 'src/modules/chat-session/store'` 是**递归** walk（`recursiveLines(collectDirectory(STORE_DIR))`），子目录移动后行数读数不变、其 `afterStore > beforeStore` 判据仍成立，无需改。

实跑（worktree `task/gap-routine-architecture-analysis-god-package-chat-session-store`，提交 `c4e0b97c5`）：

- `npx tsc --noEmit -p tsconfig.json`、`-p server/tsconfig.json`、`-p scripts/tsconfig.json`：三者 exit 0。
- `npx vitest run src/modules/chat-session/tests`：10 文件 / 66 测试全绿（含 `sessionStore.test.ts` 2/2、`sessionWorkspaceController.test.ts` 5/5、`chatSessionController.test.ts` 15/15）。
- `bash scripts/server-suite.sh server/shared/tests/architecture-ratchet.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts server/shared/tests/provider-session-ownership-architecture.test.ts`：3/3 pass、fail 0。
- `frontend-import-cycle-budget.test.ts`（与 AC-394 同一 walk/resolver/Tarjan 核）三级读数：file-tree `files=1023 edges=3229 sccs=[2]`，且这两 SCC 仍是基线里唯一的 `modules/architecture/layout/engine/readableZoom.ts` / `svgViewport.ts` 对；src/shared entity `sccs=[]`；15/15 pass ⇒ 本次拆分**未新增**任何目录/模块/文件 SCC。archguard 仪器（scope 93e0a992）在本 worktree 无 `.archguard` 产物、无法直接起 `archguard_detect_cycles`，故用该同一 Tarjan 核的提交内扫描器取读数（同 `gap-routine-architecture-analysis-god-package-chat-session-hooks-regrowth` 先例）。
- 实体复算（本仓 archguard 同口径计数器，拆分前与 finding 的 77 对齐）：拆分后 core 7/36、session 11/36、workspace 3/5、root(index) 1/0。

残余（如实）：`fanIn/fanOut` 是关系口径，目录拆分只把包内关系改写成跨包关系、**不降低**其跨包计数（`god-package-split-lowers-size-not-relation-fanout`）；本任务清掉的是 files/entities 两轴（22/77 → 各包 ≤11/≤36）。若下一轮 archguard 仍以 fanIn/fanOut 关系口径点名某个新叶子，那属关系度量而非文件集中，按既有教训另判。

ADR-007 暗轴读数（本次两轴均明、非暗）：
- L_G frontend-import-cycle-budget: directorySccNew=0 moduleSccNew=0 fileTreeSccs=2 (pinned baseline readableZoom/svgViewport only)
- L_D architecture-ratchet lineBudget: newFileLimit=260 oversizeFilesNew=0

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-chat-session-store`（routine `architecture-analysis`，runId `architecture-analysis-1797749164167`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-session/store/index.ts`
- `src/modules/chat-session/store/core/sessionHistoryPage.ts`
- `src/modules/chat-session/store/core/sessionOutline.ts`
- `src/modules/chat-session/store/core/sessionStoreJoin.ts`
- `src/modules/chat-session/store/core/sessionStoreSlot.ts`
- `src/modules/chat-session/store/core/sessionStoreContext.ts`
- `src/modules/chat-session/store/core/sessionStoreDelivery.ts`
- `src/modules/chat-session/store/core/sessionStoreRows.ts`
- `src/modules/chat-session/store/session/sessionStore.ts`
- `src/modules/chat-session/store/session/sessionStoreWindow.ts`
- `src/modules/chat-session/store/session/sessionStoreTokenUsage.ts`
- `src/modules/chat-session/store/session/sessionHistoryOperation.ts`
- `src/modules/chat-session/store/session/sessionOlderPageRead.ts`
- `src/modules/chat-session/store/session/sessionStoreHistoryCommands.ts`
- `src/modules/chat-session/store/session/sessionStoreHistoryRead.ts`
- `src/modules/chat-session/store/session/sessionStoreDeliveryCommands.ts`
- `src/modules/chat-session/store/session/sessionStoreRealtimeCommands.ts`
- `src/modules/chat-session/store/session/sessionStoreStreamCommands.ts`
- `src/modules/chat-session/store/session/sessionStoreWindowCommands.ts`
- `src/modules/chat-session/store/workspace/sessionWorkspaceStore.ts`
- `src/modules/chat-session/store/workspace/sessionWorkspaceFrames.ts`
- `src/modules/chat-session/store/workspace/sessionWorkspaceStreams.ts`
- `src/modules/chat-session/hooks/useChatRealtimeHandlers.ts`
- `src/modules/chat-session/hooks/useSessionStore.ts`
- `src/modules/chat-session/index.ts`
- `src/modules/chat-session/tests/sessionStore.test.ts`
- `src/modules/chat-session/tests/sessionWorkspaceController.test.ts`
- `src/modules/chat-session/tests/chatSessionController.test.ts`
- `src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts`
- `src/modules/chat-session/tests/transcriptReplayIdempotence.test.ts`
- `server/shared/tests/provider-session-ownership-architecture.test.ts`
- `tasks/gap-routine-architecture-analysis-god-package-chat-session-store.md`
