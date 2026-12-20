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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-writer.test.ts` exits 0; the active UI route shapes above match non-null operation rules and reach their stub handlers for authorized principals.
- [ ] The same tests exercise Reader, Writer, and Owner decisions for the newly classified reads/writes; denied roles receive `SHARED_INSTANCE_FORBIDDEN` before handler execution, and the chosen access does not grant a broader capability than the route's operation requires.
- [ ] Negative controls prove an unlisted method/path under every touched mount still receives `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`; the catch-all default-deny rows remain in the inventory.
- [ ] `node scripts/shared-instance/entry-audit.mjs --check` exits 0 and `npm run typecheck` exits 0.
- [ ] `git diff --check` exits 0.

## DoD
In a real shared-instance browser session, the active UI calls listed above no longer fail with `SHARED_INSTANCE_ROUTE_UNCLASSIFIED` for the roles authorized by the contract; restricted writes remain denied and do not reach their handlers. The REST inventory still refuses an unlisted route by default. Evidence includes the role-specific HTTP status/body readings and a clean entry audit.

## Touches
- tasks/gap-shared-instance-ui-rest-access.md
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-writer.test.ts