# Cloudpit Connector API v1 — frozen contract

Status: **Frozen v1.0.0 (2026-12-17)**. The git tag `connector-api-v1.0.0` marks the frozen
bytes. After the freeze, v1 accepts **additive** changes only; any breaking change requires
`Connector-API-Version: 2`.

Workspace note: the Pitlane workspace **is initialized** (`git` on `develop`, `.quay/config.yml`,
`tasks/`, `goals/`). This directory is the single source of truth for the connector contract;
goals/tasks reference it, never a second copy.

## Source of truth

`openapi.yaml` is the single source of truth. It is OpenAPI 3.1, so its schemas are JSON-Schema-compatible. Codegen (TypeScript types, clients, validators) must be generated from this file; do not hand-write a second copy of the shapes.

Fixtures are examples only. `fixtures/errors.json` contains one envelope per error code; `mock-server.mjs` is a reference implementation used by contract tests in both repositories.

## Versioning

- Every request MUST send `Connector-API-Version: 1`.
- Missing/unsupported version → `426` with `error: unsupported_version`.
- v1 accepts **additive** changes only. Breaking changes require `Connector-API-Version: 2`.
- The device-token success response echoes `connectorApiVersion: 1`.
- The Cloudpit connector pins the version it implements; it must not silently downgrade.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/device/authorize` | none | Start Device Flow; returns `deviceCode`, `userCode`, verification URI |
| POST | `/device/token` | none | Poll for approval/credentials; one-time consumption |
| POST | `/instances/{instanceId}/heartbeat` | `Bearer <instanceSecret>` | Heartbeat + cloudflared state + revocation status |
| POST | `/instances/{instanceId}/rotate-secret` | `Bearer <instanceSecret>` + required `Idempotency-Key` | Rotate the instance secret (retry-safe) |
| POST | `/instances/{instanceId}/disconnect` | `Bearer <instanceSecret>` | Graceful connector shutdown (not revocation) |

Production base URL (working assumption; product name still pending): `https://hub.cloudpit.dev/api/connector`.

Local mock: `http://127.0.0.1:8788/api/connector`.

## Device Flow state machine

```
authorize
   │  deviceCode + userCode
   ▼
pending ──(user approves)──> approved ──(tunnel/DNS ready)──> token issued ──> consumed
   │                             │
   │                             └──(provisioning)──> 400 provisioning (retry)
   ├──(user denies)──> access_denied
   ├──(10 min)───────> expired_token
   └──(poll too fast)─> slow_down
```

Rules:

- `deviceCode` is a secret; store only its hash server-side. Never log it.
- `userCode` is short and human-typed; rate-limit verification attempts.
- `expiresIn` = 600 seconds; `interval` = 5 seconds.
- Polling faster than `interval` → `400 slow_down`; add 5 seconds to the client interval.
- After a successful token response the device code is consumed; a second poll returns `already_used`.
- If the user approved but tunnel/DNS provisioning is not finished, return `400 provisioning` with `details.retryAfterSeconds` and a `Retry-After` header.
- `503 provisioning_unavailable` means a control-plane dependency (Cloudflare API, D1) is temporarily unavailable. It is retryable, but distinct from `400 provisioning`.
- Quota (`active + provisioning + error >= 3`) → `403 quota_exceeded` with `details.limit` and `details.active`.

## Idempotency

`Idempotency-Key` is optional on `/device/authorize` and **required** on `/instances/{instanceId}/rotate-secret`. (The OpenAPI file still marks the shared parameter optional; the rotate operation must override it to `required: true` before freezing v1.0.0.)

- Authorize: same key + same body within 10 minutes → replay the same `200` response (same `deviceCode` / `userCode`). Same key + different body → `409 idempotency_conflict`.
- Rotate: the `Idempotency-Key` is **required** (`400 invalid_request` if missing). Same key + same instance + same body within 10 minutes → replay the same `RotateSecretResponse` (same new secret) **without requiring the old secret**. This is deliberate: after the first rotation the old secret is invalid, so a retry must be recoverable from the key alone. Same key + different instance/body → `409 idempotency_conflict`.
- Treat the idempotency key like a secret until the response is persisted. If both the new secret and the key are lost, the recovery path is re-provisioning the instance from the web UI.
- Different key on rotate creates a new secret and invalidates the previous one immediately.

## Suspended

`HeartbeatResponse.status` can be `active`, `suspended`, or `revoked`.

- `suspended` → stop cloudflared, show "paused by control plane", and **keep local credentials**. The connector may keep sending heartbeats; when the status returns to `active`, it may restart cloudflared.
- `revoked` → stop cloudflared and discard/ignore credentials. Re-enrollment is required.
- `401 revoked` / `401 invalid_secret` → stop cloudflared; do not keep retrying with the same credential.

## Error envelope

Every non-2xx response uses:

```json
{
  "error": "quota_exceeded",
  "errorDescription": "Instance quota reached (3).",
  "requestId": "req_...",
  "details": { "limit": 3, "active": 3 }
}
```

Client rules:

- `authorization_pending`, `slow_down`, `provisioning` → retry after the interval; not fatal.
- `503 provisioning_unavailable` → retry with backoff; the control-plane dependency is unavailable.
- `access_denied`, `expired_token`, `already_used`, `quota_exceeded` → stop and show the user.
- `401 invalid_secret` / `401 revoked` on heartbeat → stop cloudflared; show "revoked".
- `409 instance_mismatch` → credential belongs to another instance; stop and re-enroll.
- `409 idempotency_conflict` → do not retry with the same key; use a fresh key only after understanding the mismatch.
- `426 unsupported_version` → stop; the connector is too old/new for this control plane.
- `429 rate_limited` → honor `Retry-After`.
- `5xx` → retry with exponential backoff and jitter; do not rotate credentials.

## Credentials and secrets

| Secret | Returned where | Storage rule |
|---|---|---|
| `deviceCode` | authorize response | Cloudpit memory only; never log |
| `instanceSecret` | device-token success / rotate response | Cloudpit OS keychain or 0600 file; SaaS stores only a hash |
| `tunnelToken` | device-token success | Cloudpit keychain/0600; SaaS stores AES-GCM ciphertext; never display or log |
| user session | browser | Better Auth cookie; not part of this contract |

- The control plane must never return `tunnelToken` or `instanceSecret` from admin APIs/MCP.
- Heartbeat and rotate requests carry the instance secret in the `Authorization` header, never in the URL.
- All requests are HTTPS-only in production.
- The mock server and fixtures use obvious fake values; never put real tokens in this directory.

## Mock server

```bash
node docs/contracts/connector-v1/mock-server.mjs
# or: PORT=8788 node docs/contracts/connector-v1/mock-server.mjs
```

Mock-only endpoints (not part of the contract):

- `POST /api/connector/_mock/config` — set `maxInstances` / `rateLimited`.
- `POST /api/connector/_mock/device/approve` — simulate the user approving a device code.
- `POST /api/connector/_mock/device/deny` — simulate the user denying.
- `POST /api/connector/_mock/device/expire` — force a device code to expire.
- `POST /api/connector/_mock/device/fail` — force a provisioning/error outcome.
- `POST /api/connector/_mock/instances/{instanceId}/revoke` — simulate revocation.
- `POST /api/connector/_mock/instances/{instanceId}/suspend` — simulate suspension.
- `POST /api/connector/_mock/instances/{instanceId}/resume` — resume a suspended instance.
- `GET  /api/connector/_mock/state` — inspect in-memory state.

Run the contract smoke tests (starts a fresh mock per case):

```bash
node docs/contracts/connector-v1/smoke.mjs            # all cases
node docs/contracts/connector-v1/smoke.mjs --list     # case names
node docs/contracts/connector-v1/smoke.mjs --case quota_exceeded

# Against a real control plane: remote-safe subset only.
CONNECTOR_BASE_URL=https://hub.example/api/connector node docs/contracts/connector-v1/smoke.mjs

# Error-code coverage check.
node docs/contracts/connector-v1/contract-lint.mjs
```

## Response headers

- Every response includes `Vary: Connector-API-Version`.
- `Retry-After` is present on `429 rate_limited`, `503 provisioning_unavailable`, `400 slow_down`, and `400 provisioning`. Clients should honor it even if they also read `details.retryAfterSeconds`.

## Error coverage

`fixtures/errors.json` contains one envelope per error code. `contract-lint.mjs` asserts:

- every error code in the OpenAPI `Error.error` enum has exactly one fixture;
- every fixture has `error`, `errorDescription`, `requestId`, and `error === key`;
- every error code has a `// case: <code>` smoke case.

`smoke.mjs` is the reference harness; a green smoke run is a **DoD aid, not an AC**. M0 ACs must run a single `--case` (or a lint command) and fail with a cause on stderr.

## Pending human decisions

These are product/operations decisions, not executor defaults. They are listed here so the contract does not silently choose:

1. **Cloudflare Pro timing** — new Free zone has 200 DNS records; 3 instances/user ≈ 66 users. Upgrade before ~60 users (Pro $25/month, 3,500 records).
2. **Cloudflare Access** — whether to put Access in front of `admin.cloudpit.dev` and/or `admin-mcp.cloudpit.dev`.
3. **Custom slug** — whether users may edit slugs in v1; if yes, define the reserved-word list and rename behavior.
4. **Instance secret UI** — whether users can view/rotate the instance secret from the web UI, or it stays connector-only.
5. **Offline notifications** — whether P2 adds email/webhook notifications for offline instances.
6. **Tunnel token rotation** — whether P3 rotates by deleting/recreating the Cloudflare Tunnel (brief downtime) or stays with instance-secret rotation only.

Also still human decisions:

- Product name (`Cloudpit Hub` is the working name; `Pitlane` is the independent-brand candidate).
- GitHub account-age threshold (current default 30 days) and whether a waitlist is used for the first N users.

## Compatibility with the connector

- The connector sends `client`, `clientVersion`, `platform`, `arch` on authorize; the control plane may use these for diagnostics and minimum-version enforcement.
- The connector must persist `instanceId`, `publicOrigin`, `tunnelToken`, `instanceSecret` atomically before starting cloudflared. If it crashes after receiving credentials but before persisting them, re-provisioning from the web UI is the recovery path (v1 does not re-issue secrets from an already-consumed device code).
- Heartbeat should be sent every 30–60 seconds. The control plane returns `nextHeartbeatSeconds`; the connector should honor it.
- A `401` or `status: revoked` means the tunnel is no longer authorized; stop cloudflared and surface "revoked by control plane".
- `disconnect` is best-effort; failure to send it must not block local shutdown.
