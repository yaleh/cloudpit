---
id: gap-routine-architecture-analysis-god-package-chat-session-utils-session-barrel
title: "architecture-analysis: Fresh scope 93e0a992:
  modules/chat-session/utils/session is 22 files / 46 entities / 2,810 LOC with
  fanIn 80 / fanOut 90 and cycleCount 0 (not cycle-constrai"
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
Fresh scope 93e0a992: modules/chat-session/utils/session is 22 files / 46 entities / 2,810 LOC with fanIn 80 / fanOut 90 and cycleCount 0 (not cycle-constrained); index.ts is a 12-export grab-bag barrel over permissions/storage, pagination, delivery, freshness and outline-selector modules. No prior routine finding targets this package as a god-package.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797178988721` · ts `2026-12-13T16:23:08.721Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-chat-session-utils-session-barrel`
- 观测符号：`createActivityFreshness`、`createOutlineState`、`selectOlderHistory`、`deriveActivityDockView`
- 涉及文件：
- `src/modules/chat-session/utils/session/index.ts:1`
- `src/modules/chat-session/utils/session/sessionMessagePagination.ts:1`
- `src/modules/chat-session/utils/session/sessionMessageReconciliation.ts:1`
- `src/modules/chat-session/utils/session/sendDelivery.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split into utils/session/{delivery,history,permissions,freshness} subdirectories each with a narrow barrel, leaving the existing index.ts a thin re-export; AC: fileCount <= 15, the index barrel re-exports <= 6 modules, and no new directory SCC (frontend-import-cycle-budget.test.ts stays green).

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-chat-session-utils-session-barrel` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-13T16:23:08.721Z

## 验证记录
- L_G archguard: cycles=0（scope=src，analyze --no-cache 全新 work-dir `/tmp/ag-session-barrel`；`query --scope src --package-stats` 读到 `modules/chat-session/utils/session` files=4 entities=7，四个叶子各自 files≤8）
- 拆分后 `modules/chat-session/utils/session` 直接文件数 = 4（index.ts + sessionCreation.ts + sessionSelectionReading.ts + liveToolRowUpsert.ts）≤ 15；搬出的 18 个实现文件分别落在 delivery(5)/history(7)/permissions(2)/freshness(4)，每个子目录各有一个窄 barrel `index.ts`。
- 根 barrel `session/index.ts` re-export 模块数 = 5（delivery / freshness / history / permissions / sessionCreation）≤ 6。
- 目录 SCC：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts` → 24/24 pass（directory/module/file/entity 四臂全绿，新子目录无环）。
- 架构棘轮：`server/shared/tests/architecture-ratchet.test.ts` 全绿（per-file pin `moduleMutableState`/`providerNameBranches`/`lineBudget.grandfathered` 已按新路径 re-key，读数不变）。
- 消费方回归：`npx vitest run src/modules/chat src/modules/chat-session` → 205 files / 1764 tests pass；cockpit session 卡片 3 files / 19 tests pass；`scripts/brand-allowlist-check.test.mjs` 11/11 pass。
- `npx tsc --noEmit -p tsconfig.json` 与 `-p server/tsconfig.json` 均通过。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-chat-session-utils-session-barrel`（routine `architecture-analysis`，runId `architecture-analysis-1797178988721`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-session/utils/session/**`
- `src/modules/chat-session/hooks/**`
- `src/modules/chat-session/index.ts`
- `src/modules/chat-session/tests/runtimeCatalogRefreshController.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `scripts/brand-allowlist-check.mjs`
- `scripts/brand-allowlist-check.test.mjs`
- `scripts/contraction-candidates/dead-exports-baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-chat-session-utils-session-barrel.md`
