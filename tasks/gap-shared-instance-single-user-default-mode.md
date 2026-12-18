---
id: gap-shared-instance-single-user-default-mode
title: "Shared-instance mode is opt-in: single-user default has no
  login/role/CSRF/cookie regression"
status: ready
labels:
  - gap
  - shared-instance
  - security
  - auth
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-538
---
## Proposal

GOAL-067's AC-538 requires the single-user default to be untouched: with shared-instance not explicitly enabled, startup, login/no-login paths, project/session/message operations and permission behavior must be exactly what Cloudpit ships today — no account, role, CSRF or new cookie required. Today every `/api` route is protected by the existing JWT `authenticateToken`; there is no shared-instance switch at all, so nothing pins that the future Principal/role/CSRF gate (MU-02..MU-11) stays opt-in.

This task introduces the one switch and the regression test that keeps it honest:

- `server/modules/auth/shared-instance/mode.ts` — a PURE resolver `resolveSharedInstanceMode(env)` taking an env record, plus a thin `isSharedInstanceEnabled()` over `process.env` for production call sites. Only an explicit truthy `SHARED_INSTANCE` (`1` / `true`, trimmed, case-insensitive) enables the mode; unset, empty, `0`, `false`, and any unknown value resolve DISABLED (fail-closed, explicit-only). The resolver returns `{ enabled, source: 'default' | 'env' }` so evidence can show which branch ran.
- `server/modules/auth/tests/shared-instance-single-user.test.ts` — the AC-538 criterion. It boots the REAL `authRoutes` + `authenticateToken` and representative real project/session/message routers on a real socket over a temp database, and pins today's single-user behavior (status shape, single-account registration, login, no `Set-Cookie`, no CSRF, unchanged 401/200 permission behavior, allowed writes not refused with 403). A deliberate mutation (resolver default flipped to enabled, or a CSRF check added to the default path) must red it.

<!-- dedup-ref --> Related tasks: MU-03's AC5 names the same test file and MU-12 runs the full-suite acceptance; neither carries top-level `goal_ac: AC-538`. This task owns AC-538's switch + regression arm only; it does not implement accounts, CSRF, roles or the shared-instance gate.

## AC

- [x] `server/modules/auth/shared-instance/mode.ts` exports a pure `resolveSharedInstanceMode(env)`; DISABLED for `{}`, `{ SHARED_INSTANCE: '' }`, `{ SHARED_INSTANCE: '0' }`, `{ SHARED_INSTANCE: 'false' }`, and ENABLED (`source: 'env'`) for `{ SHARED_INSTANCE: '1' }` / `{ SHARED_INSTANCE: 'true' }`; the pure resolver never reads ambient `process.env` itself.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-single-user.test.ts` exits 0 (the AC-538 criterion).
- [x] Default-mode real-socket arm: with no `SHARED_INSTANCE` set, the real `authRoutes` + `authenticateToken` answer `GET /api/auth/status` 200 `{needsSetup, isAuthenticated:false}`, first `POST /api/auth/register` 200 and a second 403 `AUTH_USER_ALREADY_CONFIGURED`, `POST /api/auth/login` 200; no response sets `Set-Cookie` and no CSRF token/header is required.
- [x] Existing JWT permission behavior unchanged in default mode: a protected project/session/message route returns 401 without a token and 200 with the login token; a write the current app allows is not refused with 403 by any shared-instance gate (no gate is mounted when disabled).
- [x] `SHARED_INSTANCE=1` resolves enabled and the convenience `isSharedInstanceEnabled()` reports shared-instance mode from `process.env`; a fresh resolver call with the variable removed resolves disabled again (no sticky module state).
- [x] Negative control: temporarily forcing the resolver default to enabled (or adding a CSRF check to the default path) makes the criterion test exit non-zero; revert the mutation and re-run green.
- [x] `.env.example` documents `SHARED_INSTANCE` as disabled by default and lists the exact values that enable it.
- [x] `git diff --name-only develop...HEAD` lists only the declared Touches; `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/auth.service.test.ts server/modules/auth/tests/auth-request-log.test.ts` exits 0.

## DoD

A default single-user install boots and serves the same auth, project, session and message behavior as before this goal: no login wall beyond the existing single account, no role/account requirement, no CSRF, no new cookie. The shared-instance mode is off unless `SHARED_INSTANCE=1|true` is explicitly set, the AC-538 criterion test is green on the final merged tree, and flipping the default reds it instead of passing silently.

## 验证记录

该轴仍暗,理由:本任务只新增一个零出边的 auth/shared-instance 叶子模块与一条回归判据，未新增或移动模块或依赖边，没有可比的 L_D/L_G 新读数。

- Criterion: `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-single-user.test.ts` → 3 pass / 0 fail (exit 0).
- Negative control: resolver default flipped to `{ enabled: true }` for an unset variable → criterion exit 1 (AC1/AC3/AC5 red); mutation reverted → exit 0.
- AC8: `git diff --name-only develop...HEAD` → `.env.example`, `server/modules/auth/shared-instance/mode.ts`, `server/modules/auth/tests/shared-instance-single-user.test.ts`, `server/shared/tests/cloudpit-goal-exit-gate.test.ts`, `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`; sibling auth tests 10 pass / 0 fail (exit 0).
- Typecheck: `npx tsc --noEmit -p server/tsconfig.json` exit 0; `npx oxlint` on both new files exit 0.

- Gate fix (2026-12-18, recorded change): the new leaf directory `modules/auth/shared-instance` was registered in `cloudpit-goal-exit-gate.baseline.json.moduleDirectories` AND in `GATE_DIRECTORY_PIN` (cloudpit-goal-exit-gate.test.ts) in the same reviewed change, as the AC-455 recorded-change ratchet requires. Gate criterion: 3 pass / 0 fail (exit 0); task criterion: 3 pass / 0 fail (exit 0).

- Bare-filename scan (`registry-bare-filename-scan.js --check`): exit 1 — the known-sample canary `supervisor-bus-identity.sh` is absent from this non-quay tree (there is no `plugin/scripts/quay-deliver.ts` carrier here); the same exit 1 reproduces on the untouched develop checkout, so it is pre-existing/environmental and fan-in records it `not-applicable`. No carrier was fabricated.

## Touches

- tasks/gap-shared-instance-single-user-default-mode.md
- server/modules/auth/shared-instance/mode.ts (new)
- server/modules/auth/tests/shared-instance-single-user.test.ts (new)
- .env.example
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json

## Blocker

**2026-12-18T01:58:12.909Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/cloudpit-goal-exit-gate.test.ts:   AssertionError [ERR_ASSERTION]: a directory outside the frozen baseline is a NEW module directory: modules/auth/shared-instance. This is a recorded-change ratchet: add it to cloudpit-goal-exit-gate.baseline.json.moduleDirectories AND to GATE_DIRECTORY_PIN in the same reviewed change. [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/cloudpit-goal-exit-gate.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：9efc238e-1346-4be2-800c-7e9f44aec3d0
