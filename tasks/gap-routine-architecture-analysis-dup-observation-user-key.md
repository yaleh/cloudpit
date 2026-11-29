---
id: gap-routine-architecture-analysis-dup-observation-user-key
title: "architecture-analysis: archguard group 0de39f9b (6 lines / 85 tokens):
  both observation route files declare a byte-identical userKey with the same
  AuthenticatedRequest cast and tri"
status: needs-human
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
archguard group 0de39f9b (6 lines / 85 tokens): both observation route files declare a byte-identical userKey with the same AuthenticatedRequest cast and trim/null handling.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795866607403` · ts `2026-11-28T11:50:07.403Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`userKey`
- 涉及文件：
- `server/modules/observation/observation.routes.ts:34`
- `server/modules/observation/view-events.routes.ts:26`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Move userKey plus the AuthenticatedRequest type into one observation route helper module and import it in both files; AC: group 0de39f9b gone and observation route auth tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-28T11:50:07.403Z

## 处置记录
finding 复核为真：archguard `detectDuplicates`（`@yalehwang/archguard` 0.1.45，`minStatements=5, minTokens=50, includeTests=false`，scope `server`）在 develop 树（5e0e543ec）上复现出目标组 `0de39f9be0d8fe37`（6 行 / 85 tokens；成员 `observation.routes.ts:34-39 userKey` 与 `view-events.routes.ts:26-31 userKey`）。

修法：把 `AuthenticatedRequest` 类型与 `userKey` 函数搬进新叶子 `server/modules/observation/route-auth.ts`，两个路由文件改为 `import { userKey } from './route-auth.js'`。helper 只 import express 类型、不 import auth 模块，observation 模块的 leaf 性质不变。

读数（同一条 `detectDuplicates` 调用，任务 worktree 树）：
- L_D archguard duplicates: groupCount_before=2 groupCount_after=1 targetHash=0de39f9be0d8fe37 targetPresent_before=true targetPresent_after=false controlHash=6fdfe82d486d40bd controlPresent_after=true
（正控：同轮未修的 taskmaster 组 `6fdfe82d486d40bd` 修复后仍在，说明扫描没有空转。）

测试：`npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/observation-routes.test.ts server/modules/observation/tests/view-events.test.ts` ⇒ 12 tests / 12 pass / 0 fail（含两条「no req.user ⇒ 401」用例）。`npx oxlint` 三个改动文件 exit 0。`tsc --noEmit -p server/tsconfig.json` 只剩 `shared/asr/list/sensevoice-core` 的既有 `@falcon/sensevoice/node-production` 红（与本任务无关，由 gap-ac332-typecheck-red-sensevoice-core-falcon-import 负责）。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-observation-user-key`（routine `architecture-analysis`，runId `architecture-analysis-1795866607403`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/observation/observation.routes.ts`
- `server/modules/observation/view-events.routes.ts`
- `server/modules/observation/route-auth.ts` (new)
- `tasks/gap-routine-architecture-analysis-dup-observation-user-key.md`

## Blocker

**2026-11-29T11:57:40.425Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=typecheck: fan-in-ts-typecheck-gate: task gap-routine-architecture-analysis-dup-observation-user-key — Touches cover new/moved .ts files (1); type graph changed
fan-in-ts-typecheck-gate: running ts-typecheck gate in worktree /data/home/yale/work/claudecodeui-worktrees/gap-routine-architecture-analysis-dup-observation-user-key...
fan-in-ts-typecheck-gate: command [FALLBACK (loader-not-found)]: npx tsc --noEmit
fan-in-ts-typecheck-gate: typecheck RED — BLOCKED (exit 1); do NOT fan in on scoped-green alone
fan-in-ts-typecheck-gate: last lines:
shared/asr/list/sensevoice-core/index.ts(24,38): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
shared/asr/list/sensevoice-core/index.ts(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
- run_id：wk-prod-anchor
- session_id：99415ad6-15c5-46c8-85a5-cc2a1f10f337
