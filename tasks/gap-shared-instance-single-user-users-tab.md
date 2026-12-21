---
id: gap-shared-instance-single-user-users-tab
title: "Settings: single-user mode must not show the shared-instance Users &
  Roles tab"
status: ready
labels:
  - gap
  - settings
  - shared-instance
  - ui
  - regression
parent: null
children: []
extra:
  schema: execution
---
## Proposal

In v3.3.x, src/shared/settingsTabRegistry.ts `visibleSettingsTabs({mode})` returns the full 17-tab registry when `mode !== 'shared-instance'`. One of those entries is `sharedInstanceUsers` ("Users & Roles"), which is a shared-instance Owner surface: its component (src/modules/settings/tabs/SharedInstanceUsersSettingsTab.tsx) renders only the "not owner" notice when `useAuth().sharedInstanceRole !== 'owner'`, and in single-user mode `sharedInstanceRole` is always null (src/modules/auth/context/AuthContext.tsx reads it from the shared-session hook). The server also mounts no `/api/shared-instance/*` routes in single-user mode (server/modules/auth/shared-instance-rest-wiring.ts returns null), so the tab is a dead entry that looks empty. Commit 9502f2b10 introduced this by replacing the old ownerOnly/canManageAccounts filter with the minRole matrix and returning all tabs for single-user. Fix: mark the registry entry as shared-instance-only (e.g. `requiresSharedInstance: true`) and have `visibleSettingsTabs` exclude it when mode is single-user. Expected counts: single-user 16, shared Owner 17, Writer 11, Reader 6. Update the tests that currently pin 17 for single-user and the single-user e2e tab list.

## AC

- [x] AC1 `visibleSettingsTabs({mode:'single-user', role:null})` returns 16 ids and does NOT contain `sharedInstanceUsers`; shared Owner still returns 17 and contains it; Writer 11 / Reader 6 unchanged. Runnable in src/shared/tests/settingsTabs.test.ts.
- [x] AC2 SettingsSidebar renders 16 entries for a single-user access reading and 17 for a shared Owner; `[data-settings-tab="sharedInstanceUsers"]` is absent in single-user and present for Owner. Runnable in src/modules/settings/tests/settingsSidebarOrder.test.tsx.
- [x] AC3 In a real browser / isolated single-user server, opening Settings shows 16 tabs and never renders `[data-testid="shared-instance-users-forbidden"]`; a shared-instance Owner still opens Users & Roles and the account list loads. Extend e2e/shared-instance-multi-browser.spec.ts (the single-user arm) or an equivalent isolated spec.
- [x] AC4 `npm run test:client`, `npm run typecheck`, `npm run lint` exit 0; README and docs/user/settings-and-diagnostics.md state that Users & Roles is multi-user/Owner-only (single-user escape hatch has 16 tabs); no production restart.

## DoD

A single-user install (SHARED_INSTANCE unset or 0) no longer exposes an empty Users & Roles tab, while a shared-instance Owner still manages accounts there. The visibility policy stays one registry-derived table, not a second hand-maintained list.

## Touches

- tasks/gap-shared-instance-single-user-users-tab.md
- src/shared/settingsTabRegistry.ts
- src/shared/tests/settingsTabs.test.ts
- src/modules/settings/tests/settingsSidebarOrder.test.tsx
- src/modules/settings/tests/shared-instance-reader-ui.test.tsx
- src/modules/command-palette/tests/settingsTabCommands.test.tsx
- e2e/shared-instance-multi-browser.spec.ts
- README.md
- docs/user/settings-and-diagnostics.md

## Evidence

Implementation (commit da1d6c1de on `task/gap-shared-instance-single-user-users-tab`): `SettingsMainTabMeta` gains an optional `requiresSharedInstance` flag; the `sharedInstanceUsers` registry entry sets it, and the single-user branch of `visibleSettingsTabs` filters those entries out. The shared-instance branch is untouched, so Owner/Writer/Reader counts cannot move. Sidebar, command palette (also derived from `visibleSettingsTabs`) and the deep-link clamp read the same one table.

- AC1: `npx vitest run src/shared/tests/settingsTabs.test.ts` → 9/9 pass. The visibility test now pins 16 / 11 / 17 / 6, asserts single-user excludes `sharedInstanceUsers` while Owner includes it, and a dedicated test pins `requiresSharedInstance === true` on exactly `['sharedInstanceUsers']`.
- AC2: `npx vitest run src/modules/settings/tests/settingsSidebarOrder.test.tsx src/modules/settings/tests/shared-instance-reader-ui.test.tsx` → 4/4 and 7/7 pass; Sidebar single-user renders 16 `[data-settings-tab]` entries and its container has no `[data-settings-tab="sharedInstanceUsers"]`; Owner renders 17 with the tab present.
- AC3: `npx playwright test e2e/shared-instance-multi-browser.spec.ts --grep "single-user settings"` → 1 passed, reading `tabs` = 16 ids (no `sharedInstanceUsers`), `readerNotice=0`, `roleLayout=0`, `forbiddenNotice=0`, buildSha da1d6c1de. The same spec's shared-instance Owner readings show 17 tabs including `sharedInstanceUsers` and `GET /api/shared-instance/accounts → 200`. NOTE (baseline A/B): the three-browser spec then reds at line 725 (`writer GET /api/browser-use/settings` 200 ≠ 403) — a server REST-inventory assertion this task does not touch; the identical failure reproduces on a pristine develop baseline worktree (2f0c07dff), so it is pre-existing develop red, not task-introduced.
- AC4: `npm run test:client` → 506 files / 4593 passed, 1 skipped, exit 0; `npm run typecheck` → exit 0; `npm run lint` → exit 0 (726 pre-existing warnings, 0 errors); `node scripts/docs-check.mjs --scope facts` → ok. README and docs/user/settings-and-diagnostics.md now name Users & Roles as multi-user/Owner-only and state the single-user dialog has 16 sections. No production service was restarted.

ADR-007 dark-axis record (structural readings taken on this tree):

- L_D architecture-lineBudget: total=312785 pinned=312785 newFileLimit=260 (unchanged; src/shared/settingsTabRegistry.ts is 123 lines, under the 260-line new-file ceiling)
- L_G server-import-cycle-budget: cycles=0 files=1053 staticEdges=4291 (unchanged; the change adds no server import edge)
