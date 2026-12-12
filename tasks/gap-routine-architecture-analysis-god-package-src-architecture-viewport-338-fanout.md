---
id: gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout
title: "architecture-analysis: scope 93e0a992: 18 files / 45 entities / 7,129
  lines, fanOut 338 — the highest in src — with PlantUmlGraph.tsx at 1,820 lines
  holding drawing, navigation and"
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
scope 93e0a992: 18 files / 45 entities / 7,129 lines, fanOut 338 — the highest in src — with PlantUmlGraph.tsx at 1,820 lines holding drawing, navigation and interaction together

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797092555516` · ts `2026-12-12T16:22:35.516Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-src-architecture-viewport-338-fanout`
- 观测符号：`PlantUmlGraph`、`useCanvasFitZoom`、`useCanvasPointerInteractions`、`createArchitectureChromeController`
- 涉及文件：
- `src/modules/architecture/render/viewport/PlantUmlGraph.tsx:195`
- `src/modules/architecture/render/viewport/useCanvasPointerInteractions.ts:1`
- `src/modules/architecture/render/viewport/plantUmlNavigation.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split PlantUmlGraph into viewport/drawing/ (SVG render, geometry, plantUmlNavigation/controlArm peers) while keeping interaction hooks in viewport/; the moved file drops below 800 lines so remove its oversizeFiles entry.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-src-architecture-viewport-338-fanout` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-12T16:22:35.516Z

## Evidence
处置：已修掉（拆分落地，非「已注意到」）。

- `PlantUmlGraph.tsx` 1820 → 794 行（< 800），oversizeFiles 条目已从 `server/shared/tests/architecture-ratchet.baseline.json` 移除，并在 note 记 RECORDED CHANGE。
- 新增零出边（除 dom/layout/hooks 共享叶）的 `render/viewport/drawing/` 叶：`PlantUmlGraphView.tsx`、`PlantUmlGraphChrome.tsx`、`PlantUmlGraphOverlays.tsx`、`usePlantUmlFitGeometry.ts`、`usePlantUmlZoomToPackage.ts`、`selectionPaint.ts`，以及搬入的 `plantUmlNavigation.ts`（528）/`plantUmlControlArm.ts`（97），全部 < 800。
- 交互监听保留在 `viewport/`：`useCanvasWheelZoom.ts`、`useEntityHighlightListener.ts`、`useSelectionPaintEffect.ts`；原有 pointer/keyboard/fit-zoom/drawing hooks 未改语义（仅改 drawing 导入路径）。
- 验证读数：
  - `npx tsc --noEmit -p tsconfig.json` 与 `-p server/tsconfig.json`：0 error。
  - `npx vitest run src/modules/architecture/tests`：44 files / 691 tests 全过。
  - `architecture-ratchet.test.ts`：AC1–AC5 全过（`PlantUmlGraph.tsx 1820→0，可下调基线`，条目删除后基线仍成立）。
  - `frontend-import-cycle-budget.test.ts`：目录 / 模块 / 全树文件 / src-shared 实体四层 SCC 与 committed 基线完全一致，无新环（drawing 只单向被 viewport 导入）。
- 进未变：该 finding 是 renderer 内部布局，不改交互语义；e2e 的 `PlantUmlGraph.tsx` 路由字面量仍指向原路径（文件未搬家）。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-src-architecture-viewport-338-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1797092555516`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## ADR-007
该轴仍暗,理由:该拆分只改前端渲染层内部文件布局，不触及 L_D/L_G 评分轴，无可测数值读数。

## Touches
- `src/modules/architecture/render/viewport/PlantUmlGraph.tsx`
- `src/modules/architecture/render/viewport/useCanvasPointerInteractions.ts`
- `src/modules/architecture/render/viewport/plantUmlNavigation.ts`
- `src/modules/architecture/render/viewport/drawing/plantUmlNavigation.ts`
- `src/modules/architecture/render/viewport/plantUmlControlArm.ts`
- `src/modules/architecture/render/viewport/drawing/plantUmlControlArm.ts`
- `src/modules/architecture/render/viewport/drawing/PlantUmlGraphView.tsx`
- `src/modules/architecture/render/viewport/drawing/PlantUmlGraphChrome.tsx`
- `src/modules/architecture/render/viewport/drawing/PlantUmlGraphOverlays.tsx`
- `src/modules/architecture/render/viewport/drawing/usePlantUmlFitGeometry.ts`
- `src/modules/architecture/render/viewport/drawing/usePlantUmlZoomToPackage.ts`
- `src/modules/architecture/render/viewport/drawing/selectionPaint.ts`
- `src/modules/architecture/render/viewport/useCanvasWheelZoom.ts`
- `src/modules/architecture/render/viewport/useEntityHighlightListener.ts`
- `src/modules/architecture/render/viewport/useSelectionPaintEffect.ts`
- `src/modules/architecture/render/viewport/useCanvasDrawingSemantics.ts`
- `src/modules/architecture/render/viewport/useCanvasFitZoom.ts`
- `src/modules/architecture/render/viewport/useCanvasKeyboardNavigation.ts`
- `src/modules/architecture/render/viewport/useCanvasSurfaceBindings.ts`
- `src/modules/architecture/render/viewport/usePlantUmlDrawing.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout.md`
