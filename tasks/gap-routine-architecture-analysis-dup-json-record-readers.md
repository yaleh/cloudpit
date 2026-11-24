---
id: gap-routine-architecture-analysis-dup-json-record-readers
title: "architecture-analysis: Three byte-identical JSON.parse →
  object-non-array → Record<string,unknown>|null readers across three server
  modules (archgroup hash dae9eb58, 79 tokens/20 s"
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
Three byte-identical JSON.parse → object-non-array → Record<string,unknown>|null readers across three server modules (archgroup hash dae9eb58, 79 tokens/20 savable lines); the done task dup-settings-source-factory-pair explicitly left this 79-token group out of scope, so it is still unaddressed.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795520909231` · ts `2026-11-24T11:48:29.231Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`parseDeployDocument`、`parseFleetJsonObject`、`readJsonRecord`
- 涉及文件：
- `server/modules/observation/producers/project-truth.producer.ts:149`
- `server/modules/quay/cli/quay-fleet-cli.ts:120`
- `server/modules/quay/fleet/quay-fleet-liveness.service.ts:132`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Hoist one parseJsonObjectRecord(text) into an existing shared util (e.g. server/shared/utils) and import it from all three producers.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-24T11:48:29.231Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-json-record-readers`（routine `architecture-analysis`，runId `architecture-analysis-1795520909231`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/observation/producers/project-truth.producer.ts`
- `server/modules/quay/cli/quay-fleet-cli.ts`
- `server/modules/quay/fleet/quay-fleet-liveness.service.ts`
- `tasks/gap-routine-architecture-analysis-dup-json-record-readers.md`