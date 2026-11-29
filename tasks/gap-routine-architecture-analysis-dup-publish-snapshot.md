---
id: gap-routine-architecture-analysis-dup-publish-snapshot
title: "architecture-analysis: Three byte-identical (archgroup edc88c23, 32
  tokens) `if(disposed)return; snapshot=next; for(listener of
  listeners)listener()` publish helpers."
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
Three byte-identical (archgroup edc88c23, 32 tokens) `if(disposed)return; snapshot=next; for(listener of listeners)listener()` publish helpers.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795607312212` · ts `2026-11-25T11:48:32.212Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`publish`
- 涉及文件：
- `src/modules/cockpit/cards/cockpitCardStartConversation.ts:167`
- `src/modules/settings/tabs/cockpitSessionStartSettingsController.ts:144`
- `src/modules/settings/utils/codexProvidersController.ts:358`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
Extract a createSnapshotStore<T>() in src/shared and use it for all three.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-25T11:48:32.212Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-publish-snapshot`（routine `architecture-analysis`，runId `architecture-analysis-1795607312212`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/cockpit/cards/cockpitCardStartConversation.ts`
- `src/modules/settings/tabs/cockpitSessionStartSettingsController.ts`
- `src/modules/settings/utils/codexProvidersController.ts`
- `tasks/gap-routine-architecture-analysis-dup-publish-snapshot.md`