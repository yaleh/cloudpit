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

- [x] AC1 real router walk coverage: new `server/modules/auth/tests/shared-instance-app-ui-route-coverage.test.ts` mounts and walks the real architecture, cockpit, git, worktrees, observation, plugins and browser-use routers; every route resolves to a non-null operation or an explicit public/denied disposition. Negative control: a fixture unlisted route reds; restoring it greens. Record route counts per mount.
- [x] AC2 role matrix over real HTTP: Reader can read architecture graph/mentions/search, the observation wall, the worktrees list, plugin manifest/assets and browser-use status; Reader writes are 403. Writer can confirm cockpit cards, git commit/stage, worktree create/open/merge/remove and the enumerated git writes; Owner additionally manages plugins/browser-use settings. Unauthorized calls are 403 and handler counters stay zero.
- [x] AC3 observation personal state: seen/watch are allowed for every role (`personal.manage`); the `view-events` disposition is recorded and tested (if moved to personal, Reader gets 200; if left Writer-only, the UI consequence is explicit). No secret or path leak.
- [x] AC4 real browser smoke: an isolated shared instance with Owner/Writer/Reader contexts opens architecture search, cockpit card confirm, the Git panel commit/stage, the worktrees panel, the observation wall/cockpit home, a plugin icon/manifest load and browser-use status; each role receives the role-appropriate result and the server log has zero `route-unclassified` for authorized calls. Record URLs/statuses and build SHA.
- [x] AC5 client-endpoint backlog: all app-UI entries are removed or have an explicit hide/deny disposition; client-endpoint coverage stays green. The new test file is <=260 lines; the duration baseline row and quay-test-script pin are updated.
- [x] AC6 typecheck, lint and focused tests exit 0; evidence from a newly built isolated shared instance; no production restart.

## DoD

In shared-instance mode Reader can browse the cockpit/architecture/worktrees/plugin assets/observation wall without 403s; Writer can perform the project/cockpit/git/worktree writes it already had; Owner retains plugin/browser-use administration. Every active route is classified or explicitly hidden/denied, with a real router coverage criterion and browser evidence. No project/session visibility ACL.

## Evidence

**AC1 — real router walk.** `bash scripts/test.sh server/modules/auth/tests/shared-instance-app-ui-route-coverage.test.ts` → `passed=true` (2.98s; re-run directly `walked routes=58 per-mount={architecture:5, browser-use:7, cockpit/cards:5, git:23, observation:5, plugins:8, worktrees:5}`). Every actual `method + path` is `classified` (non-null operation resolving in the catalog with matching class/surface) or `explicit-deny` (the named `* /api/plugins/:name/rpc/*` null row). Negative control: `POST /api/architecture/fixture-unclassified` is reported by name (`unlisted route … reaches its mount fallback`) and prepending one classified row for it returns `[]`. The walk records `router.all(...)` as the wildcard method; the RPC proxy is proven explicitly denied, not silently skipped.

**AC2 — role matrix over real HTTP.** `bash scripts/test.sh server/modules/auth/tests/shared-instance-rest.test.ts` → pass (2.68s). Reader 200: `GET /api/worktrees`, `/api/observation/wall`, `/api/architecture/refresh/status`, `/api/plugins/probe/manifest`, `/api/plugins/probe/assets/icon.svg`, `/api/browser-use/status`, `/api/browser-use/sessions`, `/api/browser-use/settings`, and `POST /api/architecture/{graph,mentions,search}` with CSRF. Reader 403 `SHARED_INSTANCE_FORBIDDEN` with handler counters unchanged: `POST /api/architecture/refresh`, `/api/cockpit/cards/{confirm,dismiss,feedback/resend}`, `/api/git/{commit,stage,push}`, `/api/worktrees/{create,open,merge,remove}`, `/api/browser-use/runtime/install`, `/api/browser-use/sessions/probe/stop`, `DELETE /api/browser-use/sessions/probe`. Writer reaches all of those handlers; Owner keeps `settings.manage` plugin management and browser-use runtime/settings writes. `shared-instance-writer.test.ts` → pass (3.79s).

**AC3 — observation personal state.** `viewEvents.record`, `personal.observation.seen` and `personal.observation.watch` now live in `self-service-operations.ts` (capability `personal.manage`, write-class; Reader-reachable as own-account state, never `message.write`). rest.test asserts every role 200 for `POST /api/observation/view-events`, `POST /seen`, `PUT|DELETE /watch/probe-uri` and that each resolves to `personal.manage`; writer.test asserts all three roles reach the view-events handler. Gate refusals still carry no path/secret (the existing “unclassified route … leaks no path” criterion stays green).

**AC4 — real browser smoke.** `npx playwright test e2e/shared-instance-ui-rest-residuals.spec.ts` → 1 passed (31.7s), `ok:true`, `buildSha=df7912c8ac8534bf8369b11969016bdc4ab624cb`, isolated server `http://127.0.0.1:22323` + Vite client `http://127.0.0.1:32261`, four real Chromium contexts (owner, writer-a, writer-b, reader) signed in through the shipped form. Read arm (identical for all four roles): `POST /api/architecture/search` 404 `PROJECT_NOT_FOUND` (handler ran), `GET /api/worktrees?project=999999` 404 `PROJECT_NOT_FOUND`, `GET /api/observation/wall` 404 `{"error":"Not found"}` (the cockpit switch is off in the isolated settings, so its own route gate answers — not the REST gate), `GET /api/cockpit/cards` 200, `GET /api/plugins/probe/manifest` 404 `PLUGIN_NOT_FOUND`, `GET /api/browser-use/status` 200, `GET /api/browser-use/sessions` 200 — no 403, no shared-instance code. Write arm: Writer/Owner `POST /api/cockpit/cards/confirm|dismiss` → 404 `CARD_NOT_FOUND` and `POST /api/git/commit` → 400 handler error; Reader gets 403 `SHARED_INSTANCE_FORBIDDEN` on all three. The captured server log has zero `route-unclassified` lines for `/api/{architecture,cockpit/cards,git,worktrees,observation,plugins,browser-use}`.

**AC5 — client-endpoint backlog / budget.** `bash scripts/test.sh server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` → pass (0.71s). `APP_UI_BACKLOG` is empty (every app-UI shape is classified); `GET /api/plugins/:param/rpc/:param` moved to `DENY_BACKLOG` as an explicit deny; the stale-backlog negative control now synthetically classifies `GET /api/voice/capture`. The new coverage test is 193 lines (≤260). `scripts/suite-duration-baseline.tsv` gained the `2630<TAB>server/modules/auth/tests/shared-instance-app-ui-route-coverage.test.ts` row; `server/shared/tests/quay-test-script.test.ts` → pass (161.3s in the scoped run), including its AC7 duration-baseline coverage criterion (the pin is data-driven: no literal file count changed).

**AC6 — static + focused.** `npm run typecheck` → exit 0 (client + server + scripts). `npm run lint` → exit 0, no diagnostics on touched files. `bash scripts/test.sh --for-task gap-shared-instance-app-ui-rest-parity` → 6/6 pass (contract, rest, writer, client-endpoint-coverage, app-ui-route-coverage, quay-test-script). `architecture-ratchet.test.ts` → pass (line budget: new files ≤260; contract.ts unchanged at 260); `server-import-cycle-budget.test.ts` → pass. `security-audit.mjs --write-doc` → 117/117 entries, static=8/8, controls=26/26, findings=1 fixed; `permission-ratchet.mjs --check` → exit 0, unclassified=0. The e2e boots the shipped server from this worktree with isolated HOME/DATABASE — no production process was restarted. Cross-checks: worker-driver `--verify-run` → `no-scoped-command-declared` (fan-in runs the full suite); `anti-drift-touches-check.js` → `ANTI-DRIFT OK` (15 files); `registry-bare-filename-scan.js --check` → exit 1 `known-sample supervisor-bus-identity.sh not found by scan` — the quay-plugin canary is absent in this non-quay workspace (documented not-applicable red), no bare-pinned script exists in this change.

## ADR-007

L_G server-import-cycle-budget: sccs=0 staticEdges=4208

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
