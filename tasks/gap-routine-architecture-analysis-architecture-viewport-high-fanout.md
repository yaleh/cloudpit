---
id: gap-routine-architecture-analysis-architecture-viewport-high-fanout
title: "architecture-analysis: modules/architecture/render/viewport is 18 files
  / 45 entities emitting 338 outbound cross-package relations with 0 inbound; 25
  import statements reach layou"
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
modules/architecture/render/viewport is 18 files / 45 entities emitting 338 outbound cross-package relations with 0 inbound; 25 import statements reach layout/drawing and 18 reach layout/engine.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796471597855` · ts `2026-12-05T11:53:17.855Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`PlantUmlGraph`、`usePlantUmlDrawing`、`useCanvasDrawingSemantics`
- 涉及文件：
- `src/modules/architecture/render/viewport/PlantUmlGraph.tsx:195`
- `src/modules/architecture/render/viewport/usePlantUmlDrawing.ts:120`
- `src/modules/architecture/render/viewport/useCanvasDrawingSemantics.ts:59`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract PlantUmlGraph.tsx's 1,820-line canvas/pointer/semantic logic into the existing viewport hooks and consolidate layout access behind one viewport-local adapter; AC: PlantUmlGraph.tsx < 600 lines, direct import statements into layout/drawing and layout/engine each <= 10, no new directory SCC.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-05T11:53:17.855Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `architecture-viewport-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796471597855`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/architecture/render/viewport/PlantUmlGraph.tsx`
- `src/modules/architecture/render/viewport/usePlantUmlDrawing.ts`
- `src/modules/architecture/render/viewport/useCanvasDrawingSemantics.ts`
- `tasks/gap-routine-architecture-analysis-architecture-viewport-high-fanout.md`