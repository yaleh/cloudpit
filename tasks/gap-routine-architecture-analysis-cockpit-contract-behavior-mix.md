---
id: gap-routine-architecture-analysis-cockpit-contract-behavior-mix
title: "architecture-analysis: modules/cockpit/contract is 13 files / 52
  entities (the only >=50-entity package across src, server and shared) with
  fanIn 112 / fanOut 123, and the 'contrac"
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
modules/cockpit/contract is 13 files / 52 entities (the only >=50-entity package across src, server and shared) with fanIn 112 / fanOut 123, and the 'contract' package also carries 4,516 lines of controller, descriptor and derivation behaviour led by the 1,703-line createCockpitCardController factory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796558004515` · ts `2026-12-06T11:53:24.515Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`createCockpitCardController`、`cockpitCardsReading`、`cockpitColumnFrameFor`、`cockpitCardDescriptor`、`cockpitCardStateKey`
- 涉及文件：
- `src/modules/cockpit/contract/cockpitCardController.ts:876`
- `src/modules/cockpit/contract/cockpitColumnController.ts:79`
- `src/modules/cockpit/contract/cockpitCardDescriptors.ts:129`
- `src/modules/cockpit/contract/cockpitCardDerived.ts:83`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Move the controller factories and card/column derivation into a behaviour leaf (cockpit/contract/controllers or cockpit/derive), leaving types, constants and labels in contract; AC: archguard reports contract fileCount <= 8 and entityCount <= 30, the cockpit vitest suite is green, and frontend-import-cycle-budget groups are unchanged.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-06T11:53:24.515Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `cockpit-contract-behavior-mix`（routine `architecture-analysis`，runId `architecture-analysis-1796558004515`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/cockpit/contract/cockpitCardController.ts`
- `src/modules/cockpit/contract/cockpitColumnController.ts`
- `src/modules/cockpit/contract/cockpitCardDescriptors.ts`
- `src/modules/cockpit/contract/cockpitCardDerived.ts`
- `tasks/gap-routine-architecture-analysis-cockpit-contract-behavior-mix.md`