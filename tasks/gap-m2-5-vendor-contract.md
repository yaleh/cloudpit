---
id: gap-m2-5-vendor-contract
title: "M2-5a: Vendor frozen Connector API v1 contract + SHA-256 checker"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

From tag `connector-api-v1.0.0` / commit `b4d53c9`, vendor 12 files into `vendor/connector-v1/`, preserving their relative layout; add `VENDOR.json` and `vendor/connector-v1/check.mjs`. Do not vendor `test/p0/*` or `package.json`. M2-5 Settings UI stays separate.

## AC

- [ ] `node vendor/connector-v1/check.mjs` exits 0: the 12 files' SHA-256/bytes match VENDOR.json, and the vendor directory contains no regular file not listed in the manifest.
- [ ] `node vendor/connector-v1/contract-lint.mjs` exits 0: 19 codes / 19 fixtures / 20 cases.
- [ ] `node vendor/connector-v1/smoke.mjs` exits 0: 27/27.
- [ ] `node vendor/connector-v1/check.mjs --self-test` exits 0: after modifying one byte in a temporary copy, the child checker exits 1 and stderr contains `MISMATCH:`.
- [ ] Red-first evidence: with the vendor directory absent, the three commands above fail first; after landing, re-running them is all green.

## DoD

12 vendor files + VENDOR.json + check.mjs present; M2-1 `connector-client.test.ts` still passes with `PITLANE_CONTRACT_DIR=/nonexistent`, proving it uses the vendored mock; no second hand-written schema.

## Touches

- tasks/gap-m2-5-vendor-contract.md
- vendor/connector-v1/VENDOR.json (new)
- vendor/connector-v1/check.mjs (new)
- vendor/connector-v1/openapi.yaml (vendored)
- vendor/connector-v1/README.md (vendored)
- vendor/connector-v1/mock-server.mjs (vendored)
- vendor/connector-v1/smoke.mjs (vendored)
- vendor/connector-v1/contract-lint.mjs (vendored)
- vendor/connector-v1/fixtures/errors.json (vendored)
- vendor/connector-v1/fixtures/device-authorize.request.json (vendored)
- vendor/connector-v1/fixtures/device-authorize.response.json (vendored)
- vendor/connector-v1/fixtures/device-token.pending.json (vendored)
- vendor/connector-v1/fixtures/device-token.success.json (vendored)
- vendor/connector-v1/fixtures/heartbeat.request.json (vendored)
- vendor/connector-v1/fixtures/heartbeat.response.json (vendored)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)