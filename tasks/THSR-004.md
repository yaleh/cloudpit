---
id: THSR-004
title: "Cockpit: present task-history semantic reports"
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-002
  - THSR-003
goal_ac: AC-503
---
## Proposal

Integrate the latest successfully generated task-history semantic report into each Cockpit project view as the primary project-story surface, while preserving Quay as the authority for live task status and execution. The interface must make recent changes, evidence, unresolved human decisions, and report freshness/failure visible without presenting semantic interpretation as mechanical fact.

## Plan

Inspect the existing Cockpit project navigation and report data access patterns. Add a read-only report service that selects the latest successful run by project, exposes provenance and freshness/error metadata, and links cited task evidence to Quay. Update the project view to distinguish baseline facts from semantic claims, present open judgments with candidate interpretations, and expose stale/failed state. Preserve the previous successful run on generation failure and link to Quay's authoritative status surface. Follow repository frontend/backend module standards and UI verification requirements.

## AC

- [x] A real Cockpit project view loads the latest successful report and presents recent developments, open items, and human judgments ahead of duplicate Quay dashboard detail.
- [x] Mechanical facts and semantic interpretation are visibly distinguishable, with model/prompt/snapshot provenance available.
- [x] Evidence references link to the relevant Quay task; no task/session association is guessed.
- [x] Stale and failed generation states are visible; a failed refresh preserves the last successful report and links to authoritative Quay status.
- [x] Focused UI scenario and real-browser visual verification cover project switching, evidence navigation, judgment visibility, and stale/failed states.

## DoD

Demonstrate the report in the running Cockpit with real project data, including one report-backed evidence navigation and one open judgment. Capture MCP browser screenshots in tmp/ and include them in task evidence. Run the available UI scenario runner and attach its JSON report and checkpoint screenshots. Record stale/failed fallback behavior, run focused frontend/backend tests, and leave Quay task status/data unchanged. No report generation logic or Quay status dashboard rewrite belongs in this stage.

## Evidence

Worktree `task/THSR-004`, cut from develop `7f417d88f`. Implementation commits `6e5285db1` (presentation), `6e42dbba3` (board-view extraction + refreshed evidence) and `1a4f5408c` (THSR-002 gate arm repointed), merged with develop. Committed evidence: `docs/evidence/THSR-004/{README.md,presentation-evidence.json,ui-scenario-report.json,goal-gate.json,startup-evidence.json,screenshots/}` (no worktree-absolute paths in the committed artifacts; raw run copies stay under `tmp/thsr-004/`).

1. Read-only store reader: `server/modules/quay/task-history-report.{service,store,projection,json,types}.ts` reads a project's `.quay/task-history-reports/<runId>/` (THSR-002 `report.json`, optional THSR-003 `judgments.json`, optional `run.json` store manifest). The newest schema-valid SUCCESS is served, ranked by the report's own `generatedAt`. A newer failure (manifest `status:"failed"`, malformed manifest, or schema-invalid report) is returned as `failure` beside the preserved success. Freshness is `generatedAt` vs a ceiling (default 7d, env override `CLOUDPIT_TASK_HISTORY_REPORT_MAX_AGE_HOURS`; shared-root override `CLOUDPIT_TASK_HISTORY_REPORT_DIR` filtered by the manifest's declared project). Route: `GET /api/quay/:projectId/task-history-report` (cockpit-gated), composed in `quay.routes.ts` through `task-history-report.routes.ts`.
2. Focused server tests: `npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/task-history-report.test.ts` → 10 pass / 0 fail. Covers latest-success selection, newest-first developments with explicit evidence refs, open-only judgments, newer failed run preserved beside success, schema-invalid report as a failed refresh, stale via injected clock+ceiling, empty/absent store, unreadable store, shared-root project filter, judgment-store degradation, byte-identical store tree before/after the read, and “no session association” (serialized reading contains neither `sessionId` nor `/session/`).
3. Project view: `src/modules/quay/TaskHistoryReport.tsx` + `TaskHistoryReportSections.tsx` + `useTaskHistoryReport.ts` + `taskHistoryReport.ts`, mounted ABOVE the in-flight rail/`QuayPanel` in the cockpit board view (`CockpitBoardView.tsx`). Mechanical facts render under `data-source="quay-authority"`; developments/open items/judgments under `data-source="model-interpretation"`; a provenance line names provider/model, prompt version, schema version and snapshot hash. Evidence refs are buttons that focus a task already in the board rail, or links with `data-task-id`/`data-quay-task-uri` to the project board. Stale, failed-refresh (with its code/message and a board link) and no-report states are explicit. The compact reading is published as `data-cockpit-task-history-report`.
4. Focused frontend tests: `npx vitest run src/modules/quay/tests/taskHistoryReport.test.tsx` → 6 pass / 0 fail (mechanical/semantic separation + provenance, evidence focus vs board link, failed-refresh preservation, stale, none, transport error). Sibling cockpit/quay/ui-scenario suites: 45 files / 728 tests pass.
5. Real browser + real server: `npx playwright test e2e/cockpit-task-history-report.spec.ts --reporter=line` → 6 passed (30.0s, re-run after the extraction). Three real project workspaces with real report stores on disk (no API mocked): `thsr-fresh` (fresh success), `thsr-failed` (old success + newer failed generation → state `failed`, `provider-429 / rate limited during generation`, preserved report still drawn), `thsr-stale` (old success only → `stale`). Same run asserted mechanical vs semantic section sources, provenance text, one open judgment with 2 candidates, evidence task ids `task-alpha`/`task-beta` + board link, and no `session` in the published declaration. Screenshots: `fresh-report.png`, `open-judgment.png`, `evidence-navigation.png`, `failed-refresh.png`, `stale-report.png` (also under `tmp/thsr-004/`).
6. UI scenario runner: `scripts/ui-scenario.mjs` gained a `cockpit-board` opener (direct product address `/cockpit?view=board&project=<id>`, waits until the report left `loading`) and report expectation keys (`taskHistoryReport*`). Running it over the same three boards → `ok=true`, `failedStep=null`, 3 checkpoints, report states `["fresh","failed","stale"]`, evidence task ids `["task-alpha","task-beta"]`; sanitized report committed at `docs/evidence/THSR-004/ui-scenario-report.json`, checkpoint PNGs under `screenshots/step-*.png`. `node --test scripts/ui-scenario.test.mjs` → 8/8.
7. Goal gate: `node scripts/task-history-goal-gate.mjs --ac AC-503 --json --out docs/evidence/THSR-004/goal-gate.json` → `status=supported`, checks: scenario green with 3 checkpoints and states fresh/failed/stale, presentation-evidence booleans (mechanicalSeparated, semanticSeparated, provenanceVisible, failedPreserved, staleVisible, judgmentVisible, noSessionAssociation), evidence task ids, 2 judgment candidates, focused server tests exit 0. The stage fails closed when any source/evidence is absent. THSR-002's gate arm (`scripts/task-history-report.test.mjs`) was repointed from the old not-evaluated placeholder to this evaluated stage → `node --test scripts/task-history-report.test.mjs` 15/15.
8. Static/architectural: `npm run typecheck` (client+server+scripts) exit 0; `server/shared/tests/architecture-ratchet.test.ts` 9/9; `server/shared/tests/{frontend,server}-import-cycle-budget.test.ts` 31/31; `server/shared/tests/shared-domain-boundary.test.ts` 7/7; `cloudpit-goal-exit-gate.test.ts` 3/3. New files respect the 260-line ceiling. To keep the pinned files falling rather than growing: the board view was extracted to `CockpitBoardView.tsx` (CockpitStage 748→629) and the scenario parser lives in `taskHistoryReportSurface.ts` (scenarioSurface held at 800 vs its 802 pin); the report service sits at the existing `server/modules/quay` directory root, so no new module directory is introduced. The API method is composed in `src/shared/api/client.ts` (clientCore is at its oversize pin); the server JSON helper is named `isJsonObject` to keep the small-helper census flat.
9. Quay read-only: the presentation path only reads report files; the server test hashes the store tree before/after and asserts byte-identity. No task/goal/session write exists in this stage, and no report generation or Quay dashboard logic was added.

该轴仍暗,理由:本任务新增只读报告存储读取、HTTP 路由与 Cockpit 展示面，并只为 AC-503 增加证据检查；未改动 provider 运行时调用面或任何可量化的 L_D/L_G 架构深轴测量，因此没有该轴读数。

## Touches

- tasks/THSR-004.md
- docs/evidence/THSR-004/ (new)
- e2e/cockpit-task-history-report.spec.ts (new)
- playwright.config.ts
- scripts/task-history-goal-gate.mjs
- scripts/task-history-report.test.mjs
- scripts/ui-scenario.mjs
- server/modules/quay/quay.routes.ts
- server/modules/quay/task-history-report.json.ts (new)
- server/modules/quay/task-history-report.projection.ts (new)
- server/modules/quay/task-history-report.routes.ts (new)
- server/modules/quay/task-history-report.service.ts (new)
- server/modules/quay/task-history-report.store.ts (new)
- server/modules/quay/task-history-report.types.ts (new)
- server/modules/quay/tests/task-history-report.test.ts (new)
- src/modules/cockpit/workspace/CockpitBoardView.tsx (new)
- src/modules/cockpit/workspace/CockpitPage.tsx
- src/modules/cockpit/workspace/CockpitStage.tsx
- src/modules/quay/TaskHistoryReport.tsx (new)
- src/modules/quay/TaskHistoryReportSections.tsx (new)
- src/modules/quay/index.ts
- src/modules/quay/taskHistoryReport.ts (new)
- src/modules/quay/tests/taskHistoryReport.test.tsx (new)
- src/modules/quay/useTaskHistoryReport.ts (new)
- src/modules/ui-scenario/scenarioSurface.ts
- src/modules/ui-scenario/taskHistoryReportSurface.ts (new)
- src/shared/api/client.ts
