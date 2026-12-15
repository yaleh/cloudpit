---
id: gap-provider-owner-scope-discriminated-union
title: Type provider owner scope as a discriminated union
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
goal_ac: AC-518
---
## Proposal

`ProviderSessionArtifactScope` (`server/shared/types/session-artifact-strategy.ts`) is `{ rootPath; ownerUserId? }`. Its own doc comment says process and owner scopes are never interchangeable, but the type makes both spellings valid, and `synchronizeArtifactFile(ownerUserId: number | undefined, ...)` uses `undefined` for both "process scope" and "refused owner". The persistence layer still chooses owner SQL by provider name (`session-binding.db.ts` and `sessions.db.ts` branch on `provider === 'dsh'`), so the next owner-scoped provider copies the branch instead of declaring a capability.

## Plan

1. Replace the optional field with a discriminated union: `{ kind: 'owner'; ownerUserId: number; rootPath: string } | { kind: 'process'; rootPath: string }`. Update `synchronizeArtifactFile` to take the scope, not a bare `ownerUserId`.
2. Add an explicit owner-scope declaration (for example `ownerScope: 'required' | 'none'`) with fail-closed handling: an unknown provider must not silently read as `none`; it refuses or throws a coded error.
3. Keep DSH authorization explicit: the DB layer may take a boolean for "owner-scoped", but the SQL text and the owner filter stay visible, and the DSH owner-isolation negative control must stay green.
4. Migrate the artifact strategy implementations (dsh, opencode) and their tests; assert the compile-time impossibility in a type-level test and the runtime refusal in a behavioural test.

## AC
- [x] `npx tsx --test server/modules/providers/tests/provider-owner-scope-contract.test.ts` exits 0: a process scope cannot be passed where an owner scope is required, an unknown provider does not fall back to `none`, and the DSH owner-isolation negative control still passes.
- [x] `npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` exits 0 after the migration.
- [x] `npm run typecheck` exits 0.

## DoD
Process and owner scopes are unrepresentable as each other at the type level, and the authorization boundary is explicit and fail-closed. The DB layer no longer branches on the provider name to decide whether an owner filter applies, while the SQL and the DSH negative control remain intact.

## Touches
- tasks/gap-provider-owner-scope-discriminated-union.md
- server/shared/types/session-artifact-strategy.ts
- server/shared/types/provider-owner-scope.ts (new)
- server/shared/types/index.ts
- server/shared/types/interfaces.ts
- server/modules/providers/services/sessions/provider-artifact-strategy.ts
- server/modules/providers/services/sessions/session-synchronizer.service.ts
- server/modules/providers/list/dsh/sessions/session-artifact-strategy.ts
- server/modules/providers/list/opencode/opencode-session-synchronizer.provider.ts
- server/modules/database/repositories/sessions/session-binding.db.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/tests/provider-owner-scope-contract.test.ts (new)
- server/modules/providers/tests/provider-session-artifact-owner.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv

## ADR-007 dark-axis
该轴仍暗,理由:本任务只把 session-artifact 的 owner scope 改成判别联合、把 owner-scope 决策收成 shared 声明表并让 DB 层取布尔，未新增或拆分模块目录、未新增跨包依赖边，L_D 与 L_G 没有新的量化读数；architecture-ratchet（9/9）与 server-import-cycle-budget 读数不变。

## Evidence

Round 2026-12-15 (worktree `gap-provider-owner-scope-discriminated-union`, branch `task/gap-provider-owner-scope-discriminated-union`):

- AC1 — `npx tsx --test server/modules/providers/tests/provider-owner-scope-contract.test.ts` → tests 4, pass 4, fail 0 (bare command from the worktree root; the file self-registers `server/tsconfig.json`). Arm (a) compile-time: `@ts-expect-error` proves a process scope is unrepresentable where `ProviderOwnerArtifactScope` is required, plus the bare-owner-id arity error. Arm (b) runtime: DSH refuses a process scope, an invalid owner (`ownerUserId: 0`) and a bare id, and indexes the authorized owner. Arm (c): `readProviderOwnerScope('not-a-registered-provider') === 'required'` and every mounted strategy agrees with the declaration. Arm (d): the DSH owner-isolation negative control (owner 1 and owner 2 each blind to the other's row; explicit sync refuses a foreign and an absent owner; the authorized owner indexes idempotently).
- AC2 — `npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` → tests 4, pass 4, fail 0 (migrated to the union's `kind` arm).
- AC3 — `npm run typecheck` exits 0 (`tsc --noEmit` over root, server and scripts).
- Ratchets after the develop merge: `architecture-ratchet.test.ts` → tests 9, pass 9, fail 0; `sessions.db.ts` 1764, `provider-runtime.service.ts` 1284, `interfaces.ts` 845 (the DB owner-filter branches fall: `session-binding.db.ts` 3→0, `sessions.db.ts` 6→0, `sessions.service.ts` 3→1, `provider-runtime.service.ts` 1→0). `provider-runtime-contract.test.ts` LOC ratchet re-pinned 106,294 → 106,487 for the new criterion file. `server-import-cycle-budget.test.ts` green.
- Other consumers re-run green: `provider-runtime.service`, `provider-artifact-strategy-failure`, `session-binding-consistency`, `sessions.service`, `sessions-provider-mapping`, `opencode-sessions`, `session-synchronizer-coalescing`, `session-synchronizer-exclusions`, `sessions-watcher-failure-guard`, `sessions-watcher-mode`, `sessions.db.integration` — 106 pass, 0 fail.

Re-verify round 2026-12-15 (after `git merge develop`, merge commit `f4d98a211`; `provider-runtime-contract.test.ts` conflict resolved as the semantic union of both recorded-change notes):

- AC1 re-run from the worktree root → tests 4, pass 4, fail 0.
- AC2 re-run → tests 4, pass 4, fail 0.
- AC3 re-run → `npm run typecheck` exits 0 (root + server + scripts).
- Ratchet re-run with `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` → tests 10, pass 10, fail 0. The union pin is the measured merged corpus: 106,633 = 106,129 (capability-lookup base) + 165 (artifact-strategy sibling) + 193 (this task) + 146 (claude-fork-anchor sibling); `measureProviderTestLoc` on the merged tree reads 106,633.
- anti-drift: `ANTI-DRIFT OK — 16 actual file(s), all within declared Touches (17 glob(s))`.
- `bash scripts/test.sh --list-files` → `suite-scope-check: PASS` (16 active, 1840 done/superseded skipped), confirming the prior `step=suite: # fail 1` cause (a stale worktree copy of `tasks/gap-vapid-keys-lazy-connection.md` still at `status: ready`, which tripped the scope guard for that other task) is resolved: the merged task file now carries develop's `status: done`.

Re-verify round 3 — 2026-12-15 (second `git merge develop`, merge commit `9adc4b9d8`; conflict in `server/modules/providers/tests/provider-runtime-contract.test.ts` resolved with the Edit tool as the semantic union of both sides' RECORDED CHANGE notes):

- Conflict resolution: develop added `gap-suite-live-database-write` +23 (106,440 → 106,463) while HEAD carried this task's +193 and `gap-claude-fork-anchor` +146. Union pin = 106,129 + 165 + 193 + 146 + 23 = **106,656**. `measureProviderTestLoc` on the merged tree reads exactly **106,656** (checked independently with a `readdirSync`/`readFileSync` walk reproducing the helper), so the pin is the real merged corpus, not a guess.
- AC1 re-run → tests 4, pass 4, fail 0.
- AC2 re-run → tests 4, pass 4, fail 0.
- AC3 re-run → `npm run typecheck` exits 0 (`tsc --noEmit` over root, server and scripts).
- LOC ratchet re-run (`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts`) → tests 10, pass 10, fail 0 under the 106,656 pin.
- `bash scripts/suite-scope-check.sh` → `PASS — 13 active task(s) scanned` (1843 done/superseded skipped), so the prelude abort that red-ed the previous suite run no longer trips.
- anti-drift: `ANTI-DRIFT OK — 16 actual file(s), all within declared Touches (17 glob(s))`.

Re-verify round 4 — final HEAD `002c58fc6` (third `git merge develop`, bring-in of `77a7e44a9`; clean ort merge, no conflict). All readings re-taken on this merged tree:

- AC1 → `npx tsx --test server/modules/providers/tests/provider-owner-scope-contract.test.ts` → tests 4, pass 4, fail 0, exit 0.
- AC2 → `npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` → tests 4, pass 4, fail 0, exit 0.
- AC3 → `npm run typecheck` exit 0 (`tsc --noEmit` over root + server + scripts).
- LOC ratchet → `provider-runtime-contract.test.ts` tests 10, pass 10, fail 0 under the 106,656 pin; independent corpus walk still reads **106,656**.
- `architecture-ratchet.test.ts` → tests 9, pass 9, fail 0. `server-import-cycle-budget.test.ts` → tests 16, pass 16, fail 0.
- `bash scripts/suite-scope-check.sh` → `PASS — 14 active task(s) scanned` (1843 done/superseded skipped).
- anti-drift → `ANTI-DRIFT OK — 16 actual file(s), all within declared Touches (17 glob(s))`.
- Driver `--verify-run` → `not-evaluated` / `--verify-rerun` → `verify-state-missing`, both because no scoped command is declared (`no-scoped-command-declared`); fan-in proceeds to the full suite. This was the only remaining step.

Re-verify round 5 — HEAD `35a7cf088` (fourth `git merge develop`, merge commit `ba04d29d9`; clean ort merge, no conflict). The fan-in suite red from the previous attempt was REAL, not environmental:

- Root cause: `mcp-session-lifecycle.test.ts` failed 17 legs with `An authenticated owner is required to create a DEBUG session.` The debug agent is mounted by `provider.registry.ts` under `DEBUG_AGENT_PROVIDER_ID === 'debug'`, an id outside the `LLMProvider` union, so the fail-closed `PROVIDER_OWNER_SCOPE` table had no row for it; `readProviderOwnerScope('debug')` therefore read `required` and `sessionsService.createAppSession` refused every debug creation. The one-hop relatedness probe missed it because the test has no static application imports (dynamic-only by design).
- Fix: declare `debug: 'none'` in `provider-owner-scope.ts` (the debug agent's sessions live in a process-local scratch root owned by nobody) and add the `debug` arm to `provider-owner-scope-contract.test.ts`.
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/mcp-gateway/tests/mcp-session-lifecycle.test.ts` → tests 17, pass 17, fail 0 (was 17 legs red).
- AC1 re-run → tests 4, pass 4, fail 0; AC2 re-run → tests 4, pass 4, fail 0; AC3 → `npm run typecheck` exit 0 (root + server + scripts).
- LOC ratchet re-pinned 106,656 → 106,660 (+4, the new debug arm; the ratchet file itself is excluded from its own measurement) and re-run → tests 10, pass 10, fail 0.
- `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` → 25 tests, 25 pass, 0 fail.
- anti-drift → `ANTI-DRIFT OK — 16 actual file(s), all within declared Touches (17 glob(s))`.
- Remaining suite red `server/modules/providers/tests/provider-models.service.test.ts` reproduces standalone: the live Codex account catalog omits `gpt-6.3-astra` while `CODEX_PREDEFINED_MODELS` lists it. It imports nothing in this delta, and the driver's baseline A/B already carries it in the develop red set (`changed=-`); it is account/catalog drift, not task-introduced.
- Driver `--verify-run` → `not-evaluated` (`no-scoped-command-declared`); `--verify-rerun` → `verify-state-missing`. Fan-in goes straight to the full suite.

## Blocker

**2026-12-15T09:34:44.188Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=19287 server/modules/mcp-gateway/tests/mcp-session-lifecycle.test.ts passed=false end_ms=1797326748069 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/mcp-gateway/tests/mcp-session-lifecycle.test.ts,server/modules/mcp-gateway/tests/mcp-session-lifecycle.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：84463c60-27ac-4eaa-b63c-abdd2642b4f8
