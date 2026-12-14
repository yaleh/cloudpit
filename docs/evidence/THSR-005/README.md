# THSR-005 — Cockpit: manual task-history report generation trigger

- task: `THSR-005`
- branch: `task/THSR-005`, cut from develop `4dd14ed24`
- scope: the in-page Generate/Regenerate trigger plus the orchestrator/adapter that make the
  existing offline report stages reachable from the panel. No report schema change, no automatic
  generation on board open, no Quay dashboard rewrite.

## What shipped

### One-command orchestrator (`scripts/task-history-refresh.mjs`)

`--project`, `--since`, `--until`, `--settings`, optional `--run-id` / `--runs-root` / `--now`.
It runs `task-history-snapshot.mjs run` → `task-history-report.mjs freeze` → `generate` →
`task-history-validation.mjs validate`, then installs into
`<project>/.quay/task-history-reports/<runId>/`:

- `report.json`, `judgments.json` (when produced), `run-record.json` (the raw provider responses),
  and a `run.json` manifest with `status:"succeeded"` and provider/model provenance;
- installation is atomic: artifacts are staged under a hidden
  `<runsRoot>/.staging-<runId>/` and one `rename` publishes the run directory;
- ANY failure installs a failed run directory instead — `run.json` with `status:"failed"`,
  `errorCode`, `errorMessage` and the nested `error` shape the store reader consumes — and never a
  partial success;
- no settings document ⇒ `generation-not-configured` (fail closed).

### Provider adapter (`scripts/task-history-provider.mjs`)

Implements the existing command-provider contract: JSON prompt on stdin, JSON on stdout. It drives
`codex exec` by default (`TASK_HISTORY_PROVIDER_CLI` overrides the executable,
`TASK_HISTORY_PROVIDER_MODEL` the model, `TASK_HISTORY_PROVIDER_COMMAND` the whole argv for tests),
extracts one JSON object from the model's text and writes only that object. `config/task-history-report.settings.json`
is the shipped settings document; copying it to `<project>/.quay/task-history-report.settings.json`
or pointing `CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS` at it is the explicit configuration.

### Generation service (`server/modules/quay/task-history-report.refresh.{service,lock}.ts`)

Per-project single flight: an in-memory claim plus `<runsRoot>/.refresh.lock`
(`pid`, `runId`, `startedAt`, `childPid`). A dead or too-old owner is superseded (`EPERM` counts as
alive). `start()` spawns the orchestrator and returns before it finishes; `status()` answers
`idle|running|succeeded|failed` with `runId`/`startedAt`/`finishedAt`/`code`/`message`. The service
writes only the lock file under the run store.

### Routes (`server/modules/quay/task-history-report.routes.ts`)

- `POST /api/quay/:projectId/task-history-report/refresh` — cockpit-gated; `202
  {ok:true, runId, status:"running"}` before generation finishes; `409
  {ok:false, reason:"generation-in-flight"}` for a second trigger, with no second process.
- `GET /api/quay/:projectId/task-history-report/generation` — polling reading.
- The existing `GET /api/quay/:projectId/task-history-report` (THSR-004) is unchanged.
  `quay.routes.ts` did not grow: the refresh service is composed inside the existing registration
  call.

### Frontend

`useTaskHistoryReport` gains `generate()` and a polled `generation` state; `TaskHistoryReport`
draws one primary button — **Generate report** with no report, **Regenerate** when one exists,
disabled and labelled **Generating…** while running — and keeps the old **Refresh** as a pure
re-read. On a terminal poll it reloads the reading automatically. A failed job draws its
code/message in `task-history-generation-failure` while the server's failure banner and the last
successful report stay visible. The state is published in `data-cockpit-task-history-report`
(and `data-generation-state`), parsed by `src/modules/ui-scenario/taskHistoryReportSurface.ts`,
and assertable through the new `taskHistoryReportGenerationStatus` UI-scenario key.

## Verification (real, executed)

1. Typecheck — `npm run typecheck` (root + server + scripts) → **exit 0**.

2. Focused server tests —

   `npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/quay/tests/task-history-report.test.ts server/modules/quay/tests/task-history-report.refresh.test.ts`
   → **13 pass / 0 fail** (THSR-004's 10 reader cases + THSR-005: 202 then 409 with one spawn,
   polling to success, failure preserving the last success, stale-lock supersede).

3. Script tests — `node --test scripts/task-history-refresh.test.mjs` → **5 pass / 0 fail**
   (real stages + recorded provider: success install, failed manifest, fail-closed, adapter JSON
   extraction, fake-CLI stdin/stdout path; `tasks/` hashed before/after).

4. Frontend tests — `npx vitest run src/modules/quay/tests/taskHistoryReport.test.tsx`
   → **10 pass / 0 fail** (button labels, one-job click, running/disabled, auto reload on success,
   failure code/message with the old report preserved, 409 stays running).

5. Real browser + real server —

   `npx playwright test e2e/cockpit-task-history-report.spec.ts --reporter=line`
   → **8 passed (46.2s)**, under the 55s one-file ceiling.

   The two THSR-005 arms use real project workspaces, the real frozen-10 task store/events (moved
   into the recent past so the rolling window selects them), a deterministic recorded provider and
   project-local settings — no API is mocked:
   - `thsr-generate`: click Generate → button disabled/`Generating…` → a second POST is **409**
     `generation-in-flight` → the panel reloads by itself to `fresh` and `Regenerate`, with
     `fixture:thsr-generation` provenance; the on-disk run is the only run directory and its
     `run.json` is `succeeded`; `tasks/` hash is unchanged.
   - `thsr-generate-fail`: click Regenerate → provider exits 9 → the failure banner and generation
     line name `provider-failed`, the old successful report is still drawn, the button is enabled
     again, and the new on-disk run manifest is `failed` with `errorCode:"provider-failed"`.
   - The UI scenario runner reads the same boards plus the generated one; its 4 checkpoints exist
     and the fourth asserts `taskHistoryReportState:"fresh"` and
     `taskHistoryReportGenerationStatus:"succeeded"`.

6. Ratchets —

   `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts`

   - server import-cycle budget: **pass**;
   - frontend import-cycle budget: **pass**;
   - architecture `lineBudget` (new files ≤ 260 lines), `godPackages`, `duplicates`: **pass**;
   - the aggregate architecture test is **red on a PRE-EXISTING develop pin**:
     `src/modules/chat/transcript/ChatMessagesPane.tsx 853→855`. That file is byte-identical to
     develop, is untouched by this task, and is not in its `## Touches`; the reading is a
     baseline-red for the driver's A/B, not a THSR-005 regression.

7. Read-only boundary — `tasks-readonly.json`: the copied task store hashed
   `f3f57548…48e53` before and after a real generation run (**equal: true**). The same assertion is
   in the script test and the e2e arm. Generation only reads the task store and writes under
   `.quay/task-history-reports/`; no task/goal/session row is written and no association is guessed.

## Screenshots

Real Chromium (Playwright) against the real server; copied from the run's `tmp/thsr-004/`.

| reading | file |
| --- | --- |
| job running, button disabled/Generating… | `screenshots/generation-running.png` |
| fresh report after auto reload, provenance visible | `screenshots/generation-fresh.png` |
| second trigger refused (409) while running | `screenshots/generation-refusal.png` |
| forced provider failure, old report preserved | `screenshots/generation-failed.png` |

Artifacts: `verification.json` (commands + readings), `generated-run.json` and `failed-run.json`
(sanitized `run.json` manifests), `tasks-readonly.json`, `ui-scenario-report.json`,
`startup-evidence.json`.
