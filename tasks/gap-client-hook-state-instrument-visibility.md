---
id: gap-client-hook-state-instrument-visibility
title: Make the hook-state ratchet see property-access hook calls
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
  - gap-client-session-workspace-owner
goal_ac: AC-520
---
## Proposal

`chatSessionController.ts` still declares 8 `hooks.useState` and 14 `hooks.useRef` (22 state declarations), and the mirror refs (`processingSessionsRef`, `isActiveRef`, `activeSessionIdRef`, …) are the exact "callback sees the latest value" pattern the frontend standard names. The architecture ratchet's `countThroughSyntaxTree` only counts identifier callees, so `hooks.useState` is a property access and contributes 0; the file is absent from `hookStateHeavy`. The workspace migration moved the cluster behind the fake runtime without reducing it, and the instrument cannot see the move. `SessionProtectionContext.tsx` also hand-writes a listener set instead of `createExternalStore`.

## Plan

1. Complete the AC-513 workspace migration first (dependency), so the controller's state is actually owned by the session workspace rather than mirrored.
2. Extend `countThroughSyntaxTree` to count a property-access callee whose property name is `useState`/`useRef`, not only a bare identifier. Keep the syntax-tree pass; do not switch to a text regex.
3. Re-measure. Keep `hookStateHeavy` non-empty (pin an unrelated measured file rather than emptying the map, per the AC2 non-vacuity rule). If `chatSessionController.ts` is still at/above the 20-call threshold, record it as a legacy pin with a RECORDED CHANGE paragraph rather than widening the baseline silently.
4. Replace the hand-written listener set in `SessionProtectionContext.tsx` with `createExternalStore`.
5. Do the ownership migration before tightening the instrument; tightening first would turn the 22-call cluster into a baseline-external violation and force a forbidden baseline widening.

## AC
- [x] `npx tsx --test server/shared/tests/hook-state-instrument-visibility.test.ts` exits 0: the instrument counts property-access `hooks.useState`/`hooks.useRef` calls (positive control), reports the real `chatSessionController.ts` reading, and a synthetic +1 reds.
- [x] `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` exits 0 with `hookStateHeavy` still non-empty.
- [x] `npm run typecheck` exits 0.

## DoD
The mechanical ratchet measures the syntactic form the code actually uses, so relocating a hook body cannot hide a state cluster. The real controller reading is visible and does not widen the baseline; the hand-written listener set is replaced by the shared primitive.

## 验证记录

- AC1 `npx tsx --test server/shared/tests/hook-state-instrument-visibility.test.ts`: pass 4 / fail 0. Positive control runtime form (`hooks.useState`/`hooks.useRef`) = 20 calls at the floor; below-floor = 0; lookalike `useStatefulWidget` = 0; real `chatSessionController.ts` reading = 22 (baseline pin 22); synthetic +1 = 23 and reds `22→23`.
- AC2 `npx tsx --test server/shared/tests/architecture-ratchet.test.ts`: pass 9 / fail 0. `hookStateHeavy` non-empty (5 pins: chatSessionController 22, voiceRealtimeController 62, projectsController 22, legacy CockpitPage 32 / useSidebarController 35); no violation line printed.
- AC3 `npm run typecheck`: exit 0 (client, server, scripts projects).
- Regression: `npx vitest run` over the SessionProtectionProvider importers = 5 files / 23 tests pass; the new test is covered by `scripts/suite-duration-baseline.tsv` (reseal `--check`: coverage 90.08%, row present).
- Touches: `anti-drift-touches-check --merge-target develop` → ANTI-DRIFT OK, 5 actual files all within the 7 declared globs; develop merged into the worktree without conflicts before this reading.
- L_G architecture-ratchet: violations=0 lineBudgetTotal=314226 lineBudgetPinned=314842 hookStateHeavyPins=5 duplicateGroupsServer=0 duplicateGroupsSrc=0 duplicateGroupsShared=0

## Touches
- tasks/gap-client-hook-state-instrument-visibility.md
- server/shared/tests/architecture-ratchet.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/hook-state-instrument-visibility.test.ts (new)
- src/modules/chat-session/hooks/chatSessionController.ts
- src/shared/context/SessionProtectionContext.tsx
- scripts/suite-duration-baseline.tsv