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

- [ ] AC1 The pure resolver answers: `{}`, empty, and unknown values ⇒ enabled; `0`/`false` ⇒ disabled; `1`/`true` ⇒ enabled. Unit test.
- [ ] AC2 A child process with `SHARED_INSTANCE` deleted, explicit `SHARED_INSTANCE_SESSION_SECRET`, and a provisioned active Owner boots: `/health` 200, `GET /api/shared-instance/session` 401, `POST /api/shared-instance/login` 200, `POST /api/auth/register` 404, `GET /api/shared-instance/accounts` 200 as that Owner.
- [ ] AC3 A child process with `SHARED_INSTANCE=0` keeps the escape hatch: empty-DB `POST /api/auth/register` and `POST /api/auth/login` 200, all `/api/shared-instance/*` 404, and single-user Settings renders 16 tabs with no Users & Roles (the T1 fix).
- [ ] AC4 Docs/ADR updated: README default table, `.env.example`, security/operations/configuration docs, and ADR-008 status accepted; no remaining "unset ⇒ single-user until the flip lands" claim.
- [ ] AC5 `npm run test:server`, `npm run test:client`, `npm run typecheck`, `npm run lint` exit 0; `scripts/server-suite.sh` defaults to `SHARED_INSTANCE=0`; the two single-user e2e spawns set `SHARED_INSTANCE=0` explicitly; no production restart.

## DoD

A default install with no `SHARED_INSTANCE` boots multi-user, requires an explicit session secret and an active Owner, and refuses legacy JWT auth routes. `SHARED_INSTANCE=0` remains a working single-user escape hatch with its regression criterion green.

## Touches

- tasks/gap-shared-instance-multiuser-default-flip.md
- server/modules/auth/shared-instance/mode.ts
- server/modules/auth/tests/shared-instance-single-user.test.ts
- server/modules/auth/tests/shared-instance-multiuser-default.test.ts (new)
- scripts/server-suite.sh
- e2e/mcp-settings.spec.ts
- e2e/shared-instance-multi-browser.spec.ts
- README.md
- docs/security/shared-instance.md
- docs/operations/shared-instance.md
- docs/reference/configuration.md
- .env.example
- adr/ADR-008-多用户为默认与单用户逃生开关.md
