---
id: gap-routine-architecture-analysis-dup-file-index-entry-type-guard
title: "architecture-analysis: Byte-identical 4-statement type guard on
  {name:string,path:string} (archguard group b922a2c5efbd4eea, 69 tokens / 5
  lines) in two sibling hooks; the two cach"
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
Byte-identical 4-statement type guard on {name:string,path:string} (archguard group b922a2c5efbd4eea, 69 tokens / 5 lines) in two sibling hooks; the two caches are deliberately separate, but the wire-shape guard is duplicated rather than shared.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796212368793` · ts `2026-12-02T11:52:48.793Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`isFileTreeSearchIndexEntry`、`isFileIndexEntry`
- 涉及文件：
- `src/modules/file-tree/hooks/useFileTreeSearchIndex.ts:38`
- `src/modules/file-tree/hooks/useProjectFileIndex.ts:38`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Hoist the guard into src/modules/file-tree/utils/ (existing leaf package, 3 files / 8 entities) and import it from both hooks; AC: grep finds exactly one definition of the name/path predicate, tsc --noEmit -p tsconfig.json exit 0, file-tree tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-02T11:52:48.793Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-file-index-entry-type-guard`（routine `architecture-analysis`，runId `architecture-analysis-1796212368793`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence
- 处置：把重复的类型守卫提升为 `src/modules/file-tree/utils/fileIndexEntry.ts` 的单一 `isFileIndexEntry`，两个 hook 均改为 import；两 hook 各自的本地副本删除（types 仍保留各自文档化的语义，仅共享 guard）。
- `grep -rn "function isFileIndexEntry\|function isFileTreeSearchIndexEntry" src/ server/ shared/ --include=*.ts --include=*.tsx` → 仅 `src/modules/file-tree/utils/fileIndexEntry.ts:10` 一处定义。
- `npx tsc --noEmit -p tsconfig.json` → exit 0。
- `npx vitest run src/modules/file-tree` → Test Files 6 passed (6)，Tests 27 passed (27)（含新增 `src/modules/file-tree/tests/fileIndexEntry.test.ts` 2 条）。
- 实现提交：`de13942d9`（task 分支）。

## ADR-007 暗轴记录
该轴仍暗,理由:duplication finding 以 grep 单一定义 + 行为测试复核，未产出 L_D/L_G 数值读数

## Touches
- `src/modules/file-tree/hooks/useFileTreeSearchIndex.ts`
- `src/modules/file-tree/hooks/useProjectFileIndex.ts`
- `src/modules/file-tree/utils/fileIndexEntry.ts`
- `src/modules/file-tree/tests/fileIndexEntry.test.ts`
- `tasks/gap-routine-architecture-analysis-dup-file-index-entry-type-guard.md`
