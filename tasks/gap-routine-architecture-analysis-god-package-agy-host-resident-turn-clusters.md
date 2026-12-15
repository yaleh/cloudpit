---
id: gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters
title: "architecture-analysis: Fresh scope bcc56acf:
  modules/providers/list/agy/host = 12 direct files / 53 entities (just over the
  50 floor) / fanIn 15 / fanOut 144, tripping all three th"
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
Fresh scope bcc56acf: modules/providers/list/agy/host = 12 direct files / 53 entities (just over the 50 floor) / fanIn 15 / fanOut 144, tripping all three thresholds; the internal graph is two one-way clusters — resident-state+resident-launch are the hub (5 dependents each), turn-failure/turn-model-resolution/turn-settings/host-model-mode/host-update-router import them but are never imported back, and turn-settings imports permission-modes (so that leaf must travel with it).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797351818981` · ts `2026-12-15T16:23:38.981Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-agy-host-resident-turn-clusters`
- 观测符号：`AgyHostDriver`、`AgyHostUpdateRouter`、`AgyResidentSession`、`applyAgyTurnSettings`
- 涉及文件：
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts:131`
- `server/modules/providers/list/agy/host/agy-host-update-router.ts:81`
- `server/modules/providers/list/agy/host/agy-resident-state.ts:1`
- `server/modules/providers/list/agy/host/agy-turn-settings.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract host/resident/ (agy-resident-state.ts, agy-resident-launch.ts) and host/turn/ (agy-turn-*.ts, agy-host-model-mode.ts, agy-host-update-router.ts, agy-permission-modes.ts) as leaves, leaving host-driver/edit-fork/builtin-models/profile-catalog at the root; AC: no child imports the host root, host direct fileCount<10, and package SCC count stays 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-agy-host-resident-turn-clusters` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-15T16:23:38.981Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-agy-host-resident-turn-clusters`（routine `architecture-analysis`，runId `architecture-analysis-1797351818981`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/list/agy/host/agy-host-update-router.ts`
- `server/modules/providers/list/agy/host/agy-resident-state.ts`
- `server/modules/providers/list/agy/host/agy-turn-settings.ts`
- `tasks/gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters.md`