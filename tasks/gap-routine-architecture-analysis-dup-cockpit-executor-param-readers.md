---
id: gap-routine-architecture-analysis-dup-cockpit-executor-param-readers
title: "architecture-analysis: Two sibling executors in the same package carry
  byte-identical param readers (`requiredString`, only the error prefix differs)
  and the same SESSION_NOT_FOUND"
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
Two sibling executors in the same package carry byte-identical param readers (`requiredString`, only the error prefix differs) and the same SESSION_NOT_FOUND→404/RUN_IN_PROGRESS→409/...→502 switch (named statusForRefusal vs refusalStatus); two structural clone groups at 4 stmts/30 tokens, and neither symbol appears in .quay/routine-findings.jsonl or tasks/.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795434489547` · ts `2026-11-23T11:48:09.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`requiredString`、`statusForRefusal`、`refusalStatus`
- 涉及文件：
- `server/modules/cockpit/cards/cockpit-session-send.executor.ts:47`
- `server/modules/cockpit/cards/cockpit-session-send.executor.ts:62`
- `server/modules/cockpit/cards/cockpit-session-start.executor.ts:377`
- `server/modules/cockpit/cards/cockpit-session-start.executor.ts:168`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Extract one existing-package helper (e.g. a cockpit-executor-params.ts beside the executors) exporting requiredString(params, field, action) and refusalStatus(code); both executors import it — no new package directory.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-23T11:48:09.547Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-cockpit-executor-param-readers`（routine `architecture-analysis`，runId `architecture-analysis-1795434489547`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/cockpit/cards/cockpit-session-send.executor.ts`
- `server/modules/cockpit/cards/cockpit-session-start.executor.ts`
- `tasks/gap-routine-architecture-analysis-dup-cockpit-executor-param-readers.md`