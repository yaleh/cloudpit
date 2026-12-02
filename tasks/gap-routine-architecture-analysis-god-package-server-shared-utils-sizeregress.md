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

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-server-shared-utils-sizeregress`（routine `architecture-analysis`，runId `architecture-analysis-1796212368793`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/shared/utils/providers.ts`
- `server/shared/utils/serialization.ts`
- `server/shared/utils/files.ts`
- `server/shared/utils/workspace.ts`
- `server/shared/utils/epoch.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-shared-utils-sizeregress.md`