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

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/hub-url.test.ts` exits 0: origin → `/api/connector`; full `/api/connector` accepted; trailing slash normalized; loopback http accepted; arbitrary path, ftp, userinfo, query, hash rejected; CLI re-export matches.
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-settings.test.ts` exits 0: missing file → default; malformed file → default + problem, no throw; env lock source=`env`; saved value source=`setting`; atomic write leaves 0600 valid JSON.
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-config.test.ts` exits 0: GET reports env/setting/default and `editable`; PUT under env returns 409 `HUB_URL_MANAGED_BY_ENV`; PUT while connected/pending returns 409 `REMOTE_ACCESS_DISCONNECT_FIRST`; health probe failure returns 502 `HUB_UNREACHABLE` and `force:true` saves; success persists and `setHubUrl` is called; responses contain no secret.
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-lifecycle.test.ts` exits 0: switching hub from disconnected clears old credentials and the next device flow uses the new base; a revoked instance can be disconnected/re-enrolled.
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cli/tests/connector-cli.test.ts` exits 0: `--hub` > config `hubUrl` > `PITLANE_BASE_URL` > default; origin config normalized; arbitrary path rejected; `--hub` optional when a lower source exists.
- [ ] `npx vitest run src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx` exits 0: field and source badge; env locked is read-only; Test/Save call the right API via `authenticatedFetch`; Save disabled when connected/pending/revoked; save returns disconnected; verification URLs are rendered verbatim; no token/secret in DOM/console.
- [ ] `npm run typecheck && npm run build` exit 0.
- [ ] `git grep -nE '(PITLANE_BASE_URL|hubUrl|tunnelToken|instanceSecret)=[A-Za-z0-9_-]{16,}' -- server src docs` has no secret-value hit; the settings file contains only a URL; no credential file content is logged.

## DoD

- [ ] A real isolated Cloudpit server (no `PITLANE_BASE_URL`, temp `CLOUDPIT_REMOTE_ACCESS_SETTINGS_PATH`) exposes `GET /api/remote-access/config` with source=`default`, saves `https://dev.cloudpit.dev` through the authenticated API while disconnected, reports source=`setting`/editable=`true`, and its next `POST /connect` returns a server-returned verification URI on `dev.cloudpit.dev`; disconnecting and saving the default restores source=`default`. No server restart is needed for the switch.
- [ ] With `PITLANE_BASE_URL` set, `GET /config` reports source=`env`/editable=`false`, `PUT` returns 409, and the UI renders read-only.
- [ ] Health probing uses `<hub-origin>/health` only; a fake fetch test proves `POST /device/authorize` is never used as the probe, and the UI opens the exact `verificationUri` returned by the server.
- [ ] Switching hubs clears the old 0600 credentials and does not leave cloudflared running; the old hub instance is disconnected/revoked, not reused.
- [ ] The headless connector can read `hubUrl` from `connector-config.json`; `--hub` still overrides it.
- [ ] The implementation records the Pitlane contract assumptions (fixed `/api/connector`, `/health`, server-returned URIs, no CORS) in docs; no arbitrary path or multi-hub behavior is introduced.

## Cross-repo

- Pitlane: connector base fixed at `<origin>/api/connector`; `/health` is the reachability endpoint; device flow URIs are server-returned; `Connector-API-Version: 1` is mandatory; browser CORS is unsupported; switching hubs requires instance disconnect/revoke + local credential clear.
- Cloudpit: this task owns the configurable hub address only. It does not deploy Pitlane, change the connector contract, or migrate existing enrollments.

## Touches

- tasks/gap-remote-access-hub-url-config.md
- server/modules/cloud/hub-url.ts (new)
- server/modules/cloud/remote-access.settings.ts (new)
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
- server/modules/cli/tests/connector-cli.test.ts
- src/modules/settings/tabs/RemoteAccessSettingsTab.tsx
- src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx
- src/modules/i18n/locales/en/settings.json
- src/modules/i18n/locales/zh-CN/settings.json
- docs/operations/remote-access-connector.md

## Notes

- Current live dev uses `~/.config/systemd/user/cloudpit-server.service.d/70-pitlane-dev.conf` (`PITLANE_BASE_URL=https://dev.cloudpit.dev/api/connector`). Under the env-lock decision, the Settings hub field will be read-only on that deployment until the drop-in is removed.
- The existing Remote Access UI 401 fix (`authenticatedFetch`) is a prerequisite; it is already committed at `39a352e73`.
- The `c1de` instance remains revoked in the hub; this task does not restore it.
