---
id: gap-routine-architecture-analysis-dup-redact-text
title: "architecture-analysis: `redactDiagnosticsText` and `redactLogText` are
  the same REDACTION_RULES loop (archguard: 49 tokens, 7 lines) in the
  diagnostics service and the log ring, i."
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
`redactDiagnosticsText` and `redactLogText` are the same REDACTION_RULES loop (archguard: 49 tokens, 7 lines) in the diagnostics service and the log ring, i.e. two redaction policies that must not drift.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795780166272` · ts `2026-11-27T11:49:26.272Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`redactDiagnosticsText`、`redactLogText`
- 涉及文件：
- `server/modules/diagnostics/diagnostics.service.ts:139`
- `server/shared/log-ring.ts:163`
- kind：`duplication`
- verdict：`real-duplication`

## Requested action
Move the redaction loop to `server/shared` and have both call it; AC: diagnostics and log-ring tests pass and the group disappears from detect_duplicates.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-27T11:49:26.272Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-redact-text`（routine `architecture-analysis`，runId `architecture-analysis-1795780166272`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/diagnostics/diagnostics.service.ts`
- `server/shared/log-ring.ts`
- `tasks/gap-routine-architecture-analysis-dup-redact-text.md`