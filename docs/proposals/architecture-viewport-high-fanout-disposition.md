# Architecture viewport fan-out finding — disposition (2026-12-05)

Task: `gap-routine-architecture-analysis-architecture-viewport-high-fanout`
(finding `architecture-viewport-high-fanout`, routine `architecture-analysis`,
runId `architecture-analysis-1796471597855`).

The routine's god-package classifier flagged
`src/modules/architecture/render/viewport` (18 files / 45 entities, fanOut 338,
fanIn 0, 25 import statements into `layout/drawing` and 18 into `layout/engine`).
Re-measured with the same archguard 0.1.45 instrument, the readings reproduce
exactly, so the finding is confirmed. It is **not fixed by the suggested
extraction**, for the reasons below.

## Why the suggested action cannot close the finding

- The canvas/pointer/semantic extraction it asks for already happened in
  `300c0adc7`; the remaining 1,820 lines of `PlantUmlGraph.tsx` are props + JSX
  chrome (536 comment lines, a 510-line `return`).
- `PlantUmlGraph.tsx < 600` cannot coexist with the probe's own thresholds:
  moving ~1,220 lines needs new files, but `minFiles=20` leaves room for one
  (18 → 19). A second file adds a `tooManyFiles` reason, and `minEntities=50`
  leaves only five entities of headroom.
- The import-count target is reachable only through a same-package re-export
  adapter, which changes how `dependency` edges are counted but leaves the
  `call`/`dependency` entity relations (and therefore fanOut) intact.
- The classifier's only trigger here is `highFanOut` (`minFanOut=20`). A render
  consumer package necessarily calls `layout/drawing` and `layout/engine`, so
  its fanOut cannot fall below 20 and the finding recurs regardless.
- "0 inbound" is a barrel-resolution artifact: five non-test consumers
  (`ArchitecturePanel`, `ArchitectureRefreshDialog`,
  `architecturePanelReadyView`, `architecturePanelFilters`,
  `architecturePanelReadout`) import through the `render/viewport` barrel,
  which archguard does not traverse.

## Existing mechanisms and where they stop

- `server/shared/tests/architecture-ratchet.test.ts` pins
  `PlantUmlGraph.tsx` at 1,820 lines (shrink-only).
- `server/shared/tests/frontend-import-cycle-budget.test.ts` pins the `src`
  directory / module / file SCCs (viewport is acyclic).
- Neither pins fanIn/fanOut, and neither can require the 1,820-line file to
  shrink. That is the mechanism gap this finding exposes.

## Follow-up (separate task)

Either add a shrink-only fanOut ratchet (baseline 338), or teach the probe not
to classify render consumer leaves with a barrel-artifact `fanIn≈0` as
god-packages. Both need their own task and AC; neither belongs to this gap task.
