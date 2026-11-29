---
id: gap-routine-architecture-analysis-dup-sessions-project-path-queries
title: "architecture-analysis: archguard group fdedf0c1 (14 lines / 61 tokens):
  both methods repeat normalizeProjectPath + the same SESSION_ROW_COLUMNS SELECT
  + normalizeSessionRows; the o"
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
archguard group fdedf0c1 (14 lines / 61 tokens): both methods repeat normalizeProjectPath + the same SESSION_ROW_COLUMNS SELECT + normalizeSessionRows; the only difference is the `AND isArchived = 0` predicate.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795866607403` · ts `2026-11-28T11:50:07.403Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`getSessionsByProjectPath`、`getSessionsByProjectPathIncludingArchived`
- 涉及文件：
- `server/modules/database/repositories/sessions/sessions.db.ts:1244`
- `server/modules/database/repositories/sessions/sessions.db.ts:1263`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Add one private queryByProjectPath(projectPath, includeArchived) helper and delegate both public methods; AC: group fdedf0c1 gone and sessions repository/service tests green with archived-row cleanup still covered.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-28T11:50:07.403Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-sessions-project-path-queries`（routine `architecture-analysis`，runId `architecture-analysis-1795866607403`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/database/repositories/sessions/sessions.db.ts`
- `tasks/gap-routine-architecture-analysis-dup-sessions-project-path-queries.md`