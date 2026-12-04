---
id: gap-routine-architecture-analysis-claude-provider-high-fanout
title: "architecture-analysis: 19 files / 9,632 LOC with 360 outbound
  cross-package relations (143 into server/shared, 61 into claude/lifecycle)
  against only 6 inbound - highest fan-out in"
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
19 files / 9,632 LOC with 360 outbound cross-package relations (143 into server/shared, 61 into claude/lifecycle) against only 6 inbound - highest fan-out in the server tree.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796385186298` · ts `2026-12-04T11:53:06.298Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`ClaudeResidentHostDriver`、`queryClaudeSDK`、`ClaudePerRunHostDriver`、`ClaudeResidentStreamBase`
- 涉及文件：
- `server/modules/providers/list/claude/claude-host-driver.provider.ts:678`
- `server/modules/providers/list/claude/claude-runtime.provider.ts:1545`
- `server/modules/providers/list/claude/claude-per-run-host-driver.provider.ts:224`
- `server/modules/providers/list/claude/lifecycle/resident-stream.base.ts:78`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract the shared/transcript-facing adapter behind a claude-local port so the driver directory imports one contract instead of 143 shared relations; AC: package fanOut < 200.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-04T11:53:06.298Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `claude-provider-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796385186298`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/claude/claude-host-driver.provider.ts`
- `server/modules/providers/list/claude/claude-runtime.provider.ts`
- `server/modules/providers/list/claude/claude-per-run-host-driver.provider.ts`
- `server/modules/providers/list/claude/lifecycle/resident-stream.base.ts`
- `tasks/gap-routine-architecture-analysis-claude-provider-high-fanout.md`