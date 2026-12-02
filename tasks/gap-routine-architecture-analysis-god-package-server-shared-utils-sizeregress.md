---
id: gap-routine-architecture-analysis-god-package-server-shared-utils-sizeregress
title: "architecture-analysis: archguard 0.1.45 scope server (bcc56acf, HEAD
  05c77915f): package shared/utils = 8 direct files / 51 entities / fanIn 237 /
  fanOut 21, reason tooManyEntities"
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
archguard 0.1.45 scope server (bcc56acf, HEAD 05c77915f): package shared/utils = 8 direct files / 51 entities / fanIn 237 / fanOut 21, reason tooManyEntities (51>=50) — 4 above the 2026-11-08 post-split reading of 47; providers.ts exports 15 entities, files.ts 10, serialization.ts 10, so the split moved the mass into the child package rather than shrinking it.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796212368793` · ts `2026-12-02T11:52:48.793Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readObjectRecord`、`readOptionalString`、`parseJsonObjectRecord`、`stripAnsiSequences`、`epochMsFromIso`
- 涉及文件：
- `server/shared/utils/providers.ts:10`
- `server/shared/utils/serialization.ts:20`
- `server/shared/utils/files.ts:1`
- `server/shared/utils/workspace.ts:1`
- `server/shared/utils/epoch.ts:13`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Move providers.ts and serialization.ts into shared/utils/providers/ and shared/utils/serialization/ behind re-export indexes so existing specifiers stay stable; AC: detect_god_packages(scope=server) no longer lists shared/utils for tooManyEntities (<=49), no new directory SCC in server-import-cycle-budget.test.ts, server typecheck + tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-02T11:52:48.793Z

## Disposition
修掉（root-cause fix），不是「已有机制在管」：两文件移入子包后 `shared/utils` 直接实体 51 -> 25。

- `server/shared/utils/providers.ts` -> `server/shared/utils/providers/index.ts`（内容原样，相对 import 上移一层）
- `server/shared/utils/serialization.ts` -> `server/shared/utils/serialization/index.ts`（同上）
- `server/shared/utils/index.ts` 的 re-export 指向两个新 index（`@/shared/utils.js` 的公共说明符不变）
- 子包唯一需要的父目录依赖是 `isRecord`；为不形成 `shared/utils <-> shared/utils/providers|serialization` 目录环，`isRecord` 定义搬到叶子 `server/shared/types/ui.ts`（`AnyRecord` 旁），`core.ts` 只做 `export { isRecord } from '../types/ui.js'` 的转发 —— 全树仍只有一处 `isRecord` 声明
- 两个新目录按 AC-394 (c) 的 recorded-change 通道登记进 `server-import-cycle-budget.test.ts` 的 `MANIFEST_PIN` + 对应 baseline JSON，以及 `cloudpit-goal-exit-gate.test.ts` 的 `GATE_DIRECTORY_PIN` + 对应 baseline JSON

读数（archguard 0.1.45，本工作树 `analyze --lang typescript -s server`，package-stats 直读）：
- `shared/utils`: files 8 -> 6, entities 51 -> 25
- `shared/utils/providers`: files 1, entities 15
- `shared/utils/serialization`: files 1, entities 10
- `shared/types`: files 18, entities 20 -> 21（isRecord 迁入，仍 < 50）

## ADR-007 轴读数
- L_D code:doc ratio=0 (docLines=0, codeLines=80, verdict=PASS；`phase-declare.js --ld-reading` on the task diff)
- L_G archguard: cycles=0 (scope server, sccs=[]；file-level SCC pin 不变，见 `server-import-cycle-budget.test.ts` (b)/(j) 全绿)

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-server-shared-utils-sizeregress`（routine `architecture-analysis`，runId `architecture-analysis-1796212368793`）所描述的问题被复核并处置（archguard 复测：`shared/utils` files=6 / entities=25，原 8/51）
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案（已修掉：providers/serialization 移入子包，`shared/utils` entityCount 25 <= 49；`detect_god_packages(scope=server)` 不再因 tooManyEntities 命中）

## DoD
- [x] 上面的判据实跑通过（server `tsc --noEmit -p server/tsconfig.json` exit 0；`server-import-cycle-budget.test.ts` 17/17 绿、`cloudpit-goal-exit-gate.test.ts` 3/3 绿；`shared-utils-helpers` / `strip-ansi-sequences` / `architecture-ratchet` / providers+voice-realtime 相关 63 个用例全绿）
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑（实现与验证均由本 worker 会话执行）

## Touches
- `server/shared/utils/providers/index.ts`
- `server/shared/utils/serialization/index.ts`
- `server/shared/utils/index.ts`
- `server/shared/utils/files.ts`
- `server/shared/utils/core.ts`
- `server/shared/types/ui.ts`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-server-shared-utils-sizeregress.md`

## Blocker

**2026-12-02T12:27:51.046Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=28178 typecheck passed=false end_ms=1796213611620
- run_id：wk-prod-anchor
- session_id：8b615239-74cc-4fcd-a891-9c85813d5a84
