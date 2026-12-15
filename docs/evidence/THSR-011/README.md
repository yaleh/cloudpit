# THSR-011 — Settings → Inference: provider, reply-suggestions and task-history cards

Date: 2026-12-15 (worktree `task/THSR-011`, forked from `develop` at `5c2cee0d8`)

## What landed

Settings → Inference is now exactly **three cards** over the one v2 document THSR-010 shipped:

| Card | Fields |
| --- | --- |
| Provider | protocol (`anthropic` / `openai`), base URL, write-only access token, Save, Test connection |
| Reply suggestions | model, timeout, max output tokens, temperature, calls/minute, calls/day |
| Task history report | model, timeout, max output tokens, temperature, batch size, max section chars, calls/minute, calls/day, max output tokens per run |

Every card saves the SAME `inference-settings/v2` document with the `expectedRevision` the reading
arrived with. A 409 reloads the latest reading; it never overwrites. An absent document is the same
three cards prefilled with the shipped values (`revision: "missing"`), so typing the token and the
two models and pressing Save creates it — no default/legacy draft, no import, no file editing.

Removed: the profile list, create/delete/rename, `ProfileEditor`/`ProfileList`, the
"Import from reply-suggestions" action, the legacy warning, the key-file/environment-variable
fields, the used-by badges, the separate task-history feature block, and their tests.

The access token is write-only: a stored token renders only **"Token saved"** with a **Replace**
action; the replacement input starts blank; a blank save keeps the stored token. No token value and
no `.config/cloudpit` path is rendered anywhere.

The report panel's `profile-unconfigured` refusal now offers **"Set up inference in Settings"** and
opens the Inference tab focused on the Task history report card (the existing one-shot
`sessionStorage` channel, consumed and cleared on load). Generate/Regenerate and
failed-preserve-last-success are unchanged.

## Commands, exit codes and readings

| Command | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| `npx tsc --noEmit -p server/tsconfig.json` | exit 0 |
| `npx tsc --noEmit -p scripts/tsconfig.json` | exit 0 |
| `npx oxlint <changed files>` | exit 0 (no findings after the final pass) |
| `npx vitest run src/modules/settings/tests/InferenceSettingsTab.test.tsx` | **9 pass / 0 fail** |
| `npx vitest run src/modules/quay/tests/taskHistoryReport.test.tsx` | **11 pass / 0 fail** |
| `npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts src/modules/i18n/tests/localeInterpolationTokens.test.ts` | **7 pass / 0 fail** |
| `npx playwright test e2e/cockpit-task-history-report.spec.ts --reporter=line` | **11 passed (1.2m)** |
| `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts server/shared/tests/server-import-cycle-budget.test.ts` | **40 pass / 0 fail** (9 of them the architecture ratchet's own cases) |

Ratchet readings from the same run:

- `L_G server-import-cycle-budget: cycles=0 files=940 staticEdges=3840` (file graph: files=940,
  resolvedEdges=3317, the two committed baseline SCCs `[6,3]` unchanged).
- `L_D architecture-lineBudget: total=313994 pinned=313994` — every new file ≤ 260 lines
  (`InferenceField.tsx`, `ProviderCard.tsx`, `ReplySuggestionsCard.tsx`, `TaskHistoryCard.tsx`,
  `inferenceSettingsController.ts`, `useInferenceSettings.ts`), and the deleted v1 files were not
  grandfathered, so the pinned total neither rises nor needs a re-pin.
- `hookStateHeavy` untouched (the controller is React-free; only `ProviderCard` holds one local
  `useState`).

## End-to-end evidence (real server + real browser, isolated HOME)

The spec starts with **no** `~/.config/cloudpit/inference.settings.json`. The browser opens
Settings → Inference through the command palette and asserts the empty state is the three cards
(`data-inference-source="none"`, `data-inference-status="unconfigured"`, revision `missing`), then
fills protocol/base URL/token, both models and the report's batch plan. **Nothing is written until
Save**: the spec asserts the document does not exist before the click.

After Save the product wrote the v2 document (0600, inside a 0700 directory) with
`provider={protocol:"openai", baseUrl:<fake endpoint>}`, `default.model=fixture:reply-suggestions`,
`task-history.model=fixture:thsr-generation`, `batchSize=7`, `maxSectionChars=2000`; the token lives
only in `inference.token` (0600, 24 bytes), no v1 key directory and no
`task-history-report.settings.json` exist. The DOM contains neither the token nor any settings path.

`Test connection` makes exactly one small completion (the fake endpoint answers `OK`), renders
model + latency, and leaves the revision unchanged. The real Cockpit Generate then installs a fresh
report whose manifest records `provider.profile="task-history"`,
`provider.kind="inference-profile"`, `provider.model="fixture:thsr-generation"`; a second project
with no local settings uses the same profile, and its run record shows the batch plan saved in the
card (two `task-extraction` batches, 7 + 4 task ids). The task store is byte-identical before/after.

Screenshots (committed under `screenshots/`):

- `inference-empty.png` — the unconfigured page: three cards, revision `missing`.
- `inference-cards.png` — the filled provider + both model sections, before Save.
- `inference-saved.png` — after Save: configured, a revision hash, "Token saved" + Replace.
- `inference-test-connection.png` — the one-call test result.
- `inference-conflict.png` — a stale save: conflict shown, latest reading reloaded.
- `inference-generated-report.png` — the fresh report generated from the UI-written document.
- `inference-deep-link.png` — the report panel action opened the tab focused on the Task history card.
- `inference-mobile.png` — the same three cards at 390×844.

The refusal arms also still hold: a forced upstream failure (`upstream-http`), a missing document
(`profile-unconfigured`) and an exhausted run budget (`budget-exceeded`) each keep the last
successful report drawn and name an actionable reason. `dod-readings.json` records the exact
readings above.

## Notes

- `capability-missing` is no longer reachable from this panel: the v2 document caps
  `maxOutputTokens` at 32768, which is the OpenAI protocol ceiling, and the generation request uses
  the profile's own ceiling. The spec's old capability arm was removed rather than forced; the
  generation-side rule is unchanged and still covered by `inference-client.test.ts`.
- The v2 document is the only feature source. The spec's former "project override" legs were
  deleted with the project-level file; the `uiFeature` project now proves the shared profile's batch
  plan is what a run consumes.
