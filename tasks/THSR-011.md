---
id: THSR-011
title: "Settings -> Inference: provider, reply-suggestions, task-history cards"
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
  - THSR-010
---
## Proposal

The current Settings -> Inference page exposes a generic profile list/editor, a legacy "Import from reply-suggestions" action, key-file/environment-variable fields and used-by badges. That is implementation-first and not productizable. This task replaces it with exactly three cards over the simplified v2 document: Provider (protocol, base URL, access token, Test connection), Reply suggestions (model/timeout/output/temperature/calls), and Task history report (model/timeout/output/temperature/batch size/max section chars/run token cap). There is no profile list, no create/delete/rename, no import, no legacy, no key-file/env-var field and no raw JSON. The report panel's `profile-unconfigured` state deep-links to the Task history card. UI only; the backend contract is THSR-010.

## Plan

1. Rewrite `InferenceSettingsTab` around three cards and one v2 draft. Replace the generic profile hooks with one `useInferenceSettings` controller that loads `{provider, profiles, tokenSet, revision}`, edits the two fixed profiles, saves with `expectedRevision`, and calls the test route. Keep the controller free of React where practical (snapshot + notify), following the existing settings-controller pattern.
2. Provider card: protocol select, base URL, write-only access-token password field, status (configured/not configured), Save and Test connection. A stored token reads only "Token saved" with a Replace action; no key-file path, no environment-variable name, no secret value in the DOM.
3. Reply suggestions card: model, timeout, max output tokens, temperature, calls per minute, calls per day. Task history report card: model, timeout, max output tokens, temperature, batch size, max section chars, calls per minute, calls per day, max output tokens per run. Both save into the same v2 document; field-level errors; stale-save conflict reloads the latest reading.
4. Empty state: no document -> the same three cards in an unconfigured state, with the token input and both model sections editable; saving creates the document. No "Import from reply-suggestions", no "defaults" draft, no legacy warning.
5. Report panel deep link: replace the developer-facing `profile-unconfigured` guidance with "Set up inference in Settings" and a button that opens the Inference tab focused on the Task history report card. Reuse the existing deep-link channel (sessionStorage) or the palette `openSettings('inference')`; do not add a second navigation mechanism. Keep Generate/Regenerate and failed-preserve-last-success unchanged.
6. Delete the obsolete UI: `InferenceEmptyState` legacy/defaults actions, `ProfileList`, the profile-CRUD `ProfileEditor`, `usedByFor`, key-file/env-var fields, and their tests. Replace with `ProviderCard`, `ReplySuggestionsCard`, `TaskHistoryCard`.
7. i18n and tests: add the three-card copy and remove obsolete keys; frontend tests for empty state, token write-only, save/conflict, test connection, deep link; a real browser e2e that starts with no inference document, enters the provider token and both models in Settings, saves, opens the Cockpit board, clicks Generate against a deterministic fake completion endpoint, and gets a fresh report; assert no token/key path/legacy text in the DOM. Commit evidence under `docs/evidence/THSR-011/`.

## AC

- [x] Settings -> Inference renders exactly three cards: Provider, Reply suggestions, Task history report. There is no profile list, no create/delete/rename, no "Import from reply-suggestions", no legacy warning, no key-file/env-var field and no raw JSON.
- [x] The Provider card saves protocol and base URL plus a write-only access token; a stored token reads only "Token saved"/"Replace", and no token or secret path appears in the DOM, network response or error.
- [x] The Reply suggestions card edits model/timeout/output/temperature/calls and the Task history report card edits model/timeout/output/temperature/batch size/max section chars/run token cap; both save into the same v2 document with revision-carrying saves.
- [x] An empty state is fully usable: with no document, entering the token and both model sections and saving creates the document; no manual file and no separate reply-suggestions settings page are required for the gateway.
- [x] The report panel's `profile-unconfigured` state offers a "Set up inference in Settings" action that opens the Inference tab focused on the Task history report card; Generate/Regenerate and failed-preserve-last-success remain unchanged.
- [x] Test connection performs one small completion through the configured provider and shows model/latency or a typed failure; it does not save or generate a report.
- [x] A real browser e2e proves: no inference document -> Settings enters provider token + both models -> save -> Cockpit Generate -> fresh report against a deterministic fake completion endpoint, with no token/key path/legacy text rendered.
- [x] Focused frontend/server tests, typecheck and the relevant ratchets pass; mobile layout and i18n completeness remain green; evidence is committed under `docs/evidence/THSR-011/`.

## DoD

Record a real browser run starting from an empty inference document: open Settings -> Inference, enter the provider token and both model sections, save, verify the reading, open the Cockpit board, click Generate, and show the fresh report with `task-history` provenance. Capture the unconfigured page, filled cards, saved state, test-connection result, conflict, and generated report. Prove the document was written by the product (not a shell), no token/key path/legacy text is rendered, and the report artifacts are installed. Run the focused tests/e2e/typecheck/ratchets and record commands and pass counts in `docs/evidence/THSR-011/README.md`. No raw-JSON-first UX, no automatic save on tab open, no report schema change, no legacy compatibility.

## Touches

- tasks/THSR-011.md
- docs/evidence/THSR-011/ (new)
- e2e/cockpit-task-history-report.spec.ts
- scripts/ui-scenario.mjs
- src/modules/cockpit/workspace/CockpitBoardView.tsx
- src/modules/cockpit/workspace/CockpitPage.tsx
- src/modules/cockpit/workspace/CockpitStage.tsx
- src/modules/quay/TaskHistoryReport.tsx
- src/modules/quay/tests/taskHistoryReport.test.tsx
- src/modules/settings/Settings.tsx
- src/modules/settings/SettingsSidebar.tsx
- src/modules/settings/hooks/inferenceProfileApi.ts
- src/modules/settings/hooks/inferenceProfileDraft.ts
- src/modules/settings/hooks/inferenceProfileModel.ts
- src/modules/settings/hooks/inferenceSettingsController.ts (new)
- src/modules/settings/hooks/useInferenceProfiles.ts (delete)
- src/modules/settings/hooks/useInferenceSettings.ts (new)
- src/modules/settings/hooks/useTaskHistoryFeatureSettings.ts (delete)
- src/modules/settings/tabs/InferenceSettingsTab.tsx
- src/modules/settings/tabs/inference-settings/InferenceField.tsx (new)
- src/modules/settings/tabs/inference-settings/ProviderCard.tsx (new)
- src/modules/settings/tabs/inference-settings/ReplySuggestionsCard.tsx (new)
- src/modules/settings/tabs/inference-settings/TaskHistoryCard.tsx (new)
- src/modules/settings/tabs/inference-settings/InferenceEmptyState.tsx (delete)
- src/modules/settings/tabs/inference-settings/ProfileEditor.tsx (delete)
- src/modules/settings/tabs/inference-settings/ProfileList.tsx (delete)
- src/modules/settings/tabs/inference-settings/TaskHistoryFeatureSection.tsx (delete)
- src/modules/settings/tests/InferenceSettingsTab.test.tsx
- src/shared/types/settings.ts
- src/modules/i18n/locales/en/settings.json
- src/modules/i18n/locales/zh-CN/settings.json

## Evidence

`docs/evidence/THSR-011/README.md` records the commands, exit codes and pass counts; `dod-readings.json` carries the
machine-readable readings; `screenshots/` holds the unconfigured page, filled cards, saved state, test-connection
result, conflict, deep link, generated report and the mobile layout.

ADR-007 readings (measured in this worktree after the implementation commit and the develop merge):

L_G server-import-cycle-budget: cycles=0 files=940 staticEdges=3840
L_D architecture-lineBudget: total=313994 pinned=313994