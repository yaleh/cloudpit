---
id: gap-provider-session-artifact-test-tsconfig-self-registration
title: Make the provider session artifact criterion run under its literal command
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-510
---
## Proposal

AC-510's criterion is a fixed command string: `npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts`. Read literally, it exits 1 before the first test runs:

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@/modules' imported from
/data/home/yale/work/claudecodeui/server/modules/providers/tests/provider-session-artifact-owner.test.ts
ℹ tests 1 / pass 0 / fail 1
```

The test and its import graph correctly use the server aliases (`@/*` -> `server/*`, declared in `server/tsconfig.json`). A bare `npx tsx` invocation resolves tsconfig from the cwd (repository root), whose `@/*` maps to `src/*`; `src/modules` does not exist, so module loading dies before the contract test can produce a reading. This is the known bare-`tsx` server-test form defect: `scripts/test.sh` always exports `TSX_TSCONFIG_PATH=server/tsconfig.json` for server files.

The earlier task `gap-provider-session-artifact-owner` (done, goal_ac AC-510) did implement the strategy extraction and its four contract tests pass — but its Verification record ran AC1 as `env TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test ...` and explicitly documented that the bare command fails for every `@/`-importing server test. The criterion carries no env prefix, so the driver's independent reading stayed red (`goal evidence: fail, ERR_MODULE_NOT_FOUND`). The earlier fix did not hold as a criterion because the test file depends on an environment variable the criterion never supplies. This task closes that by making the focused test self-contained: it registers the server tsconfig via `register({ tsconfig })` from `tsx/esm/api` before its first aliased dynamic import, so the file runs identically under the bare criterion command and under the suite's `--tsconfig` form.

<!-- dedup-ref --> No in-flight task claims AC-510 (`task_list` search and `tasks/*.md` grep both find only the done `gap-provider-session-artifact-owner`). The granularity instrument reports no peer for the draft Touches (`peers: []`, `mentions: []`). Kept separate from `gap-provider-session-ownership-architecture-closeout` (todo, AC-514): that task owns the architecture closeout documents and its own test file, not this criterion or this test file.

## Plan

1. In `server/modules/providers/tests/provider-session-artifact-owner.test.ts`, before the aliased dynamic imports, add a static `import { register } from 'tsx/esm/api'` and a `register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) })` call, with a comment stating why (the AC's literal command supplies no `--tsconfig` and the root tsconfig maps `@/*` to `src/*`). `tsx` is an existing devDependency and its `./esm/api` export ships type declarations, so this is typecheck-visible. Verified locally in this checkout: both the bare form and the `--tsconfig server/tsconfig.json` form resolve the aliases with the registration in place, and double registration under the suite form is harmless.
2. Keep every existing assertion, fixture and printed reading unchanged. This task repairs executability only; it must not alter the contract the test proves.
3. Fallback if the second registration ever misbehaves: replace it with an inline `registerHooks` alias resolver mapping `@/x` to `server/x` (stripping `.js` to `.ts` when the `.js` file is absent), following `scripts/voice-vad-harness.test.mjs`. Prefer the tsconfig registration because it reuses the real `server/tsconfig.json` mapping instead of duplicating it.
4. Re-pin `PROVIDER_TEST_LOC_BUDGET` in `server/modules/providers/tests/provider-runtime-contract.test.ts` to the new measured provider-test corpus and add a RECORDED CHANGE paragraph in the file's existing convention naming this task and the additive delta. Measure, do not guess, the budget value.
5. Run the literal criterion from the repository root with `TSX_TSCONFIG_PATH` unset, the suite form, the provider runtime contract test and `npm run typecheck`; record the readings in the task. The duration-baseline row for this file already exists, so only reseal it if a gate actually demands a reseal.

## AC

- [x] `env -u TSX_TSCONFIG_PATH npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` exits 0 from the repository root with `pass 4 / fail 0`, and its stdout still prints the registered strategy selection, the DSH authorized-owner vs foreign-owner vs uninitialized-owner readings, the unsupported-artifact rejection and the OpenCode database-vs-JSONL matching.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` exits 0 with `pass 4 / fail 0` (the suite invocation is unchanged by the self-registration).
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` exits 0, including the provider test LOC ratchet against the re-pinned budget, with the additive delta recorded in a RECORDED CHANGE paragraph next to `PROVIDER_TEST_LOC_BUDGET`.
- [x] `npm run typecheck` exits 0.

## DoD

Running AC-510's literal criterion command in this checkout with no environment override exits 0 and its four readings still prove that transcript roots, owner scope, artifact matching and per-artifact indexing come from registered provider strategies, that shared synchronization performs only provider-neutral work, and that DSH authorization negatives hold. The test file is self-contained (no `--tsconfig` flag, no exported environment variable, no harness wrapper required), the suite form stays green, the provider test LOC ratchet is re-pinned with a recorded delta rather than weakened, and no production module changes.

## Touches

- tasks/gap-provider-session-artifact-test-tsconfig-self-registration.md
- server/modules/providers/tests/provider-session-artifact-owner.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts

## Verification

Verified in the task worktree `/data/home/yale/work/claudecodeui-worktrees/gap-provider-session-artifact-test-tsconfig-self-registration` (branch `task/gap-provider-session-artifact-test-tsconfig-self-registration`, commits `8de8b9673` + the develop merge), re-run after `git merge --no-edit develop`.

- Pre-fix reproduction: `env -u TSX_TSCONFIG_PATH npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` → exit 1, `Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@/modules'`. Same command after the change → **exit 0, tests 4 / pass 4 / fail 0**.
- AC1 — literal criterion, `TSX_TSCONFIG_PATH` explicitly unset, from the repository root: exit 0, `tests 4 / pass 4 / fail 0`. Printed readings unchanged: `{"reading":"provider-artifact-strategy-selection","selection":[claude:false, codex:false, cursor:false, opencode:true, codebuddy:false, dsh:true, agy:false]}`; `{"reading":"dsh-owner-scoped-synchronization","processedByProvider":{"dsh":2,...},"prunedOrphans":0,"failures":[]}`; the DSH arm still asserts authorized owner indexed / foreign owner blind / uninitialized owner scopeless and rejects the unsupported artifact; the OpenCode arm still accepts the database and refuses the JSONL.
- AC2 — `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` → exit 0, `tests 4 / pass 4 / fail 0`. The suite form's `TSX_TSCONFIG_PATH`/`--tsconfig` mapping plus the in-file registration is harmless (same mapping registered twice).
- AC3 — `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` → exit 0, `tests 10 / pass 10 / fail 0`, including `✔ provider test LOC ratchet: the contracted corpus only shrinks`. Measured corpus **105,888**; budget re-pinned 105,872 → 105,888 (+16) with a RECORDED CHANGE paragraph naming this task, stating the added lines are the registration, its imports and the comment, and that no assertion/fixture/reading changed.
- AC4 — `npm run typecheck` → exit 0 (all three tsc programs: root, `server/tsconfig.json`, `scripts/tsconfig.json`).
- Touches discipline: `anti-drift-touches-check --merge-target develop` → `ANTI-DRIFT OK … 2 actual file(s), all within declared Touches (3 glob(s))`.
- oxlint on both touched test files → exit 0, no diagnostics. Duration-baseline rows for both files already existed and were left unchanged (`provider-session-artifact-owner.test.ts` 3500 ms, `provider-runtime-contract.test.ts` 3600 ms); no gate demanded a reseal.
- No production module changed: the diff is the test file's registration + comment/imports, and the ratchet pin + RECORDED CHANGE in the sibling contract test.

- L_D phase-declare (numstat merge-base..HEAD): docLines=0 codeLines=31 ratio=0.000 verdict=PASS
- L_G server-import-cycle-budget: cycles=0 (files=927 staticEdges=3775 dynamicEdges=7 sccs=[]; ac394 nodes=130 unresolvedInternal=18 nonLiteralDynamic=2)
