---
id: gap-m2-1-connector-client
title: "M2-1: Connector API v1 client + Device Flow"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Implement the Cloudpit-side Connector API v1 client and Device Flow coordinator. It sends `Connector-API-Version: 1` on every request; supports authorize, token polling (authorization_pending / slow_down / expired_token / access_denied / quota_exceeded / provisioning / provisioning_unavailable), and error mapping. It owns rotate-secret: required `Idempotency-Key`, 10-minute replay window, old secret invalid immediately, replay must not require the old secret. Credentials (instanceId, publicOrigin, tunnelToken, instanceSecret) must be persisted atomically to a 0600 file or OS keychain before cloudflared is started. No token/secret may appear in logs. Do not copy a second schema; consume the vendored frozen contract from M2-5.

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` exits 0; covers authorize 200, pending, slow_down, expired, access_denied, quota_exceeded, provisioning, provisioning_unavailable, and rotate-secret replay.
- [ ] rotate-secret uses a required Idempotency-Key; same key + same body replays the same new secret without the old secret; old secret then returns 401; new secret returns 200.
- [ ] Credentials are written atomically before cloudflared start; file mode is 0600 (or keychain); no secret appears in logs or argv.
- [ ] Negative control: omit Connector-API-Version -> 426; omit Idempotency-Key on rotate -> 400 invalid_request.

## DoD

Tests green with a run log; no hand-written schema copy; `npm run typecheck` exits 0; the test harness uses the frozen mock server from the vendored contract.

## Touches

- tasks/gap-m2-1-connector-client.md
- server/modules/cloud/connector-client.service.ts (new)
- server/modules/cloud/device-flow.service.ts (new)
- server/modules/cloud/cloud-credentials.store.ts (new)
- server/modules/cloud/tests/connector-client.test.ts (new)
- server/modules/cloud/index.ts (new)
- server/cloud-wiring.ts (new)
- server/modules/cloud/connector-contract.types.ts (new)
- server/modules/cloud/connector-client.http.ts (new)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)