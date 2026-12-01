---
id: gap-routine-architecture-analysis-dup-token-quantity-server-and-frontend
title: "architecture-analysis: Byte-identical null/undefined -> Number ->
  Number.isFinite quantity reader (58 normalized tokens) implemented once in the
  server cost view and once in the fr"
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
Byte-identical null/undefined -> Number -> Number.isFinite quantity reader (58 normalized tokens) implemented once in the server cost view and once in the frontend cost surface, so the 'unknown is not zero' rule is stated twice and can drift.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796125937547` · ts `2026-12-01T11:52:17.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readQuantity`、`readTokenQuantity`
- 涉及文件：
- `server/modules/providers/services/sessions/cost-view.ts:158`
- `src/modules/chat-support/modals/CostContent.tsx:35`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Hoist one readNumericQuantity into the repo-root shared/ tree (compiled by both frontend and server tsconfigs per ADR-004 decision 2) and import it from both sites; AC: both files import the shared symbol, the duplication group disappears, and the cost-view/CostContent tests plus both typechecks stay green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-01T11:52:17.547Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-token-quantity-server-and-frontend`（routine `architecture-analysis`，runId `architecture-analysis-1796125937547`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/services/sessions/cost-view.ts`
- `src/modules/chat-support/modals/CostContent.tsx`
- `shared/readNumericQuantity.ts` (new)
- `tasks/gap-routine-architecture-analysis-dup-token-quantity-server-and-frontend.md`

## Evidence
处置：修掉。把两处逐字节相同的 `null/undefined -> Number -> Number.isFinite` 数量读取器合一到仓库根 `shared/readNumericQuantity.ts`（零 import 的叶子，ADR-004 decision 2：根 tsconfig 与 server/tsconfig 都编译 `shared/`），两站点改为引用同一符号。

逐条复核读数（实现提交 d8e67377d）：
- 两站点均 import 共享符号：`cost-view.ts:2` = `import { readNumericQuantity } from '@shared/readNumericQuantity.js'`；`CostContent.tsx:6` = `import { readNumericQuantity } from '@shared/readNumericQuantity'`。
- 两站点本地实现消失：`grep 'const readQuantity\|readTokenQuantity'` 在两文件均无命中；`Number.isFinite(parsed)` 在两文件 0 命中，仅在 `shared/readNumericQuantity.ts` 1 命中 —— 即「unknown is not zero」规则现在只陈述一次，finding 所述 duplication 组不再存在。
- typecheck：`npm run typecheck` exit 0（`tsc --noEmit -p tsconfig.json` 前端 + `-p server/tsconfig.json` 服务端 + `-p scripts/tsconfig.json`）。
- cost-view 测试：`server/modules/commands/tests/commands.test.ts` 16 pass / 0 fail（覆盖 `/cost` -> `buildCostView` 的 session/context/cache 派生与「未报告量不补零」臂）。
- CostContent 测试：`CostContent.test.tsx` 7 pass + `costModalAiTitle.test.tsx` 11 pass = 18 pass / 0 fail。
- 边界 lint：`oxlint` 三个改动文件 exit 0。

该轴仍暗,理由:本任务把同一数量读取规则合一到零出边的 shared 叶子（server 与 src 各引一次），不产生可归属本任务的代码:文档比读数，且新增叶子零出边不可能闭合新的模块依赖环