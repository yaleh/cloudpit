---
id: gap-routine-architecture-analysis-dup-claude-activity-readrecord-trio
title: "architecture-analysis: Loose-threshold group 3f8985381b34f68a (45 tokens
  / 3 statements / 6 lines, 12 savable lines) holds three byte-identical
  readRecord guards in one package, an"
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
Loose-threshold group 3f8985381b34f68a (45 tokens / 3 statements / 6 lines, 12 savable lines) holds three byte-identical readRecord guards in one package, and the architecture ratchet's smallHelperCopies name set is only isRecord/errorMessage/messageOf/describeError/expandHome so this helper shape grows unmeasured.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796644427473` · ts `2026-12-07T11:53:47.473Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readRecord`
- 涉及文件：
- `server/modules/providers/services/claude-activity/claude-activity-schedules.service.ts:173`
- `server/modules/providers/services/claude-activity/claude-activity-task-reducer.service.ts:253`
- `server/modules/providers/services/claude-activity/claude-turn-phase.service.ts:100`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Hoist one readRecord into a zero-import leaf in the package (e.g. claude-activity-record.ts) and import it from the three services; AC: exactly one `function readRecord` remains under server/modules/providers/services/claude-activity, group 3f8985381b34f68a disappears from a loose-threshold detectDuplicates, claude-activity/provider tests are green, and npm run typecheck exits 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-07T11:53:47.473Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-claude-activity-readrecord-trio`（routine `architecture-analysis`，runId `architecture-analysis-1796644427473`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/services/claude-activity/claude-activity-schedules.service.ts`
- `server/modules/providers/services/claude-activity/claude-activity-task-reducer.service.ts`
- `server/modules/providers/services/claude-activity/claude-turn-phase.service.ts`
- `tasks/gap-routine-architecture-analysis-dup-claude-activity-readrecord-trio.md`