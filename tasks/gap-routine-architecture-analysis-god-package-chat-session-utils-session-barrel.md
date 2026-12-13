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

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-chat-session-utils-session-barrel`（routine `architecture-analysis`，runId `architecture-analysis-1797178988721`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-session/utils/session/index.ts`
- `src/modules/chat-session/utils/session/sessionMessagePagination.ts`
- `src/modules/chat-session/utils/session/sessionMessageReconciliation.ts`
- `src/modules/chat-session/utils/session/sendDelivery.ts`
- `tasks/gap-routine-architecture-analysis-god-package-chat-session-utils-session-barrel.md`