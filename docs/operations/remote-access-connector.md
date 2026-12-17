# Remote access connector: server surface and start entry

Status: shipped with the M2 server surface (`server/modules/cloud/remote-access.*`).
Audience: operators who want to reach this Cloudpit instance through Cloudpit Hub,
and contributors wiring the connector.

## Decision: the start entry

**The Settings → Remote Access UI plus the `/api/remote-access/*` HTTP API are the
official start entry. There is no separate CLI subcommand.**

- An operator enables remote access from the running server: Settings → Remote Access
  → **Connect**, enter the device code on Cloudpit Hub, approve.
- A headless/automated deployment drives the same API with a Cloudpit bearer token
  (the token the browser uses; `Authorization: Bearer <token>`).
- The process does not depend on any external command name or wrapper script: the
  server itself starts the Device Flow, persists credentials, launches the pinned
  cloudflared binary and runs the heartbeat loop.
- After a restart the same entry rehydrates: if
  `<data dir>/cloud-connector/credentials.json` exists, the first `/status` call (and
  the composition root's boot call) starts cloudflared and the heartbeat again.

This decision is pinned by `server/modules/cloud/tests/remote-access.routes.test.ts`
and by this document. A CLI subcommand would have to replace both readings.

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
