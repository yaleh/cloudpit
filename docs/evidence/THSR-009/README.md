# THSR-009 — Settings edits the task-history report feature block

Date: 2026-12-15 (worktree `task/THSR-009`, forked from `develop`)

## What landed

The task-history feature block (`task-history-report-settings/v2`) is now a first-class Settings
object. Settings → Inference renders a **Task history report** section that edits the
server-level document:

```
~/.config/cloudpit/task-history-report.settings.json
```

Fields: profile select (from the shared inference profiles), optional model override, `batchSize`,
`maxSectionChars`, and the three budget knobs. Save is revision-proved (`ETag` / `expectedRevision`);
a stale save is a `409 REVISION_CONFLICT` that writes nothing and reloads the latest reading.

### Precedence (one implementation, shared by the run and the page)

`server/modules/quay/task-history-generation.settings.ts::resolveTaskHistoryFeatureSettingsPath`

1. `CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS` — an explicitly named file.
2. `<project>/.quay/task-history-report.settings.json` — the project-local override.
3. `~/.config/cloudpit/task-history-report.settings.json` — the server-level file Settings edits.
4. shipped defaults (`task-history`, batch 4, 4000 section chars).

The generation run (`task-history-report.refresh.service.ts`) and the Settings reading
(`task-history-feature-settings.service.ts`) call the SAME resolver. A project override is read and
**named** in the panel (`data-task-history-project-override`, with its project path); no save path
writes it. The save validates by staging the candidate and handing it to the runtime's
`readTaskHistoryFeatureSettings` — there is no second parser.

## Commands, exit codes and readings

| Command | Result |
| --- | --- |
| `npx tsx --tsconfig server/tsconfig.json --test server/modules/settings/tests/task-history-feature-settings.test.ts` | **6 pass / 0 fail**, 2185 ms |
| `npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/task-history-report.refresh.test.ts` | **4 pass / 0 fail** (includes the run-side precedence leg) |
| `npx vitest run src/modules/settings/tests/InferenceSettingsTab.test.tsx` | **11 pass / 0 fail** (9 prior + 2 THSR-009 section cases) |
| `npx vitest run src/modules/i18n/tests/localeInterpolationTokens.test.ts src/modules/i18n/tests/localeDuplicateKeys.test.ts` | **7 pass / 0 fail** |
| `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| `npx tsc --noEmit -p server/tsconfig.json` | exit 0 |
| `npx playwright test e2e/cockpit-task-history-report.spec.ts --reporter=line` | **11 passed (1.2m)** (240 s declared budget) |
| `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts server/shared/tests/shared-domain-boundary.test.ts` | **47 pass / 0 fail** |

Ratchets from the same run:

- `ratchet: lineBudget <total> 314842→314557, 可下调基线` (re-measured after merging develop) — every new file ≤ 260 lines; no
  grandfathered file grew.
- `(c) scope=server files=936 edges=3836 cycles=0 maxScc=1`; `scope=src cycles=0`; `scope=shared cycles=0`.

ADR-007 readings (also recorded in the task body):

- `- L_G server-import-cycle-budget: cycles=0 maxScc=1`
- `- L_D architecture-lineBudget: total=314557 pinned=314842`

## End-to-end evidence (real server + real browser)

The THSR-008 arm was extended: from an empty inference document the browser creates both profiles,
then edits the **Task history report** block to `profile=default`, `batchSize=7`,
`maxSectionChars=2000` and saves it. The product wrote the server-level file (0600); no project-local
file changed (the spec compares their bytes before/after). The browser then generates a report in a
project with **no** `.quay` override, and the installed run record proves the edited values were used:

```
provider = { id: "default", kind: "inference-profile", model: "fixture:reply-suggestions",
             profile: "default", protocol: "openai" }
batches  = 3 total, 2 × task-extraction over 11 task ids   (batchSize 7 → ⌈11/7⌉ = 2)
```

- `inference-task-history-saved.png` — the section after Save: source `Settings file`, revision
  hash, profile `default`, batch 7, section chars 2000.
- `inference-task-history-generated.png` — the fresh report, provenance
  `Model interpretation from fixture:reply-suggestions (default)`.
- `inference-task-history-override.png` — opened from the `thsr-ui-deep-link` board: the panel names
  the project override path and shows `In effect now: project override (profile task-history, batch
  size 4)`, while the editable server-level form shows batch 8. The project file stayed byte-identical
  across the save (`{"profile":"task-history","model":"fixture:thsr-generation","batchSize":4,...}`).

The e2e also hashes the fixture `tasks/` before and after each generation; the task store is
byte-identical (no generation path writes it). The shipped defaults path is covered by the server
criterion (absent file → `revision=missing`, source `defaults`) and by the untouched project fixture
whose local file still carries the shipped values.

No report schema changed, no automatic generation was added, and no raw-JSON-first UX exists: the
only normal path is the Settings form.

## Files

- `server/modules/quay/task-history-generation.settings.ts` — the exported precedence resolver.
- `server/modules/quay/task-history-report.refresh.service.ts` — the run now uses that resolver.
- `server/modules/settings/task-history-feature-settings.service.ts` (new) — revision-carrying
  read/write, runtime-validated save, project-override reporting.
- `server/modules/settings/task-history-feature-settings.routes.ts` (new) — `/api/settings/inference/task-history`.
- `server/modules/settings/settings.routes.ts` — mounts the sub-route.
- `src/modules/settings/hooks/useTaskHistoryFeatureSettings.ts` (new) — the panel's state/save.
- `src/modules/settings/tabs/inference-settings/TaskHistoryFeatureSection.tsx` (new) — the section.
- `src/modules/settings/tabs/InferenceSettingsTab.tsx`, `Settings.tsx`,
  `src/modules/cockpit/workspace/CockpitBoardView.tsx` — mount and project context.
- `src/modules/i18n/locales/{en,zh-CN}/settings.json` — the section's keys.
- `e2e/cockpit-task-history-report.spec.ts` — the Settings-edit + settings-driven-run arm.
