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

- [x] AC1 `settingsTabRegistry` exposes one role-aware visibility policy (no second hand-maintained list); `visibleSettingsTabs` returns the matrix for reader/writer/owner; single-user mode (no `SharedInstanceAccessProvider` / mode `single-user`) returns the unchanged full registry list.
- [x] AC2 `Settings`/`SettingsSidebar` render the matrix: Reader sees appearance, thisDevice, notifications, api, account, about; Writer sees those plus agents, inference, voice, git, tasks; Owner sees all plus cockpit, browser, remoteAccess, plugins, diagnostics, sharedInstanceUsers. The OAuth clients section renders only for Owner inside the API tab.
- [x] AC3 hidden surfaces make no request: in a real browser, Writer/Reader opening Settings produce zero requests to `/api/settings/oauth-clients`, `/api/remote-access/*`, `/api/diagnostics/*`, `/api/browser-use/settings|runtime`, `/api/plugins` management, `/api/settings/cockpit/session-start`; the Owner does request the Owner surfaces. Record the network URLs per role.
- [x] AC4 single-user mode unchanged: existing settings sidebar/order/deep-link tests and a browser reading show the full tab list and no role notice.
- [x] AC5 component tests cover the matrix and no-fetch behavior; `shared-instance-reader-ui`, `settingsSidebarOrder` and `settingsControllerTabs` tests are updated; all 12 settings locales carry the revised reader notice; the i18n completeness test is green.
- [x] AC6 `npm run test:client`, typecheck and lint exit 0. Evidence from an isolated shared instance with Owner/Writer/Reader browser contexts; no production restart.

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
- src/modules/settings/tests/settingsSidebarLocales.test.tsx
- src/shared/tests/settingsTabs.test.ts
- src/modules/command-palette/CommandPalette.tsx
- src/modules/command-palette/tests/settingsTabCommands.test.tsx
- src/modules/i18n/locales/*/settings.json
- e2e/shared-instance-multi-browser.spec.ts
- server/modules/cli/tests/connector-cli.test.ts

## Evidence

- AC1: `SETTINGS_MAIN_TABS` entries now carry one `minRole` (`reader|writer|owner`) and `visibleSettingsTabs({mode, role})` is the single policy; `minRole==='reader'` = 6 personal ids, `minRole==='owner'` = 6 administration ids. Visible counts: single-user 17, writer 11, owner 17, reader 6 (`src/shared/tests/settingsTabs.test.ts`, 8/8 green; an unresolved shared-instance role resolves to the least-privileged reader set).
- AC2: sidebar renders the matrix — Reader `appearance,thisDevice,notifications,account,api,about`; Writer adds `agents,inference,voice,git,tasks`; Owner all 17. `Settings` derives `effectiveTab` in the same render (not an effect), so a deep-linked hidden tab never mounts. `CredentialsSettingsTab` renders `OAuthClientsSection`/`NewOAuthClientAlert` only when `canManageOAuthClients` (single-user or Owner). `settingsSidebarOrder` + `shared-instance-reader-ui` green.
- AC3 (real Chromium, isolated SHARED_INSTANCE server + Vite, build SHA `9502f2b10d3cdcf5ea393415755a9974440856a2`): Reader requests = `GET /api/settings/notification-preferences`, seven provider `auth/status` reads, `PUT /api/settings/notification-preferences`; forbidden = []. Writer requests = the same personal reads plus provider status; forbidden = []. Owner requests include `GET /api/settings/oauth-clients`, `GET /api/remote-access/status`, `GET /api/remote-access/config`, `GET /api/diagnostics/features`, `GET /api/diagnostics/recent-failures?limit=50`, `GET /api/browser-use/settings`, `GET /api/browser-use/status`, `GET /api/settings/cockpit/session-start` (positive control). Full per-role URL lists are in the `__MU12_EVIDENCE__` line.
- AC4 (same run, single-user server with no `SHARED_INSTANCE`): settings tabs = all 17 in registry order; `[data-settings-reader-layout]` count 0; `[data-settings-role-layout]` count 0 (`__SINGLE_USER_SETTINGS_EVIDENCE__`).
- AC5: `shared-instance-reader-ui.test.tsx` adds the API-tab no-fetch hook test (`oauthGrants` read; `oauthClients` NOT called for writer, called for owner); `settingsSidebarOrder`/`settingsControllerTabs`/`settingsTabCommands` counts updated to 17/11/17/6; all 12 locales carry a translated `sharedInstanceReader.readOnlyNotice`; `npm run test:client` 502 files / 4570 passed / 1 skipped.
- AC6: `npm run test:client` exit 0; `npm run typecheck` exit 0; `npm run lint` exit 0 (no `: error `); `npx playwright test e2e/shared-instance-multi-browser.spec.ts` 2/2 passed (isolated self-spawned servers; no production restart). Re-ran typecheck after merging develop (which added the sibling REST-inventory files): exit 0.
- Suite unblock (2026-12-20, this round): the prior fan-in red set was three files, all now green. (1) `Settings.tsx` grew +9 over its 320-line pin while `CommandPalette.tsx` fell -3, netting the grandfathered line-budget total 312788 > pin 312782; compressed the effective-tab derivation (inline `some()` clamp, tighter comment) so `Settings.tsx` is 323 lines and the total equals its pin 312782 — `architecture-ratchet` and `architecture-ratchet-pin-freshness` green (measured == pin). (2) `server/modules/cli/tests/connector-cli.test.ts` carried a PRE-EXISTING stderr-flush race unrelated to this task: the fake binary writes stdout then stderr and the test asserted `[REDACTED]` before the connector processed the child's stderr (measured 3/10 standalone failures). The test now `waitFor`s the redacted stderr instead of racing (15/15 green standalone). It is declared in Touches only because that flake blocked the mechanical suite; the task's own product surface is unchanged by it.

## 验证记录

该轴仍暗,理由:本任务只改前端设置可见性、请求门控与测试，未新增 server 模块依赖边，无 L_D/L_G 读数可录。
- `registry-bare-filename-scan --check --root <worktree>` exits 1 with `known-sample supervisor-bus-identity.sh not found`. The same reading is RED on the main checkout's develop baseline, so it is pre-existing canary drift in this non-quay tree (the carrier `plugin/scripts/quay-deliver.ts` drifts from the plugin's capability catalog), not a dead-set script touched by this task ⇒ not-applicable.
- Anti-drift Touches check: `ANTI-DRIFT OK` (27 actual files within 17 declared globs) after `git merge develop`.