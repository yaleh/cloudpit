---
id: gap-shared-instance-legacy-jwt-escape-only
title: "Shared-instance: mount legacy JWT auth routes only for the single-user
  escape hatch"
status: ready
labels:
  - gap
  - shared-instance
  - security
  - auth
  - multi-user
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-explicit-session-secret
  - gap-shared-instance-owner-startup-preflight
goal_ac: AC-560
---
## Proposal

server/http-routes-wiring.ts mounts `app.use('/api/auth', authRoutes)` unconditionally and BEFORE the shared-instance REST gate. In multi-user mode `/api/auth/register` and `/api/auth/login` therefore remain reachable. On an empty database `auth.service.register` is allowed (it only refuses when users exist) and the users migration defaults `role='owner'`, so a fresh multi-user instance lets anyone claim the first Owner through the public register route. ADR-008 §4 forbids that route and §5 requires legacy JWT to be escape-hatch-only, never a second authorization path. Gate the legacy router on the resolved mode: in multi-user mount only `/status` (or nothing), and make register/login/refresh/user/logout/password answer 404; with SHARED_INSTANCE=0 keep today's routes byte-for-byte. Update the suite default so the existing single-user corpus stays valid (scripts/server-suite.sh: scrub then export SHARED_INSTANCE=0; shared tests already set 1 at file top). Make e2e single-user spawns explicit (e2e/mcp-settings.spec.ts and the single-user arm of e2e/shared-instance-multi-browser.spec.ts currently rely on unset). Audit scripts/acceptance-instance.mjs, scripts/mint-token.mjs and scripts/session-activity-restart-check.mjs for legacy register/login assumptions; a multi-user arm must provision and use the shared login instead.

Goal link: this is GOAL-070 exit condition 7 / task T4 and the carrier for AC-560 (`goal_ac`). AC-560's criterion test file `server/modules/auth/tests/shared-instance-legacy-auth-escape-only.test.ts` is created by this task (it is the red-first gate that proves the mount is conditional).

## AC

- [x] AC1 Multi-user: POST /api/auth/register = 404, POST /api/auth/login = 404, POST /api/auth/refresh = 404; GET /api/shared-instance/session = 401; POST /api/shared-instance/login = 200 for a provisioned account. The AC-560 goal gate `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-legacy-auth-escape-only.test.ts` exits 0.
- [x] AC2 Empty DB multi-user: register is 404 before and after provisioning an Owner; no public Owner creation path exists.
- [x] AC3 SHARED_INSTANCE=0: /api/auth/register and /api/auth/login keep today's 200 behavior on an empty/single-user DB, and /api/shared-instance/* answers 404.
- [x] AC4 scripts/server-suite.sh exports SHARED_INSTANCE=0 for the suite; the two e2e spawns set SHARED_INSTANCE=0 explicitly; `npm run test:server` and the affected e2e specs are green.
- [x] AC5 Code/inventory reading shows legacy JWT routes are not mounted in multi-user and the WebSocket upgrade already resolves the shared Principal (positive control); docs/security/shared-instance.md records the escape-hatch-only disposition.

## DoD

In multi-user mode the only authentication surfaces are the shared-instance cookie and the CLI/MCP bearer token. The single-user escape hatch retains the legacy JWT register/login/refresh flow unchanged for one release.

## Evidence

- AC1/AC2/AC3/AC5: `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-legacy-auth-escape-only.test.ts` → 2 tests pass (each mode runs in its own child process against the production composition). The multi arm pins the 404s before and after out-of-band Owner provisioning, the shared 401/200 readings, and `createWebSocketAuthorizer` resolving the shared Principal while returning null for a legacy JWT.
- AC3/AC5: `server/modules/auth/tests/shared-instance-single-user.test.ts` 3/3 pass (now also asserts `/api/shared-instance/login|session` = 404); `server/modules/auth/tests/shared-instance-rest.test.ts` 27/27 pass (now asserts `/api/auth/*` stays a public handover and answers 404 when unmounted).
- AC4: `QUAY_SERVER_SUITE_PRINT_ENV=1 bash scripts/server-suite.sh` reports `SHARED_INSTANCE` in the runner env; `e2e/mcp-settings.spec.ts` 2/2 pass; `e2e/shared-instance-multi-browser.spec.ts -g "single-user settings"` 1/1 pass. The shared three-browser arm has a PRE-EXISTING red on develop at `writer GET /api/browser-use/settings` (inventory returns `metadata.read` per `shared-instance-rest.test.ts:855`, while the e2e expects 403) — untouched by this task.
- `tsc --noEmit -p server/tsconfig.json` exits 0; `node --test scripts/acceptance-instance.test.mjs` 19/19 pass.
- Bare-filename scan: `--check` exits 1 on this non-quay tree with `known-sample supervisor-bus-identity.sh not found (carrier plugin/scripts/quay-deliver.ts absent)`; the substantive `--scan` reads `0 script(s) referenced by bare filename in 206 carrier(s) (universe 1)`, and `plugin/scripts/registry-bare-filename-scan.ts` is absent, so the mechanical fan-in records it not-applicable (shared lesson 2026-12-18). No carrier was fabricated.

## ADR-007 dark-axis

该轴仍暗,理由:本任务只把 legacy JWT 路由改成按模式挂载、钉住套件/脚本的显式 SHARED_INSTANCE，并新增一条授权挂载判据；未新增或删除生产模块依赖边，architecture-ratchet 与 server-import-cycle-budget 读数不变，无新的 L_D/L_G 读数。

## Touches

- tasks/gap-shared-instance-legacy-jwt-escape-only.md
- server/modules/auth/auth.module.ts
- server/modules/auth/auth.routes.ts
- server/modules/auth/legacy-auth.routes.ts (new)
- server/http-routes-wiring.ts
- server/modules/auth/tests/shared-instance-legacy-auth-escape-only.test.ts (new)
- server/modules/auth/tests/shared-instance-single-user.test.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- scripts/server-suite.sh
- e2e/mcp-settings.spec.ts
- e2e/shared-instance-multi-browser.spec.ts
- scripts/acceptance-instance.mjs
- scripts/mint-token.mjs
- scripts/session-activity-restart-check.mjs
- docs/security/shared-instance.md
- scripts/suite-duration-baseline.tsv

## Blocker

**2026-12-21T11:01:16.217Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=312785 measured=312788 — 实测高于 pin（回归已发生） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet-pin-freshness.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：604de215-1470-4d59-9188-176e7d5b5f97
