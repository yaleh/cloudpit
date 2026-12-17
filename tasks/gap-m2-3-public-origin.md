---
id: gap-m2-3-public-origin
title: "M2-3: Remote public origin + security gates"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Persist and apply the instance public origin and remote-access security posture: `PUBLIC_BASE_URL=https://<slug>.cloudpit.dev`, `TRUST_PROXY=1`, bind the HTTP server to `127.0.0.1`, and require a strong current password before remote access can be enabled. The origin must be available to MCP OAuth metadata after a restart. Weak/default passwords must be rejected with a user-visible error.

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-origin.test.ts` exits 0; covers persistence, applying to the OAuth/public origin, and restart survival.
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-policy.test.ts` exits 0; covers `TRUST_PROXY=1`, `127.0.0.1` bind, and weak/default password rejection.
- [ ] Negative control: a weak password (<12 chars) or the default password rejects enabling remote access.

## DoD

Tests green; `npm run typecheck` exits 0; no remote enable path bypasses the strong-password gate.

## Touches

- tasks/gap-m2-3-public-origin.md
- server/modules/cloud/remote-origin.service.ts (new)
- server/modules/cloud/remote-access-policy.service.ts (new)
- server/modules/cloud/tests/remote-origin.test.ts (new)
- server/modules/cloud/tests/remote-access-policy.test.ts (new)
- server/index.ts
- server/modules/settings/server-settings.ts

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)