---
id: gap-routine-architecture-analysis-god-package-providers-services
title: "architecture-analysis: Fresh archguard god-package reading of scope
  bcc56acf: modules/providers/services is 17 files / 29 entities with
  entity-relation fanOut 209 and fanIn 1 (only"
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
Fresh archguard god-package reading of scope bcc56acf: modules/providers/services is 17 files / 29 entities with entity-relation fanOut 209 and fanIn 1 (only the provider registry depends on it) — a one-way hub that also supplies the closing leg of the new providers SCC at session-synchronizer.service.ts:153/:195; it mixes provider-runtime, sessions, MCP and voice/activity services in one flat package.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796944839929` · ts `2026-12-10T23:20:39.929Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`synchronizeDshOwnerSessions`、`DshSessionSynchronizer`、`SessionSynchronizerService`
- 涉及文件：
- `server/modules/providers/services/session-synchronizer.service.ts:1`
- `server/modules/providers/services/sessions.service.ts:1`
- `server/modules/providers/services/provider-runtime.service.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split server/modules/providers/services into services/providers/ (provider-runtime, provider-models, provider-auth, provider-capabilities, provider-commands, token-usage), services/sessions/ (sessions, session-synchronizer, sessions-watcher, session-history-cache, conversations-search) and services/runtime/ with an index barrel; land it together with the cycle fix so the new port replaces the dynamic list/dsh import rather than preserving it.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-10T23:20:39.929Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-providers-services`（routine `architecture-analysis`，runId `architecture-analysis-1796944839929`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/services/session-synchronizer.service.ts`
- `server/modules/providers/services/sessions.service.ts`
- `server/modules/providers/services/provider-runtime.service.ts`
- `tasks/gap-routine-architecture-analysis-god-package-providers-services.md`