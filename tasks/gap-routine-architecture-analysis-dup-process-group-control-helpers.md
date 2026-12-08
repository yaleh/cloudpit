---
id: gap-routine-architecture-analysis-dup-process-group-control-helpers
title: "architecture-analysis: archguard 0.1.45 detect_duplicates (server scope
  bcc56acf, 2026-12-08) returns three byte-identical clone groups — dba3623a (60
  tok), cc1271a9 (92 tok), 139e"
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
archguard 0.1.45 detect_duplicates (server scope bcc56acf, 2026-12-08) returns three byte-identical clone groups — dba3623a (60 tok), cc1271a9 (92 tok), 139e973f (90 tok) — the same kill(-pid,0) probe, group signal and bounded-poll helpers duplicated verbatim in the agy ACP and codex app-server wrappers.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796730921253` · ts `2026-12-08T11:55:21.253Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`isGroupAlive`、`signalGroup`、`waitForGroupEmpty`
- 涉及文件：
- `server/modules/providers/list/agy/acp/agy-acp-process.ts:93`
- `server/modules/providers/list/agy/acp/agy-acp-process.ts:108`
- `server/modules/providers/list/agy/acp/agy-acp-process.ts:126`
- `server/modules/providers/list/codex/app-server/codex-app-server-process.ts:101`
- `server/modules/providers/list/codex/app-server/codex-app-server-process.ts:116`
- `server/modules/providers/list/codex/app-server/codex-app-server-process.ts:134`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract the three helpers into one shared process-group module under server/modules/providers/shared and import from both wrappers; AC: exactly one declaration of each name and both wrappers' existing process-lifecycle tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-08T11:55:21.253Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-process-group-control-helpers`（routine `architecture-analysis`，runId `architecture-analysis-1796730921253`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/agy/acp/agy-acp-process.ts`
- `server/modules/providers/list/codex/app-server/codex-app-server-process.ts`
- `tasks/gap-routine-architecture-analysis-dup-process-group-control-helpers.md`