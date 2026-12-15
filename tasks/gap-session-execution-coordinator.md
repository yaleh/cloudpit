---
id: gap-session-execution-coordinator
title: Unify session execution transitions behind one coordinator
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
goal_ac: AC-515
---
## Proposal

Architecture doc 07 (invariant 3) requires one session-level execution policy for start, mode change, interruption and disposal. Only disposal has that owner today: `session-disposal.coordinator.ts` is called by both `deleteOrArchiveSessionById` and `bulkMaintainSessions`. Start (`provider-runtime.service.ts` `run` + `sessionHostManager.trackPerRunTurn`), interrupt (`chat-control.service.ts` `abort`), and mode change (`sessions.service.ts` `switchSessionLifecycleMode`) each re-implement ordering, capability resolution and failure semantics in their own caller.

## Plan

1. Characterise the four transitions: interruption (an owed run refuses), host release, row mutation, and closed-event publication; record where each caller's order and failure handling currently diverge.
2. Add `session-execution.coordinator.ts` — a stateless factory over injected commands (`resolveProviderDescriptor`, `startResident`, `trackPerRun`, `abort`, `switchMode`, `dispose`). The coordinator owns order, capability resolution and failure semantics only; Run and ProcessHost stay their owners and no run/host state is copied.
3. Route `chat-control.service.ts` `abort` and `sessions.service.ts` `switchSessionLifecycleMode` through it; make start enter the same policy through one command while `providerRuntimeService` keeps the resident/per-run choice.
4. Keep the disposal four arms unchanged (idle, active per-run, resident host, host-close-failure) and add a "mode change fails, row is not written" negative control.
5. New test files self-register `server/tsconfig.json` before any `@/` value import so the bare criterion command runs; re-pin `PROVIDER_TEST_LOC_BUDGET` and append the duration-baseline row.

## AC
- [x] `npx tsx --test server/modules/providers/tests/session-execution-coordinator.test.ts` exits 0 with the four transition arms and the mode-change failure negative control.
- [x] `npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` exits 0, proving the existing disposal policy is unchanged after delegation.
- [x] `npm run typecheck` exits 0.

## DoD
One session-level policy decides ordering and failure for start, interrupt, changeMode and dispose. Run status and ProcessHost records stay with their existing owners with no copied state. Both entry points delegate, the disposal arms are unchanged, and the new contract test is red-first and reports exact commands and exit codes.

## Touches
- tasks/gap-session-execution-coordinator.md
- server/modules/providers/services/session-execution.coordinator.ts (new)
- server/modules/providers/index.ts
- server/modules/providers/services/resident-launch-options.service.ts
- server/modules/providers/services/sessions/session-disposal.coordinator.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/modules/providers/tests/session-execution-coordinator.test.ts (new)
- server/modules/providers/tests/session-disposal-coordinator.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv

## ADR-007 深轴记录

- L_G server-import-cycle-budget: directorySccs=0 nodes=130 unresolvedInternal=18 nonLiteralDynamic=2 (budget 19) — measured on the merged task tree after the coordinator import edges; the coordinator sits beside `provider-runtime.service.ts` so the sessions subpackage is not re-imported by its parent (AC-394).

## 验证记录

- `npx tsx --test server/modules/providers/tests/session-execution-coordinator.test.ts` → exit 0 (5/5 pass: start, mode-change, interrupt, dispose arms + the refused-mode-change negative control). Red-first reading on the pre-change tree: exit 1, `ERR_MODULE_NOT_FOUND` for the coordinator module (nothing to import).
- `npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` → exit 0 (5/5 pass: idle, active per-run, resident host, close failure, ordering).
- `npm run typecheck` → exit 0 (root tsconfig + server/tsconfig.json + scripts/tsconfig.json).
- `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → exit 0 (9/9); lineBudget total 314337 ≤ pinned 314842 (re-measured after merging develop).
- `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts` → exit 0 (16/16, measured after merging develop).
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` → exit 0 (10/10; PROVIDER_TEST_LOC_BUDGET re-pinned 106,294 → 106,687 for the new criterion file).
- `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` → exit 0 (20/20; duration-baseline row appended).

## Blocker

**2026-12-15T07:42:35.412Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: # fail 1
- run_id：wk-prod-anchor
- session_id：9b25fdd7-00f6-49ed-8b89-878555e4d1a0
