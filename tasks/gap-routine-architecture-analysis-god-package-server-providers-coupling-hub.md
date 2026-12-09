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
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-server-providers-coupling-hub`（routine `architecture-analysis`，runId `architecture-analysis-1796817371148`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence
处置：修掉（god-package split），实现提交 `be007206c`（task branch `task/gap-routine-architecture-analysis-god-package-server-providers-coupling-hub`）。

- 载体复核：`.quay/routine-findings.jsonl` 的 finding（runId `architecture-analysis-1796817371148`）所指 13 个 agy 根文件确实同居 `server/modules/providers/`（16 direct files / 38 exported entities，用与 finding 相同口径：exported function/class/const-arrow 计数，实测 38）。
- 处置：13 个 agy-* 文件移入 `server/modules/providers/agy/`，新增 `agy/index.ts` barrel；`providers/index.ts` 与 `provider.routes.ts` 改走新路径；5 个既有 agy 测试改指新路径。
- `providers/` direct files = 3（`index.ts`、`provider.registry.ts`、`provider.routes.ts`），≤ 8；direct exported entities = 0，≤ 30（实测命令：`find server/modules/providers -maxdepth 1 -type f -name '*.ts'`；`grep -hcE '^export (async )?function …|^export (abstract )?class …|^export const … =>' server/modules/providers/*.ts`）。
- agy barrel exports 不变：`providers/index.ts` 仍导出 `agySettingsRoutes`、`createAgySettingsModule`、`createAgySettingsOperations`、`createAgySettingsSource` 及类型 `AgySettingsSource`、`AgySettingsSourceOptions`、`AgyServiceProfileReading`、`AgyServiceProfilesReading`；barrel 另导出路由层消费的 `prepareSessionLaunchSelection`、`readActiveAgyServiceProfileId`、`recordSessionModelSelection`、`registerAgyProfileSessionRoutes`。
- `npm run typecheck` → exit 0。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-settings.test.ts server/modules/providers/tests/agy-custom-endpoint.test.ts server/modules/providers/tests/agy-profile-model-catalog.test.ts server/modules/providers/tests/agy-profile-session-rebind.test.ts server/modules/providers/tests/agy-session-profile-binding.test.ts` → tests 27 / pass 27 / fail 0。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider.routes.test.ts server/modules/providers/tests/providers-websocket-cycle.test.ts` → tests 7 / pass 7 / fail 0（provider.registry 经路由与循环判据实跑）。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts` → tests 14 / pass 14 / fail 0，摘要行 `sccs=[]`；目录图仍无环（`modules/providers -> modules/providers/agy` 单向，subpackage 的 out-edge 指向 database/session-hosts/providers/services/list-agy-host/shared，无回边）。`modules/providers/agy` 已同时登记进 AC-394 manifest pin 与 baseline JSON（nodeCount 114 -> 115）。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-goal-exit-gate.test.ts` → tests 3 / pass 3 / fail 0（GOAL-053 exit-gate 目录 pin 与 JSON 同批登记）。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → tests 6 / pass 6 / fail 0（`provider.routes.ts` 行数保持 1186，未上调基线）。
- `npx oxlint` 覆盖全部改动文件 → 0 输出（无 warning）。
- 旁证：`server/modules/settings/tests/codex-model-providers-settings.test.ts`（经 `settings.routes -> providers 根 barrel` 装载）→ tests 10 / pass 10 / fail 0。

ADR-007 dark-axis record：
- L_G server-import-cycle-budget: sccs=[] directoryCycles=0 nodeCount=115

## Touches
- `server/modules/providers/agy/index.ts`
- `server/modules/providers/agy/agy.module.ts`
- `server/modules/providers/agy/agy-profile-model-catalog.ts`
- `server/modules/providers/agy/agy-profile-session-routes.ts`
- `server/modules/providers/agy/agy-session-profile-binding.ts`
- `server/modules/providers/agy/agy-settings-legacy.ts`
- `server/modules/providers/agy/agy-settings-operations.ts`
- `server/modules/providers/agy/agy-settings-projection.ts`
- `server/modules/providers/agy/agy-settings-routes.ts`
- `server/modules/providers/agy/agy-settings.schema.ts`
- `server/modules/providers/agy/agy-settings-secrets.ts`
- `server/modules/providers/agy/agy-settings-service.ts`
- `server/modules/providers/agy/agy-settings-store.ts`
- `server/modules/providers/agy/agy-settings-validation.ts`
- `server/modules/providers/index.ts`
- `server/modules/providers/provider.registry.ts`
- `server/modules/providers/provider.routes.ts`
- `server/modules/providers/tests/agy-custom-endpoint.test.ts`
- `server/modules/providers/tests/agy-profile-model-catalog.test.ts`
- `server/modules/providers/tests/agy-profile-session-rebind.test.ts`
- `server/modules/providers/tests/agy-session-profile-binding.test.ts`
- `server/modules/providers/tests/agy-settings.test.ts`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-server-providers-coupling-hub.md`
