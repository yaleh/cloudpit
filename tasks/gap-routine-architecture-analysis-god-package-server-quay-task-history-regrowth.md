---
id: gap-routine-architecture-analysis-god-package-server-quay-task-history-regrowth
title: "architecture-analysis: modules/quay is 21 direct files / 50 entities (52
  recursive files, 367 entities, 13,777 lines, fanIn 14 / fanOut 116) — the
  2026-11-09 split left 10 files / "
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
modules/quay is 21 direct files / 50 entities (52 recursive files, 367 entities, 13,777 lines, fanIn 14 / fanOut 116) — the 2026-11-09 split left 10 files / 12 entities with AC fileCount<=20, and the 8-file task-history-report.* family plus the 4-file task-history-generation.* family regrew the package root past it.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797472660140` · ts `2026-12-17T01:57:40.140Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-server-quay-task-history-regrowth`
- 观测符号：`createTaskHistoryReportService`、`createTaskHistoryRefreshService`、`TaskHistoryGenerationResult`、`quayService`
- 涉及文件：
- `server/modules/quay/task-history-report.service.ts:65`
- `server/modules/quay/task-history-report.refresh.service.ts:108`
- `server/modules/quay/task-history-generation.service.ts:36`
- `server/modules/quay/quay.module.ts:137`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract task-history-report.* and task-history-generation.* into a sibling package server/modules/quay-history/ (a real extraction, not a quay/ subdir move, so the anti-relocation ratchet stays honest); AC: archguard package-stats reports modules/quay fileCount<20 and entityCount<50, package-level cycles stay 0, and quay server tests + tsc --noEmit -p server/tsconfig.json are green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-server-quay-task-history-regrowth` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-17T01:57:40.140Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-server-quay-task-history-regrowth`（routine `architecture-analysis`，runId `architecture-analysis-1797472660140`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/quay/task-history-report.service.ts`
- `server/modules/quay/task-history-report.refresh.service.ts`
- `server/modules/quay/task-history-generation.service.ts`
- `server/modules/quay/quay.module.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-quay-task-history-regrowth.md`