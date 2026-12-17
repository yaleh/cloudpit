---
id: gap-m2-5-settings-ui
title: "M2-5: Remote Access settings UI + vendored contract conformance"
status: todo
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Add a Settings -> Remote Access tab: Connect/Disconnect, display the device user code and verification URL, open the browser, poll to success, show the public URL and QR code, online/offline status, cloudflared version and last error, and a revoked notice. The UI must never display tunnelToken or instanceSecret. Vendor the frozen contract from tag `connector-api-v1.0.0` (commit `b4d53c9`) into `vendor/connector-v1/` with a VENDOR.json manifest of SHA-256 hashes; the vendored copy is read-only and must not become a second hand-written schema. Add a checker that verifies hashes and runs the vendored smoke/contract-lint, plus a client conformance test that drives the connector against the vendored mock server.

## AC

- [ ] `PITLANE_CONTRACT_DIR=/home/yale/work/pitlane/docs/contracts/connector-v1 node scripts/check-connector-contract-vendor.mjs` exits 0: every vendored file hash matches VENDOR.json and the Pitlane tag `connector-api-v1.0.0` commit `b4d53c9`; vendored `smoke.mjs` and `contract-lint.mjs` exit 0.
- [ ] `npx vitest run src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx` exits 0; covers connect, pending, success, revoked, disconnect, and no token/secret in DOM or console.
- [ ] The vendored contract is byte-identical to the Pitlane tag; editing it in Cloudpit makes the checker fail.
- [ ] No hand-written duplicate of the OpenAPI shapes exists in the connector.

## DoD

Checker + UI tests green; `npm run typecheck` exits 0; a mobile-viewport Playwright or component reading is included; no secret appears in the UI or logs.

## Touches

- tasks/gap-m2-5-settings-ui.md
- src/modules/settings/tabs/RemoteAccessSettingsTab.tsx (new)
- src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx (new)
- src/modules/settings/Settings.tsx
- src/modules/settings/SettingsSidebar.tsx
- src/modules/settings/index.ts
- vendor/connector-v1/VENDOR.json (new)
- vendor/connector-v1/openapi.yaml (vendored)
- vendor/connector-v1/README.md (vendored)
- vendor/connector-v1/smoke.mjs (vendored)
- vendor/connector-v1/mock-server.mjs (vendored)
- vendor/connector-v1/contract-lint.mjs (vendored)
- vendor/connector-v1/fixtures/errors.json (vendored)
- vendor/connector-v1/fixtures/device-authorize.request.json (vendored)
- vendor/connector-v1/fixtures/device-authorize.response.json (vendored)
- vendor/connector-v1/fixtures/device-token.pending.json (vendored)
- vendor/connector-v1/fixtures/device-token.success.json (vendored)
- vendor/connector-v1/fixtures/heartbeat.request.json (vendored)
- vendor/connector-v1/fixtures/heartbeat.response.json (vendored)
- scripts/check-connector-contract-vendor.mjs (new)
- server/modules/cloud/tests/connector-conformance.test.ts (new)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)