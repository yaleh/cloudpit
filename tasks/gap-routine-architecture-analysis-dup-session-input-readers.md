---
id: gap-routine-architecture-analysis-dup-session-input-readers
title: "architecture-analysis: Both validate args.session as a non-empty string
  and throw McpToolError(INVALID_ARGUMENT,'\"session\" is required and must be a
  non-empty string.') with identi"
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
Both validate args.session as a non-empty string and throw McpToolError(INVALID_ARGUMENT,'"session" is required and must be a non-empty string.') with identical text/shape; only the returned input type name differs (archgroup hash e21fe63d, 10 savable lines), still present after the last round.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795520909231` · ts `2026-11-24T11:48:29.231Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readSessionStartInput`、`readSessionInterruptInput`
- 涉及文件：
- `server/modules/mcp-gateway/tools/sessions/mcp-session-host-control.ts:160`
- `server/modules/mcp-gateway/tools/sessions/mcp-session-lifecycle.ts:337`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Share readRequiredSession(args) in an existing tools/sessions file (not a new tools/<x>/ dir — AC-394 leaf rule) and wrap its result per input type.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-24T11:48:29.231Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-session-input-readers`（routine `architecture-analysis`，runId `architecture-analysis-1795520909231`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/mcp-gateway/tools/sessions/mcp-session-host-control.ts`
- `server/modules/mcp-gateway/tools/sessions/mcp-session-lifecycle.ts`
- `tasks/gap-routine-architecture-analysis-dup-session-input-readers.md`