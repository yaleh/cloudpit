---
id: gap-routine-architecture-analysis-cockpit-workspace-high-fanout
title: "architecture-analysis: modules/cockpit/workspace is 15 files / 31
  entities with 210 outbound cross-package relations and 0 inbound;
  CockpitPage.tsx alone is 1,900 lines and holds t"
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
modules/cockpit/workspace is 15 files / 31 entities with 210 outbound cross-package relations and 0 inbound; CockpitPage.tsx alone is 1,900 lines and holds the page's data/executor wiring.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796471597855` · ts `2026-12-05T11:53:17.855Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`CockpitPage`
- 涉及文件：
- `src/modules/cockpit/workspace/CockpitPage.tsx:281`
- `src/modules/cockpit/workspace/CockpitStage.tsx:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract the page's data/executor wiring into cockpit/workspace/hooks so the page becomes composition; AC: CockpitPage.tsx < 400 lines, cockpit tests green, frontend-import-cycle-budget groups match or shrink.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-05T11:53:17.855Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `cockpit-workspace-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796471597855`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## ADR-007 暗轴读数
- L_D architecture-ratchet: CockpitPage.lines=207, CockpitPage.hookStateCalls=0

## Touches
- `src/modules/cockpit/workspace/CockpitPage.tsx`
- `src/modules/cockpit/workspace/CockpitStage.tsx`
- `src/modules/cockpit/workspace/cockpitRouting.ts`
- `src/modules/cockpit/workspace/CockpitHeader.tsx`
- `src/modules/cockpit/workspace/CockpitProjectStrip.tsx`
- `src/modules/cockpit/workspace/CockpitInitiativesStage.tsx`
- `src/modules/cockpit/workspace/CockpitFooter.tsx`
- `src/modules/cockpit/workspace/hooks/useCockpitPage.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitFleet.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitView.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitViewport.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitFocus.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitWall.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitEcho.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitTimings.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitReport.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitDictation.ts`
- `src/modules/cockpit/workspace/hooks/useCockpitKeyboard.ts`
- `src/modules/cockpit/contract/cockpitFleetPort.ts`
- `tasks/gap-routine-architecture-analysis-cockpit-workspace-high-fanout.md`