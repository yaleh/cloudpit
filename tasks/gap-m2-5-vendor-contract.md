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
> **RETREATED / 搁置（False done: at status=done the deliverable is not on develop. `git merge-base --is-ancestor a0aaeb76d develop` exits 1 and `develop:vendor/connector-v1/VENDOR.json` is absent, so M2-1's test falls back to the pinned Pitlane checkout and M2-5's DoD (PITLANE_CONTRACT_DIR=/nonexistent still green) does not hold on develop. Retreating to ready so the branch can be caught up with develop and mechanically fanned in; the branch evidence at a0aaeb76d remains valid.）**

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

## Evidence

- Red-first (vendor directory absent): `node vendor/connector-v1/check.mjs` / `contract-lint.mjs` / `smoke.mjs` all failed with `MODULE_NOT_FOUND`, exit 1.
- Green: `node vendor/connector-v1/check.mjs` → `[vendor-check] OK: 12 files match VENDOR.json; no unlisted files.` exit 0.
- `node vendor/connector-v1/contract-lint.mjs` → 19 error codes / 19 fixtures / 20 smoke cases, exit 0.
- `node vendor/connector-v1/smoke.mjs` → `[smoke] OK (27 cases)`, exit 0.
- `node vendor/connector-v1/check.mjs --self-test` → `[vendor-check] self-test OK (tampered byte and extra file both rejected).` exit 0.
- `PITLANE_CONTRACT_DIR=/nonexistent npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` → 9/9 pass, exit 0, proving M2-1 uses the vendored mock.
- `VENDOR.json`: tag `connector-api-v1.0.0`, sourceCommit `b4d53c9`, 12 files, SHA-256/bytes manifest; vendor directory has 14 files (12 + VENDOR.json + check.mjs); no `test/p0/*` / `package.json` vendored.
- Manual fallback (not driver): worktree `/data/home/yale/work/claudecodeui-worktrees/gap-m2-5-vendor-contract`, branch `task/gap-m2-5-vendor-contract`, based on develop `97f2ad877`, commit `a0aaeb76d test(cloud): vendor frozen connector contract v1.0.0`.
- Vendor directory has 14 files (12 frozen files + VENDOR.json + check.mjs); `VENDOR.json` tag `connector-api-v1.0.0` / sourceCommit `b4d53c9`.
- Re-run in the worktree: `node vendor/connector-v1/check.mjs` → 12 files OK, exit 0; `contract-lint.mjs` → 19/19/20, exit 0; `smoke.mjs` → 27/27, exit 0; `check.mjs --self-test` → tampered byte + extra file both rejected, exit 0.
- Not mixed into the M2-1 branch; M2-1 remains `ready` and not fan-in'd.