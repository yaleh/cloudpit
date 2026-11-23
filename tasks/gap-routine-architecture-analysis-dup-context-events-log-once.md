---
id: gap-routine-architecture-analysis-dup-context-events-log-once
title: "architecture-analysis: The same dedupe-by-reason closure
  (`loggedReasons` Set + early return + log(`${label}: ${reason}: ${detail}`)`)
  is emitted three times inside modules/context"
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
The same dedupe-by-reason closure (`loggedReasons` Set + early return + log(`${label}: ${reason}: ${detail}`)`) is emitted three times inside modules/context-events; only the log label differs, which is exactly the `smallHelperCopies` shape the architecture ratchet tracks.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795434489547` · ts `2026-11-23T11:48:09.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`logOnce`
- 涉及文件：
- `server/modules/context-events/context-event-writer.ts:901`
- `server/modules/context-events/session-blocked-events.ts:192`
- `server/modules/context-events/session-run-events.ts:96`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Hoist a `onceLogger(label)` factory into an existing context-events helper module and pass the label from each event writer.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-23T11:48:09.547Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-context-events-log-once`（routine `architecture-analysis`，runId `architecture-analysis-1795434489547`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/context-events/context-event-writer.ts`
- `server/modules/context-events/session-blocked-events.ts`
- `server/modules/context-events/session-run-events.ts`
- `tasks/gap-routine-architecture-analysis-dup-context-events-log-once.md`