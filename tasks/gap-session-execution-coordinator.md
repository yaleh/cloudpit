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
- [ ] `npx tsx --test server/modules/providers/tests/session-execution-coordinator.test.ts` exits 0 with the four transition arms and the mode-change failure negative control.
- [ ] `npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` exits 0, proving the existing disposal policy is unchanged after delegation.
- [ ] `npm run typecheck` exits 0.

## DoD
One session-level policy decides ordering and failure for start, interrupt, changeMode and dispose. Run status and ProcessHost records stay with their existing owners with no copied state. Both entry points delegate, the disposal arms are unchanged, and the new contract test is red-first and reports exact commands and exit codes.

## Touches
- tasks/gap-session-execution-coordinator.md
- server/modules/providers/services/sessions/session-execution.coordinator.ts (new)
- server/modules/providers/services/sessions/session-disposal.coordinator.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/modules/providers/tests/session-execution-coordinator.test.ts (new)
- server/modules/providers/tests/session-disposal-coordinator.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv
