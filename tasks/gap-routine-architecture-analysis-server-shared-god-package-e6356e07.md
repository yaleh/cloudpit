---
id: gap-routine-architecture-analysis-server-shared-god-package-e6356e07
title: "architecture-analysis: 20 direct .ts files (archguard tooManyFiles floor
  is fileCount>=20) with 1,561 inbound cross-package relations and only 7
  outbound - a catch-all directory ev"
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
20 direct .ts files (archguard tooManyFiles floor is fileCount>=20) with 1,561 inbound cross-package relations and only 7 outbound - a catch-all directory every server module reaches into.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796385186298` · ts `2026-12-04T11:53:06.298Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`residentRunIsTurn`、`createLogRing`、`applyRedactionRules`、`createSettingsBlockSource`
- 涉及文件：
- `server/shared/index.ts:1`
- `server/shared/types.ts:1`
- `server/shared/utils.ts:27`
- `server/shared/log-ring.ts:193`
- `server/shared/redaction.ts:25`
- `server/shared/settings/settings-file.ts:578`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split into server/shared/types (type vocabulary), server/shared/logging (log-ring + redaction) and server/shared/settings (settings-file + data-root + plugin-scope), keeping index.ts as the only barrel; AC: direct .ts file count under server/shared <= 19.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-04T11:53:06.298Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `server-shared-god-package`（routine `architecture-analysis`，runId `architecture-analysis-1796385186298`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/shared/index.ts`
- `server/shared/types.ts`
- `server/shared/utils.ts`
- `server/shared/log-ring.ts`
- `server/shared/redaction.ts`
- `server/shared/settings/settings-file.ts`
- `tasks/gap-routine-architecture-analysis-server-shared-god-package-e6356e07.md`