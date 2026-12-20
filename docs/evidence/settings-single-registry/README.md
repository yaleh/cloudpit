# Settings single-tab registry — evidence

Task: `gap-settings-single-tab-registry`
Implementation commit: `e67c07c9d2b246ae8499ddb22ab9d481aec42e3a`

The change replaces four independently maintained settings-tab lists (the stale
10-entry `SETTINGS_MAIN_TABS`, the sidebar's `NAV_ITEMS` + `OWNER_NAV_ITEM`, the
controller's 13-entry `KNOWN_MAIN_TABS` and the Reader's `READER_SETTINGS_TABS`)
with ONE 17-entry registry in the leaf module `src/shared/settingsTabRegistry.ts`
(extracted from `src/shared/constants.ts` in this round so the census file stays
under the 800-line fence; the module imports only lucide icons and the
`@/shared/types` type). The sidebar, the command
palette, the deep-link whitelist (`normalizeMainTab`) and the Reader's allowed set
now derive from it through `visibleSettingsTabs` / `isSettingsMainTab` /
`readerAllowed`. The visible order and every tab id are unchanged.

## Isolation

The readings below were taken in a **fresh shared-instance stack**, never the live
`:3001`/`:3002` instance:

- own throwaway SQLite `auth.db`, provisioned through the shipped
  `scripts/shared-instance/provision-accounts.mjs` (owner / writer / reader),
- own `HOME`, `CLOUDPIT_HOME`, XDG roots and `TMPDIR` under a temporary data dir,
- three roles signed in through the real shared-instance login form,
- the worktree's own `server/index.ts` (`SHARED_INSTANCE=1`) on a kernel-assigned
  private port, plus one Vite client for the worktree on another private port.

`readings.json` records the two private ports and `livePortsUsed: false`.

## DoD readings

| role | sidebar `[data-settings-tab]` | palette `[data-settings-command]` | clicked tab became active |
| --- | --- | --- | --- |
| Owner | 17 | 17 | 17/17 |
| Writer | 16 | 16 | 16/16 |
| Reader | 4 | 4 | 4/4 |

- Sidebar and palette sets are identical per role (same registry derivation).
- Clicking every command left the selected `data-settings-tab` equal to the id
  that was clicked. The four deep links the old whitelist dropped
  (`account`, `voice`, `diagnostics`, `sharedInstanceUsers`) all landed on
  themselves, not on Agents.
- Reader notice: `Read-only access: only appearance, device, Account and about
  settings are available.` (contains **Account**).
- Owner sidebar order equals the filed order (17 ids, byte-for-byte):
  `agents, appearance, thisDevice, account, git, api, remoteAccess, voice, tasks,
  inference, cockpit, browser, plugins, notifications, about, diagnostics,
  sharedInstanceUsers`.
- `document.body.innerText` never contained a raw `mainTabs.*` key in any role.

Raw readings: [`readings.json`](readings.json).

## Screenshots

- [`owner-sidebar-palette.png`](owner-sidebar-palette.png) — Owner, command
  palette filtered to `Settings`: the settings command group is the same registry
  (labels Agents / Appearance / This device / Account / Git / API & Tokens …).
- [`reader-notice.png`](reader-notice.png) — Reader Settings: header notice names
  Account; the sidebar offers exactly the 4 reader-allowed tabs.

## Commands and raw outputs

### Capture (isolated browser stack)

```
node <scratch>/run.mjs
{"ok": true, "failures": [], "readings": {"owner": {"sidebar": 17, "palette": 17},
 "writer": {"sidebar": 16, "palette": 16}, "reader": {"sidebar": 4, "palette": 4,
 "notice": "Read-only access: only appearance, device, Account and about settings are available."}}}
```

### Acceptance tests

```
npx vitest run src/shared/tests/settingsTabs.test.ts \
  src/shared/tests/settingsTabConsumers.test.ts \
  src/modules/settings/tests/settingsControllerTabs.test.ts \
  src/modules/command-palette/tests/settingsTabCommands.test.tsx \
  src/modules/settings/tests/shared-instance-reader-ui.test.tsx
Test Files  5 passed (5)
Tests  21 passed (21)
```

```
npx vitest run src/modules/settings/tests
Test Files  34 passed (34)
Tests  167 passed (167)
```

### Typecheck / lint

```
npm run typecheck   # tsc client + server + scripts
exit 0

npx oxlint src/shared/settingsTabRegistry.ts src/shared/constants.ts src/modules/settings/SettingsSidebar.tsx \
  src/modules/settings/Settings.tsx src/modules/settings/hooks/useSettingsController.ts \
  src/shared/context/SharedInstanceAccessContext.tsx src/modules/command-palette/CommandPalette.tsx \
  src/shared/tests src/modules/settings/tests src/modules/command-palette/tests
exit 0   # warnings only (pre-existing import order / fast-refresh / set-state-in-effect)
```

### docs:check readme — positive control

```
npm run docs:check -- --scope readme --json
exit 0
{ "problems": [], "sections": 13, "providers": 7, "settings": 17,
  "surfaces": 8, "images": 3, "links": 53 }
```

### docs:check readme — negative control

Removed one registry entry (`diagnostics`) from `src/shared/settingsTabRegistry.ts`, then
restored it byte-for-byte from a backup:

```
npm run docs:check -- --scope readme --json
exit 1
{ "problems": [
    "README.md: says 17 settings sections, code declares 16",
    "README: settings tab \"Diagnostics\" (id diagnostics) is no longer in the code; ..."
  ], "settings": 16 }

npm run docs:check -- --scope readme --json   # after restore
exit 0
{ "problems": [], "settings": 17 }
```

## Census / ratchet follow-up (2026-12-20)

`src/shared/constants.ts` measured 837 lines after the first implementation
commit, above the 800-line fence, and the grandfathered line-budget total rose to
313072 against its 313001 pin. This round moves the whole settings-navigation block
verbatim into the leaf `src/shared/settingsTabRegistry.ts`:

```
node --import tsx /tmp/measure-ratchet.mts      # the ratchet's own scanners
   15 416 -> 431 src/modules/command-palette/CommandPalette.tsx
    5 371 -> 376 src/modules/settings/hooks/useSettingsController.ts
  -41 786 -> 745 src/shared/constants.ts
TOTAL measured 312980 pin 313001 delta -21   # before the census edit

npx tsx --tsconfig server/tsconfig.json --test \
  server/shared/tests/architecture-ratchet.test.ts \
  server/shared/tests/architecture-ratchet-pin-freshness.test.ts
tests 14 / pass 14 / fail 0
```

`architecture-ratchet.baseline.json` records the move in AC-394's RECORDED CHANGE
format: `src/shared/constants.ts` 786 → 745, `CommandPalette.tsx` 416 → 431 and
`useSettingsController.ts` 371 → 376 (the consumers' derived-list wiring), with
`lineBudget.totalLines` 313001 → 312980 — the only-shrinks rule still binds and no
threshold is raised. The same census values are read by
`provider-session-ownership-architecture.test.ts`, which now passes.

The registry's 17 entries, their order and every id are byte-identical to the
implementation commit's; the UI readings above were captured on `e67c07c9d` and
the extraction changes no rendered value (the acceptance tests re-read the same
registry through the new module).

## Reproduce

The capture script is a scratch runner outside the repository (it writes only the
three files in this directory). It uses the worktree's own toolchain:
`node_modules/tsx` for `server/index.ts`, `node_modules/vite` for the client,
`node_modules/playwright` Chromium for the three real browser contexts, and
`better-sqlite3` only to seed one project/session row. The worktree is not pinned
in the committed artifacts; all paths above are repository-relative.
