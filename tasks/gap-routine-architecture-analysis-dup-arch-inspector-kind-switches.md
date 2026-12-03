---
id: gap-routine-architecture-analysis-dup-arch-inspector-kind-switches
title: "architecture-analysis: archguard duplicate group dd628f01e93c4c7e: two
  5-case switch statements over node.kind with identical structure (49 tokens /
  16 lines savable), differing on"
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
archguard duplicate group dd628f01e93c4c7e: two 5-case switch statements over node.kind with identical structure (49 tokens / 16 lines savable), differing only in the returned glyph vs i18n key — two edit sites for one vocabulary.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796298777147` · ts `2026-12-03T11:52:57.147Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`kindGlyph`、`kindLabelKey`
- 涉及文件：
- `src/modules/architecture/render/inspector/ArchitectureInspector.tsx:93`
- `src/modules/architecture/render/inspector/ArchitectureInspector.tsx:111`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Replace both switches with one KIND_TABLE: Record<kind,{glyph,labelKey}> and derive both readers from it; AC: one table definition, kindGlyph/kindLabelKey read it, existing inspector tests unchanged and green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-03T11:52:57.147Z

## Disposition
两处 `switch (node.kind)` 合并为单一 `KIND_TABLE: Readonly<Record<ArchitectureEntityKind, { glyph; labelKey }>>`；`kindGlyph` / `kindLabelKey` 都经 `kindEntry(node)` 从该表读取，词表只在一处维护，缺省 kind 归入 `other` 桶（与原 default 行为一致）。表定义之外不再有 kind 分支。

- L_D archguard detect_duplicates group dd628f01e93c4c7e: totalGroups_before=3 totalGroups_after=2 tokens_before=49 tokens_after=0
- 读数命令：`detectDuplicates(root, ['src/modules/architecture/render/inspector'], {minStatements:2,minTokens:20,includeTests:false,trackedOnly:true})`（runtime import `@yalehwang/archguard@0.1.45`）
- 改前（develop）：groups=3，含 dd628f01e93c4c7e（kindGlyph 93-108 / kindLabelKey 111-126，tokens=49、savableLines=16）；改后（本分支）：groups=2，该组消失
- 通过证据：`npx vitest run src/modules/architecture/tests/dockInspector.test.tsx` 24/24、`i18nArchitectureTabCompleteness.test.ts` 8/8；`npx tsc --noEmit -p tsconfig.json` 绿

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-arch-inspector-kind-switches`（routine `architecture-analysis`，runId `architecture-analysis-1796298777147`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/architecture/render/inspector/ArchitectureInspector.tsx`
- `tasks/gap-routine-architecture-analysis-dup-arch-inspector-kind-switches.md`