---
id: gap-shared-instance-ui-rest-routes-observed-denials
title: Classify remaining active shared-instance UI REST routes observed as
  default-denied
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - auth
parent: null
children: []
extra:
  schema: execution
---
## Proposal

The completed `gap-shared-instance-ui-rest-access` correctly classified its named routes while preserving default-deny for unlisted shapes. After the current built server started, its own `[shared-instance] route-unclassified` log recorded active browser requests still denied: `DELETE /api/user/drafts`, `GET /api/taskmaster/mcp-status`, `GET /api/taskmaster/tasks/:projectId`, and `GET`/`PUT /api/settings/notification-preferences` (observed between 2026-12-20T09:28Z and 09:33Z). These are a residual route-inventory gap, not evidence that the WebSocket `chat.send` frame was refused. Classify only these exact active shapes with least-privilege operations; do not broaden whole mounts or join this task to message submission/reconnect work.

<!-- dedup-ref --> Related but distinct completed task `gap-shared-instance-ui-rest-access` classified the installation-status, plugin, browser-use, voice, scheduled-message, draft PUT, and view-event shapes. This task is limited to newly observed residual paths and keeps the existing fallback refusals for everything else.

## AC

- [ ] The inventory matcher returns a non-null, accurately scoped operation for exactly the observed paths/methods: `DELETE /api/user/drafts`, `GET /api/taskmaster/mcp-status`, `GET /api/taskmaster/tasks/:projectId`, `GET /api/settings/notification-preferences`, and `PUT /api/settings/notification-preferences`. Use an existing operation only when its capability accurately describes the request; otherwise add a narrow contract operation.
- [ ] Real request-boundary tests exercise Reader, Writer, and Owner for each newly classified shape. An authorized caller reaches the handler; a role without the required capability is refused before handler execution; per-user notification preferences and drafts cannot read or mutate another user's data.
- [ ] Negative controls prove an adjacent unlisted method/path under each touched mount still returns `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`; no mount-wide allow row is introduced.
- [ ] An isolated real shared-instance browser run records the listed UI calls no longer receiving `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`, the role-appropriate result for notification-preference writes, and an unlisted-control route still denied. Record HTTP status/body and build SHA.
- [ ] Focused REST/contract tests, the isolated browser spec, `node scripts/shared-instance/entry-audit.mjs --check`, `npm run typecheck`, and `git diff --check` exit 0.

## DoD

Operate a real shared-instance browser against an isolated server and prove the five observed UI request shapes are handled according to the shared-instance role contract, with no access to another user's drafts or notification preferences. A nearby unlisted request remains denied by the default-deny gate. Evidence includes actual HTTP readings and the actor role, not merely a non-null inventory row or a stub handler test.

## Touches

- tasks/gap-shared-instance-ui-rest-routes-observed-denials.md
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-writer.test.ts
- server/modules/auth/tests/shared-instance-contract.test.ts
- e2e/shared-instance-ui-rest-residuals.spec.ts (new)