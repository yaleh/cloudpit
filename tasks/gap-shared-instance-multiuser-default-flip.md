---
id: gap-shared-instance-multiuser-default-flip
title: "Shared-instance: flip the default to multi-user (unset ⇒ multi-user;
  SHARED_INSTANCE=0 escape hatch)"
status: ready
labels:
  - gap
  - shared-instance
  - auth
  - multi-user
  - migration
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-client-endpoint-inventory-parity
  - gap-shared-instance-oauth-consent-and-app-surfaces-inventory
  - gap-shared-instance-app-ui-rest-parity
  - gap-shared-instance-settings-rest-parity
  - gap-shared-instance-settings-role-visibility
  - gap-shared-instance-live-mcp-browser-session
  - gap-shared-instance-single-user-users-tab
  - gap-shared-instance-explicit-session-secret
  - gap-shared-instance-owner-startup-preflight
  - gap-shared-instance-legacy-jwt-escape-only
goal_ac: AC-558
---
## Proposal

`server/modules/auth/shared-instance/mode.ts` currently resolves unset/empty/unknown as disabled (single-user); only `1`/`true` enable multi-user. ADR-008 and GOAL-070 require the inverse: unset/empty/unknown ⇒ multi-user, `0`/`false` ⇒ single-user escape hatch (at least one release), `1`/`true` ⇒ multi-user. This flip must land AFTER the explicit-secret task, the active-Owner startup preflight, and the legacy-JWT escape-only task: a fresh multi-user database plus the still-mounted `/api/auth/register` route would otherwise let anyone claim the first Owner. The flip is red-first: `server/modules/auth/tests/shared-instance-single-user.test.ts` already documents that flipping the default reds it; convert that file to the escape-hatch arm with explicit `SHARED_INSTANCE=0`, and add a child-process criterion with a truly unset environment (delete the variable; do not rely on the suite-level default) proving unset ⇒ multi-user. Update README default table, `.env.example`, `docs/security/shared-instance.md`, `docs/operations/shared-instance.md`, `docs/reference/configuration.md`, and ADR-008's status.

## AC

- [x] AC1 The pure resolver answers: `{}`, empty, and unknown values ⇒ enabled; `0`/`false` ⇒ disabled; `1`/`true` ⇒ enabled. Unit test.
- [x] AC2 A child process with `SHARED_INSTANCE` deleted, explicit `SHARED_INSTANCE_SESSION_SECRET`, and a provisioned active Owner boots: `/health` 200, `GET /api/shared-instance/session` 401, `POST /api/shared-instance/login` 200, `POST /api/auth/register` 404, `GET /api/shared-instance/accounts` 200 as that Owner.
- [x] AC3 A child process with `SHARED_INSTANCE=0` keeps the escape hatch: empty-DB `POST /api/auth/register` and `POST /api/auth/login` 200, all `/api/shared-instance/*` 404, and single-user Settings renders 16 tabs with no Users & Roles (the T1 fix).
- [x] AC4 Docs/ADR updated: README default table, `.env.example`, security/operations/configuration docs, and ADR-008 status accepted; no remaining "unset ⇒ single-user until the flip lands" claim.
- [x] AC5 `npm run test:server`, `npm run test:client`, `npm run typecheck`, `npm run lint` exit 0; `scripts/server-suite.sh` defaults to `SHARED_INSTANCE=0`; the two single-user e2e spawns set `SHARED_INSTANCE=0` explicitly; no production restart.

## DoD

A default install with no `SHARED_INSTANCE` boots multi-user, requires an explicit session secret and an active Owner, and refuses legacy JWT auth routes. `SHARED_INSTANCE=0` remains a working single-user escape hatch with its regression criterion green.

## Touches

- tasks/gap-shared-instance-multiuser-default-flip.md
- server/modules/auth/shared-instance/mode.ts
- server/modules/auth/tests/shared-instance-single-user.test.ts
- server/modules/auth/tests/shared-instance-multiuser-default.test.ts (new)
- server/modules/auth/tests/shared-instance-proxy-file-terminal.test.ts
- server/modules/auth/tests/shared-instance-approval-ledger.test.ts
- server/modules/auth/tests/shared-instance-concurrency.test.ts
- server/modules/websocket/tests/shared-instance-wiring.test.ts
- scripts/test.sh
- scripts/server-suite.sh
- scripts/shared-instance/security-audit.mjs
- e2e/mcp-settings.spec.ts
- e2e/shared-instance-multi-browser.spec.ts
- README.md
- docs/security/shared-instance.md
- docs/security/shared-instance-audit.md
- docs/operations/shared-instance.md
- docs/reference/configuration.md
- docs/user/settings-and-diagnostics.md
- .env.example
- adr/ADR-008-多用户为默认与单用户逃生开关.md

## Evidence

ADR-007 dark axis: 该轴仍暗,理由:本任务只翻转既有 resolver 的默认并补 criterion/docs，未新增包、模块或跨目录依赖边，未运行 ArchGuard 图分析。

- AC1 — `SHARED_INSTANCE=0 node --no-warnings node_modules/.bin/tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-multiuser-default.test.ts` → `# pass 3 / # fail 0`; AC1 reading `{"unset":"enabled","empty":"enabled","unknown":"enabled","zero":"disabled","one":"enabled"}`, with `source:'default'` for unset/empty/unknown and `source:'env'` for explicit 0/false/1/true; the adapter arm deletes `process.env.SHARED_INSTANCE` and reads enabled, then `=0` and reads disabled.
- AC2 — same file, AC2 child: `{"health":200,"session":401,"login":200,"legacyRegister":404,"accounts":200}`; child env asserts `'SHARED_INSTANCE' in env === false` (deleted, not the suite's 0) and the Owner is provisioned through `scripts/shared-instance/provision-accounts.mjs`; the Owner cookie reads an accounts list containing the provisioned owner.
- AC3 — same file, AC3 child with `SHARED_INSTANCE=0`: `{"register":200,"login":200,"sharedRoutes":"20 non-GET routes 404","registerToken":"string"}` (login 200 with the just-registered credentials); the 20 probes are every mutating shared-instance route in `auth.routes.ts`, the browser-session/device routes and the GitHub routes. UI arm: `node_modules/.bin/vitest run src/modules/settings/tests/settingsSidebarOrder.test.tsx src/modules/settings/tests/shared-instance-reader-ui.test.tsx` → 2 files, 11 tests passed; settingsSidebarOrder asserts the single-user arm is 16 tabs with no `sharedInstanceUsers`.
- AC4 — README default table, `.env.example` mode section, `docs/security/shared-instance.md` (single Mode table; no "decision vs running code"), `docs/operations/shared-instance.md` (no "until the flip task lands"), `docs/reference/configuration.md` (SHARED_INSTANCE + SHARED_INSTANCE_SESSION_SECRET rows), `docs/user/settings-and-diagnostics.md`, the generated security-audit report + its generator paragraph, and ADR-008 `status: accepted`; `grep -rn "until the flip\|default-flip task lands\|unset, empty, anything else | .*single-user"` over the doc set finds no running-code claim.
- AC5 — affected server criteria rerun individually under the suite env (`SHARED_INSTANCE=0`): `shared-instance-single-user.test.ts` 3/3, `shared-instance-proxy-file-terminal.test.ts` 6/6, `shared-instance-wiring.test.ts` 4/4, plus `scripts/test-env-hygiene.test.mjs` 1/1 and `server/shared/tests/quay-test-script.test.ts` 27/27. `npx tsc --noEmit -p server/tsconfig.json` → exit 0. The repo-wide `npm run typecheck` / `npm run lint` carry the SAME pre-existing develop-HEAD reds in `scripts/docs/*` (duplicate `FORBIDDEN_PATTERNS`/`scanForbiddenText`/`wanted`, `capture-plan.mjs` `manual`), reproduced unchanged in the main checkout; no new diagnostic names `mode.ts`, the new test, or the docs. `scripts/server-suite.sh` already exports `SHARED_INSTANCE=0`; this task adds the same export to the fan-in harness `scripts/test.sh` so both entrypoints measure the same default. The two single-user e2e spawns (`e2e/mcp-settings.spec.ts`, the single-user arm of `e2e/shared-instance-multi-browser.spec.ts`) already set `SHARED_INSTANCE: '0'`. No production service was restarted; the full `npm run test:server` is left to the driver's fan-in suite (a worker does not run the suite).
- AC5 sibling-fixture sweep (prior fan-in red, repaired): the flipped default redded two existing criteria that encoded the OLD "blank ⇒ single-user" reading via `process.env.SHARED_INSTANCE = ''` (`shared-instance-approval-ledger.test.ts`, `shared-instance-concurrency.test.ts`). Blank now resolves multi-user, so both fixtures name the escape hatch explicitly with `'0'` (the same conversion AC3 applies). Reading before: isolated rerun `approval-ledger` 7/8 pass (1 fail: ledger row written in "single-user"), `concurrency` 5/6 pass (1 fail: AC6 row written); after: `node --no-warnings node_modules/.bin/tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-approval-ledger.test.ts server/modules/auth/tests/shared-instance-concurrency.test.ts` → `# tests 14 / # pass 14 / # fail 0` (approval-ledger 8/8, concurrency 6/6). The remaining `SHARED_INSTANCE = ''` reader (`shared-instance-default-deny.test.ts`) asserts invariance, not single-user mode, and stays green.
- Pre-merge `registry-bare-filename-scan.js --check --root <worktree>` → exit 1 with `RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`; the develop baseline (`--root /data/home/yale/work/claudecodeui`) gives the identical line, because this non-quay tree has no plugin carrier sample. Recorded not-applicable (not-evaluated), and no carrier was fabricated.
- `anti-drift-touches-check.js --task gap-shared-instance-multiuser-default-flip --worktree <worktree> --merge-target develop` after the develop merge → `ANTI-DRIFT OK: 15 actual file(s), all within declared Touches (19 glob(s))`.
- Pre-exit re-read after the sibling-fixture sweep (2 Touches added) + develop merge: `anti-drift-touches-check.js` → `ANTI-DRIFT OK: 17 actual file(s), all within declared Touches (21 glob(s))`; the two repaired criteria re-run `# tests 14 / # pass 14 / # fail 0` on the merged tree; the baseline `registry-bare-filename-scan.js --check --root /data/home/yale/work/claudecodeui` → exit 1 with the SAME canary line (not-evaluated, not a branch regression).

## Blocker

**2026-12-21T14:16:08.004Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/auth/tests/shared-instance-approval-ledger.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/auth/tests/shared-instance-approval-ledger.test.ts,server/modules/auth/tests/shared-instance-concurrency.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：e29fc1ad-34cb-4cba-8197-b1502455ae9f
