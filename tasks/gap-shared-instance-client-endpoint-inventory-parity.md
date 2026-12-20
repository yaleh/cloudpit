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

- [x] AC1 the AST coverage test passes on the current tree: OAuth consent/connected-app paths resolve to non-null operations; every `/api` literal is classified/public or has a backlog entry with owner or disposition; unresolved call sites are counted and named.
- [x] AC2 negative control: remove the OAuth consent context row (or its row module) -> the test fails naming `GET /api/oauth/authorize/context`; restore -> green. Record the exact failure line and restore command.
- [x] AC3 stale-backlog negative control: classify one backlog path (or add a temporary inventory row) without removing its backlog entry -> the test fails naming the stale entry; remove the entry -> green.
- [x] AC4 deny log: a real request denied by capability (for example a Reader write) emits one structured line with operation/reason/role/authMethod and no path/token/cookie; repeated requests increment a bounded count instead of flooding; an unclassified request keeps its existing `route-unclassified` line. Capture `console.warn` in a test and assert the format and the absence of secrets.
- [x] AC5 the new test file is <=260 lines; `scripts/suite-duration-baseline.tsv` has its row and the quay-test-script count pin is updated; the focused test, typecheck and lint exit 0.

## DoD

A future client-called `/api` route with no inventory row fails CI with its method/path and a named owner, instead of silently rendering an empty panel; runtime refusals distinguish missing classification from insufficient role, without exposing secrets. The backlog is the migration goal's work list and cannot go stale silently.

## Touches

- tasks/gap-shared-instance-client-endpoint-inventory-parity.md
- server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts (new)
- server/modules/auth/shared-instance/rest-gate.ts
- scripts/suite-duration-baseline.tsv
- server/shared/tests/quay-test-script.test.ts

## Evidence

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` → 4/4 pass, diagnostic `client endpoints=222 backlog=87 unresolved=8`. All eight OAuth consent/connected-app shapes (`GET /api/oauth/authorize/context`, `POST /api/oauth/authorize/decision`, the four `/api/settings/oauth-*` reads/revoke, `PATCH /api/settings/oauth-clients/:param/disable`, `POST /api/oauth/clients`) resolve to non-null operations. The 87 backlog entries carry `gap-shared-instance-app-ui-rest-parity`, `gap-shared-instance-settings-rest-parity`, or the explicit `deny` disposition. The 8 dynamic call sites are pinned by file+reason and printed as `file:line — reason` diagnostics (clientCore 453/693, clientTail 351, index 544/639, requests 96/187/214).
- AC2 negative control: `SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE=omit-oauth-consent npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` → exit 1. Exact failure line: `unclassified client endpoint GET /api/oauth/authorize/context at src/shared/api/clientCore.ts:63 — add a route row or a backlog entry with an owner or disposition` (the decision shape is named on the following line). Restore command: rerun without the env var — the fixture only filters the in-process rule list: `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` → 4/4 pass.
- AC3 stale-backlog negative control: `SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE=stale-backlog npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` → exit 1. Exact failure line: `stale backlog entry POST /api/git/commit — already classified (projects.update); remove it from the backlog`. Restore command: rerun without the env var → 4/4 pass.
- AC4: the AC4 test drives the shipped `createRestGate` with a Reader principal and fake identity guards, captures `console.warn`, and asserts one `[shared-instance] route-denied {"operation":"projects.create","reason":"reader-not-whitelisted","role":"reader","authMethod":"session","count":1}` line; the payload has no `path` field and neither the cookie nor the bearer-token value; 20 identical denials stop at 3 lines with the third `count:3`; `POST /api/fixture-unclassified` still emits `[shared-instance] route-unclassified {"method":"POST","path":"/api/fixture-unclassified","count":1}` and no route-denied line. The handler is never reached for the denied write.
- AC5: new test file = 260 lines; `architecture-ratchet.test.ts` `(instrument-lineBudget)` 260-line new-file ceiling passes (10/10 green). `scripts/suite-duration-baseline.tsv` carries `1100<TAB>server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts`; `quay-test-script.test.ts` AC7 (baseline coverage ≥ 90%) passes. `npx tsc --noEmit -p server/tsconfig.json` exit 0; `npx oxlint` on the changed TS files exit 0; focused test 4/4 pass.
- Regression: `shared-instance-rest.test.ts` 23/23 pass (the route-denied lines are additive; the unclassified line and its assertion are unchanged); `shared-instance-route-coverage.test.ts` 3/3 pass; `architecture-ratchet.test.ts` 10/10 pass.
- ADR-007:
  - L_G server-import-cycle-budget: files=1028 resolvedEdges=3615 file_sccs=2(baseline-contained)
  - L_D 该轴仍暗,理由:本任务只新增一个 server 测试文件（tests 目录不入导入图）与 rest-gate 内的进程内计数，未改动包/目录边界或层依赖声明
- Registry scan note (not an AC): `registry-bare-filename-scan.js --check --root <worktree>` exits 1 with `RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`. The same command against the untouched develop checkout exits 1 identically and the carrier path does not exist in this repo (it lives in the quay plugin repo), so this is the documented non-quay-tree not-applicable reading, not a task-introduced failure.
