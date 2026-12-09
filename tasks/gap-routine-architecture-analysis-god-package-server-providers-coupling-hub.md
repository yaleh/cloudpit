---
id: gap-routine-architecture-analysis-god-package-server-providers-coupling-hub
title: "architecture-analysis: server scope bcc56acf (generatedAt
  2026-12-09T11:58:06Z, staleness=fresh): modules/providers is 16 direct files /
  38 entities / 3,754 LOC with module-graph f"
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
server scope bcc56acf (generatedAt 2026-12-09T11:58:06Z, staleness=fresh): modules/providers is 16 direct files / 38 entities / 3,754 LOC with module-graph fanIn 11 / fanOut 19 and entity-relation fanIn 37 / fanOut 137; 13 of the 16 files are the agy settings/model-profile/session-binding layer while provider.registry.ts + provider.routes.ts are the provider registry — two responsibilities in one flat package.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796817371148` · ts `2026-12-09T11:56:11.148Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`createAgySettingsSource`、`createAgySettingsModule`、`createAgySessionProfileBindingService`、`registerAgyProfileSessionRoutes`、`createAgySettingsOperations`、`createAgySettingsRouter`
- 涉及文件：
- `server/modules/providers/agy-settings-service.ts:1`
- `server/modules/providers/agy-settings-store.ts:1`
- `server/modules/providers/agy-settings.schema.ts:1`
- `server/modules/providers/agy-settings-secrets.ts:1`
- `server/modules/providers/agy-settings-validation.ts:1`
- `server/modules/providers/agy-settings-projection.ts:1`
- `server/modules/providers/agy-session-profile-binding.ts:1`
- `server/modules/providers/provider.registry.ts:1`
- `server/modules/providers/provider.routes.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
extract the agy-* files into server/modules/providers/agy/ (settings store/schema/secrets/validation/projection/operations/routes + profile catalog + session binding) with a barrel; AC: providers/ direct <=8 files and <=30 entities, agy barrel exports unchanged, provider-registry + agy-settings tests green, archguard directory cycles stay 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-09T11:56:11.148Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-server-providers-coupling-hub`（routine `architecture-analysis`，runId `architecture-analysis-1796817371148`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/agy-settings-service.ts`
- `server/modules/providers/agy-settings-store.ts`
- `server/modules/providers/agy-settings.schema.ts`
- `server/modules/providers/agy-settings-secrets.ts`
- `server/modules/providers/agy-settings-validation.ts`
- `server/modules/providers/agy-settings-projection.ts`
- `server/modules/providers/agy-session-profile-binding.ts`
- `server/modules/providers/provider.registry.ts`
- `server/modules/providers/provider.routes.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-providers-coupling-hub.md`