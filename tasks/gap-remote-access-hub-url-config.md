---
id: gap-remote-access-hub-url-config
title: "Remote Access: configurable Pitlane hub URL (dev/prod/self-hosted)"
status: ready
labels:
  - connector
  - m2
  - remote-access
  - config
parent: null
children: []
extra: {}
---
## Proposal

Cloudpit currently fixes the Pitlane control plane to `PITLANE_BASE_URL` at process start (default `https://hub.cloudpit.dev/api/connector`). The Settings → Remote Access tab only connects/disconnects; an operator who wants the dev hub, a self-hosted Pitlane, or a future custom deployment must edit a systemd drop-in and restart the server. This task makes the hub address a first-class, instance-level setting while keeping deployment-managed instances lockable.

Pitlane has confirmed the connector contract:

- The connector API is fixed at `<hub-origin>/api/connector` (`CONNECTOR_PREFIX`); self-hosting changes the origin, not the path.
- It is server-to-server: no browser CORS. Cloudpit's browser talks only to Cloudpit's `/api/remote-access/*`.
- `verificationUri` / `verificationUriComplete` are server-returned and must be displayed/opened verbatim; never concatenate them locally.
- `<hub-origin>/health` is the unauthenticated reachability endpoint. Do **not** use `POST /device/authorize` as a health check.
- Switching hubs requires `POST /instances/{id}/disconnect` (or dashboard revoke), clearing local credentials, then a fresh Device Flow. One instance has one hub; there is no comma list or multi-hub mode.

## Decisions (2026-12-18, user)

1. `PITLANE_BASE_URL` is an **operator lock**: when set it wins, source=`env`, and the UI is read-only. When unset, the saved instance setting wins over the production default.
2. Persist the setting in a dedicated instance-level file, not `server.settings.json` and not per-user preferences.
3. Support `hubUrl` in the headless `connector-config.json`; CLI precedence is `--hub` > config `hubUrl` > `PITLANE_BASE_URL` > default.
4. `PUT /api/remote-access/config` performs a server-side `GET <hub-origin>/health`; failure rejects the save with `502 HUB_UNREACHABLE`, unless the request explicitly sets `force: true`.

## Plan

1. **Shared URL model** — add `server/modules/cloud/hub-url.ts`:
   - `normalizePitlaneHubUrl(raw)` returns `{ hubOrigin, hubUrl }`.
   - Accept an origin (empty/`/` path) or a full URL whose pathname is exactly `/api/connector`; reject any other path instead of rewriting it.
   - Require `https:`; allow `http://127.0.0.1`, `http://localhost`, and `http://[::1]` for local Pitlane dev (e.g. `http://127.0.0.1:8788/api/connector`).
   - Reject userinfo, query, hash, whitespace, and overlong URLs.
   - Move/reuse the CLI's `resolveHubBaseUrl()` here; keep a CLI re-export for existing tests.
2. **Persistent setting** — add `server/modules/cloud/remote-access.settings.ts`:
   - Default path `~/.config/cloudpit/remote-access.settings.json`; test/deployment override `CLOUDPIT_REMOTE_ACCESS_SETTINGS_PATH`.
   - Shape `{ "hubUrl": string }` (canonical `/api/connector` base).
   - Read on construction; missing file = default; malformed URL/shape = default + a `problems[]` reading, never a boot failure.
   - Atomic write (reuse `server/shared/settings/settings-file.ts`); 0600; preserve no other state.
3. **Wiring/config resolution**:
   - `cloud-wiring.service.ts` exposes the effective source without changing the existing `createCloudWiring` contract.
   - Effective server precedence: `PITLANE_BASE_URL` (locked) > saved `hubUrl` > `DEFAULT_PITLANE_BASE_URL`.
   - CLI precedence: `--hub` > config `hubUrl` > `PITLANE_BASE_URL` > default.
4. **Service reconfiguration**:
   - `remote-access.service.ts` makes `wiring` replaceable and adds `config()` / `setHubUrl()`.
   - `setHubUrl()` is allowed only when phase is `disconnected`; it disconnects old hub state, clears the 0600 credential file, rebuilds the connector client with the new base, and leaves phase `disconnected`.
   - `revoked` state must expose a Disconnect action (or clear before Reconnect) so a hub switch is never blocked by stale credentials.
5. **HTTP API**:
   - `GET /api/remote-access/config` → `{ hubUrl, hubOrigin, source: 'env'|'setting'|'default', editable, defaultHubUrl, savedHubUrl }`.
   - `PUT /api/remote-access/config` body `{ hubUrl, force?: boolean }`:
     - `source=env` → 409 `HUB_URL_MANAGED_BY_ENV`.
     - non-`disconnected` → 409 `REMOTE_ACCESS_DISCONNECT_FIRST`.
     - normalize; probe `<hub-origin>/health` with a short timeout; 502 `HUB_UNREACHABLE` unless `force`.
     - persist atomically, call `setHubUrl()`, return the new config; no secrets.
   - Optional `POST /api/remote-access/config/test` for a UI Test button; it must only probe `/health`.
6. **Settings UI**:
   - Add “Pitlane Hub” field to `RemoteAccessSettingsTab`; accept origin or full `/api/connector` URL.
   - Show source badge (`Default`/`Environment`/`Saved`); env-locked is read-only with an explanation.
   - Disable Save while connected/pending/revoked; show “Disconnect first”.
   - `Test` and `Save` use the new config API through `authenticatedFetch`; Save success leaves status `disconnected` and Connect uses the new hub.
   - Use server-returned verification URLs verbatim; no browser calls to the hub/connector API.
   - Add all new strings to every `src/modules/i18n/locales/*/settings.json` bundle (i18n completeness tests).
7. **CLI/headless**:
   - Add optional `hubUrl` to `ConnectorConfig` / `CONFIG_FIELDS` / docs.
   - `--hub` still wins; `--hub` becomes optional when config `hubUrl`, `PITLANE_BASE_URL`, or the default supplies a value. Update existing missing-hub tests to the new precedence.
8. **Docs/migration**:
   - Document `remote-access.settings.json`, env lock, precedence, health probe, loopback exception, and the disconnect-before-switch rule in `docs/operations/remote-access-connector.md`.
   - Existing `PITLANE_BASE_URL` deployments keep working; the live dev drop-in therefore makes the UI read-only on dev until removed.
   - Do not add an arbitrary connector path, multi-hub list, browser CORS, or local URI construction.

## Acceptance Criteria

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/hub-url.test.ts` exits 0: origin → `/api/connector`; full `/api/connector` accepted; trailing slash normalized; loopback http accepted; arbitrary path, ftp, userinfo, query, hash rejected; CLI re-export matches.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-settings.test.ts` exits 0: missing file → default; malformed file → default + problem, no throw; env lock source=`env`; saved value source=`setting`; atomic write leaves 0600 valid JSON.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-config.test.ts` exits 0: GET reports env/setting/default and `editable`; PUT under env returns 409 `HUB_URL_MANAGED_BY_ENV`; PUT while connected/pending returns 409 `REMOTE_ACCESS_DISCONNECT_FIRST`; health probe failure returns 502 `HUB_UNREACHABLE` and `force:true` saves; success persists and `setHubUrl` is called; responses contain no secret.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-lifecycle.test.ts` exits 0: switching hub from disconnected clears old credentials and the next device flow uses the new base; a revoked instance can be disconnected/re-enrolled.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cli/tests/connector-cli.test.ts` exits 0: `--hub` > config `hubUrl` > `PITLANE_BASE_URL` > default; origin config normalized; arbitrary path rejected; `--hub` optional when a lower source exists.
- [x] `npx vitest run src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx` exits 0: field and source badge; env locked is read-only; Test/Save call the right API via `authenticatedFetch`; Save disabled when connected/pending/revoked; save returns disconnected; verification URLs are rendered verbatim; no token/secret in DOM/console.
- [x] `npm run typecheck && npm run build` exit 0.
- [x] `git grep -nE '(PITLANE_BASE_URL|hubUrl|tunnelToken|instanceSecret)=[A-Za-z0-9_-]{16,}' -- server src docs` has no secret-value hit; the settings file contains only a URL; no credential file content is logged.

## DoD

- [x] A real isolated Cloudpit server (no `PITLANE_BASE_URL`, temp `CLOUDPIT_REMOTE_ACCESS_SETTINGS_PATH`) exposes `GET /api/remote-access/config` with source=`default`, saves `https://dev.cloudpit.dev` through the authenticated API while disconnected, reports source=`setting`/editable=`true`, and its next `POST /connect` returns a server-returned verification URI on `dev.cloudpit.dev`; disconnecting and saving the default restores source=`default`. No server restart is needed for the switch.
- [x] With `PITLANE_BASE_URL` set, `GET /config` reports source=`env`/editable=`false`, `PUT` returns 409, and the UI renders read-only.
- [x] Health probing uses `<hub-origin>/health` only; a fake fetch test proves `POST /device/authorize` is never used as the probe, and the UI opens the exact `verificationUri` returned by the server.
- [x] Switching hubs clears the old 0600 credentials and does not leave cloudflared running; the old hub instance is disconnected/revoked, not reused.
- [x] The headless connector can read `hubUrl` from `connector-config.json`; `--hub` still overrides it.
- [x] The implementation records the Pitlane contract assumptions (fixed `/api/connector`, `/health`, server-returned URIs, no CORS) in docs; no arbitrary path or multi-hub behavior is introduced.

## Evidence

Final tree: branch `task/gap-remote-access-hub-url-config`, HEAD `59394bf45` (`feat` commit 435c743e8 + split commit 59394bf45, after merging develop in 001cab37f).

- AC1: `hub-url.test.ts` exit 0, pass 6 / fail 0. Readings: origin and full base canonicalize; `http://127.0.0.1:8788`, `http://localhost:8788`, `http://[::1]:8788` accepted; `/api/nope`, `ftp:`, userinfo, query, hash, whitespace, empty and 2048+ char values rejected; `resolveHubBaseUrl` (CLI barrel re-export) equals the shared model.
- AC2: `remote-access-settings.test.ts` exit 0, pass 10 / fail 0. Readings: missing file → `savedHubUrl=null`, `problems=[]`; bad JSON/shape/URL → default + one problem, no throw; env lock → `source=env`, `editable=false`; saved dev value → `source=setting`; saved-default → `source=default`; write is `mode 0600`, no temp file, only `{ "hubUrl": ... }`.
- AC3: `remote-access-config.test.ts` exit 0, pass 7 / fail 0. Readings: GET source default/env/setting with editable; PUT env → 409 `HUB_URL_MANAGED_BY_ENV` (no probe); PUT connected and pending → 409 `REMOTE_ACCESS_DISCONNECT_FIRST`; probe is `GET https://dev.cloudpit.dev/health`; 503 probe → 502 `HUB_UNREACHABLE`, `force:true` → 200 and saves; success writes the settings file and the rebuilt wiring base is the new hub; responses carry no tunnel token/instance secret.
- AC4: `remote-access-lifecycle.test.ts` exit 0, pass 6 / fail 0. Readings: old-hub instance disconnected (`#instance-old-hub`), stale 0600 credential cleared, connector rebuilt on the new base, next device flow records the new base; revoked instance disconnects and re-enrolls.
- AC5: `connector-cli.test.ts` exit 0, pass 7 / fail 0. Readings: env → `https://from-env.example/api/connector`; config → `https://from-config.example/api/connector`; `--hub` → `https://from-flag.example/api/connector`; no lower source → production default; invalid config path rejected before any flow.
- AC6: `npx vitest run src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx` exit 0, 11 tests passed. Readings: env lock input `readOnly` + no Save; Save disabled for connected/pending/revoked with “Disconnect first”; PUT body `{hubUrl: "https://dev.cloudpit.dev"}` via `authenticatedFetch`, response leaves `data-remote-status=disconnected` and the field shows the canonical saved value; Connect then calls `/api/remote-access/connect`; verification URIs are exact server strings; no secret in DOM/console.
- AC7: `npm run typecheck` and `npm run build` both exit 0 after the final split (client + server build, `dist-server` promoted).
- AC8: secret-value grep has no hit; the persisted file is exactly `{ "hubUrl": "https://dev.cloudpit.dev/api/connector" }`.
- DoD-1/2/4 (real isolated server, two boots with fresh temp `HOME`, `DATABASE_PATH`, `CLOUDPIT_REMOTE_ACCESS_SETTINGS_PATH`, random `SERVER_PORT`; rerun after the final split): default boot GET `/config` → `{source:"default",editable:true,hubUrl:"https://hub.cloudpit.dev/api/connector",savedHubUrl:null}`; `PUT {hubUrl:"https://dev.cloudpit.dev"}` → 200 `source=setting`; a seeded `0600` stale credential at `<data>/cloud-connector/credentials.json` was `cleared` by the switch; `POST /connect` → 200 `verificationUri="https://dev.cloudpit.dev/activate"`, `verificationUriComplete="https://dev.cloudpit.dev/activate?user_code=ARRW-BMFU"` (server-returned); `POST /disconnect` → 200 disconnected; `PUT` the default → 200 `source=default`, `savedHubUrl=null`, same process (no restart). Locked boot (`PITLANE_BASE_URL=https://dev.cloudpit.dev/api/connector`): GET → `{source:"env",editable:false}`, `PUT` → 409 `HUB_URL_MANAGED_BY_ENV`. Note: `hub.cloudpit.dev` does not resolve from this host, so the unforced default save correctly answered `502 HUB_UNREACHABLE`; the restore evidence used `force:true`.
- DoD-3: the fake-fetch criterion records only `GET <hub-origin>/health` calls and asserts no `/device/authorize`; the UI criterion asserts the exact `verificationUri`.
- DoD-5: CLI criterion reads `hubUrl` from the config file and `--hub` overrides it.
- DoD-6: `docs/operations/remote-access-connector.md` now documents the settings file, env lock, both precedence ladders, `/health` probe, loopback exception, disconnect-before-switch, revoke/re-enroll, and the Pitlane contract assumptions.
- Pre-merge gates: anti-drift Touches check exit 0 (23 declared globs; 25 actual files after the split). `registry-bare-filename-scan --check` exit 1 with `known-sample supervisor-bus-identity.sh not found` — the scanner's own delta canary on this non-quay tree (the sample/carrier never existed here and the same reading reproduces on develop); fan-in records it not-applicable; no carrier was added. No scoped command is declared (`no-scoped-command-declared`; verify-run/rerun = not-evaluated).
- Cross-cutting ratchets rerun on the final tree: `server-import-cycle-budget.test.ts` exit 0 (`sccs=[]`, files=972, staticEdges=3982); `cloudpit-goal-exit-gate.test.ts` exit 0; `architecture-ratchet.test.ts` exit 0 — the split also clears the pre-existing `RemoteAccessSettingsTab.tsx 268 > 260` violation that existed on develop; `quay-test-script.test.ts` 20/20 (the three new test files have measured rows in `scripts/suite-duration-baseline.tsv`).

## Cross-repo

- Pitlane: connector base fixed at `<origin>/api/connector`; `/health` is the reachability endpoint; device flow URIs are server-returned; `Connector-API-Version: 1` is mandatory; browser CORS is unsupported; switching hubs requires instance disconnect/revoke + local credential clear.
- Cloudpit: this task owns the configurable hub address only. It does not deploy Pitlane, change the connector contract, or migrate existing enrollments.

## Touches

- tasks/gap-remote-access-hub-url-config.md
- server/modules/cloud/hub-url.ts (new)
- server/modules/cloud/remote-access.settings.ts (new)
- server/modules/cloud/remote-access.hub.ts (new)
- server/modules/cloud/tests/hub-url.test.ts (new)
- server/modules/cloud/tests/remote-access-settings.test.ts (new)
- server/modules/cloud/tests/remote-access-config.test.ts (new)
- server/modules/cloud/cloud-wiring.service.ts
- server/modules/cloud/remote-access.service.ts
- server/modules/cloud/remote-access.routes.ts
- server/modules/cloud/remote-access.types.ts
- server/modules/cloud/index.ts
- server/modules/cloud/tests/remote-access-lifecycle.test.ts
- server/http-routes-wiring.ts
- server/modules/cli/connector.config.ts
- server/modules/cli/connector.command.ts
- server/modules/cli/index.ts
- server/modules/cli/tests/connector-cli.test.ts
- src/modules/settings/tabs/RemoteAccessSettingsTab.tsx
- src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx
- src/modules/settings/tabs/RemoteAccessHubField.tsx (new)
- src/modules/settings/tabs/RemoteAccessSessionPanels.tsx (new)
- src/modules/settings/tabs/remoteAccessApi.ts (new)
- src/modules/i18n/locales/en/settings.json
- src/modules/i18n/locales/zh-CN/settings.json
- docs/operations/remote-access-connector.md
- scripts/suite-duration-baseline.tsv

## ADR-007 dark-axis record

- L_G cycles=0 files=972 staticEdges=3982 dynamicEdges=8 sccs=[] (server-import-cycle-budget.test.ts exit 0; directory manifest 136/136, no new directory)

## Notes

- Current live dev uses `~/.config/systemd/user/cloudpit-server.service.d/70-pitlane-dev.conf` (`PITLANE_BASE_URL=https://dev.cloudpit.dev/api/connector`). Under the env-lock decision, the Settings hub field will be read-only on that deployment until the drop-in is removed.
- The existing Remote Access UI 401 fix (`authenticatedFetch`) is a prerequisite; it is already committed at `39a352e73`.
- The `c1de` instance remains revoked in the hub; this task does not restore it.
- The production hub origin (`hub.cloudpit.dev`) does not resolve from the dev host used for the DoD run; the default-restore save was therefore exercised with `force:true` after the unforced probe correctly returned `502 HUB_UNREACHABLE`.
- Every touched non-test file stays under the 260-line new-file ceiling; the hub controller and the tab's transport/views are split into `remote-access.hub.ts`, `remoteAccessApi.ts`, `RemoteAccessHubField.tsx` and `RemoteAccessSessionPanels.tsx`.
