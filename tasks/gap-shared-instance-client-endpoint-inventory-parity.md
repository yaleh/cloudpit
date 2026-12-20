---
id: gap-shared-instance-client-endpoint-inventory-parity
title: "Shared-instance client endpoint inventory parity: AST coverage test,
  owned backlog, and structured denial logs"
status: ready
labels:
  - gap
  - shared-instance
  - security
  - auth
  - multi-user
  - instrumentation
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-oauth-consent-and-app-surfaces-inventory
---
## Proposal

The REST inventory can silently miss a client-called route: today `route-unclassified` is only a `console.warn` and the existing coverage test walks migrated mounts only. This task makes gaps visible before a user hits them.

1. New server test `server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` parses the client endpoint map (`src/shared/api/clientCore.ts`, `clientTail.ts`, `requests.ts`, `voiceConfig.ts`; add any other endpoint-map file the AST walk discovers) with the TypeScript compiler API. For every `get/post/put/del/patch` literal whose path starts with `/api`, normalize template interpolations to `:param` and call `matchRestRoute`. Assert `guard === 'public'` or `operation !== null`. Unresolvable call sites must be listed with file:line and reason; no silent skip.
2. A documented `SHARED_INSTANCE_CLIENT_ENDPOINT_BACKLOG` maps each remaining unclassified client-called shape to the owning task (settings/app parity) or a disposition (`hide`/`deny`). If a backlog path becomes classified, the test fails until the entry is removed.
3. `rest-gate.ts` emits one structured, secret-free denial line per `(operation, reason, role)` per process, with a bounded repeat count. It distinguishes `SHARED_INSTANCE_ROUTE_UNCLASSIFIED` (no row) from a capability/role denial; no path, token or cookie in the line. No production startup hard-fail: the existing intentionally denied mounts are legal.
4. Register the new test file in `scripts/suite-duration-baseline.tsv` and the server-test count pin in `server/shared/tests/quay-test-script.test.ts`. The test file stays <=260 lines.

## AC

- [ ] AC1 the AST coverage test passes on the current tree: OAuth consent/connected-app paths resolve to non-null operations; every `/api` literal is classified/public or has a backlog entry with owner or disposition; unresolved call sites are counted and named.
- [ ] AC2 negative control: remove the OAuth consent context row (or its row module) -> the test fails naming `GET /api/oauth/authorize/context`; restore -> green. Record the exact failure line and restore command.
- [ ] AC3 stale-backlog negative control: classify one backlog path (or add a temporary inventory row) without removing its backlog entry -> the test fails naming the stale entry; remove the entry -> green.
- [ ] AC4 deny log: a real request denied by capability (for example a Reader write) emits one structured line with operation/reason/role/authMethod and no path/token/cookie; repeated requests increment a bounded count instead of flooding; an unclassified request keeps its existing `route-unclassified` line. Capture `console.warn` in a test and assert the format and the absence of secrets.
- [ ] AC5 the new test file is <=260 lines; `scripts/suite-duration-baseline.tsv` has its row and the quay-test-script count pin is updated; the focused test, typecheck and lint exit 0.

## DoD

A future client-called `/api` route with no inventory row fails CI with its method/path and a named owner, instead of silently rendering an empty panel; runtime refusals distinguish missing classification from insufficient role, without exposing secrets. The backlog is the migration goal's work list and cannot go stale silently.

## Touches

- tasks/gap-shared-instance-client-endpoint-inventory-parity.md
- server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts (new)
- server/modules/auth/shared-instance/rest-gate.ts
- scripts/suite-duration-baseline.tsv
- server/shared/tests/quay-test-script.test.ts
