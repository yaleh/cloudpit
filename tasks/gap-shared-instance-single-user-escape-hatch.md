---
id: gap-shared-instance-single-user-escape-hatch
title: "Shared-instance: single-user escape hatch — pin the explicit
  SHARED_INSTANCE=0 arm"
status: ready
labels:
  - gap
  - shared-instance
  - auth
  - multi-user
  - test
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-561
---
## Proposal

`server/modules/auth/tests/shared-instance-single-user.test.ts` currently enters its single-user arm by `delete process.env.SHARED_INSTANCE` (line 48) and its AC1 table asserts that `{}`, `''`, `'yes'` and whitespace all resolve disabled — i.e. it pins today's unset ⇒ single-user default, not the escape hatch. GOAL-070 flips that default to multi-user (AC-558), so the file as written turns red the moment the flip lands: the unset process would boot shared mode, and status/register/login would answer the multi-user surface. AC-561 requires the opposite: with an explicit `SHARED_INSTANCE=0` the shipped single-user status/register/login/JWT/write behavior is unchanged, no shared cookie/CSRF appears, and the file must no longer depend on unset.

This task is the AC-561 carrier. Convert the file's single-user arm to an explicit `process.env.SHARED_INSTANCE = '0'` assigned before the first dynamic import; keep the full surface pin (status, first/second register, login, three JWT-protected routes, projects/session/messages, session-filter write + persisted row, no set-cookie / no CSRF header on any recorded response); and narrow the pure resolver table to the escape-hatch vocabulary only (`0`/`false` ⇒ disabled, `1`/`true` ⇒ enabled). The unset/empty/unknown ⇒ multi-user assertions belong to AC-558's criterion and must not be duplicated here, so the file is green both before and after the flip. Every ambient-env mutation in the file (the pure-resolver isolation arm and the convenience-reader arm) must restore `SHARED_INSTANCE = '0'` in its cleanup, never `delete`, otherwise the later surface arm loses its explicit value and reds post-flip. No production code changes.

<!-- dedup-ref -->
Related but distinct: `gap-shared-instance-multiuser-default-flip` (todo) flips `server/modules/auth/shared-instance/mode.ts` and creates the multi-user default criterion; `gap-shared-instance-legacy-jwt-escape-only` (todo) gates the legacy JWT routes on the resolved mode. Both declare the same test file, but neither carries `goal_ac: AC-561`; folding this work into either would leave AC-561 without a carrier and keep the driver's structural gap open. Kept separate; the scheduler serializes the shared Touches.

## AC

- [x] AC1 The criterion command exits 0: `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-single-user.test.ts`. The single-user arm is entered via an explicit `process.env.SHARED_INSTANCE = '0'` assigned before the first `await import(...)`, and a test asserts `process.env.SHARED_INSTANCE === '0'` at the start of the surface arm.
- [x] AC2 The file no longer depends on unset: the pure resolver table pins only explicit values (`SHARED_INSTANCE: '0'` and `'false'` ⇒ `enabled:false`; `'1'` and `'true'` ⇒ `enabled:true`) and makes no assertion about `{}`, `''`, `'yes'` or whitespace; every `delete process.env.SHARED_INSTANCE` in the file is inside an in-test ambient-isolation arm whose `finally` restores `'0'`, so no cleanup leaves the surface arm unset. `grep -n "delete process.env.SHARED_INSTANCE" <file>` lists only those in-test lines, and the module-top assignment is `= '0'`.
- [x] AC3 The single-user surface stays pinned and non-vacuous: `GET /api/auth/status` = 200 `{needsSetup:true,isAuthenticated:false}`; first register = 200 with a string token; second register = 403 `AUTH_USER_ALREADY_CONFIGURED`; login = 200 with a string token; `/api/projects?skipSynchronization=1`, `/api/sessions/:id/activity` and `/api/providers/sessions/:id/messages` = 401 `AUTH_TOKEN_INVALID` without a token and 200 with it; `PUT /api/projects/:id/session-filter` = 200 and the row read back equals the written JSON; every recorded response has no `set-cookie` and no header whose name matches `/csrf/i`.
- [x] AC4 Flip-agnostic non-vacuity (mutation arm, reverted): back up `server/modules/auth/shared-instance/mode.ts` with `cp`, patch the missing-value branch to `return { enabled: true, source: 'default' }`, and run the converted criterion — exit 0, because the explicit `0` decides. Copy the criterion to a sibling `shared-instance-single-user.mutation.test.ts`, replace its explicit `= '0'` with `delete process.env.SHARED_INSTANCE`, run the copy under the same patched default — non-zero exit naming the multi-user surface; then delete the copy, restore `mode.ts` from the backup, and show `git diff --exit-code -- server/modules/auth/shared-instance/mode.ts` plus no `.mutation` file in `git status --porcelain`. Record both exit codes.
- [x] AC5 `node /home/yale/.claude/plugins/cache/quay/quay/0.39.0/scripts/dist/task-schema-check.js tasks/gap-shared-instance-single-user-escape-hatch.md` exits 0 and `quay task check gap-shared-instance-single-user-escape-hatch --json` reports `missing: []`.

## DoD

On the merged tree the AC-561 criterion runs green with `SHARED_INSTANCE=0` set explicitly, reproducing today's single-user status/register/login/JWT/write behavior with no shared cookie or CSRF header; the mutation arm shows the same file reds when the explicit value is removed under a multi-user default, so the escape hatch no longer depends on unset. No production code changes, and the criterion stays green after `gap-shared-instance-multiuser-default-flip` lands.

## Evidence

Worktree `task/gap-shared-instance-single-user-escape-hatch`, verified after merging develop:

- AC1 criterion `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-single-user.test.ts`: exit 0 (3/3 pass), both before and after the develop merge.
- AC4 mutation arm: with the `mode.ts` missing-value branch patched to `return { enabled: true, source: 'default' }`, the converted criterion exits 0 (the explicit `'0'` decides); the delete-based copy `shared-instance-single-user.mutation.test.ts` exits 1 naming the multi-user surface (`AssertionError: the surface arm runs under an explicit SHARED_INSTANCE=0`). `mode.ts` restored (sha `d6e0ed4f4345fd03646370f0dd7ab169ab9c6fd95378b09cdc3cf201cce89471`, `git diff --exit-code` clean), no `.mutation` file in `git status --porcelain`.
- AC2: `grep -n "delete process.env.SHARED_INSTANCE"` lists only the in-test ambient-isolation line (its `finally` restores `'0'`); module-top is `process.env.SHARED_INSTANCE = '0'`.
- AC5: `task-schema-check.js` exit 0 (N/A legacy — no schema marker); `quay task check --json` `ok:true`, `acChecked:5`, `reason: all AC and DoD checkboxes checked` (no missing/blocking sections; neither 0.38 nor 0.39 emits a literal `missing` key).
- registry-bare-filename-scan: `--scan` 0 refs (exit 0); `--check`/`--check-delta` red is the known-sample canary on a non-quay-shaped root (carrier `plugin/scripts/quay-deliver.ts` absent on pristine develop too) — not a delta bare-pin.
- anti-drift-touches-check: OK — 1 actual file, all within declared Touches.

## ADR-007 暗轴

该轴仍暗,理由:本任务仅改测试文件（AC-561 载体），无生产代码或依赖图变更，暗轴无可测读数。

## Touches

- tasks/gap-shared-instance-single-user-escape-hatch.md
- server/modules/auth/tests/shared-instance-single-user.test.ts