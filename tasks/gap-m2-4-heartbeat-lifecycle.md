---
id: gap-m2-4-heartbeat-lifecycle
title: "M2-4: Heartbeat + suspended/revoked lifecycle"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Send heartbeats every 30-60 seconds with cloudflared state, version, pid, last error, cloudpit version, uptime and publicOrigin. Honor `nextHeartbeatSeconds`. Map `active`, `suspended`, and `revoked` correctly: suspended stops cloudflared and keeps credentials; revoked stops cloudflared and ignores credentials. Honor `Retry-After` on 429/503/400 provisioning with exponential backoff and jitter. Do not log secrets.

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/heartbeat.test.ts` exits 0; covers 200 active, 200 suspended, 401 revoked, 429, 503, and Retry-After backoff.
- [ ] Suspended keeps credentials and stops cloudflared; revoked stops cloudflared and prevents further use; active resumes after suspended.
- [ ] No tunnelToken or instanceSecret appears in logs after all cases.

## DoD

Tests green; `npm run typecheck` exits 0; heartbeat payload matches the frozen contract; backoff is observable in the test log.

## Touches

- tasks/gap-m2-4-heartbeat-lifecycle.md
- server/modules/cloud/heartbeat.service.ts (new)
- server/modules/cloud/cloud-lifecycle.service.ts (new)
- server/modules/cloud/tests/heartbeat.test.ts (new)
- server/modules/cloud/tests/cloud-lifecycle.test.ts (new)
- server/modules/cloud/index.ts (new)
- server/cloud-wiring.ts (new)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)