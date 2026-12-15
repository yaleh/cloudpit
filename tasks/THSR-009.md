---
id: THSR-009
title: "Settings: task-history report feature block (profile, batch, budget)"
status: ready
labels:
  - feature
  - cockpit
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-007
  - THSR-008
---
## Proposal

After THSR-007/008 the shared profile document is editable in Settings, but the task-history feature block (`task-history-report.settings/v2`: profile selection, optional model override, batchSize, maxSectionChars and budget) is still file-only. This task makes that block a Settings object too, so the user never edits `task-history-report.settings.json` by hand. It is optional in sequencing (the feature works with shipped defaults once `task-history` exists), but it completes the "no manual JSON" goal.

## Plan

1. Define the precedence explicitly: an explicit `CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS` path > the project-local `.quay/task-history-report.settings.json` (existing override) > a server-level `~/.config/cloudpit/task-history-report.settings.json` edited by Settings > shipped defaults. Do not silently rewrite a project-local file; the Settings page says when a project override is in effect.
2. Backend: add a revision-carrying read/write service/route for the server-level feature block (for example `GET/PUT /api/settings/inference/task-history`), validating with the SAME `readTaskHistoryFeatureSettings` rules the runtime uses (no duplicate parser). Return the effective source and any project override so the UI can warn.
3. UI: add a "Task history report" section to the Inference tab with profile select (from the shared profiles), optional model override, batchSize, maxSectionChars and budget fields; Validate/Save/conflict behavior consistent with THSR-008. Show effective profile/source and a warning when the current project overrides the server-level block.
4. Tests: backend read/write/revision/validation/precedence; frontend section tests; an e2e arm that changes the profile/batch size in Settings, then generates a report and proves the feature uses the edited values. Add new server test files to `scripts/suite-duration-baseline.tsv`.
5. Evidence under `docs/evidence/THSR-009/`.

## AC

- [x] The Inference tab carries a Task history report section that edits profile selection, optional model override, batchSize, maxSectionChars and budget, with validation matching the runtime feature settings.
- [x] The server-level feature block is read/written with a revision; a stale save returns a readable conflict and never overwrites.
- [x] Precedence is explicit and observable: env/project-local override > server-level Settings file > shipped defaults; the page names when a project override is in effect and never silently rewrites it.
- [x] An end-to-end run changes the profile/batch settings in Settings, generates a report, and proves the report used the edited values (provenance and/or batch record).
- [x] No manual `task-history-report.settings.json` edit is required for the normal path; the shipped defaults still work when the section is untouched.
- [x] Focused tests, typecheck and ratchets pass; evidence is committed under `docs/evidence/THSR-009/`.

## DoD

Demonstrate from the Settings tab: edit the task-history profile/batch/budget, save, generate a report, and show the report/run record reflecting the edited values. Show the project-override warning path and the stale-revision conflict. Record commands, exit codes and readings in `docs/evidence/THSR-009/README.md`. Prove the task store is byte-identical and no project-local file was rewritten by the Settings save. No report schema change, no automatic generation, no raw-JSON-first UX.

## Touches

- tasks/THSR-009.md
- docs/evidence/THSR-009/ (new)
- config/task-history-report.settings.json
- e2e/cockpit-task-history-report.spec.ts
- scripts/suite-duration-baseline.tsv
- server/modules/quay/index.ts
- server/modules/quay/task-history-generation.settings.ts
- server/modules/quay/task-history-report.refresh.service.ts
- server/modules/quay/tests/task-history-report.refresh.test.ts
- server/modules/settings/settings.routes.ts
- server/modules/settings/task-history-feature-settings.service.ts (new)
- server/modules/settings/task-history-feature-settings.routes.ts (new)
- server/modules/settings/tests/task-history-feature-settings.test.ts (new)
- src/modules/cockpit/workspace/CockpitBoardView.tsx
- src/modules/i18n/locales/en/settings.json
- src/modules/i18n/locales/zh-CN/settings.json
- src/modules/settings/Settings.tsx
- src/modules/settings/hooks/useTaskHistoryFeatureSettings.ts (new)
- src/modules/settings/tabs/InferenceSettingsTab.tsx
- src/modules/settings/tabs/inference-settings/TaskHistoryFeatureSection.tsx (new)
- src/modules/settings/tests/InferenceSettingsTab.test.tsx

## ADR-007

- L_G server-import-cycle-budget: cycles=0 maxScc=1
- L_D architecture-lineBudget: total=314557 pinned=314842

## Evidence

2026-12-15, worktree `task/THSR-009` (forked from `develop`; all readings re-measured AFTER merging develop). Full record in `docs/evidence/THSR-009/README.md`.

- Precedence is ONE resolver (`task-history-generation.settings.ts::resolveTaskHistoryFeatureSettingsPath`) consumed by both the generation run and the Settings reading: env path > project `.quay` override > server-level `~/.config/cloudpit/task-history-report.settings.json` > shipped defaults.
- Server criterion `server/modules/settings/tests/task-history-feature-settings.test.ts`: 6 pass / 0 fail (defaults + first save 0600, stale 409 byte-identical, runtime-parser validation, precedence, project override untouched, route ETag/409).
- Run side `task-history-report.refresh.test.ts`: 4 pass / 0 fail, including the settingsPath precedence legs. Combined focused server run: 10 pass / 0 fail.
- Frontend `InferenceSettingsTab.test.tsx`: 11 pass / 0 fail (section save under `expectedRevision`, project override named, conflict reload).
- Real e2e `e2e/cockpit-task-history-report.spec.ts`: 11 passed (1.2m), re-run after the develop merge. Settings saved profile `default`, batch 7, section chars 2000 into the server-level file (0600); a run in the override-free `thsr-ui-feature` project produced `provider={profile:"default",model:"fixture:reply-suggestions",protocol:"openai"}` and 2 extraction batches over 11 tasks (⌈11/7⌉); a save on the `thsr-ui-deep-link` board named its project override and left the project file byte-identical (batchSize 4).
- Typecheck client + server exit 0. Architecture ratchets 47 pass / 0 fail: lineBudget total=314557 pinned=314842; server files=936 edges=3836 cycles=0 maxScc=1; src/shared cycles=0.
