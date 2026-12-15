---
id: THSR-008
title: "Settings -> Inference: create/edit profiles and deep-link the report panel"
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
  - THSR-007
---
## Proposal

The backend can now create and edit inference profiles, but the user still cannot do it from the product: the only visible failure is the report panel's `profile-unconfigured`, and its guidance still tells the user to add a JSON entry. This task adds a first-class Settings -> Inference tab and a deep link from the report panel. The tab must let a user create the shared document from an empty state in one flow (default + task-history, or import from the legacy reply-suggestions gateway), edit and delete profiles, see which features use them, validate and test a profile, and handle revision conflicts. No raw JSON editing is the normal path.

## Plan

1. Add `inference` to `SettingsMainTab` and the Settings sidebar; render a new `InferenceSettingsTab`. Follow the existing patterns: the agy service-profiles hook/panel for named-profile list CRUD and write-only secrets, and the Cockpit session-start tab for a revision-carrying settings save. Keep new files under the 260-line ceiling and avoid growing pinned files (`Settings.tsx`, `src/shared/api` oversize files); use `authenticatedFetch` directly if the shared client is pinned.
2. Empty state: show the current source (file/legacy/none) and two actions, "Set up default + task-history" and "Import from reply-suggestions". Both call the backend initial-draft route, show an editable review, and write only when the user presses Save. If a legacy gateway is present, explain that reply-suggestions currently uses it and that saving the shared document will make `default` authoritative.
3. Profile list: id, protocol, baseUrl, model, capability badges, budget summary, status (ready/missing key/invalid), and "Used by" (reply-suggestions -> `default`; task history report -> `task-history`). Row actions: Edit, Test, Delete (warn when a feature uses it, and never allow deleting the last profile a visible feature requires without an explicit confirmation).
4. Editor: all profile fields from THSR-007; a credential section that either names an existing key file + variable or accepts a write-only secret; local Validate and one-call Test actions with clear cost wording; field-level errors; save with `expectedRevision` and a readable conflict path that reloads the latest reading.
5. Deep link from the report panel: replace the developer-facing `Add a profiles.task-history entry...` guidance with user language and a "Set up in Settings -> Inference" action. Use the existing `openSettings(tab?)` entry (PaletteOpsContext) or plumb a callback through the cockpit; the action should open the Inference tab with the task-history profile ready to create/edit. The Generate/Regenerate button and failed-preserve-last-success behavior stay unchanged.
6. i18n: add the new settings tab and panel keys to the settings locale files, keeping the existing completeness tests green. Add `data-*` state attributes so the UI scenario can drive the tab.
7. Tests: frontend tests for the empty state, create default+task-history, legacy import, edit/delete, validation, conflict, used-by and secret redaction; a report-panel test for the deep-link guidance; a real browser e2e that starts with no inference settings, creates both profiles in Settings, saves, opens the Cockpit board, clicks Generate against a deterministic fake completion endpoint, and gets a fresh report. Prove no manual file was written and no secret/path is rendered. Commit evidence under `docs/evidence/THSR-008/`.

## AC

- [x] Settings has a first-class Inference tab reachable from the sidebar and the command palette; the tab renders source/revision/status even when no document exists.
- [x] From an empty state a user can create both `default` and `task-history` profiles in the UI (or import the legacy reply-suggestions gateway) and save the shared document without editing JSON.
- [x] The tab lists profiles with protocol/model/capability/budget/status/used-by, and supports create, edit, delete, Validate and a one-call Test with explicit cost wording; secrets are write-only and never rendered.
- [x] Saves carry the revision; a stale editor gets a readable conflict and reloads instead of overwriting; invalid fields are shown at the field level using the server's validation codes.
- [x] The report panel's `profile-unconfigured` state offers a "Set up in Settings -> Inference" action that opens the tab with the task-history profile ready to create or edit; the guidance no longer mentions a raw JSON entry.
- [x] The new tab and panel keys are localized, the settings tab/sidebar tests pass, and mobile layout remains usable.
- [x] A real browser e2e proves: no inference settings -> Settings creates both profiles -> save -> Cockpit Generate -> fresh report against a deterministic fake completion endpoint, with no manual file and no secret/path in the UI.
- [x] Focused frontend/server tests, typecheck and the relevant ratchets pass; evidence is committed under `docs/evidence/THSR-008/`.

## DoD

Record a real browser run starting from an empty inference document: open Settings -> Inference, create both profiles, save, verify the reading, open the Cockpit board, click Generate, and show the fresh report with `task-history` provenance. Capture the empty state, editor, saved list, conflict, and generated report. Prove the shared document was written by the product (not a shell), no secret or settings path is rendered, and the report/run artifacts are installed. Run the focused tests/e2e/typecheck/ratchets and record commands and pass counts in `docs/evidence/THSR-008/README.md`. No raw-JSON-first UX, no automatic save on tab open, no report schema change.

## Touches

- tasks/THSR-008.md
- docs/evidence/THSR-008/ (new)
- e2e/cockpit-task-history-report.spec.ts
- playwright.config.ts
- src/modules/cockpit/workspace/CockpitBoardView.tsx
- src/modules/quay/TaskHistoryReport.tsx
- src/modules/quay/tests/taskHistoryReport.test.tsx
- src/modules/settings/Settings.tsx
- src/modules/settings/SettingsSidebar.tsx
- src/modules/settings/hooks/useSettingsController.ts
- src/modules/settings/hooks/useInferenceProfiles.ts (new)
- src/modules/settings/hooks/inferenceProfileModel.ts (new)
- src/modules/settings/hooks/inferenceProfileDraft.ts (new)
- src/modules/settings/hooks/inferenceProfileApi.ts (new)
- src/modules/settings/tabs/InferenceSettingsTab.tsx (new)
- src/modules/settings/tabs/inference-settings/ (new)
- src/modules/settings/tests/InferenceSettingsTab.test.tsx (new)
- src/shared/constants.ts
- src/shared/types/settings.ts
- src/modules/i18n/locales/en/settings.json
- src/modules/i18n/locales/zh-CN/settings.json
- server/modules/providers/list/codex/codex-models.provider.ts

## ADR-007

该轴仍暗,理由:本任务只做 Settings 推理面板与报告面板接线，未新增或改变架构层级关系，未产生 archguard L_D/L_G 读数（已跑仓库 architecture-ratchet 且全绿）。

## Evidence

2026-12-15 re-verify after the suite-red round (prior blocker: three cockpit test files red with `useTheme must be used within a ThemeProvider`). Root cause: `CockpitBoardView` rendered `<Settings>` unconditionally, and `Settings` calls `useSettingsController` -> `useTheme()` before its `isOpen` null return, so every cockpit harness without a ThemeProvider threw. Fix (`cb52bc31f`): mount the dialog only while open. Re-runs after merging develop (`4b9958001`): cockpit 66/66 (`CockpitStage` 39, `ObservationWall` 22, `CockpitDeepLink` 5); `InferenceSettingsTab` 9/9, `taskHistoryReport` 11/11, `settingsControllerCodeEditor` 5/5; client `tsc --noEmit -p tsconfig.json` exit 0; anti-drift Touches check OK (30 files, all declared).

2026-12-15 suite-red round 2 (prior blocker: `server/modules/providers/tests/provider-models.service.test.ts` red on "the predefined Codex catalog equals the packaged CLI account catalog", added `gpt-6.3-astra` to the expected account catalog). Root cause is develop-wide environment drift, not the Inference diff (the branch has no changes under `server/modules/providers`): the signed-in account's live `model/list` refresh on `@openai/codex 0.166.0` now returns 9 visible models, and `CODEX_PREDEFINED_MODELS` still curated the 2026-12-08 reading of 8. Re-measured the account catalog with a throwaway `CODEX_HOME` holding only `auth.json` and copied the new row verbatim (`gpt-6.3-astra`, `GPT-6.3-Astra`, description "Our most capable and intuitive model.", default effort `low`, efforts low/medium/high/xhigh/max/ultra); `DEFAULT` stays `gpt-6.2-sol` (priority 1 in the refresh). File declared in `## Touches`. Verification: `provider-models.service.test.ts` 38/38 (was 37/38), `src/modules/chat/tests/chatProviderModels.test.ts` 12/12.

## Blocker

**2026-12-15T09:07:08.515Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=1359 server/modules/providers/tests/provider-models.service.test.ts passed=false end_ms=1797325175755 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/providers/tests/provider-models.service.test.ts,server/modules/providers/tests/provider-models.service.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：0f9b817e-b109-43df-8a44-9640ab34b11d
