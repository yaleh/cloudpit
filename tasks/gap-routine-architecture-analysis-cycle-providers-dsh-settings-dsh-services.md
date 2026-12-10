---
id: gap-routine-architecture-analysis-cycle-providers-dsh-settings-dsh-services
title: "architecture-analysis: Fresh archguard package-granularity reading
  (scope bcc56acf, generated 2026-12-11) finds exactly one directory SCC: 3
  packages / 4 edges — dsh-settings/dsh-s"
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
Fresh archguard package-granularity reading (scope bcc56acf, generated 2026-12-11) finds exactly one directory SCC: 3 packages / 4 edges — dsh-settings/dsh-settings-module.ts:4 imports ../services/sessions-watcher.service.js, list/dsh/provider.ts:37 imports ../../dsh-settings/dsh-settings-service.js, and services/session-synchronizer.service.ts:153 and :195 dynamically import @/modules/providers/list/dsh/sessions.js; deleting any one edge drops maxScc 3→1.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796944839929` · ts `2026-12-10T23:20:39.929Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`createDshSettingsModule`、`registerDshOwnerSessionRoot`、`createDshSettingsSource`、`synchronizeDshOwnerSessions`、`DshSessionSynchronizer`
- 涉及文件：
- `server/modules/providers/dsh-settings/dsh-settings-module.ts:4`
- `server/modules/providers/list/dsh/provider.ts:37`
- `server/modules/providers/services/session-synchronizer.service.ts:153`
- `server/modules/providers/services/session-synchronizer.service.ts:195`
- kind：`dependency-cycle`
- verdict：`confirmed`

## Requested action
Break the loop at the dynamic-import leg: extract a provider-agnostic session-synchronizer port under server/shared/ports that the dsh provider registers, so services no longer imports list/dsh/sessions.js; alternatively inject registerDshOwnerSessionRoot into the dsh settings module instead of importing services. Re-run the package-cycle reading to confirm maxScc=1.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-10T23:20:39.929Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `cycle-providers-dsh-settings-dsh-services`（routine `architecture-analysis`，runId `architecture-analysis-1796944839929`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/dsh-settings/dsh-settings-module.ts`
- `server/modules/providers/list/dsh/provider.ts`
- `server/modules/providers/services/session-synchronizer.service.ts`
- `tasks/gap-routine-architecture-analysis-cycle-providers-dsh-settings-dsh-services.md`