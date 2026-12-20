---
id: gap-shared-instance-app-ui-rest-parity
title: "Shared-instance non-settings app UI REST parity: architecture, cockpit
  cards, git, worktrees, observation, plugins and browser-use, with real router
  coverage"
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - auth
  - multi-user
  - ui
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-oauth-consent-and-app-surfaces-inventory
  - gap-shared-instance-client-endpoint-inventory-parity
  - gap-shared-instance-settings-rest-parity
---
## Proposal

The remaining application UI routes are still default-denied in shared mode. This task classifies the active non-settings surfaces by mount, using the row-module pattern introduced by the OAuth inventory task (`rest-inventory-app.ts`, registered in `rest-inventory.groups.ts`), and a real router walk.

CLASSIFICATION:
- architecture: `POST /graph`, `/mentions`, `/search` are reads (`projects.detail`); `POST /refresh` writes `projects.update`; `GET /refresh/status` is `metadata.read`.
- cockpit cards: `POST /confirm` is an approval decision (`approvals.decide.rest`); `POST /dismiss` and `/feedback/resend` are message writes (`messages.send`, or a narrow `cockpit.cards.act` only if the existing operations do not accurately describe them).
- git: `POST /commit`, `/stage` and the other UI-called git writes are `projects.update`; GET reads stay reads. Enumerate the real git router; do not guess the write set.
- worktrees: `GET /` is `projects.detail`; `POST /create`, `/open`, `/merge`, `/remove` are `projects.update`.
- observation: `GET /wall` is `metadata.read`; `POST /seen`, `PUT|DELETE /watch/:uri` are personal state (`personal.manage`). Decide `POST /view-events`: it is currently `viewEvents.record` with `message.write` (Reader denied); either move it to personal managed read telemetry or record the explicit decision and its UI consequence. No silent change.
- plugins: `GET /:name/manifest` and `GET /:name/assets/*` are `metadata.read`; management (`POST /install`, `POST /:name/update`, `PUT /:name/enable`, `DELETE /:name`) is Owner `settings.manage`. The plugins list already has a row; the stale production build is the deployment task's concern.
- browser-use: `GET /status` and `GET /settings` are `metadata.read`; `PUT /settings` and `POST /runtime/install` are Owner `settings.manage`; `GET /sessions` is `metadata.read`; session stop/delete is `session.write` (Writer) or the recorded Owner policy. Do not widen `/api/browser-use-mcp`.
- notifications: the SPA endpoint map has no caller; the client-endpoint census decides. If there is no caller, leave default-denied and record it; do not invent a row.
No project/session ACL. Every `operation=null` fallback stays.

## AC

- [ ] AC1 real router walk coverage: new `server/modules/auth/tests/shared-instance-app-ui-route-coverage.test.ts` mounts and walks the real architecture, cockpit, git, worktrees, observation, plugins and browser-use routers; every route resolves to a non-null operation or an explicit public/denied disposition. Negative control: a fixture unlisted route reds; restoring it greens. Record route counts per mount.
- [ ] AC2 role matrix over real HTTP: Reader can read architecture graph/mentions/search, the observation wall, the worktrees list, plugin manifest/assets and browser-use status; Reader writes are 403. Writer can confirm cockpit cards, git commit/stage, worktree create/open/merge/remove and the enumerated git writes; Owner additionally manages plugins/browser-use settings. Unauthorized calls are 403 and handler counters stay zero.
- [ ] AC3 observation personal state: seen/watch are allowed for every role (`personal.manage`); the `view-events` disposition is recorded and tested (if moved to personal, Reader gets 200; if left Writer-only, the UI consequence is explicit). No secret or path leak.
- [ ] AC4 real browser smoke: an isolated shared instance with Owner/Writer/Reader contexts opens architecture search, cockpit card confirm, the Git panel commit/stage, the worktrees panel, the observation wall/cockpit home, a plugin icon/manifest load and browser-use status; each role receives the role-appropriate result and the server log has zero `route-unclassified` for authorized calls. Record URLs/statuses and build SHA.
- [ ] AC5 client-endpoint backlog: all app-UI entries are removed or have an explicit hide/deny disposition; client-endpoint coverage stays green. The new test file is <=260 lines; the duration baseline row and quay-test-script pin are updated.
- [ ] AC6 typecheck, lint and focused tests exit 0; evidence from a newly built isolated shared instance; no production restart.

## DoD

In shared-instance mode Reader can browse the cockpit/architecture/worktrees/plugin assets/observation wall without 403s; Writer can perform the project/cockpit/git/worktree writes it already had; Owner retains plugin/browser-use administration. Every active route is classified or explicitly hidden/denied, with a real router coverage criterion and browser evidence. No project/session visibility ACL.

## Touches

- tasks/gap-shared-instance-app-ui-rest-parity.md
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/self-service-operations.ts
- server/modules/auth/shared-instance/rest-inventory-app.ts (new)
- server/modules/auth/shared-instance/rest-inventory.groups.ts
- server/modules/auth/tests/shared-instance-contract.test.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-writer.test.ts
- server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts
- server/modules/auth/tests/shared-instance-app-ui-route-coverage.test.ts (new)
- server/modules/browser-use/browser-use.routes.ts
- scripts/suite-duration-baseline.tsv
- server/shared/tests/quay-test-script.test.ts
- e2e/shared-instance-ui-rest-residuals.spec.ts
- docs/security/shared-instance.md
- docs/security/shared-instance-audit.md
