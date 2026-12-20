---
id: gap-shared-instance-settings-role-visibility
title: "Shared-instance settings role visibility: personal tabs for every role,
  provider tabs for Writer/Owner, instance tabs for Owner, and no requests from
  hidden surfaces"
status: ready
labels:
  - gap
  - shared-instance
  - auth
  - multi-user
  - ui
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-oauth-consent-and-app-surfaces-inventory
---
## Proposal

In shared-instance mode the settings sidebar/registry currently distinguishes only Reader (`readerAllowed`) and `ownerOnly` (Users & Roles). Consequences:
- Reader has no Notifications or API & Tokens tab even though those are personal state (the sibling settings REST task classifies them self-service for every role);
- Writer sees Owner-only instance tabs (Remote Access, Diagnostics, Plugins, Cockpit defaults) and the API tab has no OAuth-clients role split;
- hidden surfaces still fire requests, producing 403s.

This task owns the UI role-visibility matrix only; the REST classification/200s are the sibling tasks. Extend the one registry (`src/shared/settingsTabRegistry.ts`) with role-aware metadata and derive the sidebar from it. Single-user mode (no access provider) stays byte-identical: all tabs, no role notice.

MATRIX (shared-instance):
- all roles: appearance, thisDevice, notifications, api (personal sections: connected apps, access tokens, OAuth tokens, credentials, push; the "OAuth clients (advanced)" section inside api is Owner-only), account, about.
- Writer+Owner: agents, inference, voice, git, tasks.
- Owner: cockpit, browser, remoteAccess, plugins, diagnostics, sharedInstanceUsers, plus the OAuth clients section in api.
- A visible tab must not fire requests to a surface the role is not authorized for. Hidden surfaces must not be requested (for example a non-Owner API tab must not call `/api/settings/oauth-clients`; a Reader must not call provider/instance settings).
- The Reader notice copy must describe the new personal set; add/update the key in all 12 `src/modules/i18n/locales/*/settings.json` locales with no untranslated literals.
This task defines the policy the sibling settings REST task implements; its browser DoD checks visibility and the absence of requests, not that every visible instance API already returns 200.

## AC

- [ ] AC1 `settingsTabRegistry` exposes one role-aware visibility policy (no second hand-maintained list); `visibleSettingsTabs` returns the matrix for reader/writer/owner; single-user mode (no `SharedInstanceAccessProvider` / mode `single-user`) returns the unchanged full registry list.
- [ ] AC2 `Settings`/`SettingsSidebar` render the matrix: Reader sees appearance, thisDevice, notifications, api, account, about; Writer sees those plus agents, inference, voice, git, tasks; Owner sees all plus cockpit, browser, remoteAccess, plugins, diagnostics, sharedInstanceUsers. The OAuth clients section renders only for Owner inside the API tab.
- [ ] AC3 hidden surfaces make no request: in a real browser, Writer/Reader opening Settings produce zero requests to `/api/settings/oauth-clients`, `/api/remote-access/*`, `/api/diagnostics/*`, `/api/browser-use/settings|runtime`, `/api/plugins` management, `/api/settings/cockpit/session-start`; the Owner does request the Owner surfaces. Record the network URLs per role.
- [ ] AC4 single-user mode unchanged: existing settings sidebar/order/deep-link tests and a browser reading show the full tab list and no role notice.
- [ ] AC5 component tests cover the matrix and no-fetch behavior; `shared-instance-reader-ui`, `settingsSidebarOrder` and `settingsControllerTabs` tests are updated; all 12 settings locales carry the revised reader notice; the i18n completeness test is green.
- [ ] AC6 `npm run test:client`, typecheck and lint exit 0. Evidence from an isolated shared instance with Owner/Writer/Reader browser contexts; no production restart.

## DoD

In shared-instance mode each role sees exactly its settings surfaces, hidden surfaces are absent and make no requests, and the Owner retains every admin surface; single-user installs are byte-identical to today. The policy is one registry-derived table, not a second sidebar list.

## Touches

- tasks/gap-shared-instance-settings-role-visibility.md
- src/shared/settingsTabRegistry.ts
- src/shared/context/SharedInstanceAccessContext.tsx
- src/modules/settings/SettingsSidebar.tsx
- src/modules/settings/Settings.tsx
- src/modules/settings/tabs/api-settings/CredentialsSettingsTab.tsx
- src/modules/settings/hooks/useOAuthSettings.ts
- src/modules/settings/tests/shared-instance-reader-ui.test.tsx
- src/modules/settings/tests/settingsSidebarOrder.test.tsx
- src/modules/settings/tests/settingsControllerTabs.test.ts
- src/modules/i18n/locales/*/settings.json
- e2e/shared-instance-multi-browser.spec.ts
