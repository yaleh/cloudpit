---
id: gap-architecture-tab-first-run-analysis
title: 架构标签首启分析与缓存恢复
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref -->Related completed work: `architecture-archguard-refresh-trigger` supplies the project refresh job and `architecture-refresh-staging-project-root` fixes its staging location. Kept separate: neither makes the Architecture tab available for projects with no cache nor provides a first-run project-level action and recovery for unreadable cache data. This task connects the existing refresh mechanism to the missing-cache UI and distinguishes that state from corrupt or unreadable analysis artifacts.

The Architecture tab must be visible independently of `hasArchguardCache`. When opened with no cache, it should offer project-level initial ArchGuard analysis without requiring a selected session. The UI must expose running, succeeded, failed, and retry states; successful analysis must load the graph. A missing cache is a normal first-run state, while a corrupt or unreadable manifest/index must be identified separately and offer recovery rather than being treated as a valid empty graph. Verify the first-run source/language bootstrap and the user-facing error when ArchGuard CLI resolution fails; retain the existing project-root refresh boundary and default language behavior unless evidence requires a focused correction.

## AC

- [x] `npx vitest run src/modules/architecture/tests/architectureTab.test.tsx src/modules/architecture/tests/useArchitectureRefresh.test.tsx src/modules/project-workspace/tests/WorkspaceMain.test.tsx` exits 0. Tests prove the Architecture tab remains visible with `hasArchguardCache=false`, the initial analysis action is project-scoped and usable without a selected session, and missing-cache UI does not claim that the graph is a valid empty analysis.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/architecture/tests/refreshJob.test.ts server/modules/architecture/tests/refreshRoutes.test.ts server/modules/architecture/tests/architecture-routes.test.ts` exits 0. Tests prove first-run source/language bootstrap invokes the existing refresh flow without a manifest, CLI resolution failure is surfaced without spawning, success publishes a readable graph, and malformed/unreadable manifest or index is distinguished from cache absence and exposes a recovery action.
- [x] `npx playwright test e2e/architecture-first-run.spec.ts` exits 0 using an injected fake ArchGuard CLI. The browser flow covers no selected session, initial analysis, running state, success with graph load, failure with visible reason and retry, and recovery from a corrupt/unreadable cache; a control case confirms a genuinely absent cache is not reported as corruption.
- [x] `npm run typecheck` exits 0, and `git diff --check` exits 0 after implementation. The changed-file list includes only declared Touches plus task-local evidence, with no changes to unrelated project settings or generated analysis artifacts.

## DoD

Operate the delivered workflow in the project UI with a project that has no ArchGuard cache and no selected session: open the always-visible Architecture tab, start the project-level first analysis, observe running and succeeded states, and verify the resulting graph loads. Repeat with a deliberately malformed or unreadable manifest/index and verify the UI labels it as an analysis-data problem and offers a working recovery/retry path; verify a CLI-resolution failure is legible and retryable. Record the exact project state, UI outcome, and test commands/results in this task. Do not claim completion from fixtures alone: the first-run and recovery paths must be operated through the user-facing project workflow.

## Evidence

Delivered shape:

- `isArchitectureTabVisible(project)` is now `project !== null`; the tab is offered for every selected project (a never-analysed project can reach the tab that offers its first analysis). `WorkspaceHeader` renders it from that rule.
- The panel's graph read may omit `sessionId`; the server answers a PROJECT-LEVEL reading (every indexed file is a root). The panel draws it with no selected session and states why manual curation (per-session) is disabled.
- The server classifies the two "nothing to draw" failures: absent cache = `ARCHGUARD_CACHE_NOT_FOUND` (404, `details.recovery='analyze'`); present-but-unparseable manifest or scope index = `ARCHGUARD_CACHE_UNREADABLE` (500, `details.hasArchguardCache=true`, `details.recovery='reanalyze'`, `details.reason`).
- The panel's `first-run` arm renders the two states from the shared refresh controller: missing offers a project-level analysis; unreadable says the analysis data could not be read and offers the same analysis as recovery. Running (elapsed), failed (reason), Retry, and the post-success graph reload are the existing refresh controller's readings.

AC1 — `npx vitest run src/modules/architecture/tests/architectureTab.test.tsx src/modules/architecture/tests/useArchitectureRefresh.test.tsx src/modules/project-workspace/tests/WorkspaceMain.test.tsx` → `Test Files 3 passed (3)`, `Tests 149 passed (149)` (2026-12-19, this worktree). New cases pin: the tab is visible with `hasArchguardCache=false`; no session still requests the project-level graph (`sessionId` omitted) and draws it; the missing-cache screen is `cause=missing`, renders no ready panel and never prints a "showing 0 of 0" empty-analysis claim; a running first analysis is visible and offers no second start; an unreadable cache is `cause=unreadable` with the reason and a "Re-run analysis" action. Also `src/modules/architecture` + `src/modules/project-workspace` full directories: `64 files / 824 tests passed`.

AC2 — `npx tsx --tsconfig server/tsconfig.json --test server/modules/architecture/tests/refreshJob.test.ts server/modules/architecture/tests/refreshRoutes.test.ts server/modules/architecture/tests/architecture-routes.test.ts` → `tests 57 / pass 57 / fail 0`. New cases pin: first-run bootstrap with NO manifest spawns `-s <project>/src <project>/server --lang typescript -f json` exactly once and the published tree is then readable as a project-level graph (`seedFiles=1`, entity nodes present); a malformed manifest and a malformed scope index both answer `ARCHGUARD_CACHE_UNREADABLE` with `recovery=reanalyze`, while an absent cache answers `ARCHGUARD_CACHE_NOT_FOUND` with `recovery=analyze`; an absent `sessionId` is the project-level reading (200), a present-but-empty one is still 400. The pre-existing "unresolvable CLI fails with a readable reason and never spawns" leg remains green. Whole server architecture directory: `107 passed`.

AC3 — `npx playwright test e2e/architecture-first-run.spec.ts` → `1 passed (35.4s)` (chromium, injected fake ArchGuard CLI via `architecture.refresh.cliPath`). The flow operated in the real project UI: project selected with NO session; tab visible; first-run cause `missing` (no ready panel); start → `running` visible with start disabled; success → real PlantUML nodes drawn and the CLI counter is 1; a failing re-analysis shows `deliberate analysis failure` and `Retry`; a deliberately corrupted `manifest.json` re-entry shows cause `unreadable` with its reason and `Re-run analysis`, and recovery draws the graph; after deleting `.archguard` the control reads cause `missing` (not corruption); a `cliPath` pointing at a missing file renders "which does not exist" and the same `Re-run analysis` recovers. Screenshots: `tmp/architecture-first-run/01-first-run-missing.png` … `09-cli-retry-success.png` (the AC3 run's own workspace: `<QUAY_E2E_DEBUG_AGENT_HOME>/architecture-first-run-workspace`, initialized with `src/alpha.ts` and no `.archguard`).

AC4 — `npm run typecheck` → exit 0 (client + server + scripts). `git diff --check` → exit 0. Changed files: the declared Touches only (including the ratchet census entry below); no generated analysis artifacts and no unrelated settings.

Ratchet — the change is product growth in three grandfathered files (`service.ts` 1732→1804, `ArchitecturePanel.tsx` 1629→1653, `clientCore.ts` 818→824) and the repository line total 312704→312879. The census was re-recorded through `baselineFrom` with a RECORDED CHANGE paragraph in `server/shared/tests/architecture-ratchet.baseline.json`; `architecture-ratchet`, `frontend-import-cycle-budget` and `server-import-cycle-budget` → `41 passed / 41` (no new directory, package, SCC, provider-name branch, mutable state or helper copy; the god-package relocation rule stays green).

- L_G import-scc: new-cycles=0 (architecture-ratchet + frontend/server import-cycle budgets, 41 passed)

## Touches

- src/modules/architecture/hooks/useArchitectureTabVisibility.ts
- src/modules/project-workspace/WorkspaceMain.tsx
- src/modules/architecture/render/ArchitecturePanel.tsx
- src/modules/architecture/render/architecturePanelShell.tsx
- src/modules/architecture/render/architecturePanelModel.ts
- src/modules/architecture/dom/planning/useArchitectureGraph.ts
- src/modules/architecture/render/viewport/useArchitectureRefresh.ts
- src/modules/architecture/tests/architectureTab.test.tsx
- src/modules/architecture/tests/useArchitectureRefresh.test.tsx
- src/modules/project-workspace/tests/WorkspaceMain.test.tsx (new)
- e2e/architecture-first-run.spec.ts (new)
- playwright.config.ts
- src/shared/api/clientCore.ts
- src/modules/i18n/architectureMessages.json
- src/modules/i18n/locales/de/common.json
- src/modules/i18n/locales/en/common.json
- src/modules/i18n/locales/es/common.json
- src/modules/i18n/locales/fr/common.json
- src/modules/i18n/locales/id/common.json
- src/modules/i18n/locales/it/common.json
- src/modules/i18n/locales/ja/common.json
- src/modules/i18n/locales/ko/common.json
- src/modules/i18n/locales/ru/common.json
- src/modules/i18n/locales/tr/common.json
- src/modules/i18n/locales/zh-CN/common.json
- src/modules/i18n/locales/zh-TW/common.json
- server/modules/architecture/refresh-spawn.ts
- server/modules/architecture/refresh-settings.ts
- server/modules/architecture/refreshJob.ts
- server/modules/architecture/routes.ts
- server/modules/architecture/service.ts
- server/modules/architecture/scope-hygiene.ts
- server/modules/architecture/tests/refreshRoutes.test.ts
- server/modules/architecture/tests/refreshJob.test.ts
- server/modules/architecture/tests/architecture-routes.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-architecture-tab-first-run-analysis.md

## Blocker

**2026-12-19T07:19:54.032Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/provider-session-ownership-architecture.test.ts:   AssertionError [ERR_ASSERTION]: server/modules/providers/services/resident-launch-options.service.ts must be pinned in the committed ratchet baseline [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/provider-session-ownership-architecture.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：0d4a9403-74d7-4fb1-997d-709c54d8944a
