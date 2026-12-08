---
id: gap-routine-architecture-analysis-dup-agy-secret-file-readers
title: "architecture-analysis: archguard group 500cc4ea (103 tokens / 14 lines):
  readAgyProfileSecret and readAgyEndpointSecret are identical
  trim/empty→null/ENOENT→null secret-file reader"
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
archguard group 500cc4ea (103 tokens / 14 lines): readAgyProfileSecret and readAgyEndpointSecret are identical trim/empty→null/ENOENT→null secret-file readers differing only by the AppError code literal, which the normalizer erases.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796730921253` · ts `2026-12-08T11:55:21.253Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readAgyProfileSecret`、`readAgyEndpointSecret`
- 涉及文件：
- `server/modules/providers/agy-settings-store.ts:199`
- `server/modules/settings/agy-custom-endpoint.store.ts:177`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract readSecretFile(secretFile, errorCode) into server/shared/settings and call it from both stores; AC: one try/catch implementation, both stores' secret-read tests green and the two per-surface error codes preserved.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-08T11:55:21.253Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-agy-secret-file-readers`（routine `architecture-analysis`，runId `architecture-analysis-1796730921253`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/agy-settings-store.ts`
- `server/modules/settings/agy-custom-endpoint.store.ts`
- `tasks/gap-routine-architecture-analysis-dup-agy-secret-file-readers.md`