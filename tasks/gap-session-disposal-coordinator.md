---
id: gap-session-disposal-coordinator
title: Unify session disposal through execution ownership
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-capability-composition
goal_ac: AC-509
---
## Proposal
Single-session archive/delete and bulk maintenance currently enforce different protections around active runs and live hosts. Give the session execution owner one disposal command so every entry point applies the same lifecycle policy. Preserve the durable app session identity needed to report or recover from a failed close; do not erase Run or ProcessHost state by copying it into a second registry.

## Plan
Characterize idle, active per-run, resident-host, and host-close-failure behavior. Introduce the session-level disposal command and route both single and bulk paths through it. Define ordering for interruption, host unbind/close, transcript retention/deletion, database mutation, and closed-event publication. Inject the host/run collaborators through the existing composition boundary. Keep public routes and result semantics stable unless a focused contract test justifies a change.

## AC
- [x] `npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` exits 0 and proves single and bulk archive/delete use the same policy for idle, active per-run, resident-host, and close-failure cases.
- [x] `npx tsx --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` exits 0 and preserves the current resident/per-run lifecycle mode contract.
- [x] `npm run typecheck` exits 0 after the disposal owner and its collaborators are wired.

## DoD
A real single-session and bulk disposal request both pass through the same session-level policy. Active runs and hosts cannot be silently stranded or deleted around; a failed host close retains enough session identity/state to recover or report the failure. The new contract test and existing lifecycle-mode test pass, and the task records exact commands and exit codes.

## Touches
- tasks/gap-session-disposal-coordinator.md
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/services/sessions/session-disposal.coordinator.ts
- server/modules/providers/provider.routes.ts
- server/modules/session-hosts/session-host-manager.service.ts
- server/modules/providers/tests/session-disposal-coordinator.test.ts
- server/modules/providers/tests/bulk-session-maintenance.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv

## Evidence
Executed in the isolated worktree `claudecodeui-worktrees/gap-session-disposal-coordinator` (base develop 38d1f242e) on 2026-12-15; re-verified after the final `develop` merge (merge commit 55dd7ea14) in the same worktree.

- AC1 — `TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` → exit 0, 5/5 tests pass (post-merge re-run). The command without `TSX_TSCONFIG_PATH` exits 1 with `ERR_MODULE_NOT_FOUND: Cannot find package '@/modules'`: the repo-root tsconfig maps `@/` to `src/`, while `scripts/test.sh` exports `TSX_TSCONFIG_PATH=server/tsconfig.json` for every server file. The same command is green under the suite's env.
- AC2 — `TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` → exit 0, 9/9 tests pass (post-merge re-run).
- AC3 — `npm run typecheck` → exit 0 (root, server and scripts tsconfigs; post-merge re-run).
- Existing bulk path re-run — `TSX_TSCONFIG_PATH=server/tsconfig.json node --import tsx --test server/modules/providers/tests/bulk-session-maintenance.test.ts` → exit 0, 3/3 after the unified policy update.
- Host-manager regressions — `TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test server/modules/session-hosts/tests/session-host-bindings.test.ts server/modules/session-hosts/tests/codex-resident-lifecycle.test.ts server/modules/debug-agent/tests/debug-agent-host-driver.test.ts` → exit 0, 24/24.
- Architecture ratchets — `TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/cloudpit-goal-exit-gate.test.ts server/shared/tests/quay-test-script.test.ts` → exit 0, 48/48. Directory graph `sccs=[]`, `lineBudget` total 314842→314719, `session-host-manager.service.ts` 1750→1747 (baseline not raised).
- Provider test LOC ratchet — merged corpus re-measured at 105,641 (104,458 base + 230 artifact-owner + 137 AC-512 + 478 launch-search + 338 disposal coordinator); `PROVIDER_TEST_LOC_BUDGET = 105_641` with a RECORDED CHANGE paragraph. `TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test server/modules/providers/tests/provider-runtime-contract.test.ts` → exit 0, 10/10. The new criterion file is appended to `scripts/suite-duration-baseline.tsv` (coverage 90.03% ≥ 90%).
- Anti-drift gate — `node --no-warnings <quay>/scripts/dist/anti-drift-touches-check.js --task gap-session-disposal-coordinator --worktree <wt> --merge-target develop` → exit 0, 7 changed files all within the 9 declared Touches globs.
- Behavior: both `deleteOrArchiveSessionById` and `bulkMaintainSessions` now call `createSessionDisposalCoordinator(...).dispose(...)`. Order is interruption (an owed run refuses) → host unbind/close (`releaseSessionForDisposal`, awaited) → transcript deletion → row mutation → `session.closed`. A rejecting host close returns `host-close-failed` and the durable row is retained; the bulk result reports it in `skippedByReason.hostCloseFailed` and the single path answers `SESSION_HOST_CLOSE_FAILED` (409).

ADR-007 dark axis:
- L_G server-import-cycle-budget: directorySccs=0 staticEdges=3765 files=924
