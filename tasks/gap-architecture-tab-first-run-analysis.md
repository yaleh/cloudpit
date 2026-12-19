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

- [ ] `npx vitest run src/modules/architecture/tests/architectureTab.test.tsx src/modules/architecture/tests/useArchitectureRefresh.test.tsx src/modules/project-workspace/tests/WorkspaceMain.test.tsx` exits 0. Tests prove the Architecture tab remains visible with `hasArchguardCache=false`, the initial analysis action is project-scoped and usable without a selected session, and missing-cache UI does not claim that the graph is a valid empty analysis.
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/architecture/tests/refreshJob.test.ts server/modules/architecture/tests/refreshRoutes.test.ts server/modules/architecture/tests/architecture-routes.test.ts` exits 0. Tests prove first-run source/language bootstrap invokes the existing refresh flow without a manifest, CLI resolution failure is surfaced without spawning, success publishes a readable graph, and malformed/unreadable manifest or index is distinguished from cache absence and exposes a recovery action.
- [ ] `npx playwright test e2e/architecture-first-run.spec.ts` exits 0 using an injected fake ArchGuard CLI. The browser flow covers no selected session, initial analysis, running state, success with graph load, failure with visible reason and retry, and recovery from a corrupt/unreadable cache; a control case confirms a genuinely absent cache is not reported as corruption.
- [ ] `npm run typecheck` exits 0, and `git diff --check` exits 0 after implementation. The changed-file list includes only declared Touches plus task-local evidence, with no changes to unrelated project settings or generated analysis artifacts.

## DoD

Operate the delivered workflow in the project UI with a project that has no ArchGuard cache and no selected session: open the always-visible Architecture tab, start the project-level first analysis, observe running and succeeded states, and verify the resulting graph loads. Repeat with a deliberately malformed or unreadable manifest/index and verify the UI labels it as an analysis-data problem and offers a working recovery/retry path; verify a CLI-resolution failure is legible and retryable. Record the exact project state, UI outcome, and test commands/results in this task. Do not claim completion from fixtures alone: the first-run and recovery paths must be operated through the user-facing project workflow.

## Touches

- src/modules/architecture/hooks/useArchitectureTabVisibility.ts
- src/modules/project-workspace/WorkspaceMain.tsx
- src/modules/architecture/render/ArchitecturePanel.tsx
- src/modules/architecture/render/architecturePanelShell.tsx
- src/modules/architecture/render/viewport/useArchitectureRefresh.ts
- src/modules/architecture/tests/architectureTab.test.tsx
- src/modules/architecture/tests/useArchitectureRefresh.test.tsx
- src/modules/project-workspace/tests/WorkspaceMain.test.tsx (new)
- e2e/architecture-first-run.spec.ts (new)
- server/modules/architecture/refresh-spawn.ts
- server/modules/architecture/refresh-settings.ts
- server/modules/architecture/refreshJob.ts
- server/modules/architecture/routes.ts
- server/modules/architecture/scope-hygiene.ts
- server/modules/architecture/tests/refreshRoutes.test.ts
- server/modules/architecture/tests/refreshJob.test.ts
- server/modules/architecture/tests/architecture-routes.test.ts
- tasks/gap-architecture-tab-first-run-analysis.md