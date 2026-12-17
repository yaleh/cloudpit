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
    "credentialsPath": "/path/to/credentials.json",
    "cloudflaredBinaryPath": "/path/to/cloudflared"
  }
  ```

  All four fields are optional; CLI flags (`--instance-name`, `--machine-id`,
  `--credentials-path`, `--cloudflared-binary-path`) override the file. `--config`
  and `--hub` are required for the foreground run; a missing or invalid value exits
  non-zero with a legible error.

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

## Credentials

Default path: `<directory beside the instance database>/cloud-connector/credentials.json`,
created atomically with mode `0600`. Override for tests/deployments with
`CLOUD_CONNECTOR_CREDENTIALS_PATH`.

`PITLANE_BASE_URL` selects the control plane (`https://dev.cloudpit.dev/api/connector`
for the dev hub; the production default is `https://hub.cloudpit.dev/api/connector`).
`CLOUDFLARED_BINARY_ROOT` selects the directory holding the pinned cloudflared binary;
its SHA-256 is verified before the process is started.

## Release and end-to-end gate

Cutting the release tag that contains this surface, and running the real dev-hub
end-to-end scenario (connect → approve → 0600 credentials → cloudflared registered →
public 200 → revoke → tunnel/DNS cleanup), are human gates. The executor of this task
does not cut the tag and does not use a real account.
