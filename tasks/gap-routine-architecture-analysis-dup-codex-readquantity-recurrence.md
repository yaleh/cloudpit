---
id: gap-routine-architecture-analysis-dup-codex-readquantity-recurrence
title: "architecture-analysis: Loose-threshold archguard duplicate group
  bcd021ae77018633 (58 tokens / 4 statements / 7 lines) still pairs the codex
  session normalizer's private readQuanti"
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
Loose-threshold archguard duplicate group bcd021ae77018633 (58 tokens / 4 statements / 7 lines) still pairs the codex session normalizer's private readQuantity with the hoisted shared/readNumericQuantity introduced by the 2026-12-01 dup-token-quantity task — a third site the hoist missed, so the 'unknown is not zero' rule is stated twice and the shared file's documented consumer list is stale.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796644427473` · ts `2026-12-07T11:53:47.473Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readQuantity`、`readNumericQuantity`
- 涉及文件：
- `server/modules/providers/list/codex/sessions/codex-token-usage-normalization.ts:36`
- `shared/readNumericQuantity.ts:30`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Import readNumericQuantity from '@shared/readNumericQuantity.js' in codex-token-usage-normalization.ts and delete the local readQuantity; AC: 0 local `function readQuantity` declarations in that file, a fresh loose-threshold detectDuplicates over src/server/shared returns no group containing shared/readNumericQuantity.ts, and the codex token-usage tests plus npm run typecheck exit 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-07T11:53:47.473Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-codex-readquantity-recurrence`（routine `architecture-analysis`，runId `architecture-analysis-1796644427473`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Verification
- `grep -c "function readQuantity" server/modules/providers/list/codex/sessions/codex-token-usage-normalization.ts` → 0；该文件改为 `import { readNumericQuantity } from '@shared/readNumericQuantity.js'`，7 处调用点全部换用共享实现。
- Fresh loose-threshold archguard `detectDuplicates` over `src`/`server`/`shared`（`minStatements=2`, `minTokens=40`, `includeTests=false`, archguard 0.1.45）：develop 基线命中 group `bcd021ae77018633`（58 tokens / 4 statements / 7 lines，成员 `codex-token-usage-normalization.ts:36` + `shared/readNumericQuantity.ts:30`）；修复后 `total_groups=44` 且含 `shared/readNumericQuantity.ts` 的 group 数为 0（基线 `total_groups=45`）。
- L_G archguard detectDuplicates: total_groups=44 groups_containing_readNumericQuantity=0 scanned_functions=17599
- `tsx --test server/modules/providers/tests/codex-sessions.test.ts` → 16/16 pass（含 "Codex history and the token-usage endpoint describe the same snapshot"）。
- `tsx --test server/modules/providers/tests/provider-token-usage.service.test.ts` → 22/22 pass。
- `npm run typecheck` → exit 0（tsconfig.json + server/tsconfig.json + scripts/tsconfig.json 三个项目全绿）。
- `shared/readNumericQuantity.ts` 的 Consumers 文档列表已补齐第三个消费者，不再 stale。

## Touches
- `server/modules/providers/list/codex/sessions/codex-token-usage-normalization.ts`
- `shared/readNumericQuantity.ts`
- `tasks/gap-routine-architecture-analysis-dup-codex-readquantity-recurrence.md`