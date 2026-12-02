---
id: gap-routine-architecture-analysis-dup-nullable-trimmed-string-ladder
title: "architecture-analysis: Byte-identical empty-to-null trim ladder
  (archguard group c06bc1456840dfef, 42 tokens / 5 lines) in two modules;
  shared/utils/providers.ts readOptionalString"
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
Byte-identical empty-to-null trim ladder (archguard group c06bc1456840dfef, 42 tokens / 5 lines) in two modules; shared/utils/providers.ts readOptionalString maps empty to undefined and serialization.ts readNullableString deliberately preserves whitespace, so neither existing helper matches these call sites.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796212368793` · ts `2026-12-02T11:52:48.793Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`normalizeNullableText`、`readOptionalString`
- 涉及文件：
- `server/modules/database/repositories/notifications/notification-channel-endpoints.ts:30`
- `server/modules/notifications/websocket/desktop-notifications-websocket.service.ts:30`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Add readNullableTrimmedString (string|null) beside readNullableString in server/shared/utils/serialization.ts and import it directly from serialization.js (not the barrel) in both modules; AC: exactly one definition of the ladder, server typecheck green, notification + websocket tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-02T11:52:48.793Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-nullable-trimmed-string-ladder`（routine `architecture-analysis`，runId `architecture-analysis-1796212368793`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## ADR-007 dark-axis
该轴仍暗,理由:本任务只消除重复的 nullable-trim 字符串阶梯，不改变 L_D/L_G 架构读数（无 cycle 变化）。

## Touches
- `server/modules/database/repositories/notifications/notification-channel-endpoints.ts`
- `server/modules/notifications/websocket/desktop-notifications-websocket.service.ts`
- `server/shared/utils/serialization.ts`
- `tasks/gap-routine-architecture-analysis-dup-nullable-trimmed-string-ladder.md`
