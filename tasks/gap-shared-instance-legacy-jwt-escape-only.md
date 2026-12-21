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

- [ ] AC1 Multi-user: POST /api/auth/register = 404, POST /api/auth/login = 404, POST /api/auth/refresh = 404; GET /api/shared-instance/session = 401; POST /api/shared-instance/login = 200 for a provisioned account. The AC-560 goal gate `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-legacy-auth-escape-only.test.ts` exits 0.
- [ ] AC2 Empty DB multi-user: register is 404 before and after provisioning an Owner; no public Owner creation path exists.
- [ ] AC3 SHARED_INSTANCE=0: /api/auth/register and /api/auth/login keep today's 200 behavior on an empty/single-user DB, and /api/shared-instance/* answers 404.
- [ ] AC4 scripts/server-suite.sh exports SHARED_INSTANCE=0 for the suite; the two e2e spawns set SHARED_INSTANCE=0 explicitly; `npm run test:server` and the affected e2e specs are green.
- [ ] AC5 Code/inventory reading shows legacy JWT routes are not mounted in multi-user and the WebSocket upgrade already resolves the shared Principal (positive control); docs/security/shared-instance.md records the escape-hatch-only disposition.

## DoD

In multi-user mode the only authentication surfaces are the shared-instance cookie and the CLI/MCP bearer token. The single-user escape hatch retains the legacy JWT register/login/refresh flow unchanged for one release.

## Touches

- tasks/gap-shared-instance-legacy-jwt-escape-only.md
- server/modules/auth/auth.module.ts
- server/modules/auth/auth.routes.ts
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
