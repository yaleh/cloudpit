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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` exits 0; covers authorize 200, pending, slow_down, expired, access_denied, quota_exceeded, provisioning, provisioning_unavailable, and rotate-secret replay.
- [x] rotate-secret uses a required Idempotency-Key; same key + same body replays the same new secret without the old secret; old secret then returns 401; new secret returns 200.
- [x] Credentials are written atomically before cloudflared start; file mode is 0600 (or keychain); no secret appears in logs or argv.
- [x] Negative control: omit Connector-API-Version -> 426; omit Idempotency-Key on rotate -> 400 invalid_request.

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

## Evidence

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` → `tests 9 / pass 9 / fail 0`, exit 0. Covers authorize→pending→approve→credentials, slow_down, access_denied, expired_token, quota_exceeded, provisioning, provisioning_unavailable, rotate replay (including replay of the same key without auth), atomic 0600, runDeviceFlow persisting credentials before cloudflared start, version 426 / rotate missing key 400.
- `npm run typecheck` → exit 0 (root + server + scripts).
- `npx oxlint server/modules/cloud server/cloud-wiring.ts` → exit 0.
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 9 pass / 0 fail, `lineBudget` 260-line new-file gate passes.
- Implementation split (260-line cap): `connector-contract.types.ts` 146 lines, `connector-client.http.ts` 165 lines, `connector-client.service.ts` 164 lines; test file 309 lines (tests are not counted in lineBudget).
- Tests use the frozen mock: prefers `vendor/connector-v1/mock-server.mjs`, falls back to `PITLANE_CONTRACT_DIR`; the current environment uses Pitlane's frozen `b4d53c9` mock; switches automatically once M2-5 vendors it. No OpenAPI/enum full copy; only the client field surface is retained.
- No logger/argv path: M2-1 does not start cloudflared; token/secret do not appear in logs. M2-2 takes over argv.