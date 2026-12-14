# THSR-004 — Cockpit presents task-history semantic reports

- task: `THSR-004` (goal `AC-503`)
- worktree: `task/THSR-004`, cut from develop `7f417d88f`
- stage: presentation only — no report generation logic and no Quay dashboard rewrite

## What shipped

### Read-only store reader (server)

`server/modules/quay/task-history-report.{service,store,projection,json,types}.ts`

- A project's store is `.quay/task-history-reports/<runId>/`. A run directory carries the
  artifacts THSR-002/003 already produce (`report.json`, optional `judgments.json`) and an
  optional `run.json` store manifest (`status`, `projectPath`, `error`, file names).
- The NEWEST READABLE SUCCESS is served, ranked by the report's own `generatedAt` (not the
  directory mtime, which is when the run was copied into the store).
- A newer FAILED run — manifest `status:"failed"`, a malformed manifest, or a report that does
  not match `task-history-semantic-report/v1` — is reported as `failure` BESIDE the preserved
  success. A failed refresh never blanks the last good report.
- Freshness is `generatedAt` against a ceiling (default 7 days; env
  `CLOUDPIT_TASK_HISTORY_REPORT_MAX_AGE_HOURS`; store root override
  `CLOUDPIT_TASK_HISTORY_REPORT_DIR` for a shared root, filtered by the manifest's declared
  project).
- Mechanical facts (`statusCounts`, task statuses) are copied from the report's frozen baseline
  and `taskSemantics`; developments/open items/judgments are projected from the model output.
  The two are separate fields, never merged.
- Every task id is explicit: evidence refs, open-item `taskIds`, judgment evidence. The document
  carries no session field, so no task/session association can be guessed.

`server/modules/quay/task-history-report.routes.ts` adds
`GET /api/quay/:projectId/task-history-report` (cockpit-gated, read-only); it resolves the project
path through `quayService.getQuayStatus` and relays the reading.

### Project view (frontend)

- `src/modules/quay/task-history-report*.tsx` / `useTaskHistoryReport.ts`:
  `TaskHistoryReport` is mounted ABOVE `QuayPanel` in the cockpit's board view. The board view
  itself was extracted to `src/modules/cockpit/workspace/CockpitBoardView.tsx` so the pinned
  `CockpitStage.tsx` keeps falling instead of growing (line budget ratchet).
- The surface draws “Mechanical facts · Quay authority” (`data-source="quay-authority"`) and
  “Recent developments · model interpretation” (`data-source="model-interpretation"`) as separate
  groups, with an explicit provenance line (provider/model, prompt version, schema version,
  snapshot hash).
- Open items and open (status `open`) judgments with candidate interpretations and opposing
  evidence are shown. Evidence refs are buttons that focus a task already declared by the board
  rail, or links carrying `data-task-id` / `data-quay-task-uri` to the project board.
- Stale reports say they are stale; a failed refresh shows its code/message and keeps the
  preserved report; no report answers “No report run for this project yet”.
- The compact reading is published as `data-cockpit-task-history-report` for the UI scenario
  surface (`src/modules/ui-scenario/taskHistoryReportSurface.ts`).

## Verification (real, executed)

1. Focused server tests (store selection, preserved success, invalid report, stale, empty store,
   unreadable store, shared-root project filter, judgment degradation, read-only tree, no guessed
   association):

   `npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/task-history-report.test.ts`
   → **10 pass / 0 fail**

2. Focused frontend tests:

   `npx vitest run src/modules/quay/tests/taskHistoryReport.test.tsx`
   → **6 pass / 0 fail** (fresh separation + provenance, evidence focus/link, failed refresh
   preservation, stale, no-report, transport error)

3. Real browser + real server (Playwright, chromium):

   `npx playwright test e2e/cockpit-task-history-report.spec.ts --reporter=line`
   → **6 passed (32.4s)**

   Fixtures are three real project workspaces with real report stores on disk; no API is mocked:
   - `thsr-fresh`: fresh success → state `fresh`;
   - `thsr-failed`: old success + newer failed generation → state `failed`, failure
     `provider-429 / rate limited during generation`, preserved report still drawn;
   - `thsr-stale`: old success only → state `stale`, stale banner, content visible.

   The same run asserted: mechanical vs semantic section sources, provenance text, an open
   judgment with 2 candidates, explicit evidence task ids `task-alpha`/`task-beta` and the
   evidence link target, and that the report declaration contains no `session`.

4. UI scenario runner (`scripts/ui-scenario.mjs`, the available runner) against the same boards:

   ```
   node scripts/ui-scenario.mjs tmp/thsr-004/cockpit-task-history-report.json \
     --base-url <client url> --auth-token <token> --project <thsr-fresh project id> \
     --out tmp/thsr-004/ui-scenario
   ```
   → `ok=true`, `failedStep=null`, **3 checkpoints**, report states
   `["fresh","failed","stale"]`; the sanitized report is committed as
   `docs/evidence/THSR-004/ui-scenario-report.json`.

5. Static / architectural:

   - `npx tsc --noEmit -p server/tsconfig.json` → exit 0
   - `npx tsc --noEmit -p tsconfig.json` → exit 0
   - `npx tsc --noEmit -p scripts/tsconfig.json` → exit 0
   - `server/shared/tests/architecture-ratchet.test.ts` → 9/9 pass
   - `server/shared/tests/{frontend,server}-import-cycle-budget.test.ts` → 31/31 pass
   - `server/shared/tests/shared-domain-boundary.test.ts` → 7/7 pass

6. Goal gate: `node scripts/task-history-goal-gate.mjs --ac AC-503 --json` → `status=supported`.

## Screenshots

Committed copies under `docs/evidence/THSR-004/screenshots/`; the run also writes them under
`tmp/thsr-004/` (the task's requested location):

| reading | file |
| --- | --- |
| fresh report, separated groups + provenance | `fresh-report.png` |
| open judgment, two candidate readings | `open-judgment.png` |
| evidence navigation to an explicit task | `evidence-navigation.png` |
| failed refresh preserving the last success | `failed-refresh.png` |
| stale report | `stale-report.png` |
| scenario checkpoints (fresh / failed / stale) | `step-1-…png`, `step-2-…png`, `step-3-…png` |

## Read-only boundary

The presentation stage writes no task, goal, report or session association. Server tests hash the
store tree before/after a read and assert it is byte-identical; the Quay task store is never
opened by this code path. The only writes are caller-named test fixtures under the e2e run's
throwaway data directory.
