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

- [x] The inventory matcher returns a non-null, accurately scoped operation for exactly the observed paths/methods: `DELETE /api/user/drafts`, `GET /api/taskmaster/mcp-status`, `GET /api/taskmaster/tasks/:projectId`, `GET /api/settings/notification-preferences`, and `PUT /api/settings/notification-preferences`. Use an existing operation only when its capability accurately describes the request; otherwise add a narrow contract operation.
- [x] Real request-boundary tests exercise Reader, Writer, and Owner for each newly classified shape. An authorized caller reaches the handler; a role without the required capability is refused before handler execution; per-user notification preferences and drafts cannot read or mutate another user's data.
- [x] Negative controls prove an adjacent unlisted method/path under each touched mount still returns `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`; no mount-wide allow row is introduced.
- [x] An isolated real shared-instance browser run records the listed UI calls no longer receiving `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`, the role-appropriate result for notification-preference writes, and an unlisted-control route still denied. Record HTTP status/body and build SHA.
- [x] Focused REST/contract tests, the isolated browser spec, `node scripts/shared-instance/entry-audit.mjs --check`, `npm run typecheck`, and `git diff --check` exit 0.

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
- playwright.config.ts

## Evidence

Isolated four-context real-browser run: `node_modules/.bin/playwright test e2e/shared-instance-ui-rest-residuals.spec.ts --workers=1` → `1 passed (23.5s)`; build SHA `d8a76b71107cf76564daf7f982f4f8f8395149cc`; server spawned from the shipped composition with `SHARED_INSTANCE=1` over a throwaway SQLite database; Owner, writer-a, writer-b and Reader each signed in through the shipped login form. The raw `__UI_REST_RESIDUALS_EVIDENCE__` JSON line carries every status/body.

- Observed shapes for Owner/Writer/Reader: `GET /api/taskmaster/mcp-status` 200 (`{"hasMCPServer":false,...}`); `GET /api/taskmaster/tasks/999999` 404 `{"error":"Project not found",...}` (the real handler, not the gate); `GET /api/settings/notification-preferences` 200 with that user's preferences. No observed shape answered `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.
- Role-appropriate writes: `PUT /api/settings/notification-preferences` and `DELETE /api/user/drafts` → 200 for Owner/writer-a/writer-b, 403 `SHARED_INSTANCE_FORBIDDEN` for Reader.
- Default-deny controls for every role: `GET /api/taskmaster/tasks` and `GET /api/settings/notification-preferences/extra` → 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.
- Per-user isolation: writer-a saved `{channels:{sound:false},events:{actionRequired:false}}` and draft scope `ui-rest-isolation-scope`; writer-b read back the defaults (`sound:true`, `actionRequired:true`) and draft scopes `[]`; writer-a read back its own saved values and scope.

Commands, all exit 0 at `d8a76b711`:
- focused tests: `node --import tsx --test --test-concurrency=1 server/modules/auth/tests/shared-instance-contract.test.ts server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-writer.test.ts` → 35 pass / 0 fail.
- `node scripts/shared-instance/entry-audit.mjs --check` → `117 entries — rest=51 ws={paths:5,types:18} mcp=38 process=5`.
- `npm run typecheck`.
- `git diff --check`.

### Ratchet repair (after developing merge, 2026-12-20)

The first fan-in ran `server/shared/tests/architecture-ratchet.test.ts` against the branch and red on the 260-line new-file ceiling for two non-grandfathered files: `contract.ts` 264 and `rest-inventory.ts` 270. This round compacted the `Row` tuple type and the `compile()` row mapper (`rest-inventory.ts` 270→258) and folded the `notificationPreferences.write` entry comment plus the `OPERATION_CATALOG` assignment (`contract.ts` 264→260). No behaviour change: routes, operations and capability checks are identical.

- `npx tsx --test --tsconfig server/tsconfig.json server/shared/tests/architecture-ratchet.test.ts` → 10 pass / 0 fail (post-merge re-run).
- focused shared-instance tests → 35 pass / 0 fail.
- `npm run typecheck` → exit 0.
- `git diff --check` → exit 0.
- `registry-bare-filename-scan --check` → exit 1 with `known-sample supervisor-bus-identity.sh not found by scan`; this is the scanner's own delta canary, absent on this non-quay-shaped tree (no `plugin/scripts/quay-deliver.ts` carrier). Pre-existing/environmental; fan-in records `dead-set-check: not-applicable`.

## ADR-007 dark-axis record

该轴仍暗,理由:本任务只给现有 REST 库存补分类行与一个窄写操作，未新增模块或依赖边，架构图未重跑。