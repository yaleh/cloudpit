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
> **REOPENED 2026-12-17 (was false done).** At the time `status` was flipped to `done`, `git merge-base --is-ancestor a0aaeb76d develop` exited 1 and `develop:vendor/connector-v1/VENDOR.json` was absent. M2-1 had landed but its test still fell back to the pinned Pitlane checkout, so M2-5's DoD (`PITLANE_CONTRACT_DIR=/nonexistent` still green) did not hold on develop. The task was retreated to `ready`, the branch was caught up with develop (`ec75725d9`), and all five AC were re-verified on the merged tree before the ticks below. It is now ready for mechanical fan-in.

## Proposal

From tag `connector-api-v1.0.0` / commit `b4d53c9`, vendor 12 files into `vendor/connector-v1/`, preserving their relative layout; add `VENDOR.json` and `vendor/connector-v1/check.mjs`. Do not vendor `test/p0/*` or `package.json`. M2-5 Settings UI stays separate.

## AC

- [x] `node vendor/connector-v1/check.mjs` exits 0: the 12 files' SHA-256/bytes match VENDOR.json, and the vendor directory contains no regular file not listed in the manifest.
- [x] `node vendor/connector-v1/contract-lint.mjs` exits 0: 19 codes / 19 fixtures / 20 cases.
- [x] `node vendor/connector-v1/smoke.mjs` exits 0: 27/27.
- [x] `node vendor/connector-v1/check.mjs --self-test` exits 0: after modifying one byte in a temporary copy, the child checker exits 1 and stderr contains `MISMATCH:`.
- [x] Red-first evidence: with the vendor directory absent, the three commands above fail first; after landing, re-running them is all green.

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
- Green after catching the branch up to develop (`ec75725d9 Merge branch 'develop' into task/gap-m2-5-vendor-contract`): `node vendor/connector-v1/check.mjs` → `[vendor-check] OK: 12 files match VENDOR.json; no unlisted files.` exit 0.
- `node vendor/connector-v1/contract-lint.mjs` → 19 error codes / 19 fixtures / 20 smoke cases, exit 0.
- `node vendor/connector-v1/smoke.mjs` → `[smoke] OK (27 cases)`, exit 0.
- `node vendor/connector-v1/check.mjs --self-test` → `[vendor-check] self-test OK (tampered byte and extra file both rejected).` exit 0.
- `env TSX_TSCONFIG_PATH=server/tsconfig.json PITLANE_CONTRACT_DIR=/nonexistent node --import tsx --test server/modules/cloud/tests/connector-client.test.ts` → `tests 13 / pass 13 / fail 0 / cancelled 0`, exit 0, on the merged tree containing both M2-1 and `vendor/connector-v1/`; this is the DoD proof that M2-1 resolves the vendored mock, not the pinned Pitlane checkout.
- `VENDOR.json`: tag `connector-api-v1.0.0`, sourceCommit `b4d53c9`, 12 files, SHA-256/bytes manifest; vendor directory has 14 files (12 + VENDOR.json + check.mjs); no `test/p0/*` / `package.json` vendored.
- Worktree `/data/home/yale/work/claudecodeui-worktrees/gap-m2-5-vendor-contract`, branch `task/gap-m2-5-vendor-contract`, branch commit `a0aaeb76d test(cloud): vendor frozen connector contract v1.0.0`, catch-up merge `ec75725d9`.
- False-done note: the earlier `done` flip was not backed by a develop ancestor (`git merge-base --is-ancestor a0aaeb76d develop` → exit 1; `develop:vendor/connector-v1/VENDOR.json` absent). This was the reason for the retreat; the ticks above are re-verified on the merged tree, not inherited from the stale `done` state.
