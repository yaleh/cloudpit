---
id: gap-m2-5-settings-ui
title: "M2-5: Remote Access settings UI + vendored contract conformance"
status: ready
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

- [x] `PITLANE_CONTRACT_DIR=/home/yale/work/pitlane/docs/contracts/connector-v1 node scripts/check-connector-contract-vendor.mjs` exits 0: every vendored file hash matches VENDOR.json and the Pitlane tag `connector-api-v1.0.0` commit `b4d53c9`; vendored `smoke.mjs` and `contract-lint.mjs` exit 0.
- [x] `npx vitest run src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx` exits 0; covers connect, pending, success, revoked, disconnect, and no token/secret in DOM or console.
- [x] The vendored contract is byte-identical to the Pitlane tag; editing it in Cloudpit makes the checker fail.
- [x] No hand-written duplicate of the OpenAPI shapes exists in the connector.

## DoD

Checker + UI tests green; `npm run typecheck` exits 0; a mobile-viewport Playwright or component reading is included; no secret appears in the UI or logs.

## Touches

- tasks/gap-m2-5-settings-ui.md
- src/modules/settings/tabs/RemoteAccessSettingsTab.tsx (new)
- src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx (new)
- src/modules/settings/Settings.tsx
- src/modules/settings/SettingsSidebar.tsx
- src/modules/settings/index.ts
- src/modules/settings/hooks/useSettingsController.ts
- src/shared/types/settings.ts
- vendor/connector-v1/VENDOR.json (new)
- vendor/connector-v1/openapi.yaml (new)
- vendor/connector-v1/README.md (new)
- vendor/connector-v1/smoke.mjs (new)
- vendor/connector-v1/mock-server.mjs (new)
- vendor/connector-v1/contract-lint.mjs (new)
- vendor/connector-v1/fixtures/errors.json (new)
- vendor/connector-v1/fixtures/device-authorize.request.json (new)
- vendor/connector-v1/fixtures/device-authorize.response.json (new)
- vendor/connector-v1/fixtures/device-token.pending.json (new)
- vendor/connector-v1/fixtures/device-token.success.json (new)
- vendor/connector-v1/fixtures/heartbeat.request.json (new)
- vendor/connector-v1/fixtures/heartbeat.response.json (new)
- scripts/check-connector-contract-vendor.mjs (new)
- scripts/suite-duration-baseline.tsv
- scripts/docs/readme-contract.mjs
- README.md
- server/modules/cloud/tests/connector-conformance.test.ts (new)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)

## Verification

- `PITLANE_CONTRACT_DIR=/home/yale/work/pitlane/docs/contracts/connector-v1 node scripts/check-connector-contract-vendor.mjs` -> exit 0 (12 files match VENDOR.json and Pitlane tag connector-api-v1.0.0 commit b4d53c951bb87a3b5b9841d7a6910f93382aeb20; vendored contract-lint and smoke pass).
- Tamper negative control: appending a line to `vendor/connector-v1/README.md` made the checker exit 1 (hash mismatch); restoring the Pitlane bytes made it exit 0.
- `npx vitest run src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx` -> 5/5 pass: connect + pending, success, revoked, disconnect, secrets absent from DOM/console, and a 390px mobile component reading.
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-conformance.test.ts` -> 3/3 pass: AC4 duplicate-shape audit, Device Flow, authenticated lifecycle against the vendored mock server.
- `npm run typecheck` -> exit 0; oxlint on the new/changed frontend files -> clean.
- `server/shared/tests/architecture-ratchet.test.ts` 9/9, `frontend-import-cycle-budget.test.ts` pass, `server-import-cycle-budget.test.ts` 16/16, `server/shared/tests/quay-test-script.test.ts` 20/20 (baseline row added for the new server test).
- docs-check README/settings facts fixed for the new tab; the one remaining facts finding (`docs/admin/diagnostics.md` package version 3.2.0 vs 3.1.0) is pre-existing develop drift, unrelated to this task.
- Re-verified on rebuilt base 2026-12-17 (worktree `gap-m2-5-settings-ui`, merge of develop b50254744): checker exit 0, tab vitest 5/5, tamper control exit 1 then restore exit 0, conformance 3/3, `npm run typecheck` exit 0, anti-drift Touches OK (26 files all within declared Touches), `registry-bare-filename-scan --check` exit 1 is the known non-quay-tree canary red (pre-existing, not-applicable in this repo).

## Dark axis

- L_D phase-declare: docLines=194 codeLines=3146 ratio=0.062 verdict=PASS
- L_G server-import-cycle-budget: cycles=0 (files=942, staticEdges=3843, dynamicEdges=7, sccs=[])

## Blocker

**2026-12-17T01:10:37.016Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=validated-candidate-stale: fan-in-ff-merge: VALIDATED CANDIDATE REFUSED (stale) — base-advanced: recorded ed5ce02e20919d755e5626e264bf147b1c9e5643 observed c7fbe2b8b02629c6c15c914ca13dc58356bf8b17. The pre-landing checks verified cf619fe6e2e4fde71418d419641c33b316f51249 on base ed5ce02e20919d755e5626e264bf147b1c9e5643; develop is now c7fbe2b8b02629c6c15c914ca13dc58356bf8b17. NOT fast-forwarding: the old verification belongs to another tree and must NOT be reused. REBUILD the candidate from the new tip and re-run the pre-landing gates + suite (a fresh fan-in does exactly this).
candidate cf619fe6e2e4fde71418d419641c33b316f51249 was verified on base ed5ce02e20919d755e5626e264bf147b1c9e5643; develop advanced before the CAS. The candidate is invalidated: rebuild it from the new tip and re-run the pre-landing gates + suite (the next fan-in does this); the previous verification is NOT reusable.
- run_id：wk-prod-anchor
- session_id：02209be3-8418-413f-8410-4ad4d3f1b777
