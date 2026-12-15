---
id: gap-routine-architecture-analysis-god-package-agy-sessions-history-edit-cluster
title: "architecture-analysis: Fresh archguard scope bcc56acf (generatedAt
  2026-12-15T16:24:40Z, staleness=fresh @ HEAD 230496aee7be):
  modules/providers/list/agy/sessions = 16 direct files"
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
Fresh archguard scope bcc56acf (generatedAt 2026-12-15T16:24:40Z, staleness=fresh @ HEAD 230496aee7be): modules/providers/list/agy/sessions = 16 direct files / 68 entities / fanIn 10 / fanOut 138, tripping highFanIn+highFanOut+tooManyEntities; 8 of the 16 files (7 agy-session-history-edit.* + agy-transcript-format, 1,610 LOC) form a self-contained subgraph whose only outbound imports are among themselves, and the remaining 8 files (2,079 LOC) import it one-way.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797351818981` · ts `2026-12-15T16:23:38.981Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-agy-sessions-history-edit-cluster`
- 观测符号：`createAgySessionHistoryEditService`、`AgyForkProvider`、`planForkCut`、`verifyCommitted`
- 涉及文件：
- `server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts:83`
- `server/modules/providers/list/agy/sessions/agy-session-history-edit.fork.ts:1`
- `server/modules/providers/list/agy/sessions/agy-fork.provider.ts:62`
- `server/modules/providers/list/agy/sessions/agy-transcript-format.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract agy-session-history-edit.{service,fork,formats,gate,protobuf,search,verify}.ts plus agy-transcript-format.ts into sessions/history-edit/ as a leaf (no import back into sessions/), leaving 8 direct files; AC: sessions fileCount<20 and entities<50, history-edit has zero outbound imports to its parent, and archguard package granularity still reads maxScc=1 (no new directory SCC).

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-agy-sessions-history-edit-cluster` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-15T16:23:38.981Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-agy-sessions-history-edit-cluster`（routine `architecture-analysis`，runId `architecture-analysis-1797351818981`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts`
- `server/modules/providers/list/agy/sessions/agy-session-history-edit.fork.ts`
- `server/modules/providers/list/agy/sessions/agy-fork.provider.ts`
- `server/modules/providers/list/agy/sessions/agy-transcript-format.ts`
- `tasks/gap-routine-architecture-analysis-god-package-agy-sessions-history-edit-cluster.md`