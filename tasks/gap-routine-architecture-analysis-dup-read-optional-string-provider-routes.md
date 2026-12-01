---
id: gap-routine-architecture-analysis-dup-read-optional-string-provider-routes
title: "architecture-analysis: Byte-identical 4-statement
  typeof/trim/empty-to-undefined ladder (53 normalized tokens, archguard
  duplicate group at its 4-statement/30-token floor) — provid"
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
Byte-identical 4-statement typeof/trim/empty-to-undefined ladder (53 normalized tokens, archguard duplicate group at its 4-statement/30-token floor) — provider.routes.ts keeps a private copy of readOptionalString, which server/shared/utils/providers.ts already exports.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796125937547` · ts `2026-12-01T11:52:17.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readOptionalQueryString`、`readOptionalString`
- 涉及文件：
- `server/modules/providers/provider.routes.ts:61`
- `server/shared/utils/providers.ts:20`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Delete the local readOptionalQueryString and import readOptionalString from '@/shared/utils.js'; AC: grep finds exactly one definition of the ladder, provider route tests and server typecheck green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-01T11:52:17.547Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-read-optional-string-provider-routes`（routine `architecture-analysis`，runId `architecture-analysis-1796125937547`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/provider.routes.ts`
- `server/shared/utils/providers.ts`
- `tasks/gap-routine-architecture-analysis-dup-read-optional-string-provider-routes.md`

## ADR-007

- L_D 该轴仍暗,理由:本任务是删除一处重复的 4 句 ladder 并改用既有共享实现,AC 只读 grep 命中数与测试/typecheck 结果,没有可量化的领域数据轴读数。
- L_G 该轴仍暗,理由:本任务只改 provider 路由的私有解析辅助与一处 import,不改模块边界或依赖图(import 目标 @/shared/utils.js 本就存在),未产出新的 ArchGuard 图读数。

## Evidence

- 单一 ladder：`grep -rn "return normalized.length > 0 ? normalized : undefined;" server/` → 仅 `server/shared/utils/providers.ts:26` 一处，count=1。
- 旧符号清零：`grep -rn "readOptionalQueryString" server/ src/ shared/` → 无命中。
- server typecheck：`npx tsc --noEmit -p server/tsconfig.json` → exit 0。
- provider route 测试：`npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/providers/tests/provider.routes.test.ts` → tests 6 / pass 6 / fail 0，exit 0。
- 处置：删除 `provider.routes.ts` 的私有 `readOptionalQueryString`，改为从 `@/shared/utils.js` 导入 `readOptionalString`；31 处调用点行为逐字相同。
