---
id: gap-shared-instance-default-flip-rollout
title: "Shared-instance: production rollout and rollback rehearsal for the
  multi-user default"
status: ready
labels:
  - gap
  - shared-instance
  - operations
  - multi-user
  - migration
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-multiuser-default-flip
---
## Proposal

This is the operator gate after the default flip. Per ADR-008: back up `~/.cloudpit/auth.db` together with its `-wal`/`-shm` siblings; build and verify the build-info SHA matches the source HEAD; restart in a maintenance window with the shared-PGID child-session warning; verify Owner/Writer/Reader login, WebSocket, MCP, OAuth consent and Settings; rehearse `SHARED_INSTANCE=0` rollback in an isolated instance and record the two-boot evidence. The task changes no runtime code. Production rollout evidence is human-supplied; until it exists the task is not done.

## AC

- [ ] AC1 Pre-rollout: the `auth.db` backup including WAL/SHM is recorded, and the running build-info SHA equals the source HEAD under test.（待外部）
- [ ] AC2 Isolated multi-user arm (no `SHARED_INSTANCE`, explicit session secret, provisioned Owner): Owner/Writer/Reader login, a WebSocket handshake, an MCP call, OAuth consent and Settings reads are recorded in an evidence JSON.
- [ ] AC3 Isolated rollback arm (`SHARED_INSTANCE=0`, same database): `POST /api/shared-instance/login` 404, `POST /api/auth/login` 200, `/health` 200; additive columns and the ledger remain; evidence JSON recorded.
- [ ] AC4 Production rollout (human-operated maintenance window): PGID child-session warning acknowledged; post-boot `/health` and three-role verification recorded; no automatic restart by the executor.（待外部）
- [ ] AC5 The operations runbook and the rollback evidence document are updated with the verified readings; `git diff` contains no runtime code.

## DoD

The multi-user default is rolled out with a rehearsed, evidenced rollback; an operator can return to the single-user escape hatch with `SHARED_INSTANCE=0`, and the site is verified in both modes.

## Touches

- tasks/gap-shared-instance-default-flip-rollout.md
- docs/operations/shared-instance.md
- docs/evidence/shared-instance-default-migration/rollback-exercise.json
- README.md
