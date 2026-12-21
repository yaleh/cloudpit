---
id: gap-shared-instance-owner-startup-preflight
title: "Shared-instance: fail-closed startup preflight for a readable DB and at
  least one active Owner"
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
---
## Proposal

ADR-008 §4 requires multi-user startup to prove the database is readable and contains at least one `role='owner' AND status='active'` account before serving. Otherwise the process must fail closed with the out-of-band provision command; there must be no public "first account becomes Owner" route. Today createSharedInstanceServices() only checks the mode and never verifies an Owner. Add a preflight module (pure check + DB adapter) and call it from the production boot path (server/main.ts) after database initialization and before mountHttpRoutes/server.listen. Keep the preflight OUT of createSharedInstanceServices(): the shared unit tests intentionally mount the surface before seeding accounts with a synthetic bootstrap principal, so a factory-level check would break them. Use the shipped scripts/shared-instance/provision-accounts.mjs in the error text. Existing single-user rows are migrated to role='owner', status='active', so an upgraded install passes and its existing account can log in through the shared login with the old password.

## AC

- [ ] AC1 Pure preflight: an empty users table, a missing table, only a Writer, or a disabled Owner all return not-ok; exactly one active Owner returns ok. Runnable unit test.
- [ ] AC2 Real boot: SHARED_INSTANCE=1 + explicit secret + empty DB exits non-zero, stderr contains the provision-accounts.mjs command, and the port is not listening.
- [ ] AC3 Same config + a provisioned active Owner: the server boots; GET /health = 200; GET /api/shared-instance/session = 401; shared login = 200; GET /api/shared-instance/accounts = 200 as that Owner.
- [ ] AC4 Upgrade arm: start from a pre-existing single-user database (one row, role/status/session_version added by the idempotent migration); the preflight passes and the account logs in through /api/shared-instance/login with its old password.
- [ ] AC5 SHARED_INSTANCE=0 escape hatch boots unchanged; unit test + an isolated two-boot reading are recorded; `npm run test:server`, `npm run typecheck`, `npm run lint` exit 0; no production restart.

## DoD

A multi-user instance cannot start empty or without an active Owner. The operator sees the exact provision command, and an upgraded single-user database still starts with its existing account as Owner.

## Touches

- tasks/gap-shared-instance-owner-startup-preflight.md
- server/modules/auth/shared-instance/preflight.ts (new)
- server/modules/auth/tests/shared-instance-preflight.test.ts (new)
- server/main.ts
- scripts/shared-instance/provision-accounts.mjs
- docs/operations/shared-instance.md
- README.md
