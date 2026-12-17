# Remote access connector: server surface and start entries

Status: shipped with the M2 server surface (`server/modules/cloud/remote-access.*`)
and the released connector CLI (`cloudpit connector`).
Audience: operators who want to reach this Cloudpit instance through Cloudpit Hub,
headless harnesses (Pitlane), and contributors wiring the connector.

## Start entries

There are two supported start entries over the same `server/modules/cloud/` services:

- **Foreground CLI / released connector command** for headless deployments and the
  Pitlane harness:

  ```bash
  cloudpit connector --config <path> --hub <origin>
  # released shim used by the harness:
  node ~/.local/share/cloudpit/connector/connector.mjs --config <path> --hub <origin>
  ```

  `--hub` accepts an origin (`https://dev.cloudpit.dev`, `https://hub.cloudpit.dev`)
  or a full connector base URL (`https://dev.cloudpit.dev/api/connector`); a bare
  origin is completed with `/api/connector`. Install the shim from the release tree
  with the application root recorded beside it:

  ```bash
  install -Dm755 scripts/connector.mjs ~/.local/share/cloudpit/connector/connector.mjs
  printf '%s\n' "$PWD" > ~/.local/share/cloudpit/connector/app-root
  ```

  (or set `CLOUDPIT_APP_ROOT=<cloudpit-app-root>`). The shim runs
  `dist-server/server/modules/cli/cli.js` when built, otherwise `server/modules/cli/cli.ts`
  through `tsx`, forwarding stdio and SIGTERM/SIGINT.

  The config file is JSON:

  ```json
  {
    "instanceName": "workstation",
    "machineId": "machine-1",
    "hubUrl": "https://dev.cloudpit.dev",
    "credentialsPath": "/path/to/credentials.json",
    "cloudflaredBinaryPath": "/path/to/cloudflared"
  }
  ```

  All fields are optional; CLI flags (`--instance-name`, `--machine-id`,
  `--credentials-path`, `--cloudflared-binary-path`) override the file. The hub
  address resolves `--hub` > config `hubUrl` > `PITLANE_BASE_URL` > the production
  default, so `--hub` is optional whenever a lower source supplies one.
  `--config` is always required for the foreground run; a missing or invalid value
  exits non-zero with a legible error. See **Hub address** below for the accepted
  URL shapes.

  While waiting for approval the command prints exactly one line:

  ```text
  DEVICE_AUTHORIZATION: {"userCode":"ABCD-EFGH","verificationUri":"https://hub.cloudpit.dev/device","verificationUriComplete":"https://hub.cloudpit.dev/device?code=ABCD-EFGH","intervalSeconds":5,"expiresInSeconds":900}
  ```

  After approval it persists the credentials atomically at `0600`, resolves the
  SHA-256-pinned cloudflared binary, starts it with the tunnel token in the
  `TUNNEL_TOKEN` environment variable (never argv), forwards its output so
  `Registered tunnel connection` is observable, and runs the heartbeat/lifecycle:
  `active` starts cloudflared, `suspended` stops it while credentials remain
  loadable, `revoked` stops it and refuses further credential use. SIGTERM/SIGINT
  stop the child and exit 0. Every secret is redacted from logs.

  `cloudpit connector --version` prints a single JSON release identity
  (`tag`, `sha`, `source`, `dirty`, `clientVersion`, `contract`) and exits 0
  without loading credentials or printing any secret.

  `connector-api-v1.0.0` is the vendored contract tag; no second schema is
  introduced by the CLI.

- **Settings → Remote Access UI plus the `/api/remote-access/*` HTTP API** for the
  running server: an operator enables remote access from Settings → Remote Access
  → **Connect**, enters the device code on Cloudpit Hub, and approves. A
  headless/automated deployment can drive the same HTTP API with a Cloudpit bearer
  token (`Authorization: Bearer <token>`). The server owns the Device Flow,
  0600 credentials, pinned cloudflared process and heartbeat loop, and rehydrates
  from `<data dir>/cloud-connector/credentials.json` after a restart.

The server route/decision pins live in
`server/modules/cloud/tests/remote-access.routes.test.ts`; the CLI contract pins
live in `server/modules/cli/tests/connector-cli.test.ts`.

## Endpoints

All four are mounted behind the same `authenticateToken` guard as every other
`/api` surface, so an unauthenticated caller gets 401 before any device flow starts.

| Method | Path | Answer |
| --- | --- | --- |
| `GET` | `/api/remote-access/status` | `RemoteAccessSnapshot` |
| `POST` | `/api/remote-access/connect` | `RemoteAccessAuthorization` |
| `POST` | `/api/remote-access/poll` | `RemoteAccessSnapshot` |
| `POST` | `/api/remote-access/disconnect` | `RemoteAccessSnapshot` |
| `GET` | `/api/remote-access/config` | `RemoteAccessHubConfig` |
| `PUT` | `/api/remote-access/config` | `RemoteAccessHubConfig` (body `{ "hubUrl": string, "force"?: boolean }`) |
| `POST` | `/api/remote-access/config/test` | `{ hubUrl, hubOrigin, reachable }` (probes `/health` only) |

`RemoteAccessAuthorization` is the pair the operator types on the hub:

```json
{
  "userCode": "ABCD-EFGH",
  "verificationUri": "https://hub.cloudpit.dev/device",
  "verificationUriComplete": "https://hub.cloudpit.dev/device?code=ABCD-EFGH",
  "intervalSeconds": 5,
  "expiresInSeconds": 900
}
```

`RemoteAccessSnapshot` is the safe view model the Settings tab renders:

```json
{
  "status": "pending | connected | revoked | disconnected",
  "publicUrl": "https://<slug>.cloudpit.dev",
  "qrCodeDataUrl": null,
  "cloudflaredState": "online | starting | stopped | …",
  "cloudflaredVersion": "2026.12.1",
  "lastError": null
}
```

The tunnel token and the instance secret are never part of a response, a heartbeat
payload or a log line. The credentials live only in the 0600 file described below.

`RemoteAccessHubConfig` is the hub-address reading:

```json
{
  "hubUrl": "https://dev.cloudpit.dev/api/connector",
  "hubOrigin": "https://dev.cloudpit.dev",
  "source": "env | setting | default",
  "editable": true,
  "defaultHubUrl": "https://hub.cloudpit.dev/api/connector",
  "savedHubUrl": null
}
```

## Hub address

Decision (2026-12-18): the hub address is an instance-level setting, while a
deployment-managed instance stays lockable.

- **Saved setting** — `~/.config/cloudpit/remote-access.settings.json`, shape
  `{ "hubUrl": "https://dev.cloudpit.dev/api/connector" }`, written atomically at
  `0600`. Override the path for tests/deployments with
  `CLOUDPIT_REMOTE_ACCESS_SETTINGS_PATH`. A missing file is the ordinary "no saved
  value" state; a malformed document or URL is reported in the server's `problems`
  reading and falls back to the default, never a boot failure.
- **Operator lock** — `PITLANE_BASE_URL` wins when set: `source=env`,
  `editable=false`, and `PUT /config` answers `409 HUB_URL_MANAGED_BY_ENV`. The
  Settings field renders read-only. Existing deployments that set it keep working;
  remove the environment override to edit the field.
- **Server precedence** — `PITLANE_BASE_URL` (locked) > saved `hubUrl` > the
  production default. The CLI uses `--hub` > config `hubUrl` > `PITLANE_BASE_URL`
  > default.
- **Accepted shapes** — an origin (`https://dev.cloudpit.dev`, optionally with a
  trailing slash) or the full base whose path is exactly `/api/connector`. Any
  other path is rejected rather than rewritten. `https:` is required; plain
  `http:` is allowed only for `127.0.0.1`, `localhost` or `[::1]` (local Pitlane
  dev). Userinfo, query strings, fragments, whitespace and overlong URLs are
  rejected.
- **Health probe** — `PUT /config` performs a server-side `GET <hub-origin>/health`
  with a short timeout and rejects an unreachable hub with `502 HUB_UNREACHABLE`
  unless the request sets `"force": true`. `POST /device/authorize` is never used
  as a health check. `POST /config/test` exposes the same probe. No browser request
  ever goes to the hub.
- **Switching hubs** — allowed only while `disconnected`; otherwise
  `409 REMOTE_ACCESS_DISCONNECT_FIRST`. A switch disconnects/revokes the old hub
  instance (best effort), clears the 0600 credential file, rebuilds the connector
  client against the new base, and leaves the phase `disconnected`, so the next
  Device Flow enrolls on the new hub. One instance has exactly one hub; there is no
  comma list and no multi-hub mode. A `revoked` instance offers Disconnect (and
  Connect clears the stale credential before re-enrolling), so a hub switch is
  never blocked by credentials from the old hub.
- **Pitlane contract assumptions** — the connector API is fixed at
  `<hub-origin>/api/connector`; `<hub-origin>/health` is the unauthenticated
  reachability endpoint; `verificationUri` / `verificationUriComplete` are
  server-returned and displayed/opened verbatim (never concatenated locally); the
  connector is server-to-server (no browser CORS, the browser only calls
  Cloudpit's `/api/remote-access/*`); `Connector-API-Version: 1` is mandatory.

## Lifecycle

The control plane answers each heartbeat with one of three statuses, and
`createCloudLifecycle` is the only place that turns the answer into local behaviour:

- `active` — start cloudflared if it is not running (also resumes after suspension).
- `suspended` — stop cloudflared; keep the credentials so the instance can resume
  without a new Device Flow.
- `revoked` — stop cloudflared permanently; the stored credentials remain on disk but
  `readCredentials()` refuses to hand them out, so no other component can use them.

Disconnecting from the UI stops the heartbeat and the tunnel, asks the hub to remove
the instance (best effort), and clears the local credential file.

## Installing the pinned cloudflared binary

`cloudpit connector` never runs "whatever `cloudflared` is on `PATH`": it reads a
SHA-256-pinned binary from `<rootDir>/<version>/cloudflared` and refuses bytes that do
not match the pin. A fresh machine or a new pin therefore needs the installer, not a
manual download:

```bash
cloudpit connector install-cloudflared
# or, for a system-wide location (no sudo is needed by the command itself):
cloudpit connector install-cloudflared --root /srv/cloudpit/cloudflared
```

Options:

- `--root <dir>` — install root; `CLOUDFLARED_BINARY_ROOT` selects the same root when
  `--root` is absent, and the default (`~/.cloudpit/bin/cloudflared`) is what the
  binary resolver uses. Precedence is identical to the resolver: `--root` >
  `CLOUDFLARED_BINARY_ROOT` > default.
- `--version <tag>` — pinned release to install (default: the shipped pin, currently
  `2026.12.1`).
- `--force` — reinstall even when the installed binary already verifies. Without it a
  corrupt existing binary is **refused**, never silently replaced. `--force` does not
  skip the SHA-256 checks.
- `--json` — accepted for scripting symmetry; the result is always one JSON line.

The command downloads the official GitHub release asset for the current
platform/architecture, verifies the archive SHA-256 **before writing anything**,
extracts the executable (the darwin assets are `.tgz`) and installs it atomically at
`<root>/<version>/cloudflared` with mode `0755`. It is idempotent: if a verified binary
is already present the second run performs no download and no rewrite. It needs no
sudo, no TTY and no interactive prompt, and it never reads or prints a tunnel token or
instance secret.

Success prints one line and exits 0:

```json
{"ok":true,"path":"/home/me/.cloudpit/bin/cloudflared/2026.12.1/cloudflared","version":"2026.12.1","sha256":"0b11d0…7657","platform":"linux","arch":"x64","releaseAsset":"cloudflared-linux-amd64","reused":false}
```

Failures print one JSON line on stderr (`{"ok":false,"code":…,"message":…}`) and use
stable exit codes: `2` usage, `3` unsupported platform/version, `4` missing asset,
`5` checksum mismatch, `6` corrupt existing binary, `7` download failure, `8` install
failure. A checksum mismatch leaves no file behind.

## Credentials

Default path: `<directory beside the instance database>/cloud-connector/credentials.json`,
created atomically with mode `0600`. Override for tests/deployments with
`CLOUD_CONNECTOR_CREDENTIALS_PATH`.

`PITLANE_BASE_URL` is the deployment lock described under **Hub address**
(`https://dev.cloudpit.dev/api/connector` for the dev hub; the production default is
`https://hub.cloudpit.dev/api/connector`). When it is unset, the saved instance
setting selects the hub.
`CLOUDFLARED_BINARY_ROOT` selects the directory holding the pinned cloudflared binary;
its SHA-256 is verified before the process is started.

## Release and end-to-end gate

Cutting the release tag that contains this surface, and running the real dev-hub
end-to-end scenario (connect → approve → 0600 credentials → cloudflared registered →
public 200 → revoke → tunnel/DNS cleanup), are human gates. The executor of this task
does not cut the tag and does not use a real account.
