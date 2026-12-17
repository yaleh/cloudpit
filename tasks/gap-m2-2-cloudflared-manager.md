---
id: gap-m2-2-cloudflared-manager
title: "M2-2: cloudflared manager + disconnect"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Manage the local cloudflared process: resolve the pinned platform binary, verify its checksum, start `cloudflared --no-autoupdate tunnel run` with the tunnel token supplied via environment or a credentials file (never argv), capture logs with secret redaction, restart on crash with backoff, and stop cleanly. The stop path sends the best-effort `POST /instances/{id}/disconnect` (204); a failed disconnect must not block local shutdown. It must not expose tunnelToken or instanceSecret in argv, logs, or UI.

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-manager.test.ts` exits 0 using a fake binary; covers start, crash/restart, stop, and idempotent stop.
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-binary.test.ts` exits 0; covers platform selection, checksum mismatch rejection, and pinned version.
- [ ] The tunnel token is not present in child argv or logs; a scan of captured argv/logs for the token returns empty.
- [ ] Best-effort disconnect: a failing/204 endpoint does not throw or block shutdown.

## DoD

Tests green; no secret in argv/logs; `npm run typecheck` exits 0; fake binary fixtures are deterministic.

## Touches

- tasks/gap-m2-2-cloudflared-manager.md
- server/modules/cloud/cloudflared-manager.service.ts (new)
- server/modules/cloud/cloudflared-binary.service.ts (new)
- server/modules/cloud/tests/cloudflared-manager.test.ts (new)
- server/modules/cloud/tests/cloudflared-binary.test.ts (new)
- server/modules/cloud/index.ts (new)
- server/cloud-wiring.ts (new)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)