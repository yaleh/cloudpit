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

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-src-architecture-viewport-338-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1797092555516`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/architecture/render/viewport/PlantUmlGraph.tsx`
- `src/modules/architecture/render/viewport/useCanvasPointerInteractions.ts`
- `src/modules/architecture/render/viewport/plantUmlNavigation.ts`
- `tasks/gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout.md`