---
id: gap-routine-architecture-analysis-god-package-src-shared-sizeregress
title: "architecture-analysis: archguard 0.1.45 (scope src 93e0a992, temp
  work-dir): package shared = 15 direct files / 58 entities / fanIn 1342
  relation-edges / fanOut 35, reasons=[highFa"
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
archguard 0.1.45 (scope src 93e0a992, temp work-dir): package shared = 15 direct files / 58 entities / fanIn 1342 relation-edges / fanOut 35, reasons=[highFanIn,highFanOut,tooManyEntities] — the 2026-11-05 split left it at 48 entities, and root regrowth (modelCatalog.ts 7 entities added 2026-11-29, replySuggestionsFailure.ts 2026-11-22, replySuggestionsType.ts + diagnosticsType.ts 2026-11-18) pushed it back over the 50 threshold.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796125937547` · ts `2026-12-01T11:52:17.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`normalizeAssistantCatalog`、`modelRouteKey`、`cn`、`isEditableTarget`、`UserPreferences`
- 涉及文件：
- `src/shared/modelCatalog.ts:94`
- `src/shared/utils.ts:22`
- `src/shared/replySuggestionsFailure.ts:1`
- `src/shared/diagnosticsType.ts:1`
- `src/shared/types.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Convert src/shared/utils.ts (26 exports, 479 importer files) into src/shared/utils/index.ts + concern files so the @/shared/utils specifier is unchanged, and move modelCatalog.ts and replySuggestionsFailure.ts into their own subpackages; AC: evaluateGodPackages(scope=src) no longer lists shared for tooManyEntities (<=49), tsc --noEmit -p tsconfig.json exit 0, frontend-import-cycle-budget.test.ts file-SCC set unchanged, src/shared tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-01T11:52:17.547Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-src-shared-sizeregress`（routine `architecture-analysis`，runId `architecture-analysis-1796125937547`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/shared/modelCatalog.ts`
- `src/shared/utils.ts`
- `src/shared/replySuggestionsFailure.ts`
- `src/shared/diagnosticsType.ts`
- `src/shared/types.ts`
- `tasks/gap-routine-architecture-analysis-god-package-src-shared-sizeregress.md`