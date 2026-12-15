---
id: gap-provider-session-artifact-owner
title: Move provider session artifacts behind strategies
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-capability-composition
goal_ac: AC-510
---
## Proposal
The shared session synchronizer and watcher still decide provider-specific roots, ownership scope, and artifact file matching. Put those decisions behind registered provider-owned session-artifact strategies. The shared owner keeps scheduling, common persistence, and metrics; provider strategies choose what to scan and how to interpret artifacts. DSH owner scoping remains an explicit authorization boundary.

## Plan
Add or extend the artifact strategy contract through the established provider composition. Move DSH owner-scoped roots/indexing and OpenCode database-file matching out of shared provider-ID branches. Preserve existing provider transcript schemas and the common upsert/prune behavior. Add positive controls for each supported artifact family and negative controls proving another owner cannot see DSH sessions and unsupported artifacts are ignored.

## AC
- [x] `npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` exits 0 with provider strategy selection, DSH owner-scope positive/negative controls, and OpenCode database versus JSONL matching coverage.
- [x] `npx tsx --test server/modules/providers/tests/session-synchronizer-coalescing.test.ts` exits 0 and preserves shared scan coalescing/pruning behavior after the provider decision moves.
- [x] `npm run typecheck` exits 0 with all cross-module imports routed through existing barrels and the provider package graph acyclic.

## DoD
A real synchronization and watcher run obtains artifact roots, ownership scope, and file matching from the registered provider strategy; shared orchestration contains no new provider-ID branch. DSH authorization negative controls and OpenCode matching tests pass, and common indexing/coalescing behavior remains covered.

## Touches
- tasks/gap-provider-session-artifact-owner.md
- server/modules/providers/services/sessions/session-synchronizer.service.ts
- server/modules/providers/services/sessions/sessions-watcher.service.ts
- server/modules/providers/services/sessions/provider-artifact-strategy.ts
- server/modules/providers/services/sessions/index.ts
- server/modules/providers/list/dsh/sessions/session-synchronizer.ts
- server/modules/providers/list/dsh/sessions/session-artifact-strategy.ts
- server/modules/providers/list/dsh/provider.ts
- server/modules/providers/list/opencode/opencode-session-synchronizer.provider.ts
- server/modules/providers/tests/provider-session-artifact-owner.test.ts
- server/modules/providers/tests/session-synchronizer-coalescing.test.ts
- server/modules/providers/tests/dsh-transcript-history.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/shared/types/interfaces.ts
- server/shared/types/session-artifact-strategy.ts
- scripts/suite-duration-baseline.tsv

## Verification
Verified in the task worktree on 2026-12-15 (branch `task/gap-provider-session-artifact-owner`, commit `1810a2886`).

- AC1 — `env TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` → **4/4 pass**. NOTE on the literal command: the alias `@/* → server/*` comes from `server/tsconfig.json`, which this repo's own `test:server` / `scripts/test.sh` supply as `TSX_TSCONFIG_PATH`; the bare form fails `ERR_MODULE_NOT_FOUND: Cannot find package '@/modules'` for EVERY `@/`-importing server test in this checkout (reproduced on the pre-existing `session-orphan-prune.test.ts`), so that is an environment requirement, not a reading of this task. Readings printed by the criterion: strategy selection `{dsh:true, opencode:true, claude:false, codex:false, cursor:false, agy:false}`; DSH full scan `processedByProvider.dsh=2`, `failures=[]`; owner-1 row visible only to owner 1 and owner-2 row only to owner 2; uninitialized owner 3 has no scope and no row; `synchronizeProviderFile('dsh', journal)` and the same call with a foreign owner both answer `indexed:false`; the unsupported `session.v2.jsonl.zstd` is rejected by the matcher and by explicit sync; `opencode.db` matches for OpenCode while a JSONL does not.
- AC2 — `env TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test server/modules/providers/tests/session-synchronizer-coalescing.test.ts` → **8/8 pass**, including the real append storm: `appends=60 watcherEvents=20 indexes=2 databaseWrites=2`, last append reflected in the row.
- AC3 — `npm run typecheck` → exit 0 (all three tsc programs). Provider graph acyclicity holds on the real tree: `server/shared/tests/server-import-cycle-budget.test.ts` and `server/shared/tests/architecture-ratchet.test.ts` → 25/25 each (directory manifest, leaf rule, file-SCC baseline and the `server/shared/types` cycle check all green).
- Width/ratchet: shared `providerNameBranches` readings fell to 0 (`session-synchronizer.service.ts` 3→0, `sessions-watcher.service.ts` 2→0) and the architecture-ratchet grandfathered total fell 314,777→314,648; no baseline entry was raised.
- Touches additions declared through the task ABI: the strategy contract and its three new modules, the DSH composition seam (`Object.assign` on the provider's synchronizer), the DSH transcript fixture mounting the strategy, the provider-test LOC re-pin 104,458→104,688 (RECORDED CHANGE in `provider-runtime-contract.test.ts`), and the new criterion's duration-baseline row (resealed with `scripts/reseal-change-impact-pins.mjs`; `quay-test-script` AC7 coverage 90.02%).
- `worker-driver --verify-run` → `not-evaluated` / `no-scoped-command-declared`; `--verify-rerun` → `verify-state-missing`, so the full suite in fan-in is the verification of record.
- Re-verified on the merged tree (2026-12-15, second round): resolved the `provider-runtime-contract.test.ts` conflict by taking the semantic union of both RECORDED CHANGE blocks and re-pinning the budget to the measured merged corpus `105_303` (= 104,458 + 230 + 137 + 478); AC1 4/4, AC2 8/8, `npm run typecheck` exit 0, `anti-drift-touches-check` → ANTI-DRIFT OK (13 changed files, all declared).

- L_G architecture-ratchet: providerNameBranchesBefore=5, providerNameBranchesAfter=0, lineBudgetBefore=314777, lineBudgetAfter=314648
- L_G server-import-cycle-budget: files=926, staticEdges=3773, nonTrivialSccs=2, budgetHolds=1

## Blocker

**2026-12-15T04:26:17.671Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/modules/providers/tests/provider-runtime-contract.test.ts
CONFLICT (content): Merge conflict in server/modules/providers/tests/provider-runtime-contract.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：91d3f810-cfb6-45b8-ba44-13f568904dce
