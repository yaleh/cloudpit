---
id: gap-shared-instance-ui-rest-access
title: Classify active shared-instance UI REST routes instead of default-denying them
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
The production shared-instance REST gate authenticates the cookie correctly, but active Cloudpit UI reads and writes still hit broad `operation: null` rows in `server/modules/auth/shared-instance/rest-inventory.ts`. The gate deliberately fails closed and returns 403 for these requests even to Owner, so the UI reports repeated failures for plugin listing, TaskMaster status, browser-use settings, voice config/runtime/health, scheduled messages, user drafts, and observation view events (and other actively used UI routes recorded in the same incident). This is a route-classification gap, not an authentication failure. Keep the default-deny catch-all rows; classify only concrete, active route shapes with existing least-privilege operations and add a role matrix proving the intended readers/writers remain bounded. Related but distinct: `gap-session-hosts-rest-inventory-unclassified` (done) only classified `/api/session-hosts`; `gap-discussions-rest-inventory-missing` (done) only classified discussions.

## Plan
1. Map the concrete active UI route shapes represented by the incident (`GET /api/plugins`; `GET /api/taskmaster/installation-status`; `GET /api/browser-use/settings`; `GET /api/voice/config`, `/runtime-config`, `/health`; `GET /api/scheduled-messages`; `PUT /api/user/drafts`; `POST /api/observation/view-events`) and any directly associated read/write route necessary for the same user-visible workflow. Do not classify an entire mount as allowed.
2. Assign each exact shape an existing operation from the shared-instance contract. Add a narrow contract capability only if no existing operation accurately represents the action. Preserve the tail default-deny row for all unlisted methods/paths.
3. Extend the production REST gate criteria with positive role-specific cases and negative/unmatched cases. Verify these paths stop returning `SHARED_INSTANCE_ROUTE_UNCLASSIFIED` for authorized roles while roles lacking the operation remain refused before handler execution.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-writer.test.ts` exits 0; the active UI route shapes above match non-null operation rules and reach their stub handlers for authorized principals.
- [x] The same tests exercise Reader, Writer, and Owner decisions for the newly classified reads/writes; denied roles receive `SHARED_INSTANCE_FORBIDDEN` before handler execution, and the chosen access does not grant a broader capability than the route's operation requires.
- [x] Negative controls prove an unlisted method/path under every touched mount still receives `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`; the catch-all default-deny rows remain in the inventory.
- [x] `node scripts/shared-instance/entry-audit.mjs --check` exits 0 and `npm run typecheck` exits 0.
- [x] `git diff --check` exits 0.

## DoD
In a real shared-instance browser session, the active UI calls listed above no longer fail with `SHARED_INSTANCE_ROUTE_UNCLASSIFIED` for the roles authorized by the contract; restricted writes remain denied and do not reach their handlers. The REST inventory still refuses an unlisted route by default. Evidence includes the role-specific HTTP status/body readings and a clean entry audit.

## Touches
- tasks/gap-shared-instance-ui-rest-access.md
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-writer.test.ts
- server/modules/auth/tests/shared-instance-contract.test.ts

## Evidence
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-writer.test.ts` → 32 pass / 0 fail (includes the new role-matrix and negative-control cases at the real request boundary).
- `shared-instance-contract.test.ts` (operation-count pin 38→40) plus `shared-instance-default-deny|roles|reader|route-coverage` → 27 pass / 0 fail.
- `node scripts/shared-instance/entry-audit.mjs --check` → exit 0 (117 entries; rest=51).
- `node scripts/shared-instance/security-audit.mjs --check` → exit 0 (enforced=89, default-deny=14).
- `npm run typecheck` → exit 0 (client + server + scripts).
- `git diff --check` → exit 0.
- `registry-bare-filename-scan.js --check` → exit 1 is the scanner's own delta-canary drift on this non-quay tree (canary `supervisor-bus-identity.sh` absent; reproduces on develop before this change), not a bare-pin finding; fan-in records not-applicable.

## ADR-007
该轴仍暗,理由:本任务只分类 REST 路由行，未改变模块依赖图，未采集 L_D/L_G 读数。

## Blocker

**2026-12-20T08:39:02.782Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: lineBudget server/modules/auth/shared-instance/contract.ts 基线外→264 — 新文件不得超过 260 行 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：4a3d05f1-a2e7-4380-8878-9b995e8697f1
