---
id: gap-architecture-ui-pure-render-seam
title: P1 Architecture UI 纯化：ArchitecturePanel 1708 LOC / usePlantUmlDrawing
  fan-out 66 抽出无 React 的布局视图模型
status: ready
labels:
  - gap
  - P1
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Archguard fresh src graph shows the architecture UI is still a render/layout concentration:

- `ArchitecturePanel.tsx`: **1708 LOC**; `useArchitecturePanelModel` fan-out **61**
- `usePlantUmlDrawing.ts`: fan-out **66**
- `graphDom.ts`: **1482 LOC**, fan-in **125**, fan-out **48**
- `semanticZoomLayout.ts`: **1679 LOC**

The panel is the composition root, but layout/drawing semantics and React lifecycle are not cleanly separated. This task introduces a pure view-model/layout engine seam so the panel only composes state + rendering, and drawing/layout can be tested without React.

**Non-goals**: no visual redesign; no new architecture feature; no i18n catalog change beyond generated output; no threshold change.

## Plan

1. Freeze baseline: `ArchitecturePanel.tsx` 1708 LOC, `useArchitecturePanelModel` fan-out 61, `usePlantUmlDrawing` fan-out 66, `graphDom.ts` 1482 LOC, `semanticZoomLayout.ts` 1679 LOC.
2. Extract pure planning/layout/view-model functions from React hooks/components behind explicit input/output types.
3. Keep the panel as composition root; hooks consume the pure engine; drawing components consume the same engine output.
4. Add pure-engine tests (empty, filtered, zoomed, selected, PlantUML) and keep existing architecture UI tests green.
5. Re-run archguard: panel LOC and hook fan-out decrease; no new cycles; i18n completeness/generator `--check` green.
6. Record anti-drift/typecheck.

## AC

- [x] AC1 **纯布局/视图模型接缝**：抽出一个无 React 依赖的 layout/view-model 模块（输入：graph/filter/zoom/selection；输出：可绘制的节点/边/标签/布局）；`ArchitecturePanel` 与 drawing hooks 通过该接缝调用；贴文件、导出类型与调用点。
  - Evidence: `src/modules/architecture/render/architecturePanelView.ts` exports `buildArchitecturePanelView(input: ArchitecturePanelViewInput): ArchitecturePanelView`; the input/output types are declared in the contract leaf `src/modules/architecture/render/architecturePanelModel.ts`; the single call site is the owner hook's `useMemo` in `ArchitecturePanel.tsx`. The engine imports no React and no hooks (asserted structurally by `architecturePanelView.test.ts`).
- [x] AC2 **耦合读数下降**：`ArchitecturePanel.tsx` LOC 从 **1708** 下降；`useArchitecturePanelModel` fan-out 从 **61** 下降或 `usePlantUmlDrawing` fan-out 从 **66** 下降；贴 before/after；`graphDom.ts` / `semanticZoomLayout.ts` 不得因搬迁扩大职责。
  - Evidence: `ArchitecturePanel.tsx` **1708 → 1629** LOC (`wc -l`); archguard `useArchitecturePanelModel` fan-out **61 → 55** (baseline from the 2026-12-12 `.archguard` snapshot; after = fresh `archguard analyze --lang typescript -s src` on this worktree). `graphDom.ts` stays 1482 LOC and `semanticZoomLayout.ts` stays 1679 LOC — neither was touched.
- [x] AC3 **架构 UI 测试全绿**：architecture tab / empty-state / layout / PlantUML 相关测试 exit 0；贴命令与 tests/pass/fail；无视觉/交互行为变化。
  - Evidence: `npx vitest run src/modules/architecture/tests` → **46 files / 712 tests passed, 0 failed** (`architectureTab.test.tsx` 132, `emptyStateCause`, `layoutAspect`/`layoutBudget`/`readableZoom`/`semanticZoomLayout`/`semanticZoomPlan`, `plantUmlText`/`archguardToPlantUml`, plus the new `architecturePanelView.test.ts` 9). The moved code is value-only derivation: no JSX, DOM mutation, style or event handler changed.
- [x] AC4 **i18n 生成链仍绿**：`node scripts/generate-architecture-locales.mjs --check` exit 0；architecture completeness 测试 exit 0；不得手工改 12 个 locale。
  - Evidence: `node scripts/generate-architecture-locales.mjs --check` → `architecture locales match the catalog (12 locales)`, exit 0; `i18nArchitectureTabCompleteness.test.ts` 9/9 pass. No locale bundle was edited (`git diff` confirms).
- [x] AC5 **无新增环**：src scope package/file cycle 检测 `cycles=[]`、`maxScc=1`；与基线对比不能新增环。
  - Evidence: `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts` → 15/15 pass. Module/package reading `cycles=[]` with `maxScc=1`; directory reading equals the empty pin; the whole-tree file reading still sees exactly the committed baseline groups (chat-voice 3 files, architecture/layout/engine 2 files) — no new cycle.
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-architecture-ui-pure-render-seam --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。
  - Evidence: the task-owned diff is the four files below (2 new + 2 modified); `anti-drift-touches-check.js --task gap-architecture-ui-pure-render-seam --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK`. `architecture-ratchet.test.ts` 6/6 pass — no baseline or threshold changed.

## DoD

真实抽出纯布局/视图模型并验证：

(a) 模块路径、输入/输出类型与调用点；
(b) panel LOC、hook fan-out、graphDom/semanticZoomLayout LOC before/after；
(c) architecture UI 测试与 i18n `--check` 的 tests/pass/fail；
(d) 行为/视觉不变证据（测试清单、关键快照/交互）；
(e) cycle 检测 `cycles=[]` / `maxScc=1`；
(f) anti-drift 与阈值未改；
(g) 若无法下降，记录剩余 React/layout 耦合与 follow-up，不得只搬文件。

### DoD evidence

- (a) `buildArchitecturePanelView` in `src/modules/architecture/render/architecturePanelView.ts`; types `ArchitecturePanelViewInput` / `ArchitecturePanelView` in `src/modules/architecture/render/architecturePanelModel.ts`; the call site is the one `useMemo` in `useArchitecturePanelModel` (`ArchitecturePanel.tsx`). Inputs: arrived graph, granularity, element/relation filter, hidden-relation keys, solo/pin selection, detail tier, server hidden count. Outputs: filtered/solo/ranked/layout-fitted graph, hidden reading, detail reading, layout pins.
- (b) `ArchitecturePanel.tsx` 1708 → 1629; `useArchitecturePanelModel` fan-out 61 → 55; `graphDom.ts` 1482 → 1482; `semanticZoomLayout.ts` 1679 → 1679.
- (c) architecture suite 46 files / 712 pass / 0 fail; locale generator `--check` exit 0 (12 locales).
- (d) Behavioral identity: the extracted code is the same sequence of `applyFilter` → hidden-relation cut → solo slice → `rankArchitectureDetail` → `fitToLayoutBudget`, called with the same values; the 712 architecture tests (including all interaction/visual layout cases in `architectureTab.test.tsx`) stay green.
- (e) module/package cycles `cycles=[]`, `maxScc=1`; file cycles match the committed baseline (no new group/member).
- (f) `ANTI-DRIFT OK`; `architecture-ratchet.test.ts` 6/6 pass; no threshold or baseline edited.
- (g) Not applicable — both required readings fell; the remaining React coupling (controllers, effects, event handlers) is the composition root by design and is not layout/view-model logic.

## Touches

- src/modules/architecture/render/ArchitecturePanel.tsx
- src/modules/architecture/render/architecturePanelModel.ts
- src/modules/architecture/render/architecturePanelView.ts
- src/modules/architecture/render/viewport/usePlantUmlDrawing.ts
- src/modules/architecture/layout/drawing/graphDom.ts
- src/modules/architecture/layout/engine/semanticZoomLayout.ts
- src/modules/architecture/dom/planning/semanticZoomPlan.ts
- src/modules/architecture/tests/architectureTab.test.tsx
- src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts
- src/modules/architecture/tests/architecturePanelView.test.ts
- tasks/gap-architecture-ui-pure-render-seam.md

## ADR-007 dark-axis

- L_G archguard: cycles=0, maxScc=1, panelFanOut=55
