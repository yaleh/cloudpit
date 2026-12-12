---
id: gap-routine-architecture-analysis-god-package-provider-services-20-files
title: "architecture-analysis: scope bcc56acf: 20 files / 32 entities / 8,385
  lines, fanOut 213; sessions.service 1,404, session-conversations-search 1,407
  and provider-runtime 1,284 domin"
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
scope bcc56acf: 20 files / 32 entities / 8,385 lines, fanOut 213; sessions.service 1,404, session-conversations-search 1,407 and provider-runtime 1,284 dominate, while services/runtime and services/sessions subpackages already exist

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797092555516` · ts `2026-12-12T16:22:35.516Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-provider-services-20-files`
- 观测符号：`sessionsService`、`createProviderRuntimeService`、`providerRuntimeService`、`searchConversations`、`sessionConversationsSearchService`
- 涉及文件：
- `server/modules/providers/services/sessions.service.ts:391`
- `server/modules/providers/services/provider-runtime.service.ts:598`
- `server/modules/providers/services/session-conversations-search.service.ts:1161`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Regroup the remaining top-level service files into the existing services/sessions/ (sessions, watcher, conversations search) and services/runtime/ (runtime, models, token usage) subpackages; split the three >1k-line files while moving and lower their oversize baselines.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-provider-services-20-files` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-12T16:22:35.516Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-provider-services-20-files`（routine `architecture-analysis`，runId `architecture-analysis-1797092555516`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/services/sessions.service.ts`
- `server/modules/providers/services/provider-runtime.service.ts`
- `server/modules/providers/services/session-conversations-search.service.ts`
- `tasks/gap-routine-architecture-analysis-god-package-provider-services-20-files.md`