---
id: gap-routine-architecture-analysis-frontend-shared-types-god-file
title: "architecture-analysis: src/shared/types.ts is a 5,043-line file with 363
  exported declarations, inside a 13-file src/shared package carrying 1,171
  inbound cross-package relations ("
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
src/shared/types.ts is a 5,043-line file with 363 exported declarations, inside a 13-file src/shared package carrying 1,171 inbound cross-package relations (1.7x the next-largest source file, server/index.ts at 2,980).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796471597855` · ts `2026-12-05T11:53:17.855Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`LLMProvider`、`ProviderModelOption`、`ProviderModelsDefinition`
- 涉及文件：
- `src/shared/types.ts:13`
- `src/shared/index.ts:1`
- kind：`god-file`
- verdict：`confirmed`

## Requested action
Split types.ts by domain into sibling leaf modules re-exported from one types barrel (no consumer churn); AC: no single file > 800 lines, export surface preserved, npm run typecheck + sharedLayerIsolation green, package fanIn recorded as residual (not claimed reduced).

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-05T11:53:17.855Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `frontend-shared-types-god-file`（routine `architecture-analysis`，runId `architecture-analysis-1796471597855`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/shared/types.ts`
- `src/shared/index.ts`
- `tasks/gap-routine-architecture-analysis-frontend-shared-types-god-file.md`