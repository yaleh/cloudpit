---
id: THSR-005
title: "Cockpit: manual task-history report generation trigger"
status: ready
labels:
  - feature
  - cockpit
  - ui
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-004
---
## Proposal

The Cockpit Board's Task history report panel can read a generated run but has no way to start one: the only interaction is Refresh, which re-reads `<project>/.quay/task-history-reports/<runId>/`. Generating a report today requires manually running four CLI stages (snapshot, freeze, generate, validate) and manually copying `report.json`/`judgments.json` into the store. This task adds a clear in-page manual trigger: a Generate/Regenerate button on the panel that starts an asynchronous generation job, shows running/succeeded/failed state, and re-reads the new report when done. Latency is accepted; the generation must not block the HTTP request. The panel remains read-only with respect to Quay: it never writes a task, goal or session association.

Provider boundary: generation is driven by the existing command-provider contract (`settings.provider.kind = "command"`, JSON prompt on stdin, JSON response on stdout). The runner must consume an explicitly configured settings document (env-overridable) and must fail closed with `generation-not-configured` when none is configured. Ship one small production adapter for an installed agent CLI (codex exec is available at /home/yale/.nvm/versions/node/v24.21.0/bin/codex; allow an env override) plus its config example. Do not invent an implicit model call and do not let an unvalidated model response reach the store.

<!-- dedup-ref --> Related but distinct: THSR-004 (done) presents an already-generated report and explicitly excluded generation logic; THSR-002 (done) is the offline generation CLI. This task carries only the manual in-page trigger plus the orchestrator/adapter that makes that CLI reachable from the panel. No open peer declares these Touches files; kept separate: independent acceptance.

## Plan

1. Add `scripts/task-history-refresh.mjs`: a single-command orchestrator over the existing stages. Inputs: `--project <path>`, `--since <iso>`, `--until <iso>`, `--settings <file>`, optional `--run-id`. Steps: THSR-001 snapshot (`task-history-snapshot.mjs run`) → THSR-002 freeze (`task-history-report.mjs freeze`) → generate → THSR-003 validate (`task-history-validation.mjs validate`) → install into `<project>/.quay/task-history-reports/<runId>/` with `report.json`, `judgments.json` (when produced) and a `run.json` manifest. Install atomically (stage into a temp dir and rename). On any failure, install a failed run directory whose `run.json` has `status:"failed"`, `runId`, `projectPath`, `startedAt`, `finishedAt`, `errorCode`, `errorMessage`; never write a partial success. The orchestrator only reads the task store and writes under `.quay/task-history-reports/` and its own staging dir.
2. Add a provider adapter `scripts/task-history-provider.mjs` (or equivalent) that implements the command-provider contract for a real installed CLI (codex exec by default, env override) and returns only the JSON response on stdout. Add `config/task-history-report.settings.json` (or a documented example) pointing at it. The adapter must be tested with a fake command; no test may depend on a live model.
3. Add `server/modules/quay/task-history-report.refresh.service.ts`: per-project single-flight (in-memory map + lock file with pid/startedAt; stale lock superseded), spawn the orchestrator as a child process, track `{status: idle|running|succeeded|failed, runId, startedAt, finishedAt, code, message}`, and expose `start()` / `status()`. The HTTP request must return before generation completes.
4. Extend `server/modules/quay/task-history-report.routes.ts` with cockpit-gated `POST /:projectId/task-history-report/refresh` (202 `{ok:true, runId, status:"running"}`; 409 `{ok:false, reason:"generation-in-flight"}` for a second trigger) and `GET /:projectId/task-history-report/generation` for polling. Keep the existing GET reading and THSR-004 contract stable. Do NOT grow `server/modules/quay/quay.routes.ts` beyond its pin: construct the refresh service inside the existing registration seam.
5. Frontend: extend `useTaskHistoryReport` with `generate()` and a polled generation state; in `TaskHistoryReport.tsx` render one primary button — `Generate report` when state is none, `Regenerate` when a report exists — disabled and labelled while running. On succeeded, reload the reading automatically; on failed, reload so the server's `failed` state and preserved success render; show a concise failure line with code/message plus the existing Retry/Regenerate affordance. Keep the existing Refresh button for a pure re-read. Publish generation state in `data-cockpit-task-history-report` / the scenario surface so the UI scenario can assert it.
6. Tests and evidence: server tests for 202/409 single-flight, success install, failure preserves the last success, stale lock recovery, and no task-store writes; script tests for the orchestrator (fake provider, success install, failed run manifest, byte-identical tasks/ tree); frontend tests for button states, polling, auto reload and failure; extend the real-browser e2e `e2e/cockpit-task-history-report.spec.ts` to click Generate against a real server and real store using a deterministic fake provider, and assert fresh, failed-preserved and 409 paths. Commit evidence under `docs/evidence/THSR-005/`. Add any new server test file to `scripts/suite-duration-baseline.tsv` and include that file in Touches. Respect the 260-line file ceiling and existing module-boundary/oversize ratchets; split by behaviour where a pinned file would grow.

## AC

- [x] One click on the Task history report panel starts generation for the current project; no URL, CLI invocation or page reload is required. The button reads "Generate report" when no report exists and "Regenerate" when one does, and is disabled while a run is in flight.
- [x] `POST /api/quay/:projectId/task-history-report/refresh` is cockpit-gated, returns 202 before generation finishes, and a second request while one is running returns 409 `generation-in-flight` without spawning a second process. A crashed/stale lock is recoverable.
- [x] A successful run installs a complete run directory under `<project>/.quay/task-history-reports/<runId>/` (`report.json`, `judgments.json` when produced, `run.json` with `status:"succeeded"`); the panel automatically re-reads and shows the new fresh report with provider/model provenance and working evidence links.
- [x] A failed run writes a newer `run.json` with `status:"failed"`, `errorCode` and `errorMessage`; the GET reading reports `failed` beside the preserved successful report, the panel shows the failure code/message and keeps the old report content, and the button becomes enabled again.
- [x] With no provider settings configured the job fails closed with `generation-not-configured` surfaced in the UI. With settings configured, the provider command is explicit, its raw response is recorded by the existing run record, and an invalid report is refused before install.
- [x] Generation only reads the Quay task store and writes under `.quay/task-history-reports/`; `tasks/` is byte-identical before and after, and no task/goal/session row is written. No task/session association is guessed.
- [x] Focused server, script and frontend tests pass; a real browser + real server e2e proves click → running → fresh, failure-preserves-old, and single-flight refusal; `npm run typecheck` and the relevant architecture/cycle ratchets pass.

## DoD

Demonstrate in a running Cloudpit instance: on a real project board, click Generate, observe the running state, then a fresh report appearing without a page reload; the run directory exists on disk and its provenance names the configured provider/model. Force a provider failure and show the failure banner with the last successful report still visible; click Regenerate again while a run is in flight and show the refusal. Capture MCP browser screenshots (running, fresh, failed-preserved, refusal) under `tmp/` and commit sanitized evidence under `docs/evidence/THSR-005/` with a README naming the exact commands and readings. Run the focused server test, script tests, frontend tests, e2e spec, typecheck and ratchets; record exit codes and pass counts. Prove `tasks/` is byte-identical before/after a generation run. No report schema change, no automatic generation on board open, and no Quay dashboard rewrite in this task.

## ADR-007 dark axis

- L_G server-import-cycle-budget: new-file-cycles=0 (the criterion passed; no file-level cycle outside the committed baseline was introduced)

## Touches

- tasks/THSR-005.md
- docs/evidence/THSR-005/ (new)
- e2e/cockpit-task-history-report.spec.ts
- scripts/suite-duration-baseline.tsv
- scripts/task-history-refresh.mjs (new)
- scripts/task-history-refresh.test.mjs (new)
- scripts/task-history-provider.mjs (new)
- scripts/ui-scenario.mjs
- config/task-history-report.settings.json (new)
- server/modules/quay/task-history-report.routes.ts
- server/modules/quay/task-history-report.refresh.service.ts (new)
- server/modules/quay/task-history-report.refresh.lock.ts (new)
- server/modules/quay/tests/task-history-report.refresh.test.ts (new)
- src/modules/quay/TaskHistoryReport.tsx
- src/modules/quay/taskHistoryReport.ts
- src/modules/quay/useTaskHistoryReport.ts
- src/modules/quay/tests/taskHistoryReport.test.tsx
- src/modules/ui-scenario/taskHistoryReportSurface.ts
- src/shared/api/client.ts

## Blocker

**2026-12-14T15:32:15.937Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat/transcript/ChatMessagesPane.tsx 853→855 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/shared/tests/architecture-ratchet.test.ts]
- run_id：wk-prod-anchor
- session_id：838ce44a-3aef-41a6-af34-8c01946e6fa8
