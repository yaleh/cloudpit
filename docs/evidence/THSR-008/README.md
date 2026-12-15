# THSR-008 — Settings → Inference profiles and the report panel deep link

Branch: `task/THSR-008` (from `develop`).
Date: 2026-12-15.

This evidence records the real-browser creation of the shared inference document, the deep link
from the cockpit report panel, and the checks run against the branch.

## What the browser run proves

`e2e/cockpit-task-history-report.spec.ts` starts from an **empty** inference document and drives
the product:

1. Opens the workspace, opens the command palette (`Ctrl+K`), searches `Inference`, and clicks
   `Settings: Inference` — the command-palette entry that comes from `SETTINGS_MAIN_TABS`. Both
   the desktop rail and the phone pill bar carry `[data-settings-tab="inference"]`.
2. The panel renders `source`, `revision`, and `status` with no document: source `none`,
   revision `missing`, status `unconfigured`.
3. `Set up default + task-history` produces two editable drafts. Both editors are filled
   (endpoint, model, write-only secret) and **nothing is written**: the test asserts the shared
   document does not exist before Save.
4. Pressing Save writes the document (the only writer in this test is the product's PUT) and the
   list renders both profiles with status/protocol/model/budget/used-by.
5. The written document carries `inference-settings/v1` and both profiles; each typed secret lives
   in `inference-keys/<id>.key` with mode `0600` and the exact typed value — the page text never
   contains a secret, `~/.config/cloudpit`, `inference.settings.json`, or `inference-keys`.
6. The mobile width (390×844) keeps the tab reachable in the pill bar and the panel usable.
7. Opening the cockpit board and pressing Generate runs a real generation against the
   deterministic fake completion endpoint. The panel reaches `fresh`, provenance names the fixture
   model, and `run.json` records `provider.profile = task-history`, `status = succeeded`. Exactly
   one run directory is installed; the task store is not written.
8. A separate leg removes the document and presses the panel's own Generate button. The typed
   refusal is `profile-unconfigured`; the guidance says `Settings → Inference` (no raw JSON
   instruction) and the new `Set up in Settings → Inference` action opens the tab with the
   `task-history` profile ready in its editor.
9. The conflict leg saves the same document through the product route with a different content
   (another editor), then presses Save in the stale page. The page shows the readable conflict,
   reloads the latest revision, and the reloaded row shows the other editor's model.

### Screenshots

| file | state |
| --- | --- |
| `inference-empty.png` | no document: source/revision/status + both creation actions |
| `inference-editor.png` | the two default drafts in their editable review |
| `inference-saved.png` | saved list: status, protocol/model, budget, used-by |
| `inference-conflict.png` | stale save: readable conflict after the automatic reload |
| `inference-deep-link.png` | report-panel refusal → Inference tab with `task-history` ready |
| `inference-generated-report.png` | fresh report generated from the product-created profile |
| `inference-mobile.png` | 390×844: pill-bar tab and the same panel |

## Commands and readings

```text
npx vitest run src/modules/settings/tests/InferenceSettingsTab.test.tsx src/modules/quay/tests/taskHistoryReport.test.tsx
  → 2 files passed, 20 tests passed

npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts src/modules/i18n/tests/localeInterpolationTokens.test.ts
  → 2 files passed, 7 tests passed

npx tsx --tsconfig server/tsconfig.json --test server/modules/llm-gateway/tests/inference-settings.test.ts
  → 11 tests passed

npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts
  → 9 tests passed (lineBudget new-file ceiling and totals hold; smallHelperCopies unchanged)

npm run typecheck
  → client, server and scripts tsconfigs all pass

npx oxlint <changed files>
  → 0 errors, 0 warnings on the changed files

npx playwright test e2e/cockpit-task-history-report.spec.ts --workers=1 --reporter=line
  → 11 passed (1.2m)
```

The e2e run is bounded by the new `SPEC_BUDGET_MS` entry for this spec (`240_000`), because the
three THSR-008 legs pushed the existing file past the 55 s single-file watchdog default.

After merging `develop` (which had advanced while this branch was in flight), the same command was
re-run on the merged tree: `11 passed (1.2m)`, and `npm run typecheck`, the focused vitest files
(27 passed) and the architecture ratchet (9 passed) were re-run green. The screenshots above come
from that merged-tree run.

Re-verified once more after a later `develop` advance (`83744318b`, merge `72dc2c2ea`): focused
vitest 20 passed, `inference-settings` server tests 11 passed, architecture ratchet 9 passed,
`npm run typecheck` clean (client/server/scripts), and the browser e2e 11 passed (1.1m).

## Scope guard

- No raw-JSON-first UX: the normal path is the empty state → review → Save; the JSON field is
  never rendered.
- No automatic save on tab open: the arm asserts the document is absent after opening the tab and
  filling the editors, and appears only after Save.
- No report schema change: the existing report store shapes are untouched; the generated run is
  read through the same reader.
- Secrets are write-only: responses carry only `{ set, masked }`; the panel never pre-fills or
  renders a value or a settings path.
