---
id: gap-shared-instance-single-user-users-tab
title: "Settings: single-user mode must not show the shared-instance Users &amp;
  Roles tab"
status: todo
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

- [ ] AC1 `visibleSettingsTabs({mode:'single-user', role:null})` returns 16 ids and does NOT contain `sharedInstanceUsers`; shared Owner still returns 17 and contains it; Writer 11 / Reader 6 unchanged. Runnable in src/shared/tests/settingsTabs.test.ts.
- [ ] AC2 SettingsSidebar renders 16 entries for a single-user access reading and 17 for a shared Owner; `[data-settings-tab="sharedInstanceUsers"]` is absent in single-user and present for Owner. Runnable in src/modules/settings/tests/settingsSidebarOrder.test.tsx.
- [ ] AC3 In a real browser / isolated single-user server, opening Settings shows 16 tabs and never renders `[data-testid="shared-instance-users-forbidden"]`; a shared-instance Owner still opens Users & Roles and the account list loads. Extend e2e/shared-instance-multi-browser.spec.ts (the single-user arm) or an equivalent isolated spec.
- [ ] AC4 `npm run test:client`, `npm run typecheck`, `npm run lint` exit 0; README and docs/user/settings-and-diagnostics.md state that Users & Roles is multi-user/Owner-only (single-user escape hatch has 16 tabs); no production restart.

## DoD

A single-user install (SHARED_INSTANCE unset or 0) no longer exposes an empty Users & Roles tab, while a shared-instance Owner still manages accounts there. The visibility policy stays one registry-derived table, not a second hand-maintained list.

## Touches

- tasks/gap-shared-instance-single-user-users-tab.md
- src/shared/settingsTabRegistry.ts
- src/shared/tests/settingsTabs.test.ts
- src/modules/settings/tests/settingsSidebarOrder.test.tsx
- src/modules/settings/tests/shared-instance-reader-ui.test.tsx
- e2e/shared-instance-multi-browser.spec.ts
- README.md
- docs/user/settings-and-diagnostics.md
