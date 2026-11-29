---
id: gap-routine-architecture-analysis-dup-file-exists-helper
title: "architecture-analysis: `fileExists` (`opencode-mcp.provider.ts:20`) and
  `pathExists` (`session-synchronizer.service.ts:15`) are the same
  access()-in-try/catch boolean helper (archg"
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
`fileExists` (`opencode-mcp.provider.ts:20`) and `pathExists` (`session-synchronizer.service.ts:15`) are the same access()-in-try/catch boolean helper (archguard: 71 tokens) duplicated across two server modules.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795780166272` · ts `2026-11-27T11:49:26.272Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`fileExists`、`pathExists`
- 涉及文件：
- `server/modules/providers/list/opencode/opencode-mcp.provider.ts:20`
- `server/modules/providers/services/session-synchronizer.service.ts:15`
- kind：`duplication`
- verdict：`real-duplication`

## Requested action
Hoist one `pathExists` into `server/shared` (or an existing fs helper) and import it in both; AC: a single declaration remains and the opencode/session-synchronizer tests pass.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-27T11:49:26.272Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-file-exists-helper`（routine `architecture-analysis`，runId `architecture-analysis-1795780166272`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/opencode/opencode-mcp.provider.ts`
- `server/modules/providers/services/session-synchronizer.service.ts`
- `tasks/gap-routine-architecture-analysis-dup-file-exists-helper.md`